const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { ApiToken, User } = require('../../models');
const { getConfig } = require('../../config/config');
const { sha256Jcs } = require('../planner/domain/canonical-json');
const { PlannerError } = require('../planner/domain/errors');

const TOKEN_PREFIX_LENGTH = 12;
const PURPOSE_ABILITY = 'life-planner:mcp';
const RAW_TOKEN_PATTERN = /^tt_[0-9a-f]{64}$/;

const serializeApiToken = (tokenInstance) => {
    if (!tokenInstance) return null;
    const token = tokenInstance.get
        ? tokenInstance.get({ plain: true })
        : tokenInstance;
    return {
        id: token.id,
        name: token.name,
        token_prefix: token.token_prefix,
        created_at: token.created_at,
        updated_at: token.updated_at,
        last_used_at: token.last_used_at,
        expires_at: token.expires_at,
        revoked_at: token.revoked_at,
    };
};

const generateRawToken = () => `tt_${crypto.randomBytes(32).toString('hex')}`;

async function createApiToken({ userId, name, expiresAt, abilities = null }) {
    const rawToken = generateRawToken();
    const tokenHash = await bcrypt.hash(rawToken, 12);
    const tokenPrefix = rawToken.slice(0, TOKEN_PREFIX_LENGTH);
    const tokenRecord = await ApiToken.create({
        user_id: userId,
        name: name || 'Personal Access Token',
        token_hash: tokenHash,
        token_prefix: tokenPrefix,
        abilities,
        expires_at: expiresAt || null,
    });
    return { rawToken, tokenRecord };
}

function hasExactPurposeAbility(token) {
    return (
        Array.isArray(token.abilities) &&
        token.abilities.length === 1 &&
        token.abilities[0] === PURPOSE_ABILITY
    );
}

async function prepareApiTokenSecret() {
    const rawToken = `tt_${crypto.randomBytes(32).toString('hex')}`;
    return {
        rawToken,
        tokenHash: await bcrypt.hash(rawToken, 12),
        tokenPrefix: rawToken.slice(0, TOKEN_PREFIX_LENGTH),
    };
}

async function createApiTokenWithHash({
    userId,
    name,
    tokenHash,
    tokenPrefix,
    abilities,
    expiresAt,
    transaction,
}) {
    if (!transaction) throw new TypeError('transaction is required');
    if (
        !Number.isSafeInteger(userId) ||
        userId < 1 ||
        typeof name !== 'string' ||
        name.length < 1 ||
        name.length > 100 ||
        typeof tokenHash !== 'string' ||
        typeof tokenPrefix !== 'string' ||
        tokenPrefix.length !== TOKEN_PREFIX_LENGTH ||
        !Array.isArray(abilities) ||
        abilities.length !== 1 ||
        abilities[0] !== PURPOSE_ABILITY
    )
        throw new TypeError('invalid purpose token');
    return ApiToken.create(
        {
            user_id: userId,
            name,
            token_hash: tokenHash,
            token_prefix: tokenPrefix,
            abilities: [PURPOSE_ABILITY],
            expires_at: expiresAt || null,
        },
        { transaction }
    );
}

function legacyApiTokenState(token) {
    const value = token.get ? token.get({ plain: true }) : token;
    const iso = (date) => (date ? new Date(date).toISOString() : null);
    return {
        id: Number(value.id),
        name: value.name,
        token_prefix: value.token_prefix,
        created_at: iso(value.created_at),
        updated_at: iso(value.updated_at),
        last_used_at: iso(value.last_used_at),
        expires_at: iso(value.expires_at),
        revoked_at: iso(value.revoked_at),
    };
}

function computeLegacyApiTokenEtag({ ownerUid, token }) {
    if (typeof ownerUid !== 'string' || ownerUid.length === 0 || !token)
        throw new TypeError('ownerUid and token are required');
    return sha256Jcs({
        owner_uid: ownerUid,
        credential: legacyApiTokenState(token),
    });
}

function legacyApiTokenProjection({ ownerUid, token }) {
    return Object.freeze({
        ...legacyApiTokenState(token),
        etag: computeLegacyApiTokenEtag({ ownerUid, token }),
    });
}

async function listLegacyApiTokens({ userId, ownerUid, transaction = null }) {
    if (!Number.isSafeInteger(userId) || userId < 1)
        throw new TypeError('userId is required');
    const rows = await ApiToken.findAll({
        where: { user_id: userId },
        order: [['id', 'ASC']],
        transaction,
    });
    // Task 12 verifies the legacy-token filter seam byte-for-byte.
    // prettier-ignore
    return rows.filter((token) => !hasExactPurposeAbility(token))
        .map((token) => legacyApiTokenProjection({ ownerUid, token }));
}

async function revokeLegacyApiTokenConditionally({
    tokenId,
    userId,
    ownerUid,
    expectedEtag,
    transaction = null,
}) {
    if (!expectedEtag) throw new PlannerError(428, 'IF_MATCH_REQUIRED');
    if (!/^[0-9a-f]{64}$/.test(expectedEtag))
        throw new PlannerError(422, 'INVALID_SET_ETAG');
    const token = await ApiToken.findOne({
        where: { id: tokenId, user_id: userId },
        transaction,
    });
    if (!token || hasExactPurposeAbility(token)) return null;
    if (computeLegacyApiTokenEtag({ ownerUid, token }) !== expectedEtag)
        throw new PlannerError(412, 'STALE_VERSION');
    if (!token.revoked_at) {
        const [changed] = await ApiToken.update(
            { revoked_at: new Date() },
            {
                where: {
                    id: token.id,
                    user_id: userId,
                    revoked_at: null,
                    updated_at: token.updated_at,
                },
                transaction,
            }
        );
        if (changed !== 1) throw new PlannerError(412, 'STALE_VERSION');
    }
    const current = await ApiToken.findOne({
        where: { id: token.id, user_id: userId },
        transaction,
    });
    return legacyApiTokenProjection({ ownerUid, token: current });
}

async function findValidTokenByValue(
    tokenValue,
    { now = new Date(), requiredAbility = null } = {}
) {
    if (
        !RAW_TOKEN_PATTERN.test(tokenValue || '') ||
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime())
    )
        return null;
    if (getConfig().lifePlannerEnabled && requiredAbility === null) return null;
    const candidates = await ApiToken.findAll({
        where: { token_prefix: tokenValue.slice(0, TOKEN_PREFIX_LENGTH) },
        include: [
            {
                model: User,
                as: 'user',
                required: true,
                attributes: ['id', 'uid', 'timezone'],
            },
        ],
        order: [['created_at', 'DESC']],
    });
    for (const token of candidates) {
        if (
            (requiredAbility !== null &&
                (requiredAbility !== PURPOSE_ABILITY ||
                    !hasExactPurposeAbility(token))) ||
            token.revoked_at ||
            (token.expires_at &&
                new Date(token.expires_at).getTime() <= now.getTime())
        )
            continue;
        if (await bcrypt.compare(tokenValue, token.token_hash)) {
            if (requiredAbility === null) return token;
            const plain = token.get({ plain: true });
            return Object.freeze({
                id: plain.id,
                user_id: plain.user_id,
                abilities: Object.freeze([...plain.abilities]),
                expires_at: plain.expires_at,
                revoked_at: plain.revoked_at,
                owner_uid: plain.user.uid,
                owner_timezone: plain.user.timezone,
            });
        }
    }
    return null;
}

async function revokeApiToken(tokenId, userId) {
    const token = await ApiToken.findOne({
        where: { id: tokenId, user_id: userId },
    });
    if (!token) return null;
    if (!token.revoked_at) {
        token.revoked_at = new Date();
        await token.save();
    }
    return token;
}

async function deleteApiToken(tokenId, userId) {
    const token = await ApiToken.findOne({
        where: { id: tokenId, user_id: userId },
    });
    if (!token) return null;
    await token.destroy();
    return true;
}

module.exports = {
    createApiToken,
    revokeApiToken,
    deleteApiToken,
    findValidTokenByValue,
    serializeApiToken,
    TOKEN_PREFIX_LENGTH,
    prepareApiTokenSecret,
    createApiTokenWithHash,
    hasExactPurposeAbility,
    computeLegacyApiTokenEtag,
    listLegacyApiTokens,
    revokeLegacyApiTokenConditionally,
};

const {
    installLifePlannerMethodGuards,
} = require('../planner/legacyWriteGate');
installLifePlannerMethodGuards(module.exports, {
    createApiToken: 'api_token.general.create',
    revokeApiToken: 'api_token.general.delete',
    deleteApiToken: 'api_token.general.delete',
});

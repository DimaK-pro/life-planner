const { Sequelize } = require('sequelize');
const { ApiToken, sequelize } = require('../../../models');
const { PlannerError } = require('../domain/errors');
const { assertServiceActor } = require('../domain/actor');
const { canonicalize, sha256Jcs } = require('../domain/canonical-json');
const { buildApplyReceiptSeal } = require('../domain/apply-receipt-seal');
const { withImmediateTransaction } = require('../domain/clock');
const {
    prepareApiTokenSecret,
    createApiTokenWithHash,
    serializeApiToken,
    hasExactPurposeAbility,
} = require('../../users/apiTokenService');
const {
    findReceipt,
    buildIncomingReplaySeal,
    assertReplayOrConflict,
    createReceipt,
} = require('../repositories/actionReceiptRepository');

const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CREDENTIAL_KEYS = Object.freeze([
    'id',
    'name',
    'credential_prefix',
    'created_at',
    'expires_at',
    'revoked_at',
]);
const RAW_CREDENTIAL_FRAGMENT = /tt_[0-9a-f]{64}/;

function credentialReceiptProjection(token) {
    const plain = token.get ? token.get({ plain: true }) : token;
    return Object.freeze({
        id: Number(plain.id),
        name: plain.name,
        credential_prefix: plain.token_prefix,
        created_at: new Date(plain.created_at).toISOString(),
        expires_at: plain.expires_at
            ? new Date(plain.expires_at).toISOString()
            : null,
        revoked_at: plain.revoked_at
            ? new Date(plain.revoked_at).toISOString()
            : null,
    });
}

function assertCredentialProjection(value) {
    const isIso = (item) =>
        typeof item === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item) &&
        Number.isFinite(Date.parse(item)) &&
        new Date(item).toISOString() === item;
    if (
        !value ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).sort().join(',') !==
            [...CREDENTIAL_KEYS].sort().join(',') ||
        !Number.isSafeInteger(value.id) ||
        value.id < 1 ||
        typeof value.name !== 'string' ||
        value.name.length < 1 ||
        value.name.length > 100 ||
        RAW_CREDENTIAL_FRAGMENT.test(value.name) ||
        !/^tt_[0-9a-f]{9}$/.test(value.credential_prefix || '') ||
        !isIso(value.created_at) ||
        ![value.expires_at, value.revoked_at].every(
            (item) => item === null || isIso(item)
        )
    ) {
        throw new PlannerError(500, 'INVALID_CREDENTIAL_RECEIPT');
    }
}

function assertCredentialReceiptTerminal({ response, effects }) {
    if (
        !response ||
        Object.getPrototypeOf(response) !== Object.prototype ||
        Object.keys(response).join(',') !== 'credential' ||
        !Array.isArray(effects) ||
        effects.length !== 1
    ) {
        throw new PlannerError(500, 'INVALID_CREDENTIAL_RECEIPT');
    }
    assertCredentialProjection(response.credential);
    const effect = effects[0];
    if (
        !effect ||
        Object.getPrototypeOf(effect) !== Object.prototype ||
        Object.keys(effect).sort().join(',') !==
            'after,before,target_type,type,uid' ||
        !['credential_issued', 'credential_revoked'].includes(effect.type) ||
        effect.target_type !== 'credential' ||
        effect.uid !== String(response.credential.id) ||
        canonicalize(effect.after) !== canonicalize(response.credential)
    ) {
        throw new PlannerError(500, 'INVALID_CREDENTIAL_RECEIPT');
    }
    if (
        (effect.type === 'credential_issued' && effect.before !== null) ||
        (effect.type === 'credential_revoked' && !effect.before)
    ) {
        throw new PlannerError(500, 'INVALID_CREDENTIAL_RECEIPT');
    }
    if (effect.before !== null && effect.before !== undefined)
        assertCredentialProjection(effect.before);
}

function credentialReceiptTerminal({ type, before, token }) {
    const credential = credentialReceiptProjection(token);
    const response = { credential };
    const effects = [
        {
            type,
            target_type: 'credential',
            uid: String(credential.id),
            before: before ?? null,
            after: credential,
        },
    ];
    assertCredentialReceiptTerminal({ response, effects });
    return { response, effects };
}

function tokenSetProjection(token) {
    const value = token.get ? token.get({ plain: true }) : token;
    const iso = (date) => (date ? new Date(date).toISOString() : null);
    return {
        id: Number(value.id),
        token_prefix: value.token_prefix,
        expires_at: iso(value.expires_at),
        revoked_at: iso(value.revoked_at),
        updated_at: iso(value.updated_at),
    };
}

function computeMcpTokenSetEtag({ ownerUid, tokens }) {
    if (typeof ownerUid !== 'string' || !Array.isArray(tokens))
        throw new TypeError('ownerUid and tokens are required');
    return sha256Jcs({
        owner_uid: ownerUid,
        credentials: Array.from(tokens, tokenSetProjection).sort(
            (a, b) => a.id - b.id
        ),
    });
}

function assertTokenSetEtag(expected, current) {
    if (!/^[0-9a-f]{64}$/.test(expected || ''))
        throw new PlannerError(422, 'INVALID_SET_ETAG');
    if (expected !== current) throw new PlannerError(412, 'STALE_VERSION');
}

async function listPurposeTokens(userId, transaction) {
    const rows = await ApiToken.findAll({
        where: { user_id: userId },
        order: [['id', 'ASC']],
        transaction,
    });
    return rows.filter(hasExactPurposeAbility);
}

function assertMcpTokenActor(actor) {
    const principal = assertServiceActor(actor);
    if (principal.kind !== 'ui' || principal.apiTokenId !== null) {
        throw new PlannerError(401, 'UNAUTHORIZED');
    }
    return principal;
}

async function listMcpTokens({ actor, transaction }) {
    const principal = assertMcpTokenActor(actor);
    const tokens = await listPurposeTokens(principal.userId, transaction);
    return {
        api_keys: tokens.map(serializeApiToken),
        mcp_token_set_etag: computeMcpTokenSetEtag({
            ownerUid: principal.ownerUid,
            tokens,
        }),
    };
}

function normalizeCredentialName(value) {
    if (typeof value !== 'string')
        throw new PlannerError(422, 'INVALID_TOKEN_NAME');
    const name = value.trim();
    if (
        name.length < 1 ||
        name.length > 100 ||
        RAW_CREDENTIAL_FRAGMENT.test(name)
    )
        throw new PlannerError(422, 'INVALID_TOKEN_NAME');
    return name;
}

function normalizeCredentialExpiry(value) {
    if (value === null || value === undefined) return null;
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString() !== value
    )
        throw new PlannerError(422, 'INVALID_EXPIRY');
    return value;
}

function isReceiptRequestIdUniqueViolation(error) {
    return (
        error instanceof Sequelize.UniqueConstraintError &&
        /^SQLITE_CONSTRAINT/.test(error.parent?.code || '') &&
        /actions\.actor_user_id, actions\.resource_type, actions\.resource_uid/i.test(
            error.parent?.message || ''
        )
    );
}

function assertCredentialMutationInput({ actor, expectedSetEtag, requestId }) {
    assertMcpTokenActor(actor);
    if (!UUID_V4.test(requestId || ''))
        throw new PlannerError(422, 'INVALID_IDEMPOTENCY_KEY');
    if (!/^[0-9a-f]{64}$/.test(expectedSetEtag || ''))
        throw new PlannerError(422, 'INVALID_SET_ETAG');
}

function buildCredentialReceiptInput({ actor, requestId, operation }) {
    const normalized = Object.freeze({
        contract_version: 1,
        request_id: requestId,
        context_from: null,
        context_to: null,
        context_etag: null,
        preview_hash: sha256Jcs({ contract_version: 1, operation }),
        impact_hash: null,
        operations: Object.freeze([Object.freeze({ ...operation })]),
        protected_choices: Object.freeze({}),
    });
    const receiptSeal = buildApplyReceiptSeal({
        contract_version: 1,
        request_id: requestId,
        actor_kind: actor.kind,
        principal_record_id: actor.ownerUid,
        context_from: null,
        context_to: null,
        context_etag: null,
        preview_hash: normalized.preview_hash,
        impact_hash: null,
        normalized_operations: normalized.operations,
        preconditions: [
            {
                kind: 'credential_set',
                owner_uid: actor.ownerUid,
                expected_set_etag: operation.expected_set_etag,
            },
        ],
        protected_choices: {},
    });
    return { normalized, receiptSeal };
}

async function issueMcpToken({
    actor,
    name,
    expiresAt,
    expectedSetEtag,
    requestId,
}) {
    assertCredentialMutationInput({ actor, expectedSetEtag, requestId });
    const normalizedName = normalizeCredentialName(name);
    const normalizedExpiry = normalizeCredentialExpiry(expiresAt);
    const prepared = await prepareApiTokenSecret();
    const { normalized, receiptSeal } = buildCredentialReceiptInput({
        actor,
        requestId,
        operation: {
            type: 'credential_issue',
            expected_set_etag: expectedSetEtag,
            credential_name: normalizedName,
            expires_at: normalizedExpiry,
        },
    });
    return withImmediateTransaction(
        sequelize,
        async ({ transaction, transactionNowMs }) => {
            const replay = await findReceipt({
                actorUserId: actor.userId,
                requestId,
                transaction,
            });
            if (replay) {
                const terminal = assertReplayOrConflict({
                    receipt: replay,
                    incomingReceiptSeal: buildIncomingReplaySeal({
                        receipt: replay,
                        normalized,
                        actor,
                    }),
                });
                assertCredentialReceiptTerminal({
                    response: terminal.response,
                    effects: terminal.effects,
                });
                throw new PlannerError(409, 'SECRET_NOT_REPLAYABLE', {
                    credential: terminal.response.credential,
                });
            }
            const tokens = await listPurposeTokens(actor.userId, transaction);
            assertTokenSetEtag(
                expectedSetEtag,
                computeMcpTokenSetEtag({ ownerUid: actor.ownerUid, tokens })
            );
            if (
                normalizedExpiry !== null &&
                Date.parse(normalizedExpiry) <= transactionNowMs
            )
                throw new PlannerError(422, 'TOKEN_EXPIRY_IN_PAST');
            const token = await createApiTokenWithHash({
                userId: actor.userId,
                name: normalizedName,
                tokenHash: prepared.tokenHash,
                tokenPrefix: prepared.tokenPrefix,
                abilities: ['life-planner:mcp'],
                expiresAt: normalizedExpiry,
                transaction,
            });
            const terminal = credentialReceiptTerminal({
                type: 'credential_issued',
                before: null,
                token,
            });
            const response = {
                token: prepared.rawToken,
                credential: terminal.response.credential,
            };
            try {
                await createReceipt({
                    actorUserId: actor.userId,
                    targetUserId: actor.userId,
                    requestId,
                    receiptSeal,
                    terminalResponse: terminal.response,
                    terminalEffects: terminal.effects,
                    transactionNowMs,
                    transaction,
                });
            } catch (error) {
                if (!isReceiptRequestIdUniqueViolation(error)) throw error;
                const winner = await findReceipt({
                    actorUserId: actor.userId,
                    requestId,
                    transaction,
                });
                if (!winner) throw error;
                const terminal = assertReplayOrConflict({
                    receipt: winner,
                    incomingReceiptSeal: buildIncomingReplaySeal({
                        receipt: winner,
                        normalized,
                        actor,
                    }),
                });
                assertCredentialReceiptTerminal({
                    response: terminal.response,
                    effects: terminal.effects,
                });
                throw new PlannerError(409, 'SECRET_NOT_REPLAYABLE', {
                    credential: terminal.response.credential,
                });
            }
            return response;
        }
    );
}

async function revokeMcpToken({ actor, tokenId, expectedSetEtag, requestId }) {
    assertCredentialMutationInput({ actor, expectedSetEtag, requestId });
    if (!Number.isSafeInteger(Number(tokenId)) || Number(tokenId) < 1)
        throw new PlannerError(422, 'INVALID_CREDENTIAL_ID');
    const { normalized, receiptSeal } = buildCredentialReceiptInput({
        actor,
        requestId,
        operation: {
            type: 'credential_revoke',
            credential_id: Number(tokenId),
            expected_set_etag: expectedSetEtag,
        },
    });
    return withImmediateTransaction(
        sequelize,
        async ({ transaction, transactionNowMs }) => {
            const receipt = await findReceipt({
                actorUserId: actor.userId,
                requestId,
                transaction,
            });
            if (receipt) {
                const terminal = assertReplayOrConflict({
                    receipt,
                    incomingReceiptSeal: buildIncomingReplaySeal({
                        receipt,
                        normalized,
                        actor,
                    }),
                });
                assertCredentialReceiptTerminal({
                    response: terminal.response,
                    effects: terminal.effects,
                });
                return terminal.response;
            }
            const tokens = await listPurposeTokens(actor.userId, transaction);
            assertTokenSetEtag(
                expectedSetEtag,
                computeMcpTokenSetEtag({ ownerUid: actor.ownerUid, tokens })
            );
            const token = tokens.find(({ id }) => id === Number(tokenId));
            if (!token) throw new PlannerError(404, 'TOKEN_NOT_FOUND');
            if (token.revoked_at)
                throw new PlannerError(409, 'TOKEN_ALREADY_REVOKED');
            const before = credentialReceiptProjection(token);
            const revokedAt = new Date(transactionNowMs);
            const [changed] = await ApiToken.update(
                { revoked_at: revokedAt },
                {
                    where: {
                        id: token.id,
                        user_id: actor.userId,
                        revoked_at: null,
                        updated_at: token.updated_at,
                    },
                    transaction,
                }
            );
            if (changed !== 1) throw new PlannerError(412, 'STALE_VERSION');
            const changedToken = await ApiToken.findOne({
                where: {
                    id: token.id,
                    user_id: actor.userId,
                },
                transaction,
            });
            const terminal = credentialReceiptTerminal({
                type: 'credential_revoked',
                before,
                token: changedToken,
            });
            const response = terminal.response;
            try {
                await createReceipt({
                    actorUserId: actor.userId,
                    targetUserId: actor.userId,
                    requestId,
                    receiptSeal,
                    terminalResponse: terminal.response,
                    terminalEffects: terminal.effects,
                    transactionNowMs,
                    transaction,
                });
            } catch (error) {
                if (!isReceiptRequestIdUniqueViolation(error)) throw error;
                const winner = await findReceipt({
                    actorUserId: actor.userId,
                    requestId,
                    transaction,
                });
                if (!winner) throw error;
                const replay = assertReplayOrConflict({
                    receipt: winner,
                    incomingReceiptSeal: buildIncomingReplaySeal({
                        receipt: winner,
                        normalized,
                        actor,
                    }),
                });
                assertCredentialReceiptTerminal({
                    response: replay.response,
                    effects: replay.effects,
                });
                return replay.response;
            }
            return response;
        }
    );
}

module.exports = {
    credentialReceiptProjection,
    assertCredentialReceiptTerminal,
    computeMcpTokenSetEtag,
    listMcpTokens,
    issueMcpToken,
    revokeMcpToken,
};

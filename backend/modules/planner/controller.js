'use strict';

const { sequelize } = require('../../models');
const { PlannerError } = require('./domain/errors');
const {
    listMcpTokens,
    issueMcpToken,
    revokeMcpToken,
} = require('./services/mcpTokenService');
const { getPlannerContext } = require('./services/contextService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('./services/plannerService');

// Task 12 verifies the HTTP-only scope pair byte-for-byte.
// prettier-ignore
const CONTEXT_QUERY_KEYS = new Set(['from', 'to', 'query', 'include_archived',
    'scope_type', 'scope_uid']);
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SET_ETAG = /^[0-9a-f]{64}$/;

function actorFromRequest(req) {
    const user = req.currentUser;
    if (
        !user ||
        !Number.isSafeInteger(user.id) ||
        typeof user.uid !== 'string' ||
        typeof user.timezone !== 'string'
    )
        throw new PlannerError(401, 'UNAUTHORIZED');
    return Object.freeze({
        kind: 'ui',
        userId: user.id,
        ownerUid: user.uid,
        ownerTimeZone: user.timezone,
        apiTokenId: null,
    });
}
const actorFromOwnerSession = actorFromRequest;

function sendPlannerError(error, _req, res, next) {
    if (!(error instanceof PlannerError)) {
        if (res.statusCode === 403 && error?.statusCode == null) {
            error.statusCode = 403;
        }
        return next(error);
    }

    const payload = { code: error.code };
    if (error.details !== undefined && error.details !== null) {
        payload.details = error.details;
    }
    return res.status(error.status).json(payload);
}

async function context(req, res, next) {
    try {
        const extra = Object.keys(req.query).find(
            (key) => !CONTEXT_QUERY_KEYS.has(key)
        );
        if (extra) {
            throw new PlannerError(422, 'UNKNOWN_FIELD', { field: extra });
        }

        const rawArchived = req.query.include_archived;
        if (
            rawArchived !== undefined &&
            rawArchived !== 'true' &&
            rawArchived !== 'false'
        ) {
            throw new PlannerError(422, 'INVALID_QUERY', {
                field: 'include_archived',
            });
        }

        const rawScopeType = req.query.scope_type;
        const rawScopeUid = req.query.scope_uid;
        if ((rawScopeType === undefined) !== (rawScopeUid === undefined)) {
            throw new PlannerError(422, 'INVALID_QUERY', {
                field: 'scope_type,scope_uid',
            });
        }

        const result = await getPlannerContext({
            actor: actorFromRequest(req),
            from: req.query.from,
            to: req.query.to,
            query: req.query.query ?? null,
            // Task 12 verifies this adapter seam byte-for-byte.
            // prettier-ignore
            scopeLookup: rawScopeType === undefined ? null : {
                type: rawScopeType, uid: rawScopeUid },
            includeArchived: rawArchived === 'true',
            transaction: null,
        });
        res.set('ETag', `"context:${result.context_etag}"`);
        return res.status(200).json(result);
    } catch (error) {
        return next(error);
    }
}

async function preview(req, res, next) {
    try {
        const result = await previewPlannerChanges({
            actor: actorFromRequest(req),
            envelope: req.body,
        });
        return res.status(200).json(result);
    } catch (error) {
        return next(error);
    }
}

async function apply(req, res, next) {
    try {
        if (Object.hasOwn(req.body ?? {}, 'request_id')) {
            throw new PlannerError(422, 'UNKNOWN_FIELD', {
                field: 'request_id',
            });
        }

        const requestId = req.get('Idempotency-Key');
        if (!requestId) {
            throw new PlannerError(428, 'IDEMPOTENCY_KEY_REQUIRED');
        }

        const result = await applyPlannerChanges({
            actor: actorFromRequest(req),
            envelope: { ...req.body, request_id: requestId },
        });
        return res.status(200).json(result);
    } catch (error) {
        return next(error);
    }
}

function requireMutationHeaders(req) {
    const requestId = req.get('Idempotency-Key');
    const expectedSetEtag = req.get('If-Match');
    if (!requestId) throw new PlannerError(428, 'IDEMPOTENCY_KEY_REQUIRED');
    if (!UUID_V4.test(requestId))
        throw new PlannerError(422, 'INVALID_IDEMPOTENCY_KEY');
    if (!expectedSetEtag) throw new PlannerError(428, 'IF_MATCH_REQUIRED');
    if (!SET_ETAG.test(expectedSetEtag))
        throw new PlannerError(422, 'INVALID_SET_ETAG');
    return { requestId, expectedSetEtag };
}

function assertExactBody(body, allowed) {
    if (!body || Object.getPrototypeOf(body) !== Object.prototype)
        throw new PlannerError(422, 'INVALID_BODY');
    for (const key of Object.keys(body))
        if (!allowed.includes(key))
            throw new PlannerError(422, 'UNKNOWN_FIELD', { field: key });
}

function assertNoRequestBody(req) {
    const contentLength = req.get('Content-Length');
    if (
        req.get('Transfer-Encoding') !== undefined ||
        (contentLength !== undefined && contentLength !== '0')
    ) {
        throw new PlannerError(422, 'INVALID_BODY');
    }
}

async function listMcpToken(req, res, next) {
    try {
        const result = await sequelize.transaction((transaction) =>
            listMcpTokens({ actor: actorFromOwnerSession(req), transaction })
        );
        return res.set('ETag', result.mcp_token_set_etag).json(result);
    } catch (error) {
        return next(error);
    }
}

async function issueMcpTokenHttp(req, res, next) {
    try {
        assertExactBody(req.body, ['name', 'expires_at']);
        const headers = requireMutationHeaders(req);
        const result = await issueMcpToken({
            actor: actorFromOwnerSession(req),
            name: req.body.name,
            expiresAt: req.body.expires_at ?? null,
            expectedSetEtag: headers.expectedSetEtag,
            requestId: headers.requestId,
        });
        return res.status(201).json(result);
    } catch (error) {
        return next(error);
    }
}

async function revokeMcpTokenHttp(req, res, next) {
    try {
        assertNoRequestBody(req);
        const headers = requireMutationHeaders(req);
        if (!/^[1-9]\d*$/.test(req.params.id))
            throw new PlannerError(422, 'INVALID_CREDENTIAL_ID');
        const result = await revokeMcpToken({
            actor: actorFromOwnerSession(req),
            tokenId: Number(req.params.id),
            expectedSetEtag: headers.expectedSetEtag,
            requestId: headers.requestId,
        });
        return res.json(result);
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    CONTEXT_QUERY_KEYS,
    actorFromRequest,
    actorFromOwnerSession,
    sendPlannerError,
    context,
    preview,
    apply,
    listMcpToken,
    issueMcpTokenHttp,
    revokeMcpTokenHttp,
};

'use strict';

const rateLimit = require('express-rate-limit');
const { getConfig } = require('../../config/config');
const { assertServiceActor } = require('../planner/domain/actor');

const EXACT_TOKEN = /^tt_[0-9a-f]{64}$/;
const MEDIA_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function createLifePlannerMcpLimiters(options = {}) {
    const configured = getConfig().rateLimiting;
    const enabled = options.enabled ?? configured.enabled;
    const preAuthWindowMs = options.preAuthWindowMs ?? configured.api.windowMs;
    const preAuthLimit = options.preAuthLimit ?? configured.api.max;
    const authenticatedWindowMs =
        options.authenticatedWindowMs ?? configured.authenticatedApi.windowMs;
    const authenticatedLimit =
        options.authenticatedLimit ?? configured.authenticatedApi.max;
    if (
        typeof enabled !== 'boolean' ||
        ![
            preAuthWindowMs,
            preAuthLimit,
            authenticatedWindowMs,
            authenticatedLimit,
        ].every((value) => Number.isSafeInteger(value) && value > 0)
    ) {
        throw new TypeError('INVALID_LIFE_PLANNER_MCP_RATE_LIMIT');
    }
    const common = {
        standardHeaders: true,
        legacyHeaders: false,
        skip: () => !enabled,
        handler: (_req, res) => res.status(429).json({ code: 'RATE_LIMITED' }),
    };
    const limitUnauthenticated = rateLimit({
        ...common,
        windowMs: preAuthWindowMs,
        max: preAuthLimit,
    });
    const limitAuthenticated = rateLimit({
        ...common,
        windowMs: authenticatedWindowMs,
        max: authenticatedLimit,
        keyGenerator: (req) => {
            const tokenId = req.plannerActor?.apiTokenId;
            if (!Number.isSafeInteger(tokenId) || tokenId <= 0) {
                throw new TypeError('LIFE_PLANNER_MCP_ACTOR_REQUIRED');
            }
            return `life-planner-token:${tokenId}`;
        },
    });
    return Object.freeze({ limitUnauthenticated, limitAuthenticated });
}

function isLifePlannerJsonMediaType(value) {
    if (typeof value !== 'string' || /[\r\n,]/.test(value)) return false;
    const parts = value.split(';');
    if (parts.length < 1 || parts.length > 2) return false;
    const media = parts[0].trim();
    const slash = media.indexOf('/');
    if (slash <= 0 || slash !== media.lastIndexOf('/')) return false;
    const type = media.slice(0, slash);
    const subtype = media.slice(slash + 1);
    if (
        !MEDIA_TOKEN.test(type) ||
        !MEDIA_TOKEN.test(subtype) ||
        type.toLowerCase() !== 'application'
    )
        return false;
    const normalizedSubtype = subtype.toLowerCase();
    if (
        normalizedSubtype !== 'json' &&
        !(normalizedSubtype.endsWith('+json') && normalizedSubtype.length > 5)
    )
        return false;
    if (parts.length === 2 && !/^charset=utf-8$/i.test(parts[1].trim()))
        return false;
    return true;
}

function requireLifePlannerMcpMedia(req, res, next) {
    const queryIndex = req.originalUrl.indexOf('?');
    if (queryIndex !== -1) return res.status(404).json({ code: 'NOT_FOUND' });
    const contentType = req.get('Content-Type');
    if (!isLifePlannerJsonMediaType(contentType)) {
        return res.status(415).json({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    }
    if (!/^application\/json(?:;|$)/i.test(contentType)) {
        req.headers['content-type'] = 'application/json';
        if (Array.isArray(req.rawHeaders)) {
            for (let index = 0; index < req.rawHeaders.length; index += 2) {
                if (
                    String(req.rawHeaders[index]).toLowerCase() ===
                    'content-type'
                ) {
                    req.rawHeaders[index + 1] = 'application/json';
                }
            }
        }
    }
    return next();
}

function readSingleBearer(req) {
    const value = req.get('Authorization');
    if (!value) return null;
    if (value.includes(',')) return false;
    const match = /^Bearer ([^\s]+)$/.exec(value);
    return match ? match[1] : false;
}

function authenticateLifePlannerMcp({ getReadiness, findToken }) {
    return async (req, res, next) => {
        try {
            const readiness = getReadiness();
            if (!readiness)
                return res.status(503).json({ code: 'PLANNER_NOT_READY' });
            const raw = readSingleBearer(req);
            if (raw === null)
                return res
                    .status(401)
                    .json({ code: 'AUTHENTICATION_REQUIRED' });
            if (raw === false || !EXACT_TOKEN.test(raw)) {
                return res.status(403).json({ code: 'ABILITY_DENIED' });
            }
            const token = await findToken(raw, { now: new Date() });
            if (!token) return res.status(401).json({ code: 'INVALID_TOKEN' });
            if (
                !Number.isSafeInteger(token.id) ||
                token.user_id !== readiness.ownerUserId ||
                token.owner_uid !== readiness.ownerUid ||
                typeof token.owner_timezone !== 'string' ||
                token.owner_timezone.length === 0 ||
                !Array.isArray(token.abilities) ||
                token.abilities.length !== 1 ||
                token.abilities[0] !== 'life-planner:mcp'
            ) {
                return res.status(403).json({ code: 'ABILITY_DENIED' });
            }
            req.plannerActor = assertServiceActor({
                kind: 'hermes',
                userId: readiness.ownerUserId,
                ownerUid: readiness.ownerUid,
                ownerTimeZone: token.owner_timezone,
                apiTokenId: token.id,
            });
            return next();
        } catch (error) {
            return next(error);
        }
    };
}

module.exports = {
    createLifePlannerMcpLimiters,
    isLifePlannerJsonMediaType,
    requireLifePlannerMcpMedia,
    authenticateLifePlannerMcp,
};

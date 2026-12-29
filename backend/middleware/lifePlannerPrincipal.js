'use strict';

const PARTITION_MARK = Symbol.for('lifePlanner.principalPartitionInstalled.v1');

function disallowsOrdinaryHttp(value) {
    if (typeof value === 'string') return value.trim() !== '';
    if (Array.isArray(value)) {
        if (value.length === 0) return true;
        return value.some(
            (entry) => typeof entry !== 'string' || entry.trim() !== ''
        );
    }
    return true;
}

function hasDisallowedAuthorization(req) {
    const distinct = req?.headersDistinct;
    if (
        distinct &&
        Object.hasOwn(distinct, 'authorization') &&
        disallowsOrdinaryHttp(distinct.authorization)
    ) {
        return true;
    }

    const rawHeaders = req?.rawHeaders;
    if (Array.isArray(rawHeaders)) {
        for (let index = 0; index < rawHeaders.length; index += 2) {
            const name = rawHeaders[index];
            if (
                typeof name === 'string' &&
                name.toLowerCase() === 'authorization'
            ) {
                if (
                    index + 1 >= rawHeaders.length ||
                    disallowsOrdinaryHttp(rawHeaders[index + 1])
                ) {
                    return true;
                }
            }
        }
    }

    const headers = req?.headers;
    return Boolean(
        headers &&
            Object.hasOwn(headers, 'authorization') &&
            disallowsOrdinaryHttp(headers.authorization)
    );
}

function createRequireLifePlannerOwnerSession({ getReadiness }) {
    if (typeof getReadiness !== 'function') {
        throw new TypeError('READINESS_READER_REQUIRED');
    }
    return (req, res, next) => {
        const readiness = getReadiness();
        if (!readiness) {
            return res.status(503).json({ code: 'NOT_READY' });
        }
        if (hasDisallowedAuthorization(req)) {
            return res.status(403).json({ code: 'ABILITY_DENIED' });
        }
        const sessionUserIdDescriptor =
            req?.session && typeof req.session === 'object'
                ? Object.getOwnPropertyDescriptor(req.session, 'userId')
                : null;
        const sessionUserId =
            sessionUserIdDescriptor &&
            Object.hasOwn(sessionUserIdDescriptor, 'value')
                ? sessionUserIdDescriptor.value
                : undefined;
        if (!Number.isSafeInteger(sessionUserId) || sessionUserId <= 0) {
            return res.status(401).json({ code: 'AUTHENTICATION_REQUIRED' });
        }
        if (sessionUserId !== readiness.ownerUserId) {
            return res.status(403).json({ code: 'ABILITY_DENIED' });
        }
        return next();
    };
}

function createCurrentUserPrincipalGate({ lifePlannerEnabled, getReadiness }) {
    if (!lifePlannerEnabled) return (_req, _res, next) => next();
    return createRequireLifePlannerOwnerSession({ getReadiness });
}

function markLifePlannerPrincipalPartitionInstalled(app) {
    if (!app?.locals) throw new TypeError('EXPRESS_APP_REQUIRED');
    app.locals[PARTITION_MARK] = true;
}

function assertLifePlannerPrincipalPartitionInstalled(app) {
    if (app?.locals?.[PARTITION_MARK] !== true) {
        throw new Error('PRINCIPAL_PARTITION_NOT_INSTALLED');
    }
}

module.exports = {
    createRequireLifePlannerOwnerSession,
    createCurrentUserPrincipalGate,
    markLifePlannerPrincipalPartitionInstalled,
    assertLifePlannerPrincipalPartitionInstalled,
};

const express = require('express');

const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CREATE_LIMIT = 16 * 1024;
const TEST_LIMIT = 4 * 1024;

function installPushBodyParsers(app) {
    const parser = (limit, invalidCode) => {
        const parse = express.json({
            strict: false,
            limit,
            verify: (req, _res, buffer) => {
                req.pushBodyBytes = buffer.length;
            },
        });
        return (req, res, next) =>
            parse(req, res, (error) => {
                if (
                    error?.type === 'entity.too.large' ||
                    error?.code === 'Z_DATA_ERROR'
                )
                    return res.status(413).json({
                        code: 'PAYLOAD_TOO_LARGE',
                        limit_bytes: limit,
                    });
                if (
                    error?.type === 'encoding.unsupported' ||
                    error?.type === 'charset.unsupported'
                )
                    return res
                        .status(415)
                        .json({ code: 'UNSUPPORTED_MEDIA_TYPE' });
                return error
                    ? res.status(422).json({ code: invalidCode })
                    : next();
            });
    };
    app.post(
        '/api/planner/push-subscriptions',
        parser(CREATE_LIMIT, 'INVALID_PUSH_SUBSCRIPTION')
    );
    app.post('/api/planner/push-test', parser(TEST_LIMIT, 'INVALID_PUSH_TEST'));
}

function canonicalBase64Url(value, bytes, { prefix = null } = {}) {
    if (
        typeof value !== 'string' ||
        value.length > 128 ||
        !/^[A-Za-z0-9_-]+$/.test(value)
    )
        return false;
    let decoded;
    try {
        decoded = Buffer.from(value, 'base64url');
    } catch {
        return false;
    }
    return (
        decoded.length === bytes &&
        decoded.toString('base64url') === value &&
        (prefix === null || decoded[0] === prefix)
    );
}

function createPushRoutes({ requireOwner, requireCsrf, controller }) {
    const router = express.Router({ caseSensitive: true, strict: true });
    router.use(requireOwner);
    router.get('/push-key', controller.key);
    router.get('/push-subscriptions', controller.list);
    router.use(requireCsrf);

    const requireRequestId = (req, res, next) =>
        UUID_V4.test(req.get('Idempotency-Key') || '')
            ? next()
            : res.status(422).json({ code: 'INVALID_IDEMPOTENCY_KEY' });

    router.post('/push-subscriptions', requireRequestId, (req, res, next) => {
        const body =
            req.body && typeof req.body === 'object' && !Array.isArray(req.body)
                ? req.body
                : null;
        const keys =
            body?.keys &&
            typeof body.keys === 'object' &&
            !Array.isArray(body.keys)
                ? body.keys
                : null;
        const bodyKeys = body ? Object.keys(body).sort() : [];
        const keyKeys = keys ? Object.keys(keys).sort() : [];
        if (
            !Number.isSafeInteger(req.pushBodyBytes) ||
            req.pushBodyBytes > CREATE_LIMIT ||
            JSON.stringify(bodyKeys) !==
                JSON.stringify(['endpoint', 'expirationTime', 'keys', 'uid']) ||
            JSON.stringify(keyKeys) !== JSON.stringify(['auth', 'p256dh']) ||
            !UUID_V4.test(body?.uid || '') ||
            typeof body?.endpoint !== 'string' ||
            body.endpoint.length > 2048 ||
            !canonicalBase64Url(keys?.auth, 16) ||
            !canonicalBase64Url(keys?.p256dh, 65, { prefix: 4 }) ||
            (body.expirationTime !== null &&
                (!Number.isSafeInteger(body.expirationTime) ||
                    body.expirationTime < 0))
        ) {
            return res.status(422).json({ code: 'INVALID_PUSH_SUBSCRIPTION' });
        }
        if (req.get('If-None-Match') !== '*')
            return res.status(428).json({ code: 'PRECONDITION_REQUIRED' });
        return controller.create(req, res, next);
    });

    router.delete(
        '/push-subscriptions/:uid',
        requireRequestId,
        (req, res, next) => {
            const match = /^"push:([0-9a-f-]{36}):(\d+)"$/i.exec(
                req.get('If-Match') || ''
            );
            const version =
                match && match[2].length <= 15 ? Number(match[2]) : NaN;
            if (
                !UUID_V4.test(req.params.uid) ||
                !match ||
                match[1].toLowerCase() !== req.params.uid.toLowerCase() ||
                !req.get('If-Subscription-Set-Match') ||
                !Number.isSafeInteger(version) ||
                version < 1
            )
                return res.status(428).json({ code: 'PRECONDITION_REQUIRED' });
            req.pushExpectedVersion = version;
            return controller.revoke(req, res, next);
        }
    );

    router.post('/push-test', requireRequestId, (req, res, next) => {
        if (!req.get('If-Match'))
            return res.status(428).json({ code: 'PRECONDITION_REQUIRED' });
        const body =
            req.body && typeof req.body === 'object' && !Array.isArray(req.body)
                ? req.body
                : null;
        if (
            !Number.isSafeInteger(req.pushBodyBytes) ||
            req.pushBodyBytes > TEST_LIMIT ||
            !body ||
            JSON.stringify(Object.keys(body).sort()) !==
                JSON.stringify(['title']) ||
            typeof body.title !== 'string' ||
            body.title.trim().length === 0 ||
            body.title.length > 80
        ) {
            return res.status(422).json({ code: 'INVALID_PUSH_TEST' });
        }
        return controller.test(req, res, next);
    });
    return router;
}

module.exports = {
    createPushRoutes,
    installPushBodyParsers,
    canonicalBase64Url,
};

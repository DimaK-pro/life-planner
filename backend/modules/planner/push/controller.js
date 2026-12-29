function createPushController({ publicKey, subscriptions, sendPushTest }) {
    const ownerId = (req) => {
        if (!Number.isInteger(req.currentUser?.id))
            throw Object.assign(new Error('AUTHENTICATION_REQUIRED'), {
                status: 401,
            });
        return req.currentUser.id;
    };

    return {
        key: (req, res, next) => {
            try {
                ownerId(req);
                if (!publicKey)
                    throw Object.assign(new Error('WEB_PUSH_DISABLED'), {
                        status: 503,
                        code: 'WEB_PUSH_DISABLED',
                    });
                return res.json({ public_key: publicKey });
            } catch (error) {
                return next(error);
            }
        },
        list: async (req, res, next) => {
            try {
                const result = await subscriptions.readActiveStatus(
                    ownerId(req)
                );
                return res
                    .set('ETag', result.subscription_set_etag)
                    .json({ subscriptions: result.subscriptions });
            } catch (error) {
                return next(error);
            }
        },
        create: async (req, res, next) => {
            try {
                const result = await subscriptions.create({
                    ownerId: ownerId(req),
                    uid: req.body.uid,
                    subscription: req.body,
                    requestId: req.get('Idempotency-Key'),
                    expectedAbsent: req.get('If-None-Match'),
                });
                return res
                    .set('ETag', result.subscription_set_etag)
                    .status(201)
                    .json(result);
            } catch (error) {
                return next(error);
            }
        },
        revoke: async (req, res, next) => {
            try {
                if (
                    !Number.isSafeInteger(req.pushExpectedVersion) ||
                    req.pushExpectedVersion < 1
                )
                    throw Object.assign(new Error('PRECONDITION_REQUIRED'), {
                        code: 'PRECONDITION_REQUIRED',
                        status: 428,
                    });
                const result = await subscriptions.revoke({
                    ownerId: ownerId(req),
                    uid: req.params.uid,
                    expectedVersion: req.pushExpectedVersion,
                    expectedSetEtag: req.get('If-Subscription-Set-Match'),
                    requestId: req.get('Idempotency-Key'),
                });
                return res
                    .set('ETag', result.subscription_set_etag)
                    .json(result);
            } catch (error) {
                return next(error);
            }
        },
        test: async (req, res, next) => {
            try {
                return res.json(
                    await sendPushTest({
                        ownerId: ownerId(req),
                        requestId: req.get('Idempotency-Key'),
                        expectedSetEtag: req.get('If-Match'),
                        title: req.body.title,
                    })
                );
            } catch (error) {
                return next(error);
            }
        },
    };
}

module.exports = { createPushController };

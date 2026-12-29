const crypto = require('node:crypto');
const { encryptSubscription, decryptSubscription } = require('./crypto');
const { sha256Jcs } = require('../domain/canonical-json');

function createSubscriptionService({
    sequelize,
    WebPushSubscription,
    key,
    validateEndpoint,
    receipts,
    now,
}) {
    const endpointHash = (endpoint) =>
        crypto.createHash('sha256').update(endpoint).digest('hex');
    const canonicalEndpointSpelling = (endpoint) => {
        try {
            return new URL(endpoint).toString();
        } catch {
            return endpoint;
        }
    };
    const setEtag = async (ownerId, transaction) => {
        const rows = await WebPushSubscription.findAll({
            where: { user_id: ownerId },
            attributes: ['uid', 'version', 'revoked_at'],
            order: [['uid', 'ASC']],
            transaction,
        });
        const projected = Array.from(rows, (row) => {
            const value = row.get ? row.get({ plain: true }) : row;
            const revokedAt = value.revoked_at;
            let revokedAtIso = null;
            if (revokedAt !== null && revokedAt !== undefined) {
                const parsed = new Date(revokedAt);
                if (!Number.isFinite(parsed.getTime()))
                    throw new Error('CORRUPT_PUSH_SUBSCRIPTION_TIMESTAMP');
                revokedAtIso = parsed.toISOString();
            }
            return {
                uid: value.uid,
                version: value.version,
                revoked_at: revokedAtIso,
            };
        });
        return sha256Jcs(projected);
    };

    return {
        async create({
            ownerId,
            uid,
            subscription,
            requestId,
            expectedAbsent,
        }) {
            if (expectedAbsent !== '*')
                throw Object.assign(new Error('PRECONDITION_REQUIRED'), {
                    status: 428,
                });
            const normalizedInput = {
                ...subscription,
                endpoint: canonicalEndpointSpelling(subscription.endpoint),
            };
            const requestHash = sha256Jcs({
                contract_version: 1,
                owner_id: ownerId,
                request_id: requestId,
                uid,
                subscription_fingerprint: sha256Jcs(normalizedInput),
                expected_absent: '*',
            });
            const reserved = await sequelize.transaction(
                { type: 'IMMEDIATE' },
                async (transaction) => {
                    const replay = await receipts.findExternalReceipt({
                        actorUserId: ownerId,
                        requestId,
                        transaction,
                    });
                    if (replay)
                        return {
                            created: false,
                            response: receipts.assertExternalReplayOrConflict({
                                receipt: replay,
                                requestHash,
                            }),
                        };
                    return receipts.reserveExternalAttempt({
                        actorUserId: ownerId,
                        requestId,
                        requestHash,
                        transactionNowMs: now(),
                        transaction,
                    });
                }
            );
            if (!reserved.created) return reserved.response;

            try {
                const approved = await validateEndpoint(
                    normalizedInput.endpoint
                );
                const canonicalSubscription = {
                    ...normalizedInput,
                    endpoint: approved.endpoint,
                    approved_addresses: approved.addresses,
                };
                const encrypted = encryptSubscription(
                    canonicalSubscription,
                    key
                );
                const canonicalHash = endpointHash(approved.endpoint);
                return await sequelize.transaction(
                    { type: 'IMMEDIATE' },
                    async (transaction) => {
                        const collision = await WebPushSubscription.findOne({
                            where: {
                                user_id: ownerId,
                                endpoint_hash: canonicalHash,
                                revoked_at: null,
                            },
                            transaction,
                        });
                        let row;
                        if (collision)
                            throw Object.assign(
                                new Error('SUBSCRIPTION_KEY_COLLISION'),
                                {
                                    code: 'SUBSCRIPTION_KEY_COLLISION',
                                    status: 409,
                                }
                            );
                        else
                            row = await WebPushSubscription.create(
                                {
                                    uid,
                                    user_id: ownerId,
                                    endpoint_hash: canonicalHash,
                                    ...encrypted,
                                    version: 1,
                                    revoked_at: null,
                                    created_at: now(),
                                    updated_at: now(),
                                },
                                { transaction }
                            );
                        const response = {
                            uid: row.uid,
                            version: row.version,
                            subscription_set_etag: await setEtag(
                                ownerId,
                                transaction
                            ),
                        };
                        await receipts.finishExternalAttempt({
                            actorUserId: ownerId,
                            requestId,
                            response,
                            transaction,
                        });
                        return response;
                    }
                );
            } catch (error) {
                const collision =
                    error.code === 'SUBSCRIPTION_KEY_COLLISION' ||
                    error.name === 'SequelizeUniqueConstraintError';
                const code = collision
                    ? 'SUBSCRIPTION_KEY_COLLISION'
                    : error.code ||
                      (/^INVALID_PUSH_ENDPOINT$/.test(error.message)
                          ? error.message
                          : 'PUSH_SUBSCRIPTION_CREATE_FAILED');
                const terminal = {
                    error: true,
                    code,
                    http_status:
                        Number(error.status) ||
                        (collision
                            ? 409
                            : code === 'INVALID_PUSH_ENDPOINT'
                              ? 422
                              : 500),
                };
                await sequelize.transaction(
                    { type: 'IMMEDIATE' },
                    (transaction) =>
                        receipts.finishExternalAttempt({
                            actorUserId: ownerId,
                            requestId,
                            response: terminal,
                            transaction,
                        })
                );
                if (
                    error.code === code &&
                    Number(error.status) === terminal.http_status
                )
                    throw error;
                throw Object.assign(new Error(code), {
                    code,
                    status: terminal.http_status,
                });
            }
        },

        async revoke({
            ownerId,
            uid,
            expectedVersion,
            expectedSetEtag,
            requestId,
        }) {
            const requestHash = sha256Jcs({
                contract_version: 1,
                owner_id: ownerId,
                request_id: requestId,
                uid,
                expected_version: expectedVersion,
                expected_set_etag: expectedSetEtag,
            });
            const reserved = await sequelize.transaction(
                { type: 'IMMEDIATE' },
                async (transaction) => {
                    const replay = await receipts.findExternalReceipt({
                        actorUserId: ownerId,
                        requestId,
                        transaction,
                    });
                    if (replay)
                        return {
                            created: false,
                            response: receipts.assertExternalReplayOrConflict({
                                receipt: replay,
                                requestHash,
                            }),
                        };
                    return receipts.reserveExternalAttempt({
                        actorUserId: ownerId,
                        requestId,
                        requestHash,
                        transactionNowMs: now(),
                        transaction,
                    });
                }
            );
            if (!reserved.created) return reserved.response;

            try {
                return await sequelize.transaction(
                    { type: 'IMMEDIATE' },
                    async (transaction) => {
                        if (
                            (await setEtag(ownerId, transaction)) !==
                            expectedSetEtag
                        )
                            throw Object.assign(
                                new Error('STALE_SUBSCRIPTION_SET'),
                                {
                                    code: 'STALE_SUBSCRIPTION_SET',
                                    status: 412,
                                }
                            );
                        const [count] = await WebPushSubscription.update(
                            {
                                revoked_at: now(),
                                version: expectedVersion + 1,
                                updated_at: now(),
                            },
                            {
                                where: {
                                    user_id: ownerId,
                                    uid,
                                    version: expectedVersion,
                                    revoked_at: null,
                                },
                                transaction,
                            }
                        );
                        if (count !== 1)
                            throw Object.assign(new Error('STALE_VERSION'), {
                                code: 'STALE_VERSION',
                                status: 412,
                            });
                        const response = {
                            uid,
                            version: expectedVersion + 1,
                            revoked: true,
                            subscription_set_etag: await setEtag(
                                ownerId,
                                transaction
                            ),
                        };
                        await receipts.finishExternalAttempt({
                            actorUserId: ownerId,
                            requestId,
                            response,
                            transaction,
                        });
                        return response;
                    }
                );
            } catch (error) {
                const code = error.code || 'PUSH_SUBSCRIPTION_REVOKE_FAILED';
                const terminal = {
                    error: true,
                    code,
                    http_status: Number(error.status) || 500,
                };
                await sequelize.transaction(
                    { type: 'IMMEDIATE' },
                    (transaction) =>
                        receipts.finishExternalAttempt({
                            actorUserId: ownerId,
                            requestId,
                            response: terminal,
                            transaction,
                        })
                );
                if (error.code) throw error;
                throw Object.assign(new Error(code), {
                    code,
                    status: terminal.http_status,
                });
            }
        },

        async readActiveStatus(ownerId) {
            return sequelize.transaction(
                { type: 'IMMEDIATE' },
                async (transaction) => {
                    const rows = await WebPushSubscription.findAll({
                        where: { user_id: ownerId, revoked_at: null },
                        attributes: ['uid', 'version', 'endpoint_hash'],
                        order: [['uid', 'ASC']],
                        transaction,
                    });
                    return {
                        subscriptions: rows.map((row) => ({
                            uid: row.uid,
                            version: row.version,
                            endpoint_hash: row.endpoint_hash,
                        })),
                        subscription_set_etag: await setEtag(
                            ownerId,
                            transaction
                        ),
                    };
                }
            );
        },

        async sealedActiveSnapshot(ownerId, expectedSetEtag, transaction) {
            const actual = await setEtag(ownerId, transaction);
            if (actual !== expectedSetEtag) {
                const error = new Error('STALE_SUBSCRIPTION_SET');
                error.status = 412;
                throw error;
            }
            const rows = await WebPushSubscription.findAll({
                where: { user_id: ownerId, revoked_at: null },
                order: [['uid', 'ASC']],
                transaction,
            });
            return rows.map((row) => ({
                uid: row.uid,
                version: row.version,
                subscription: decryptSubscription(row, key),
            }));
        },

        async sealedCurrentActiveSnapshot(ownerId, transaction) {
            const rows = await WebPushSubscription.findAll({
                where: { user_id: ownerId, revoked_at: null },
                order: [['uid', 'ASC']],
                transaction,
            });
            return rows.map((row) => ({
                uid: row.uid,
                version: row.version,
                subscription: decryptSubscription(row, key),
            }));
        },

        async revokeIfVersion(ownerId, uid, version, transaction) {
            if (!transaction) throw new Error('TRANSACTION_REQUIRED');
            const [count] = await WebPushSubscription.update(
                {
                    revoked_at: now(),
                    version: version + 1,
                    updated_at: now(),
                },
                {
                    where: {
                        user_id: ownerId,
                        uid,
                        version,
                        revoked_at: null,
                    },
                    transaction,
                }
            );
            return count === 1;
        },
    };
}

module.exports = { createSubscriptionService };

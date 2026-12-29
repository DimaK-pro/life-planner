const { sha256Jcs } = require('../domain/canonical-json');

function createPushTestService({
    sequelize,
    receipts,
    subscriptions,
    provider,
    transactionNow,
}) {
    const replayError = (response) =>
        Object.assign(new Error(response.code), {
            code: response.code,
            status: response.http_status,
        });
    const ambiguousResponse = () => ({
        status: 'ambiguous',
        attempted: 0,
        accepted: 0,
        failed: 0,
        status_codes: [],
    });
    const inFlight = new Map();
    return async function sendPushTest({
        ownerId,
        requestId,
        expectedSetEtag,
        title,
    }) {
        const requestHash = sha256Jcs({
            contract_version: 1,
            owner_id: ownerId,
            request_id: requestId,
            expected_set_etag: expectedSetEtag,
            title,
        });
        const inFlightKey = `${ownerId}:${requestId}`;
        const active = inFlight.get(inFlightKey);
        if (active) {
            if (active.requestHash !== requestHash)
                throw Object.assign(new Error('IDEMPOTENCY_KEY_REUSED'), {
                    status: 409,
                });
            const outcome = await active.outcome;
            if (outcome.kind === 'error') throw outcome.error;
            if (outcome.kind === 'replay') return outcome.response;
            return ambiguousResponse();
        }
        let settleOutcome;
        let outcomeSettled = false;
        const flight = {
            requestHash,
            outcome: new Promise((resolve) => {
                settleOutcome = resolve;
            }),
        };
        const settleOnce = (outcome) => {
            if (outcomeSettled) return;
            outcomeSettled = true;
            settleOutcome(outcome);
        };
        inFlight.set(inFlightKey, flight);
        try {
            const transactionNowMs = transactionNow();
            const reminderForStartAt = new Date(
                Number(transactionNowMs) + 600000
            ).toISOString();
            const payload = {
                block_uid: requestId,
                title,
                local_start: reminderForStartAt,
                deep_link: `/calendar?block=${requestId}`,
                reminder_for_start_at: reminderForStartAt,
            };
            let reservation;
            try {
                reservation = await sequelize.transaction(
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
                                response:
                                    receipts.assertExternalReplayOrConflict({
                                        receipt: replay,
                                        requestHash,
                                    }),
                            };
                        return receipts.reserveExternalAttempt({
                            actorUserId: ownerId,
                            requestId,
                            requestHash,
                            transactionNowMs,
                            transaction,
                        });
                    }
                );
            } catch (error) {
                const code = error?.code || error?.message;
                if (Number.isInteger(error?.status) && typeof code === 'string')
                    throw replayError({
                        code,
                        http_status: error.status,
                    });
                throw error;
            }
            if (!reservation.created) {
                if (reservation.response?.error) {
                    const error = replayError(reservation.response);
                    settleOnce({ kind: 'error', error });
                    throw error;
                }
                settleOnce({
                    kind: 'replay',
                    response: reservation.response,
                });
                return reservation.response;
            }
            settleOnce({ kind: 'reserved' });

            let snapshot;
            try {
                snapshot = await sequelize.transaction(
                    { type: 'IMMEDIATE' },
                    (transaction) =>
                        subscriptions.sealedActiveSnapshot(
                            ownerId,
                            expectedSetEtag,
                            transaction
                        )
                );
            } catch (error) {
                const known = new Set([
                    'STALE_SUBSCRIPTION_SET',
                    'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
                    'SUBSCRIPTION_KEY_COLLISION',
                ]);
                const originalCode = error.code || error.message;
                const code = known.has(originalCode)
                    ? originalCode
                    : 'PUSH_SUBSCRIPTION_SNAPSHOT_FAILED';
                const knownStatus = {
                    STALE_SUBSCRIPTION_SET: 412,
                    PUSH_SUBSCRIPTION_DECRYPT_FAILED: 422,
                    SUBSCRIPTION_KEY_COLLISION: 409,
                };
                const response = {
                    error: true,
                    code,
                    http_status:
                        Number(error.status) ||
                        knownStatus[originalCode] ||
                        500,
                };
                await sequelize.transaction(
                    { type: 'IMMEDIATE' },
                    (transaction) =>
                        receipts.finishExternalAttempt({
                            actorUserId: ownerId,
                            requestId,
                            response,
                            transaction,
                        })
                );
                throw replayError(response);
            }

            const settled = await Promise.allSettled(
                snapshot.map(({ subscription }) =>
                    provider.send(subscription, payload)
                )
            );
            const ambiguous = settled.find(
                (item) =>
                    item.status === 'rejected' &&
                    item.reason?.ambiguous === true
            );
            if (ambiguous) throw ambiguous.reason;

            const revocations = [];
            for (let index = 0; index < settled.length; index += 1) {
                const result = settled[index];
                const code =
                    result.status === 'fulfilled'
                        ? result.value.statusCode
                        : result.reason?.statusCode;
                if (
                    code === 404 ||
                    code === 410 ||
                    ['INVALID_PUSH_ENDPOINT', 'PUSH_DNS_REBIND'].includes(
                        result.reason?.code
                    )
                )
                    revocations.push(snapshot[index]);
            }
            const statusCodes = settled.map((item) =>
                item.status === 'fulfilled'
                    ? item.value.statusCode
                    : item.reason?.statusCode || 0
            );
            const response = {
                status: 'terminal',
                attempted: settled.length,
                accepted: settled.filter(
                    (item) =>
                        item.status === 'fulfilled' &&
                        item.value.statusCode >= 200 &&
                        item.value.statusCode < 300
                ).length,
                failed: settled.filter(
                    (item) =>
                        item.status === 'rejected' ||
                        item.value.statusCode < 200 ||
                        item.value.statusCode >= 300
                ).length,
                status_codes: statusCodes,
                visible: {
                    title: payload.title,
                    deep_link: payload.deep_link,
                    local_start: payload.local_start,
                },
            };
            await sequelize.transaction(
                { type: 'IMMEDIATE' },
                async (transaction) => {
                    for (const item of revocations)
                        await subscriptions.revokeIfVersion(
                            ownerId,
                            item.uid,
                            item.version,
                            transaction
                        );
                    await receipts.finishExternalAttempt({
                        actorUserId: ownerId,
                        requestId,
                        response,
                        transaction,
                    });
                }
            );
            return response;
        } catch (error) {
            settleOnce({ kind: 'error', error });
            throw error;
        } finally {
            if (inFlight.get(inFlightKey) === flight)
                inFlight.delete(inFlightKey);
        }
    };
}

module.exports = { createPushTestService };

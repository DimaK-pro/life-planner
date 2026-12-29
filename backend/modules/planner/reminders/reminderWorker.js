const { withImmediateTransaction } = require('../domain/clock');

const KNOWN_PRE_DELIVERY = new Set([
    'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
    'SUBSCRIPTION_KEY_COLLISION',
    'INVALID_PUSH_ENDPOINT',
    'PUSH_DNS_REBIND',
]);

async function runReminderTick({
    sequelize,
    reminders,
    provider,
    webPushEnabled,
    createAttemptId,
    withImmediate = withImmediateTransaction,
}) {
    const snapshots = await withImmediate(
        sequelize,
        ({ transaction, transactionNowMs }) =>
            reminders.reconcileAndClaimDue({
                transaction,
                transactionNowMs,
                createAttemptId,
            })
    );
    for (const snapshot of snapshots) {
        let subscriptions = [];
        let externalPreDeliveryError = null;
        if (webPushEnabled) {
            try {
                subscriptions = await sequelize.transaction(
                    { type: 'DEFERRED', readOnly: true },
                    (transaction) =>
                        reminders.readSubscriptionSnapshot({
                            ownerId: snapshot.ownerId,
                            transaction,
                        })
                );
            } catch (error) {
                const raw = error?.code || error?.message;
                externalPreDeliveryError = KNOWN_PRE_DELIVERY.has(raw)
                    ? raw
                    : 'PUSH_SUBSCRIPTION_SNAPSHOT_FAILED';
            }
        }
        const results =
            webPushEnabled && externalPreDeliveryError === null
                ? await Promise.allSettled(
                      subscriptions.map((item) =>
                          provider.send(item.subscription, snapshot.payload)
                      )
                  )
                : [];
        await withImmediate(sequelize, ({ transaction, transactionNowMs }) =>
            reminders.finishIfAttemptMatches({
                ...snapshot,
                subscriptions,
                results,
                externalPreDeliveryError,
                transactionNowMs,
                transaction,
            })
        );
    }
    return { attempted: snapshots.length };
}

module.exports = { runReminderTick };

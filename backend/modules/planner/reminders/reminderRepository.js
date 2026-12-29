const { Op } = require('sequelize');
const { taskNamesByBlock } = require('./reminderText');

function createReminderRepository({
    ScheduleBlock,
    Notification,
    Action,
    subscriptions,
    ownerLocalStart,
}) {
    async function terminalize(row, reason, transactionNowMs, transaction) {
        const attemptId = row.reminder_attempt_id || row.uid;
        const [count] = await ScheduleBlock.update(
            {
                reminder_status: 'failed',
                reminder_attempt_id: attemptId,
                reminder_attempted_at: new Date(transactionNowMs),
                reminder_failure_reason: reason,
            },
            {
                where: {
                    uid: row.uid,
                    reminder_status: row.reminder_status,
                    reminder_attempt_id: row.reminder_attempt_id || null,
                },
                transaction,
            }
        );
        if (count !== 1) return false;
        const existing = await Action.findOne({
            where: {
                resource_type: 'schedule_block_reminder',
                resource_uid: attemptId,
            },
            transaction,
        });
        const metadata = {
            ...(existing?.metadata || {}),
            block_uid: row.uid,
            state: 'terminal',
            reason,
        };
        if (existing) await existing.update({ metadata }, { transaction });
        else
            await Action.create(
                {
                    actor_user_id: row.user_id,
                    verb: 'life_planner_reminder_terminal',
                    resource_type: 'schedule_block_reminder',
                    resource_uid: attemptId,
                    target_user_id: row.user_id,
                    access_level: 'private',
                    metadata,
                },
                { transaction }
            );
        return true;
    }

    return {
        async reconcileAndClaimDue({
            transactionNowMs,
            createAttemptId,
            transaction,
        }) {
            const now = new Date(transactionNowMs);
            const staleBefore = new Date(transactionNowMs - 120000);
            const stale = await ScheduleBlock.findAll({
                where: {
                    reminder_status: 'attempting',
                    reminder_attempting_at: { [Op.lt]: staleBefore },
                },
                order: [['uid', 'ASC']],
                transaction,
            });
            for (const row of stale)
                await terminalize(
                    row,
                    'ambiguous_timeout',
                    transactionNowMs,
                    transaction
                );
            const missed = await ScheduleBlock.findAll({
                where: {
                    reminder_status: 'pending',
                    start_at: { [Op.lte]: now },
                },
                order: [['uid', 'ASC']],
                transaction,
            });
            for (const row of missed)
                await terminalize(
                    row,
                    'missed_start',
                    transactionNowMs,
                    transaction
                );
            const rows = await ScheduleBlock.findAll({
                where: {
                    reminder_status: 'pending',
                    state: 'scheduled',
                    notification_mode: 'default',
                    reminder_due_at: { [Op.lte]: now },
                    start_at: { [Op.gt]: now },
                },
                order: [
                    ['reminder_due_at', 'ASC'],
                    ['uid', 'ASC'],
                ],
                transaction,
            });
            const titles = await taskNamesByBlock(
                rows,
                ScheduleBlock.sequelize.models.Task,
                transaction
            );
            const out = [];
            for (const row of rows) {
                const attemptId = createAttemptId();
                const [count] = await ScheduleBlock.update(
                    {
                        reminder_status: 'attempting',
                        reminder_attempt_id: attemptId,
                        reminder_attempting_at: now,
                        reminder_failure_reason: null,
                    },
                    {
                        where: {
                            uid: row.uid,
                            version: row.version,
                            reminder_status: 'pending',
                        },
                        transaction,
                    }
                );
                if (count !== 1) continue;
                const localStart = await ownerLocalStart(
                    row.user_id,
                    row.start_at,
                    transaction
                );
                const payload = {
                    block_uid: row.uid,
                    title: titles.get(row.uid) || 'Life Planner',
                    local_start: localStart,
                    deep_link: `/calendar?block=${row.uid}`,
                    reminder_for_start_at:
                        row.reminder_for_start_at.toISOString(),
                };
                const notification = await Notification.createNotification({
                    userId: row.user_id,
                    type: 'reminder',
                    title: payload.title,
                    message: localStart,
                    data: {
                        ...payload,
                        attempt_id: attemptId,
                        state: 'attempting',
                    },
                    sources: [],
                    sentAt: now,
                    transaction,
                });
                await Action.create(
                    {
                        actor_user_id: row.user_id,
                        verb: 'life_planner_reminder_attempt',
                        resource_type: 'schedule_block_reminder',
                        resource_uid: attemptId,
                        target_user_id: row.user_id,
                        access_level: 'private',
                        metadata: {
                            block_uid: row.uid,
                            state: 'attempting',
                            attempt_id: attemptId,
                            local_start: localStart,
                            in_app_accepted: 1,
                        },
                    },
                    { transaction }
                );
                out.push({
                    blockUid: row.uid,
                    ownerId: row.user_id,
                    attemptId,
                    notificationId: notification.id,
                    payload,
                });
            }
            return out;
        },

        async readSubscriptionSnapshot({ ownerId, transaction }) {
            return subscriptions.sealedCurrentActiveSnapshot(
                ownerId,
                transaction
            );
        },

        async finishIfAttemptMatches({
            blockUid,
            ownerId,
            attemptId,
            notificationId,
            subscriptions: snapshot,
            results,
            externalPreDeliveryError = null,
            transactionNowMs,
            transaction,
        }) {
            const codes = results.map((result) =>
                result.status === 'fulfilled'
                    ? result.value.statusCode
                    : result.reason?.statusCode || 0
            );
            for (let index = 0; index < codes.length; index += 1)
                if (
                    codes[index] === 404 ||
                    codes[index] === 410 ||
                    ['INVALID_PUSH_ENDPOINT', 'PUSH_DNS_REBIND'].includes(
                        results[index].reason?.code
                    )
                )
                    await subscriptions.revokeIfVersion(
                        ownerId,
                        snapshot[index].uid,
                        snapshot[index].version,
                        transaction
                    );
            const accepted = codes.filter(
                (code) => code >= 200 && code < 300
            ).length;
            const terminal = {
                state: 'terminal',
                status: 'sent',
                in_app_accepted: 1,
                attempted: codes.length,
                accepted,
                failed: codes.length - accepted,
                status_codes: codes,
                external_ambiguous: results.some(
                    (result) =>
                        result.status === 'rejected' &&
                        result.reason?.ambiguous === true
                ),
                external_pre_delivery_error: externalPreDeliveryError,
            };
            const [count] = await ScheduleBlock.update(
                {
                    reminder_status: 'sent',
                    reminder_attempt_id: attemptId,
                    reminder_attempted_at: new Date(transactionNowMs),
                    reminder_failure_reason: null,
                },
                {
                    where: {
                        uid: blockUid,
                        reminder_status: 'attempting',
                        reminder_attempt_id: attemptId,
                    },
                    transaction,
                }
            );
            if (count !== 1) return false;
            const action = await Action.findOne({
                where: {
                    resource_type: 'schedule_block_reminder',
                    resource_uid: attemptId,
                },
                transaction,
            });
            if (!action || action.metadata?.state !== 'attempting')
                throw new Error('REMINDER_ACTION_CAS_FAILED');
            await action.update(
                { metadata: { ...action.metadata, ...terminal } },
                { transaction }
            );
            const notification = await Notification.findByPk(notificationId, {
                transaction,
            });
            if (
                !notification ||
                notification.data?.attempt_id !== attemptId ||
                notification.data?.state !== 'attempting'
            )
                throw new Error('REMINDER_NOTIFICATION_CAS_FAILED');
            await notification.update(
                { data: { ...notification.data, ...terminal } },
                { transaction }
            );
            return true;
        },
    };
}

module.exports = { createReminderRepository };

const { formatInTimeZone, fromZonedTime } = require('date-fns-tz');
const { Task, ScheduleBlock } = require('../../../models');
const { PlannerError } = require('../domain/errors');
const { validateMergedRecurrenceRule } = require('../contracts/operations');
const { logEvent } = require('../../tasks/taskEventService');
const {
    deriveOccurrenceKey,
    enumerateOccurrenceLocalDates,
} = require('../domain/recurrence');

const RECURRENCE_FIELDS = Object.freeze([
    'recurrence_type',
    'recurrence_interval',
    'recurrence_end_date',
    'recurrence_weekday',
    'recurrence_weekdays',
    'recurrence_month_day',
    'recurrence_week_of_month',
]);
const BLOCK_CREATE_FIELDS = Object.freeze([
    'uid',
    'kind',
    'start_at',
    'end_at',
    'state',
    'outcome',
    'lock_policy',
    'notification_mode',
    'reminder_for_start_at',
    'reminder_due_at',
    'reminder_status',
    'reminder_attempt_id',
    'reminder_attempting_at',
    'reminder_attempted_at',
    'reminder_failure_reason',
    'version',
    'cancelled_at',
]);

function plannerError(status, code, details = {}) {
    return new PlannerError(status, code, details);
}

function requireTransactionNowMs(transactionNowMs) {
    if (!Number.isSafeInteger(transactionNowMs) || transactionNowMs < 0) {
        throw plannerError(500, 'INVALID_TRANSACTION_CLOCK');
    }
}

function createRecurrenceSnapshotContext({ actor, transactionNowMs }) {
    requireTransactionNowMs(transactionNowMs);
    if (!actor || typeof actor.ownerTimeZone !== 'string')
        throw plannerError(500, 'OWNER_TIMEZONE_REQUIRED');
    return Object.freeze({
        ownerTimeZone: actor.ownerTimeZone,
        todayLocalDate: formatInTimeZone(
            new Date(transactionNowMs),
            actor.ownerTimeZone,
            'yyyy-MM-dd'
        ),
    });
}

const RECURRENCE_AUDIT_FIELDS = Object.freeze([
    ...RECURRENCE_FIELDS,
    'completion_based',
]);

function recurrenceAuditProjection(task, recurrenceContext) {
    const snapshot = Object.fromEntries(
        RECURRENCE_AUDIT_FIELDS.map((field) => [field, task[field] ?? null])
    );
    snapshot.recurrence_end_date =
        snapshot.recurrence_end_date == null
            ? null
            : formatInTimeZone(
                  new Date(snapshot.recurrence_end_date),
                  recurrenceContext.ownerTimeZone,
                  'yyyy-MM-dd'
              );
    snapshot.recurrence_weekdays = Array.isArray(snapshot.recurrence_weekdays)
        ? Object.freeze([...snapshot.recurrence_weekdays])
        : snapshot.recurrence_weekdays;
    snapshot.completion_based = Boolean(task.completion_based);
    return Object.freeze(snapshot);
}

function recurrenceSnapshot(task, recurrenceContext) {
    return Object.freeze({
        ...recurrenceAuditProjection(task, recurrenceContext),
        planner_revision: task.planner_revision,
    });
}

async function writeRecurrenceAudit({
    actor,
    beforeTask,
    afterTask,
    recurrenceContext,
    transaction,
}) {
    await logEvent({
        taskId: afterTask.id,
        userId: actor.userId,
        eventType: 'recurrence_changed',
        fieldName: 'recurrence',
        oldValue: recurrenceAuditProjection(beforeTask, recurrenceContext),
        newValue: recurrenceAuditProjection(afterTask, recurrenceContext),
        metadata: { source: 'life_planner' },
        transaction,
    });
}

function mergeRecurrenceRule({ task, operation, recurrenceContext }) {
    const before = recurrenceSnapshot(task, recurrenceContext);
    const changesType =
        Object.hasOwn(operation, 'recurrence_type') &&
        operation.recurrence_type !== before.recurrence_type;
    const base = changesType
        ? {
              recurrence_type: operation.recurrence_type,
              recurrence_interval: 1,
              recurrence_end_date: null,
              recurrence_weekday: null,
              recurrence_weekdays: null,
              recurrence_month_day: null,
              recurrence_week_of_month: null,
          }
        : Object.fromEntries(
              RECURRENCE_FIELDS.map((field) => [field, before[field]])
          );
    for (const field of RECURRENCE_FIELDS) {
        if (Object.hasOwn(operation, field)) base[field] = operation[field];
    }
    if (base.recurrence_interval == null) base.recurrence_interval = 1;
    return validateMergedRecurrenceRule(base);
}

function recurrenceStorageValues(rule, timezone) {
    return {
        ...rule,
        recurrence_end_date:
            rule.recurrence_end_date === null
                ? null
                : fromZonedTime(
                      `${rule.recurrence_end_date}T00:00:00`,
                      timezone
                  ).toISOString(),
        completion_based: false,
    };
}

function isOccurrenceUniqueViolation(error) {
    if (!error || error.name !== 'SequelizeUniqueConstraintError') return false;
    const fields = new Set([
        ...(Array.isArray(error.fields)
            ? error.fields
            : Object.keys(error.fields || {})),
        ...(error.errors || []).map((item) => item.path).filter(Boolean),
    ]);
    if (
        ['user_id', 'task_id', 'recurrence_instance_key'].every((field) =>
            fields.has(field)
        )
    )
        return true;
    const text = [error.message, error.parent?.message, error.original?.message]
        .filter(Boolean)
        .join(' ');
    return (
        text.includes('schedule_blocks.user_id') &&
        text.includes('schedule_blocks.task_id') &&
        text.includes('schedule_blocks.recurrence_instance_key')
    );
}

async function prepareRecurringBlock({
    actor,
    task,
    occurrenceLocalDate,
    transaction,
    transactionNowMs,
    recurrenceContext = createRecurrenceSnapshotContext({
        actor,
        transactionNowMs,
    }),
}) {
    requireTransactionNowMs(transactionNowMs);
    if (!transaction) throw plannerError(500, 'TRANSACTION_REQUIRED');
    if (!actor || !task || task.user_id !== actor.userId)
        throw plannerError(404, 'TASK_NOT_FOUND');
    if (task.recurrence_type === 'none' || !task.recurrence_type) {
        if (occurrenceLocalDate !== undefined && occurrenceLocalDate !== null) {
            throw plannerError(422, 'UNKNOWN_FIELD', {
                field: 'occurrence_local_date',
            });
        }
        throw plannerError(422, 'INVALID_RECURRENCE_TASK');
    }
    if (task.habit_mode || task.completion_based) {
        throw plannerError(422, 'UNSUPPORTED_RECURRENCE_TASK');
    }
    if (typeof occurrenceLocalDate !== 'string') {
        throw plannerError(422, 'INVALID_RECURRENCE_OCCURRENCE');
    }
    const todayLocalDate = recurrenceContext.todayLocalDate;
    const allowed = enumerateOccurrenceLocalDates({
        task,
        todayLocalDate,
        timezone: recurrenceContext.ownerTimeZone,
    });
    if (!allowed.includes(occurrenceLocalDate)) {
        throw plannerError(422, 'INVALID_RECURRENCE_OCCURRENCE', {
            occurrence_local_date: occurrenceLocalDate,
            today_local_date: todayLocalDate,
        });
    }
    return Object.freeze({
        recurrenceInstanceKey: deriveOccurrenceKey(
            task.uid,
            occurrenceLocalDate
        ),
        todayLocalDate,
    });
}

async function insertPreparedRecurringBlockOrConflict({
    actor,
    task,
    blockValues,
    recurrenceInstanceKey,
    transaction,
}) {
    if (!transaction) throw plannerError(500, 'TRANSACTION_REQUIRED');
    if (!actor || !task || task.user_id !== actor.userId)
        throw plannerError(404, 'TASK_NOT_FOUND');
    if (typeof recurrenceInstanceKey !== 'string') {
        throw plannerError(500, 'MISSING_SERVER_OCCURRENCE_KEY');
    }
    const values = Object.fromEntries(
        BLOCK_CREATE_FIELDS.filter((field) =>
            Object.prototype.hasOwnProperty.call(blockValues, field)
        ).map((field) => [field, blockValues[field]])
    );
    try {
        return await ScheduleBlock.create(
            {
                ...values,
                user_id: actor.userId,
                task_id: task.id,
                recurrence_instance_key: recurrenceInstanceKey,
            },
            { transaction }
        );
    } catch (error) {
        if (!isOccurrenceUniqueViolation(error)) throw error;
        const existing = await ScheduleBlock.findOne({
            where: {
                user_id: actor.userId,
                task_id: task.id,
                recurrence_instance_key: recurrenceInstanceKey,
            },
            transaction,
        });
        if (!existing) throw error;
        throw plannerError(409, 'OCCURRENCE_ALREADY_MATERIALIZED', {
            existing_block_uid: existing.uid,
            existing_start_at: new Date(existing.start_at).toISOString(),
        });
    }
}

async function previewRecurrenceChange({
    actor,
    operation,
    state = null,
    transaction,
    transactionNowMs,
    recurrenceContext = createRecurrenceSnapshotContext({
        actor,
        transactionNowMs,
    }),
}) {
    requireTransactionNowMs(transactionNowMs);
    if (!transaction) throw plannerError(500, 'TRANSACTION_REQUIRED');
    if (!['set', 'stop'].includes(operation.action))
        throw plannerError(422, 'INVALID_RECURRENCE_ACTION');
    const proposed = state?.tasks.get(operation.task_uid);
    let task;
    if (proposed?.expected_absent === true) {
        const createIndex = state.effectOrder.get(
            ['task', operation.task_uid, 'task_create'].join('\u0000')
        );
        if (
            operation.action !== 'set' ||
            proposed.uid !== operation.task_uid ||
            proposed.user_id !== actor.userId ||
            proposed.planner_revision !== 1 ||
            !Number.isInteger(createIndex) ||
            createIndex >= state.operationIndex
        )
            throw plannerError(422, 'INVALID_BATCH_ORDER');
        task = {
            ...proposed,
            recurrence_type: 'none',
            completion_based: false,
        };
    } else {
        task = await Task.findOne({
            where: { uid: operation.task_uid, user_id: actor.userId },
            transaction,
        });
    }
    if (!task) throw plannerError(404, 'TASK_NOT_FOUND');
    if (task.habit_mode || (operation.action === 'set' && !task.due_date)) {
        throw plannerError(422, 'INVALID_RECURRENCE_TASK');
    }
    if (task.planner_revision !== operation.expected_revision) {
        throw plannerError(412, 'STALE_VERSION');
    }
    if (task.archived_at !== null)
        throw plannerError(422, 'ARCHIVED_TASK_READ_ONLY');
    const before = recurrenceSnapshot(task, recurrenceContext);
    if (operation.action === 'stop') {
        if (before.recurrence_type === 'none') return null;
        return Object.freeze({
            type: 'recurrence_change',
            target_type: 'task',
            uid: task.uid,
            action: 'stop',
            expected_revision: operation.expected_revision,
            before,
            after: {
                ...before,
                recurrence_type: 'none',
                recurrence_interval: null,
                recurrence_end_date: null,
                recurrence_weekday: null,
                recurrence_weekdays: null,
                recurrence_month_day: null,
                recurrence_week_of_month: null,
                completion_based: false,
                planner_revision: operation.expected_revision + 1,
            },
        });
    }
    const rule = mergeRecurrenceRule({ task, operation, recurrenceContext });
    const changes = recurrenceStorageValues(
        rule,
        recurrenceContext.ownerTimeZone
    );
    const todayLocalDate = recurrenceContext.todayLocalDate;
    enumerateOccurrenceLocalDates({
        task: { ...(task.get ? task.get({ plain: true }) : task), ...changes },
        todayLocalDate,
        timezone: recurrenceContext.ownerTimeZone,
    });
    return Object.freeze({
        type: 'recurrence_change',
        target_type: 'task',
        uid: task.uid,
        action: 'set',
        expected_revision: operation.expected_revision,
        before,
        after: {
            ...rule,
            completion_based: false,
            planner_revision: operation.expected_revision + 1,
        },
    });
}

async function applyRecurrenceChange({
    actor,
    effect,
    transaction,
    transactionNowMs,
    recurrenceContext = createRecurrenceSnapshotContext({
        actor,
        transactionNowMs,
    }),
}) {
    requireTransactionNowMs(transactionNowMs);
    if (!transaction) throw plannerError(500, 'TRANSACTION_REQUIRED');
    if (!['set', 'stop'].includes(effect.action))
        throw plannerError(422, 'INVALID_RECURRENCE_ACTION');
    const task = await Task.findOne({
        where: { uid: effect.uid, user_id: actor.userId },
        transaction,
    });
    if (!task) throw plannerError(404, 'TASK_NOT_FOUND');
    if (task.habit_mode || (effect.action === 'set' && !task.due_date)) {
        throw plannerError(422, 'INVALID_RECURRENCE_TASK');
    }
    if (task.archived_at !== null)
        throw plannerError(422, 'ARCHIVED_TASK_READ_ONLY');
    const beforeTask = task.get({ plain: true });
    const changes =
        effect.action === 'stop'
            ? Object.fromEntries(
                  RECURRENCE_FIELDS.map((field) => [
                      field,
                      field === 'recurrence_type' ? 'none' : null,
                  ])
              )
            : recurrenceStorageValues(
                  validateMergedRecurrenceRule(
                      Object.fromEntries(
                          RECURRENCE_FIELDS.map((field) => [
                              field,
                              effect.after[field] ?? null,
                          ])
                      )
                  ),
                  recurrenceContext.ownerTimeZone
              );
    changes.completion_based = false;
    if (effect.action === 'set') {
        enumerateOccurrenceLocalDates({
            task: { ...beforeTask, ...changes },
            todayLocalDate: recurrenceContext.todayLocalDate,
            timezone: recurrenceContext.ownerTimeZone,
        });
    }
    const [updated] = await Task.update(
        {
            ...changes,
            planner_revision: effect.expected_revision + 1,
            updated_at: new Date(transactionNowMs),
        },
        {
            where: {
                id: task.id,
                user_id: actor.userId,
                planner_revision: effect.expected_revision,
            },
            transaction,
            silent: true,
        }
    );
    if (updated !== 1) throw plannerError(412, 'STALE_VERSION');
    const changed = await Task.findOne({
        where: { id: task.id, user_id: actor.userId },
        transaction,
    });
    await writeRecurrenceAudit({
        actor,
        beforeTask,
        afterTask: changed,
        recurrenceContext,
        transaction,
    });
    return Object.freeze({
        ...effect,
        after: recurrenceSnapshot(changed, recurrenceContext),
    });
}

module.exports = {
    RECURRENCE_AUDIT_FIELDS,
    createRecurrenceSnapshotContext,
    recurrenceAuditProjection,
    recurrenceSnapshot,
    writeRecurrenceAudit,
    prepareRecurringBlock,
    insertPreparedRecurringBlockOrConflict,
    previewRecurrenceChange,
    applyRecurrenceChange,
    mergeRecurrenceRule,
    recurrenceStorageValues,
};

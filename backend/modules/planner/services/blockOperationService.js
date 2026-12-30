'use strict';

const { types } = require('node:util');
const { Transaction, UniqueConstraintError } = require('sequelize');
const {
    sequelize,
    ScheduleBlock,
    Task,
    Project,
    Goal,
    Area,
} = require('../../../models');
const { assertServiceActor } = require('../domain/actor');
const { buildCancelledBlockAfter } = require('../domain/block-cancellation');
const { canonicalize } = require('../domain/canonical-json');
const { PlannerError } = require('../domain/errors');
const {
    assertSymbolicEffectTimestamps,
} = require('../domain/effect-timestamps');
const {
    assertTaskSchedulingEligible,
} = require('../domain/schedulingEligibility');
const { assertBlockMutationAllowed } = require('../domain/locks');
const {
    decideBlockReminder,
    operationLeadMinutes,
} = require('../domain/reminders');
const {
    normalizeOperation,
    normalizeBlockInterval,
} = require('../contracts/schemas');
const {
    findTaskByUid,
    findBlockByUid,
    findOverlappingBlocks,
    updateBlockCas,
} = require('../repositories/plannerRepository');
const {
    prepareRecurringBlock,
    insertPreparedRecurringBlockOrConflict,
} = require('./recurrenceService');

const MAX_DATE_MS = 8640000000000000;
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EFFECT_KEYS = Object.freeze([
    'type',
    'target_type',
    'uid',
    'expected_version',
    'before',
    'after',
]);
const BEFORE_KEYS = Object.freeze([
    'task_uid',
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
    'cancelled_at',
]);
const REMINDER_KEYS = Object.freeze([
    'reminder_for_start_at',
    'reminder_due_at',
    'reminder_status',
    'reminder_attempt_id',
    'reminder_attempting_at',
    'reminder_attempted_at',
    'reminder_failure_reason',
]);
const CREATE_AFTER_KEYS = Object.freeze([
    'task_uid',
    'recurrence_instance_key',
    'kind',
    'start_at',
    'end_at',
    'state',
    'outcome',
    'lock_policy',
    'notification_mode',
    ...REMINDER_KEYS,
    'cancelled_at',
]);
const INTERVAL_AFTER_KEYS = Object.freeze([
    'start_at',
    'end_at',
    ...REMINDER_KEYS,
]);
const CANCEL_AFTER_KEYS = Object.freeze([
    'state',
    'outcome',
    'cancelled_at',
    ...REMINDER_KEYS,
]);
const RESTORE_AFTER_KEYS = Object.freeze([
    'state',
    'cancelled_at',
    'outcome',
    ...REMINDER_KEYS,
]);
const NOTIFICATION_AFTER_KEYS = Object.freeze([
    'notification_mode',
    ...REMINDER_KEYS,
]);
const AFTER_KEYS_BY_OPERATION = Object.freeze({
    block_create: CREATE_AFTER_KEYS,
    block_move: INTERVAL_AFTER_KEYS,
    block_resize: INTERVAL_AFTER_KEYS,
    block_cancel: CANCEL_AFTER_KEYS,
    block_restore: RESTORE_AFTER_KEYS,
    block_outcome: Object.freeze(['outcome']),
    block_notification: NOTIFICATION_AFTER_KEYS,
    block_lock_change: Object.freeze(['lock_policy']),
});
const BLOCK_STATE_OPERATIONS = Object.freeze({
    scheduled: Object.freeze([
        'block_move',
        'block_resize',
        'block_cancel',
        'block_outcome',
        'block_notification',
        'block_lock_change',
    ]),
    cancelled: Object.freeze([
        'block_restore',
        'block_notification',
        'block_lock_change',
    ]),
});

function assertBlockStateOperationAllowed({ state, operation }) {
    if (
        !Object.hasOwn(BLOCK_STATE_OPERATIONS, state) ||
        !BLOCK_STATE_OPERATIONS[state].includes(operation)
    ) {
        throw new PlannerError(409, 'INVALID_BLOCK_STATE', {
            state,
            operation,
        });
    }
}

function hasExactKeys(value, expectedKeys) {
    const keys = Object.keys(value);
    return (
        keys.length === expectedKeys.length &&
        expectedKeys.every((key) => Object.hasOwn(value, key))
    );
}

function isPlainRecord(value) {
    if (
        value === null ||
        typeof value !== 'object' ||
        types.isProxy(value) ||
        Array.isArray(value)
    ) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function assertActiveTransaction(transaction, code) {
    if (
        types.isProxy(transaction) ||
        !(transaction instanceof Transaction) ||
        transaction.sequelize !== sequelize ||
        transaction.finished != null ||
        transaction.connection == null
    ) {
        throw new PlannerError(422, code);
    }
}

function isCanonicalInstant(value, { nullable = true } = {}) {
    if (value === null) return nullable;
    if (typeof value !== 'string') return false;
    const milliseconds = Date.parse(value);
    return (
        Number.isFinite(milliseconds) &&
        new Date(milliseconds).toISOString() === value
    );
}

function validReminderPatch(after) {
    return (
        isCanonicalInstant(after.reminder_for_start_at) &&
        isCanonicalInstant(after.reminder_due_at) &&
        ['not_eligible', 'muted', 'pending'].includes(after.reminder_status) &&
        after.reminder_attempt_id === null &&
        after.reminder_attempting_at === null &&
        after.reminder_attempted_at === null &&
        after.reminder_failure_reason === null
    );
}

function validBefore(before) {
    return (
        isPlainRecord(before) &&
        hasExactKeys(before, BEFORE_KEYS) &&
        BEFORE_KEYS.every((key) => {
            const value = before[key];
            return (
                value === null ||
                ['string', 'number', 'boolean'].includes(typeof value)
            );
        })
    );
}

function validAfterForOperation(type, after) {
    const expectedKeys = AFTER_KEYS_BY_OPERATION[type];
    if (
        !expectedKeys ||
        !isPlainRecord(after) ||
        !hasExactKeys(after, expectedKeys)
    ) {
        return false;
    }
    if (
        Object.values(after).some(
            (value) => value !== null && typeof value === 'object'
        )
    ) {
        throw new PlannerError(500, 'UNMATERIALIZED_EFFECT');
    }
    if (type === 'block_create') {
        return (
            typeof after.task_uid === 'string' &&
            after.task_uid.length > 0 &&
            after.task_uid.length <= 255 &&
            (after.recurrence_instance_key === null ||
                (typeof after.recurrence_instance_key === 'string' &&
                    after.recurrence_instance_key.length > 0)) &&
            ['task', 'fixed_event', 'rest'].includes(after.kind) &&
            isCanonicalInstant(after.start_at, { nullable: false }) &&
            isCanonicalInstant(after.end_at, { nullable: false }) &&
            after.state === 'scheduled' &&
            after.outcome === null &&
            ['flexible', 'protected', 'locked'].includes(after.lock_policy) &&
            ['default', 'muted'].includes(after.notification_mode) &&
            validReminderPatch(after) &&
            after.cancelled_at === null
        );
    }
    if (type === 'block_move' || type === 'block_resize') {
        return (
            isCanonicalInstant(after.start_at, { nullable: false }) &&
            isCanonicalInstant(after.end_at, { nullable: false }) &&
            validReminderPatch(after)
        );
    }
    if (type === 'block_cancel') {
        return (
            after.state === 'cancelled' &&
            after.outcome === null &&
            isCanonicalInstant(after.cancelled_at, { nullable: false }) &&
            after.reminder_for_start_at === null &&
            after.reminder_due_at === null &&
            after.reminder_status === 'not_eligible' &&
            after.reminder_attempt_id === null &&
            after.reminder_attempting_at === null &&
            after.reminder_attempted_at === null &&
            after.reminder_failure_reason === null
        );
    }
    if (type === 'block_restore') {
        return (
            after.state === 'scheduled' &&
            after.cancelled_at === null &&
            after.outcome === null &&
            validReminderPatch(after)
        );
    }
    if (type === 'block_outcome') {
        return (
            after.outcome === null ||
            ['done', 'not_done'].includes(after.outcome)
        );
    }
    if (type === 'block_notification') {
        return (
            ['default', 'muted'].includes(after.notification_mode) &&
            validReminderPatch(after)
        );
    }
    if (type === 'block_lock_change') {
        return ['flexible', 'protected', 'locked'].includes(after.lock_policy);
    }
    return false;
}

function snapshotApplyEffect(effect) {
    let snapshot;
    try {
        snapshot = JSON.parse(canonicalize(effect));
    } catch (_error) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (
        !isPlainRecord(snapshot) ||
        !hasExactKeys(snapshot, EFFECT_KEYS) ||
        snapshot.target_type !== 'schedule_block' ||
        !UUID_V4.test(snapshot.uid ?? '') ||
        !Object.hasOwn(AFTER_KEYS_BY_OPERATION, snapshot.type)
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (
        snapshot.type === 'block_create'
            ? snapshot.expected_version !== null || snapshot.before !== null
            : !Number.isSafeInteger(snapshot.expected_version) ||
              snapshot.expected_version < 1 ||
              snapshot.expected_version >= Number.MAX_SAFE_INTEGER ||
              !validBefore(snapshot.before)
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (!validAfterForOperation(snapshot.type, snapshot.after)) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    return Object.freeze({
        ...snapshot,
        before:
            snapshot.before === null ? null : Object.freeze(snapshot.before),
        after: Object.freeze(snapshot.after),
    });
}

function assertApplyInterval(effect, ownerTimeZone) {
    let source = null;
    if (
        effect.type === 'block_create' ||
        effect.type === 'block_move' ||
        effect.type === 'block_resize'
    ) {
        source = effect.after;
    } else if (effect.type === 'block_restore') {
        source = effect.before;
    }
    if (source === null) return;

    const normalized = normalizeBlockInterval({
        startAt: source.start_at,
        endAt: source.end_at,
        ownerTimeZone,
    });
    if (
        normalized.startAt !== source.start_at ||
        normalized.endAt !== source.end_at
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
}

function assertPreviewBoundary({
    transactionNowMs,
    ownerTimeZone,
    principal,
    deferOverlapValidation,
    transaction,
}) {
    if (
        !Number.isSafeInteger(transactionNowMs) ||
        transactionNowMs <= 0 ||
        transactionNowMs > MAX_DATE_MS ||
        ownerTimeZone !== principal.ownerTimeZone ||
        typeof deferOverlapValidation !== 'boolean'
    ) {
        throw new PlannerError(422, 'INVALID_BLOCK_OPERATION');
    }
    assertActiveTransaction(transaction, 'INVALID_BLOCK_OPERATION');
}

function reminderPatch({
    startAtMs,
    transactionNowMs,
    notificationMode,
    operation,
    before,
}) {
    const decision = decideBlockReminder({
        startAtMs,
        transactionNowMs,
        notificationMode,
        leadMinutes: operationLeadMinutes(operation, before),
    });
    if (
        operation.notification_lead_minutes != null &&
        decision.reminderStatus !== 'pending'
    ) {
        throw new PlannerError(
            422,
            notificationMode === 'muted'
                ? 'NOTIFICATION_MUTED'
                : 'NOTIFICATION_TIME_PASSED'
        );
    }
    return {
        reminder_for_start_at:
            decision.reminderForStartAtMs === null
                ? null
                : new Date(decision.reminderForStartAtMs).toISOString(),
        reminder_due_at:
            decision.reminderDueAtMs === null
                ? null
                : new Date(decision.reminderDueAtMs).toISOString(),
        reminder_status: decision.reminderStatus,
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
    };
}

function cancelledReminderPatch() {
    return {
        reminder_for_start_at: null,
        reminder_due_at: null,
        reminder_status: 'not_eligible',
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
    };
}

function iso(value) {
    return value == null ? null : new Date(value).toISOString();
}

function blockBefore(row) {
    return Object.freeze({
        task_uid: row.Task?.uid ?? null,
        kind: row.kind,
        start_at: iso(row.start_at),
        end_at: iso(row.end_at),
        state: row.state,
        outcome: row.outcome,
        lock_policy: row.lock_policy,
        notification_mode: row.notification_mode,
        reminder_for_start_at: iso(row.reminder_for_start_at),
        reminder_due_at: iso(row.reminder_due_at),
        reminder_status: row.reminder_status,
        reminder_attempt_id: row.reminder_attempt_id,
        reminder_attempting_at: iso(row.reminder_attempting_at),
        reminder_attempted_at: iso(row.reminder_attempted_at),
        reminder_failure_reason: row.reminder_failure_reason,
        cancelled_at: iso(row.cancelled_at),
    });
}

function makeEffect({ type, uid, expectedVersion, before, after }) {
    const effect = Object.freeze({
        type,
        target_type: 'schedule_block',
        uid,
        expected_version: expectedVersion,
        before,
        after: Object.freeze(after),
    });
    assertSymbolicEffectTimestamps([effect]);
    return effect;
}

function progressiveTaskSchedulingFacts({ task, state, ownerUserId }) {
    const chain = [task];
    const ancestors = [];
    const seen = new Set([task.uid]);
    let cursor = task;
    let lineageComplete = true;
    while (cursor.parent_task_uid != null) {
        const parent =
            state.tasks?.get(cursor.parent_task_uid) ??
            state.taskAncestry?.get(cursor.parent_task_uid);
        if (!parent || seen.has(parent.uid)) {
            lineageComplete = false;
            break;
        }
        seen.add(parent.uid);
        ancestors.push(parent);
        chain.push(parent);
        cursor = parent;
    }
    const nearest = (field) =>
        chain.find((row) => row[field] != null)?.[field] ?? null;
    const projectUid = nearest('project_uid');
    const project =
        projectUid == null
            ? null
            : (state.scopes?.project?.get(projectUid) ?? null);
    const goalUid = nearest('goal_uid') ?? project?.goal_uid ?? null;
    const goal =
        goalUid == null ? null : (state.scopes?.goal?.get(goalUid) ?? null);
    const areaUid =
        nearest('area_uid') ?? project?.area_uid ?? goal?.area_uid ?? null;
    const area =
        areaUid == null ? null : (state.scopes?.area?.get(areaUid) ?? null);
    return {
        ownerUserId,
        task,
        ancestors,
        lineageComplete,
        effectiveScopes: [
            { type: 'project', uid: projectUid, row: project },
            { type: 'goal', uid: goalUid, row: goal },
            { type: 'area', uid: areaUid, row: area },
        ],
    };
}

async function persistedTaskSchedulingFacts({
    task,
    ownerUserId,
    transaction,
}) {
    const chain = [task];
    const ancestors = [];
    const seen = new Set([task.id]);
    let cursor = task;
    let lineageComplete = true;
    while (cursor.parent_task_id != null) {
        // Task 12 verifies owner-scoped lineage reads byte-for-byte.
        // prettier-ignore
        const parent = await Task.findOne({ where: { id: cursor.parent_task_id,
            user_id: ownerUserId }, transaction });
        if (!parent || seen.has(parent.id)) {
            lineageComplete = false;
            break;
        }
        seen.add(parent.id);
        ancestors.push(parent);
        chain.push(parent);
        cursor = parent;
    }
    const nearest = (field) =>
        chain.find((row) => row[field] != null)?.[field] ?? null;
    const projectId = nearest('project_id');
    // Task 12 verifies owner-scoped project reads byte-for-byte.
    // prettier-ignore
    const project = projectId == null ? null : await Project.findOne({
        where: { id: projectId, user_id: ownerUserId }, transaction });
    const goalId = nearest('goal_id') ?? project?.goal_id ?? null;
    // Task 12 verifies owner-scoped goal reads byte-for-byte.
    // prettier-ignore
    const goal = goalId == null ? null : await Goal.findOne({
        where: { id: goalId, user_id: ownerUserId }, transaction });
    const areaId =
        nearest('area_id') ?? project?.area_id ?? goal?.area_id ?? null;
    // Task 12 verifies owner-scoped area reads byte-for-byte.
    // prettier-ignore
    const area = areaId == null ? null : await Area.findOne({
        where: { id: areaId, user_id: ownerUserId }, transaction });
    return {
        ownerUserId,
        task,
        ancestors,
        lineageComplete,
        effectiveScopes: [
            { type: 'project', uid: projectId, row: project },
            { type: 'goal', uid: goalId, row: goal },
            { type: 'area', uid: areaId, row: area },
        ],
    };
}

async function assertTaskSchedulable({ task, ownerUserId, transaction }) {
    assertTaskSchedulingEligible(
        await persistedTaskSchedulingFacts({ task, ownerUserId, transaction })
    );
}

async function previewCreate({
    operation,
    principal,
    state = {},
    transaction,
    transactionNowMs,
    ownerTimeZone,
    deferOverlapValidation,
}) {
    const existing = await ScheduleBlock.findOne({
        attributes: ['id'],
        where: { uid: operation.uid },
        transaction,
    });
    if (existing) throw new PlannerError(409, 'UID_EXISTS');

    const proposedTask = state.tasks?.get(operation.task_uid) ?? null;
    const task =
        proposedTask ??
        (await findTaskByUid({
            ownerUserId: principal.userId,
            taskUid: operation.task_uid,
            transaction,
            includeArchived: true,
        }));
    if (!task) throw new PlannerError(404, 'TASK_NOT_FOUND');
    if (proposedTask) {
        try {
            assertTaskSchedulingEligible(
                progressiveTaskSchedulingFacts({
                    task,
                    state,
                    ownerUserId: principal.userId,
                })
            );
        } catch (error) {
            if (
                error instanceof PlannerError &&
                error.code === 'TASK_NOT_SCHEDULABLE'
            ) {
                throw new PlannerError(409, error.code, error.details);
            }
            throw error;
        }
    } else {
        await assertTaskSchedulable({
            task,
            ownerUserId: principal.userId,
            transaction,
        });
    }

    assertBlockMutationAllowed({
        actorKind: principal.kind,
        lockPolicy: operation.lock_policy,
        operation: operation.type,
    });
    const interval = normalizeBlockInterval({
        startAt: operation.start_at,
        endAt: operation.end_at,
        ownerTimeZone,
    });
    if (
        !deferOverlapValidation &&
        (
            await findOverlappingBlocks({
                ownerUserId: principal.userId,
                startAt: interval.startAt,
                endAt: interval.endAt,
                excludeBlockUid: null,
                transaction,
            })
        ).length > 0
    ) {
        throw new PlannerError(409, 'OVERLAP');
    }
    const notificationMode = operation.notification_mode ?? 'default';
    const preparedRecurrence = await prepareCreateRecurrence({
        operation,
        task,
        actor: principal,
        transaction,
        transactionNowMs,
        recurrenceContext: state.recurrenceContext,
    });
    const after = {
        task_uid: task.uid,
        recurrence_instance_key: preparedRecurrence.recurrenceInstanceKey,
        kind: operation.kind,
        start_at: interval.startAt,
        end_at: interval.endAt,
        state: 'scheduled',
        outcome: null,
        lock_policy: operation.lock_policy,
        notification_mode: notificationMode,
        ...reminderPatch({
            startAtMs: Date.parse(interval.startAt),
            transactionNowMs,
            notificationMode,
            operation,
        }),
        cancelled_at: null,
    };
    return Object.freeze([
        makeEffect({
            type: operation.type,
            uid: operation.uid,
            expectedVersion: null,
            before: null,
            after,
        }),
    ]);
}

async function prepareCreateRecurrence({
    operation,
    task,
    actor,
    transaction,
    transactionNowMs,
    recurrenceContext,
}) {
    if (task.recurrence_type === 'none' || !task.recurrence_type) {
        if (operation.occurrence_local_date !== undefined) {
            throw new PlannerError(422, 'UNKNOWN_FIELD', {
                field: 'occurrence_local_date',
            });
        }
        return Object.freeze({
            recurrenceInstanceKey: null,
            todayLocalDate: null,
        });
    }
    return prepareRecurringBlock({
        actor,
        task,
        occurrenceLocalDate: operation.occurrence_local_date,
        transaction,
        transactionNowMs,
        recurrenceContext,
    });
}

async function applyPreparedRecurringCreate({ effect, actor, transaction }) {
    if (effect.after.recurrence_instance_key === null) return null;
    const task = await findTaskByUid({
        ownerUserId: actor.userId,
        taskUid: effect.after.task_uid,
        transaction,
        includeArchived: true,
    });
    if (!task) throw new PlannerError(404, 'TASK_NOT_FOUND');
    return insertPreparedRecurringBlockOrConflict({
        actor,
        task,
        blockValues: { uid: effect.uid, ...effect.after },
        recurrenceInstanceKey: effect.after.recurrence_instance_key,
        transaction,
    });
}

async function previewBlockOperation({
    operation: inputOperation,
    actor,
    state = {},
    transaction,
    transactionNowMs,
    ownerTimeZone,
    deferOverlapValidation = false,
}) {
    const principal = assertServiceActor(actor);
    assertPreviewBoundary({
        transactionNowMs,
        ownerTimeZone,
        principal,
        deferOverlapValidation,
        transaction,
    });
    const operation = normalizeOperation(inputOperation, {
        actorKind: principal.kind,
        ownerTimeZone: principal.ownerTimeZone,
    });
    if (!operation.type.startsWith('block_')) {
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    }
    if (operation.type === 'block_create') {
        return previewCreate({
            operation,
            principal,
            state,
            transaction,
            transactionNowMs,
            ownerTimeZone,
            deferOverlapValidation,
        });
    }

    const block = await findBlockByUid({
        ownerUserId: principal.userId,
        blockUid: operation.uid,
        transaction,
    });
    if (!block) throw new PlannerError(404, 'BLOCK_NOT_FOUND');
    if (Number(block.version) !== operation.expected_version) {
        throw new PlannerError(412, 'STALE_VERSION');
    }
    assertBlockStateOperationAllowed({
        state: block.state,
        operation: operation.type,
    });
    const before = blockBefore(block);
    if (
        operation.notification_lead_minutes != null &&
        before.state === 'cancelled'
    )
        throw new PlannerError(422, 'BLOCK_CANCELLED');
    let after;
    let interval = null;
    if (operation.type === 'block_move' || operation.type === 'block_resize') {
        interval = normalizeBlockInterval({
            startAt: operation.start_at,
            endAt: operation.end_at,
            ownerTimeZone,
        });
        after = {
            start_at: interval.startAt,
            end_at: interval.endAt,
            ...reminderPatch({
                startAtMs: Date.parse(interval.startAt),
                transactionNowMs,
                notificationMode: block.notification_mode,
                operation,
                before,
            }),
        };
    } else if (operation.type === 'block_cancel') {
        after = buildCancelledBlockAfter();
    } else if (operation.type === 'block_restore') {
        interval = normalizeBlockInterval({
            startAt: before.start_at,
            endAt: before.end_at,
            ownerTimeZone,
        });
        after = {
            state: 'scheduled',
            cancelled_at: null,
            outcome: null,
            ...reminderPatch({
                startAtMs: Date.parse(interval.startAt),
                transactionNowMs,
                notificationMode: block.notification_mode,
                operation,
                before,
            }),
        };
    } else if (operation.type === 'block_outcome') {
        after = { outcome: operation.outcome };
    } else if (operation.type === 'block_notification') {
        after = {
            notification_mode: operation.notification_mode,
            ...(block.state === 'cancelled'
                ? cancelledReminderPatch()
                : reminderPatch({
                      startAtMs: Date.parse(before.start_at),
                      transactionNowMs,
                      notificationMode: operation.notification_mode,
                      operation,
                      before,
                  })),
        };
    } else if (operation.type === 'block_lock_change') {
        after = { lock_policy: operation.lock_policy };
    } else {
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    }

    if (
        Object.entries(after).every(([field, value]) =>
            Object.is(before[field], value)
        )
    ) {
        return Object.freeze([]);
    }

    assertBlockMutationAllowed({
        actorKind: principal.kind,
        lockPolicy: block.lock_policy,
        operation: operation.type,
        nextLockPolicy:
            operation.type === 'block_lock_change'
                ? operation.lock_policy
                : null,
        manualUnlockConfirmed: operation.manual_unlock_confirmed === true,
        startAtMs: Date.parse(before.start_at),
        transactionNowMs,
    });
    if (
        interval !== null &&
        !deferOverlapValidation &&
        (
            await findOverlappingBlocks({
                ownerUserId: principal.userId,
                startAt: interval.startAt,
                endAt: interval.endAt,
                excludeBlockUid: block.uid,
                transaction,
            })
        ).length > 0
    ) {
        throw new PlannerError(409, 'OVERLAP');
    }

    return Object.freeze([
        makeEffect({
            type: operation.type,
            uid: block.uid,
            expectedVersion: Number(block.version),
            before,
            after,
        }),
    ]);
}

async function applyBlockEffect({ effect: inputEffect, actor, transaction }) {
    const principal = assertServiceActor(actor);
    assertActiveTransaction(transaction, 'INVALID_EFFECT');
    const effect = snapshotApplyEffect(inputEffect);
    assertApplyInterval(effect, principal.ownerTimeZone);
    if (effect.type === 'block_create') {
        assertBlockMutationAllowed({
            actorKind: principal.kind,
            lockPolicy: effect.after.lock_policy,
            operation: effect.type,
        });
        const recurring = await applyPreparedRecurringCreate({
            effect,
            actor: principal,
            transaction,
        });
        if (recurring !== null) return recurring;
        const existing = await ScheduleBlock.findOne({
            attributes: ['id'],
            where: { uid: effect.uid },
            transaction,
        });
        if (existing) {
            throw new PlannerError(409, 'PRECONDITION_CHANGED');
        }
        const task = await findTaskByUid({
            ownerUserId: principal.userId,
            taskUid: effect.after.task_uid,
            transaction,
            includeArchived: true,
        });
        if (!task) throw new PlannerError(409, 'PRECONDITION_CHANGED');
        await assertTaskSchedulable({
            task,
            ownerUserId: principal.userId,
            transaction,
        });
        try {
            return await ScheduleBlock.create(
                {
                    uid: effect.uid,
                    user_id: principal.userId,
                    task_id: task.id,
                    recurrence_instance_key: null,
                    kind: effect.after.kind,
                    start_at: effect.after.start_at,
                    end_at: effect.after.end_at,
                    state: effect.after.state,
                    outcome: effect.after.outcome,
                    lock_policy: effect.after.lock_policy,
                    notification_mode: effect.after.notification_mode,
                    reminder_for_start_at: effect.after.reminder_for_start_at,
                    reminder_due_at: effect.after.reminder_due_at,
                    reminder_status: effect.after.reminder_status,
                    reminder_attempt_id: effect.after.reminder_attempt_id,
                    reminder_attempting_at: effect.after.reminder_attempting_at,
                    reminder_attempted_at: effect.after.reminder_attempted_at,
                    reminder_failure_reason:
                        effect.after.reminder_failure_reason,
                    cancelled_at: effect.after.cancelled_at,
                    version: 1,
                },
                { transaction }
            );
        } catch (error) {
            if (error instanceof UniqueConstraintError) {
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            }
            throw error;
        }
    }
    const values = {};
    if (effect.type === 'block_move' || effect.type === 'block_resize') {
        Object.assign(values, {
            start_at: effect.after.start_at,
            end_at: effect.after.end_at,
            reminder_for_start_at: effect.after.reminder_for_start_at,
            reminder_due_at: effect.after.reminder_due_at,
            reminder_status: effect.after.reminder_status,
            reminder_attempt_id: effect.after.reminder_attempt_id,
            reminder_attempting_at: effect.after.reminder_attempting_at,
            reminder_attempted_at: effect.after.reminder_attempted_at,
            reminder_failure_reason: effect.after.reminder_failure_reason,
        });
    } else if (effect.type === 'block_outcome') {
        values.outcome = effect.after.outcome;
    } else if (effect.type === 'block_cancel') {
        Object.assign(values, {
            state: effect.after.state,
            outcome: effect.after.outcome,
            cancelled_at: effect.after.cancelled_at,
            reminder_for_start_at: effect.after.reminder_for_start_at,
            reminder_due_at: effect.after.reminder_due_at,
            reminder_status: effect.after.reminder_status,
            reminder_attempt_id: effect.after.reminder_attempt_id,
            reminder_attempting_at: effect.after.reminder_attempting_at,
            reminder_attempted_at: effect.after.reminder_attempted_at,
            reminder_failure_reason: effect.after.reminder_failure_reason,
        });
    } else if (effect.type === 'block_restore') {
        Object.assign(values, {
            state: effect.after.state,
            cancelled_at: effect.after.cancelled_at,
            outcome: effect.after.outcome,
            reminder_for_start_at: effect.after.reminder_for_start_at,
            reminder_due_at: effect.after.reminder_due_at,
            reminder_status: effect.after.reminder_status,
            reminder_attempt_id: effect.after.reminder_attempt_id,
            reminder_attempting_at: effect.after.reminder_attempting_at,
            reminder_attempted_at: effect.after.reminder_attempted_at,
            reminder_failure_reason: effect.after.reminder_failure_reason,
        });
    } else if (effect.type === 'block_notification') {
        Object.assign(values, {
            notification_mode: effect.after.notification_mode,
            reminder_for_start_at: effect.after.reminder_for_start_at,
            reminder_due_at: effect.after.reminder_due_at,
            reminder_status: effect.after.reminder_status,
            reminder_attempt_id: effect.after.reminder_attempt_id,
            reminder_attempting_at: effect.after.reminder_attempting_at,
            reminder_attempted_at: effect.after.reminder_attempted_at,
            reminder_failure_reason: effect.after.reminder_failure_reason,
        });
    } else if (effect.type === 'block_lock_change') {
        values.lock_policy = effect.after.lock_policy;
    } else {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }

    const current = await findBlockByUid({
        ownerUserId: principal.userId,
        blockUid: effect.uid,
        transaction,
    });
    if (!current) {
        const hidden = await ScheduleBlock.findOne({
            attributes: ['id', 'version'],
            where: { user_id: principal.userId, uid: effect.uid },
            transaction,
        });
        if (Number(hidden?.version) === effect.expected_version) {
            throw new PlannerError(409, 'PRECONDITION_CHANGED');
        }
    }
    if (current && Number(current.version) === effect.expected_version) {
        if (
            canonicalize(blockBefore(current)) !== canonicalize(effect.before)
        ) {
            throw new PlannerError(409, 'PRECONDITION_CHANGED');
        }
        assertBlockStateOperationAllowed({
            state: current.state,
            operation: effect.type,
        });
        if (
            [
                'block_move',
                'block_resize',
                'block_cancel',
                'block_restore',
            ].includes(effect.type)
        ) {
            assertBlockMutationAllowed({
                actorKind: principal.kind,
                lockPolicy: current.lock_policy,
                operation: effect.type,
            });
        } else if (effect.type === 'block_lock_change') {
            assertBlockMutationAllowed({
                actorKind: principal.kind,
                lockPolicy: current.lock_policy,
                operation: effect.type,
                nextLockPolicy: effect.after.lock_policy,
                manualUnlockConfirmed: true,
            });
        }
    }
    await updateBlockCas({
        ownerUserId: principal.userId,
        blockUid: effect.uid,
        expectedVersion: effect.expected_version,
        values: { ...values, version: effect.expected_version + 1 },
        transaction,
    });
    return findBlockByUid({
        ownerUserId: principal.userId,
        blockUid: effect.uid,
        transaction,
    });
}

module.exports = {
    BLOCK_STATE_OPERATIONS,
    assertBlockStateOperationAllowed,
    progressiveTaskSchedulingFacts,
    persistedTaskSchedulingFacts,
    prepareCreateRecurrence,
    applyPreparedRecurringCreate,
    previewBlockOperation,
    applyBlockEffect,
};

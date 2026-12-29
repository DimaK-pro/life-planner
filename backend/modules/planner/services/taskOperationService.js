'use strict';

const { types } = require('node:util');
const { Transaction, UniqueConstraintError } = require('sequelize');
const {
    sequelize,
    Task,
    Tag,
    Project,
    Goal,
    Area,
    ScheduleBlock,
} = require('../../../models');
const { logEvent } = require('../../tasks/taskEventService');
const { assertServiceActor } = require('../domain/actor');
const { buildCancelledBlockAfter } = require('../domain/block-cancellation');
const { canonicalize } = require('../domain/canonical-json');
const { PlannerError } = require('../domain/errors');
const {
    APPLY_TRANSACTION_TIME_V1,
    isApplyTransactionTimeV1,
    assertSymbolicEffectTimestamps,
} = require('../domain/effect-timestamps');
const { resolveEffectiveLineage } = require('../domain/lineage');
const {
    normalizeOperation,
    normalizePlannerTagNames,
} = require('../contracts/schemas');
const {
    findTaskByUid,
    findBlockByUid,
    updateTaskCas,
    buildPlannerLineageLoaders,
} = require('../repositories/plannerRepository');
const { applyBlockEffect } = require('./blockOperationService');

const MAX_DATE_MS = 8640000000000000;
const MAX_PERSISTED_UID_LENGTH = 255;
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TASK_FIELDS = Object.freeze([
    'name',
    'note',
    'priority',
    'due_date',
    'defer_until',
    'estimated_minutes',
]);
const LINK_FIELDS = Object.freeze([
    'parent_task_uid',
    'project_uid',
    'goal_uid',
    'area_uid',
]);
const TASK_MUTATION_FIELDS = Object.freeze([
    ...TASK_FIELDS,
    ...LINK_FIELDS,
    'tag_names',
]);
const TASK_SNAPSHOT_KEYS = Object.freeze([
    ...TASK_FIELDS,
    'status',
    'completed_at',
    'archived_at',
    ...LINK_FIELDS,
    'tag_names',
    'planner_revision',
]);
const TASK_EFFECT_KEYS = Object.freeze([
    'type',
    'target_type',
    'uid',
    'expected_revision',
    'expected_version',
    'before',
    'after',
]);
const BLOCK_EFFECT_KEYS = Object.freeze([
    'type',
    'target_type',
    'uid',
    'expected_version',
    'before',
    'after',
]);
const LIFECYCLE_BLOCK_EFFECT_KEYS = Object.freeze([
    'type',
    'target_type',
    'uid',
    'expected_revision',
    'expected_version',
    'before',
    'after',
    'condition',
]);
const RETAINED_BLOCK_EFFECT_KEYS = Object.freeze([
    ...LIFECYCLE_BLOCK_EFFECT_KEYS,
    'reason',
]);
const BLOCK_BEFORE_KEYS = Object.freeze([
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
const BLOCK_CANCEL_AFTER_KEYS = Object.freeze([
    'state',
    'outcome',
    'cancelled_at',
    'reminder_for_start_at',
    'reminder_due_at',
    'reminder_status',
    'reminder_attempt_id',
    'reminder_attempting_at',
    'reminder_attempted_at',
    'reminder_failure_reason',
]);
const PUBLIC_STATE_TO_STATUS = Object.freeze({
    open: Task.STATUS.NOT_STARTED,
    waiting: Task.STATUS.WAITING,
    done: Task.STATUS.DONE,
    cancelled: Task.STATUS.CANCELLED,
});
const STATUS_TO_PUBLIC_STATE = Object.freeze(
    Object.fromEntries(
        Object.entries(PUBLIC_STATE_TO_STATUS).map(([state, status]) => [
            status,
            state,
        ])
    )
);

function compareText(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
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

function hasExactKeys(value, expectedKeys) {
    const keys = Object.keys(value);
    return (
        keys.length === expectedKeys.length &&
        expectedKeys.every((key) => Object.hasOwn(value, key))
    );
}

function snapshotJson(value, code) {
    try {
        return JSON.parse(canonicalize(value));
    } catch (_error) {
        throw new PlannerError(422, code);
    }
}

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        Object.freeze(value);
    }
    return value;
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

function assertTransactionNow(transactionNowMs) {
    if (
        !Number.isSafeInteger(transactionNowMs) ||
        transactionNowMs <= 0 ||
        transactionNowMs > MAX_DATE_MS
    ) {
        throw new PlannerError(422, 'INVALID_TASK_OPERATION');
    }
}

function isPersistedUid(value) {
    return (
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= MAX_PERSISTED_UID_LENGTH
    );
}

function isCasInteger(value) {
    return (
        Number.isSafeInteger(value) &&
        value >= 1 &&
        value < Number.MAX_SAFE_INTEGER
    );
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

function iso(value) {
    return value == null ? null : new Date(value).toISOString();
}

function equalJson(left, right) {
    return canonicalize(left) === canonicalize(right);
}

function equalStringArrays(left, right) {
    return (
        left.length === right.length &&
        left.every((value, index) => value === right[index])
    );
}

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const linkUid = (task, field, association) =>
    own(task, field) ? task[field] : (task[association]?.uid ?? null);

function taskSnapshot(task) {
    return deepFreeze({
        name: task.name,
        note: task.note,
        priority: task.priority,
        due_date: iso(task.due_date),
        defer_until: iso(task.defer_until),
        estimated_minutes: task.estimated_minutes ?? null,
        status: Number(task.status),
        completed_at: iso(task.completed_at),
        archived_at: iso(task.archived_at),
        parent_task_uid: linkUid(task, 'parent_task_uid', 'ParentTask'),
        project_uid: linkUid(task, 'project_uid', 'Project'),
        goal_uid: linkUid(task, 'goal_uid', 'Goal'),
        area_uid: linkUid(task, 'area_uid', 'Area'),
        tag_names: (own(task, 'tag_names')
            ? task.tag_names
            : (task.Tags ?? []).map((tag) => tag.name)
        )
            .slice()
            .sort(compareText),
        planner_revision: Number(task.planner_revision),
    });
}

function blockSnapshot(block, taskUid) {
    return deepFreeze({
        task_uid: taskUid,
        kind: block.kind,
        start_at: iso(block.start_at),
        end_at: iso(block.end_at),
        state: block.state,
        outcome: block.outcome,
        lock_policy: block.lock_policy,
        notification_mode: block.notification_mode,
        reminder_for_start_at: iso(block.reminder_for_start_at),
        reminder_due_at: iso(block.reminder_due_at),
        reminder_status: block.reminder_status,
        reminder_attempt_id: block.reminder_attempt_id,
        reminder_attempting_at: iso(block.reminder_attempting_at),
        reminder_attempted_at: iso(block.reminder_attempted_at),
        reminder_failure_reason: block.reminder_failure_reason,
        cancelled_at: iso(block.cancelled_at),
    });
}

function buildLifecycleStatePatch({ currentStatus, nextState }) {
    const nextStatus = PUBLIC_STATE_TO_STATUS[nextState];
    if (nextStatus === undefined) {
        throw new PlannerError(422, 'INVALID_TASK_STATE');
    }
    if (Number(currentStatus) === Number(nextStatus)) {
        return Object.freeze({});
    }
    return Object.freeze({
        status: nextStatus,
        completed_at:
            nextStatus === Task.STATUS.DONE ? APPLY_TRANSACTION_TIME_V1 : null,
    });
}

function operationRequiresPlanningActive(operation) {
    if (operation.type !== 'task_lifecycle') return true;
    if (operation.action === 'archive') return false;
    if (
        operation.action === 'set_state' &&
        ['done', 'cancelled'].includes(operation.state)
    ) {
        return false;
    }
    return true;
}

async function findOwnedLink({ publicField, uid, ownerUserId, transaction }) {
    if (publicField === 'parent_task_uid') {
        return Task.findOne({
            where: { uid, user_id: ownerUserId, habit_mode: false },
            transaction,
        });
    }
    if (publicField === 'project_uid') {
        return Project.findOne({
            where: { uid, user_id: ownerUserId, is_template: false },
            transaction,
        });
    }
    if (publicField === 'goal_uid') {
        return Goal.findOne({
            where: { uid, user_id: ownerUserId },
            transaction,
        });
    }
    return Area.findOne({ where: { uid, user_id: ownerUserId }, transaction });
}

async function resolveTaskLinks({
    operation,
    currentTask,
    ownerUserId,
    state = {},
    transaction,
    requirePlanningActive,
    finalArchivedAt,
}) {
    const syntheticRowsById = new Map();
    const overlayFor = (publicField, uid) =>
        publicField === 'parent_task_uid'
            ? state.tasks?.get(uid)
            : state.scopes?.[
                  publicField === 'project_uid'
                      ? 'project'
                      : publicField === 'goal_uid'
                        ? 'goal'
                        : 'area'
              ]?.get(uid);
    const ids = {};
    const uids = {};
    const idFieldByPublicField = {
        parent_task_uid: 'parent_task_id',
        project_uid: 'project_id',
        goal_uid: 'goal_id',
        area_uid: 'area_id',
    };

    for (const publicField of LINK_FIELDS) {
        const idField = idFieldByPublicField[publicField];
        const currentSnapshot = currentTask ? taskSnapshot(currentTask) : null;
        const uid = Object.hasOwn(operation, publicField)
            ? operation[publicField]
            : (currentSnapshot?.[publicField] ?? null);
        if (uid === null) {
            ids[idField] = null;
            uids[publicField] = null;
            continue;
        }
        const proposedRow = overlayFor(publicField, uid);
        const row =
            proposedRow ??
            (await findOwnedLink({
                publicField,
                uid,
                ownerUserId,
                transaction,
            }));
        if (!row) {
            throw new PlannerError(
                422,
                publicField === 'parent_task_uid'
                    ? 'INVALID_LINEAGE'
                    : 'ARCHIVED_SCOPE'
            );
        }
        if (
            row.user_id !== ownerUserId ||
            (requirePlanningActive && row.archived_at != null) ||
            (publicField === 'parent_task_uid' && row.habit_mode === true) ||
            (publicField === 'project_uid' && row.is_template === true)
        ) {
            throw new PlannerError(
                422,
                publicField === 'parent_task_uid'
                    ? 'INVALID_LINEAGE'
                    : 'ARCHIVED_SCOPE'
            );
        }
        const id = row.id ?? `proposed:${publicField}:${uid}`;
        syntheticRowsById.set(id, row.id == null ? { ...row, id } : row);
        ids[idField] = id;
        uids[publicField] = row.uid;
    }

    const proposed = {
        ...(currentTask?.get?.({ plain: true }) ?? {}),
        id: currentTask?.id ?? `new:${operation.uid}`,
        uid: operation.uid,
        user_id: ownerUserId,
        habit_mode: false,
        archived_at: finalArchivedAt,
        ...ids,
    };
    const persistedLoaders = buildPlannerLineageLoaders({
        ownerUserId,
        taskRows: currentTask ? [currentTask] : [],
        transaction,
    });
    const loaders = {
        loadParentById: (id) =>
            syntheticRowsById.get(id) ?? persistedLoaders.loadParentById(id),
        loadProjectById: (id) =>
            syntheticRowsById.get(id) ?? persistedLoaders.loadProjectById(id),
        loadGoalById: (id) =>
            syntheticRowsById.get(id) ?? persistedLoaders.loadGoalById(id),
        loadAreaById: (id) =>
            syntheticRowsById.get(id) ?? persistedLoaders.loadAreaById(id),
    };
    await resolveEffectiveLineage({
        task: proposed,
        ownerUserId,
        requirePlanningActive,
        ...loaders,
    });
    return Object.freeze({
        ids: Object.freeze(ids),
        uids: Object.freeze(uids),
    });
}

function buildTaskAfter({ operation, task, links }) {
    const after = task
        ? {
              ...taskSnapshot(task),
              tag_names: [...taskSnapshot(task).tag_names],
          }
        : {
              name: operation.name,
              note: null,
              priority: 0,
              due_date: null,
              defer_until: null,
              estimated_minutes: null,
              status: Task.STATUS.NOT_STARTED,
              completed_at: null,
              archived_at: null,
              parent_task_uid: null,
              project_uid: null,
              goal_uid: null,
              area_uid: null,
              tag_names: [],
              planner_revision: 1,
          };
    for (const field of TASK_FIELDS) {
        if (Object.hasOwn(operation, field)) after[field] = operation[field];
    }
    Object.assign(after, links.uids);
    if (Object.hasOwn(operation, 'tag_names')) {
        after.tag_names = [...operation.tag_names].sort(compareText);
    }
    if (operation.type === 'task_lifecycle') {
        if (operation.action === 'archive') {
            after.archived_at = APPLY_TRANSACTION_TIME_V1;
        } else if (operation.action === 'reactivate') {
            after.archived_at = null;
        } else {
            Object.assign(
                after,
                buildLifecycleStatePatch({
                    currentStatus: task.status,
                    nextState: operation.state,
                })
            );
        }
    }
    return deepFreeze(after);
}

function makeTaskEffect({ operation, task, before, after }) {
    const nextRevision = task ? Number(task.planner_revision) + 1 : 1;
    return deepFreeze({
        type: operation.type,
        target_type: 'task',
        uid: operation.uid,
        expected_revision: task ? Number(task.planner_revision) : null,
        expected_version: null,
        before,
        after: { ...after, planner_revision: nextRevision },
    });
}

function makeLifecycleBlockEffect({ type, block, taskUid, condition, reason }) {
    const before = blockSnapshot(block, taskUid);
    if (type === 'block_retained') {
        return deepFreeze({
            type,
            target_type: 'schedule_block',
            uid: block.uid,
            expected_revision: null,
            expected_version: Number(block.version),
            before,
            after: before,
            condition: null,
            reason,
        });
    }
    return deepFreeze({
        type,
        target_type: 'schedule_block',
        uid: block.uid,
        expected_revision: null,
        expected_version: Number(block.version),
        before,
        after: buildCancelledBlockAfter(),
        condition,
    });
}

function isTerminalOperation(operation) {
    return (
        operation.type === 'task_lifecycle' &&
        (operation.action === 'archive' ||
            (operation.action === 'set_state' &&
                ['done', 'cancelled'].includes(operation.state)))
    );
}

async function appendTerminalBlockEffects({
    effects,
    protectedOptions,
    task,
    transaction,
    transactionNowMs,
    ownerUserId,
}) {
    const candidates = await ScheduleBlock.findAll({
        where: {
            user_id: ownerUserId,
            task_id: task.id,
            state: 'scheduled',
        },
        order: [['uid', 'ASC']],
        transaction,
    });
    for (const block of candidates) {
        if (Date.parse(block.start_at) <= transactionNowMs) continue;
        if (block.lock_policy === 'locked') {
            effects.push(
                makeLifecycleBlockEffect({
                    type: 'block_retained',
                    block,
                    taskUid: task.uid,
                    condition: null,
                    reason: 'locked',
                })
            );
            continue;
        }
        const condition =
            block.lock_policy === 'protected'
                ? deepFreeze({ choice_key: block.uid, equals: 'cancel' })
                : null;
        if (condition) {
            protectedOptions[block.uid] = deepFreeze({
                expected_version: Number(block.version),
                choices: ['keep', 'cancel'],
            });
        }
        effects.push(
            makeLifecycleBlockEffect({
                type: 'block_cancel',
                block,
                taskUid: task.uid,
                condition,
            })
        );
    }
}

async function previewTaskOperation({
    operation: inputOperation,
    actor,
    state = {},
    transaction,
    transactionNowMs,
}) {
    const principal = assertServiceActor(actor);
    assertActiveTransaction(transaction, 'INVALID_TASK_OPERATION');
    assertTransactionNow(transactionNowMs);
    const operation = normalizeOperation(inputOperation, {
        actorKind: principal.kind,
        ownerTimeZone: principal.ownerTimeZone,
    });
    if (!operation.type.startsWith('task_')) {
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    }

    let task = null;
    if (operation.type === 'task_create') {
        const existing = await Task.findOne({
            attributes: ['id'],
            where: { uid: operation.uid },
            transaction,
        });
        if (existing) throw new PlannerError(409, 'UID_EXISTS');
    } else {
        const persisted = await findTaskByUid({
            ownerUserId: principal.userId,
            taskUid: operation.uid,
            transaction,
            includeArchived: true,
        });
        if (!persisted) throw new PlannerError(404, 'TASK_NOT_FOUND');
        const progressive = state.tasks?.get(operation.uid);
        task = progressive
            ? {
                  ...persisted.get({ plain: true }),
                  ...progressive,
                  ParentTask: persisted.ParentTask,
                  Project: persisted.Project,
                  Goal: persisted.Goal,
                  Area: persisted.Area,
                  Tags: persisted.Tags,
              }
            : persisted;
        if (Number(task.planner_revision) !== operation.expected_revision) {
            throw new PlannerError(412, 'STALE_VERSION');
        }
        if (
            task.archived_at != null &&
            !(
                operation.type === 'task_lifecycle' &&
                operation.action === 'reactivate'
            )
        ) {
            throw new PlannerError(409, 'TASK_ARCHIVED');
        }
    }

    const finalArchivedAt =
        operation.type === 'task_lifecycle'
            ? operation.action === 'archive'
                ? APPLY_TRANSACTION_TIME_V1
                : operation.action === 'reactivate'
                  ? null
                  : task.archived_at
            : (task?.archived_at ?? null);
    const links = await resolveTaskLinks({
        operation,
        currentTask: task,
        ownerUserId: principal.userId,
        state,
        transaction,
        requirePlanningActive: operationRequiresPlanningActive(operation),
        finalArchivedAt,
    });
    const before = task ? taskSnapshot(task) : null;
    const after = buildTaskAfter({ operation, task, links });
    const effects = [];
    const protectedOptions = {};
    if (!before || !equalJson(before, after)) {
        effects.push(makeTaskEffect({ operation, task, before, after }));
    }
    if (isTerminalOperation(operation) && effects.length > 0) {
        await appendTerminalBlockEffects({
            effects,
            protectedOptions,
            task,
            transaction,
            transactionNowMs,
            ownerUserId: principal.userId,
        });
    }
    effects.sort(
        (left, right) =>
            compareText(left.target_type, right.target_type) ||
            compareText(left.uid, right.uid) ||
            compareText(left.type, right.type)
    );
    assertSymbolicEffectTimestamps(effects);
    return deepFreeze({ effects, protectedOptions });
}

function validTaskSnapshot(snapshot, { allowSymbolic = false } = {}) {
    if (
        !isPlainRecord(snapshot) ||
        !hasExactKeys(snapshot, TASK_SNAPSHOT_KEYS) ||
        typeof snapshot.name !== 'string' ||
        !(snapshot.note === null || typeof snapshot.note === 'string') ||
        !(
            snapshot.priority === null ||
            (Number.isInteger(snapshot.priority) &&
                snapshot.priority >= 0 &&
                snapshot.priority <= 2)
        ) ||
        !isCanonicalInstant(snapshot.due_date) ||
        !isCanonicalInstant(snapshot.defer_until) ||
        !(
            snapshot.estimated_minutes === null ||
            (Number.isSafeInteger(snapshot.estimated_minutes) &&
                snapshot.estimated_minutes >= 5 &&
                snapshot.estimated_minutes <= 1440)
        ) ||
        !Number.isInteger(snapshot.status) ||
        snapshot.status < Task.STATUS.NOT_STARTED ||
        snapshot.status > Task.STATUS.PLANNED ||
        !LINK_FIELDS.every(
            (field) =>
                snapshot[field] === null || isPersistedUid(snapshot[field])
        ) ||
        !Array.isArray(snapshot.tag_names) ||
        snapshot.tag_names.some((name) => typeof name !== 'string') ||
        new Set(snapshot.tag_names).size !== snapshot.tag_names.length ||
        !equalStringArrays(
            snapshot.tag_names,
            [...snapshot.tag_names].sort(compareText)
        ) ||
        !Number.isSafeInteger(snapshot.planner_revision) ||
        snapshot.planner_revision < 1
    ) {
        return false;
    }
    const validLifecycleInstant = (value) =>
        isCanonicalInstant(value) ||
        (allowSymbolic && isApplyTransactionTimeV1(value));
    if (
        !validLifecycleInstant(snapshot.completed_at) ||
        !validLifecycleInstant(snapshot.archived_at)
    ) {
        return false;
    }
    return (
        (snapshot.status === Task.STATUS.DONE) ===
        (snapshot.completed_at !== null)
    );
}

function validFullBlockSnapshot(before) {
    return (
        isPlainRecord(before) &&
        hasExactKeys(before, BLOCK_BEFORE_KEYS) &&
        isPersistedUid(before.task_uid) &&
        ['task', 'fixed_event', 'rest'].includes(before.kind) &&
        isCanonicalInstant(before.start_at, { nullable: false }) &&
        isCanonicalInstant(before.end_at, { nullable: false }) &&
        ['scheduled', 'cancelled'].includes(before.state) &&
        (before.outcome === null ||
            ['done', 'not_done'].includes(before.outcome)) &&
        ['flexible', 'protected', 'locked'].includes(before.lock_policy) &&
        ['default', 'muted'].includes(before.notification_mode) &&
        isCanonicalInstant(before.reminder_for_start_at) &&
        isCanonicalInstant(before.reminder_due_at) &&
        [
            'not_eligible',
            'muted',
            'pending',
            'attempting',
            'sent',
            'failed',
        ].includes(before.reminder_status) &&
        (before.reminder_attempt_id === null ||
            typeof before.reminder_attempt_id === 'string') &&
        isCanonicalInstant(before.reminder_attempting_at) &&
        isCanonicalInstant(before.reminder_attempted_at) &&
        (before.reminder_failure_reason === null ||
            typeof before.reminder_failure_reason === 'string') &&
        isCanonicalInstant(before.cancelled_at)
    );
}

function validBlockBefore(before) {
    return (
        validFullBlockSnapshot(before) &&
        before.state === 'scheduled' &&
        before.cancelled_at === null
    );
}

function validBlockCancelAfter(after, { allowSymbolic = false } = {}) {
    return (
        isPlainRecord(after) &&
        hasExactKeys(after, BLOCK_CANCEL_AFTER_KEYS) &&
        after.state === 'cancelled' &&
        after.outcome === null &&
        (isCanonicalInstant(after.cancelled_at, { nullable: false }) ||
            (allowSymbolic && isApplyTransactionTimeV1(after.cancelled_at))) &&
        after.reminder_for_start_at === null &&
        after.reminder_due_at === null &&
        after.reminder_status === 'not_eligible' &&
        after.reminder_attempt_id === null &&
        after.reminder_attempting_at === null &&
        after.reminder_attempted_at === null &&
        after.reminder_failure_reason === null
    );
}

function validCondition(condition, uid) {
    return (
        isPlainRecord(condition) &&
        hasExactKeys(condition, ['choice_key', 'equals']) &&
        condition.choice_key === uid &&
        condition.equals === 'cancel'
    );
}

function validateLifecycleBlockEffect(effect, { allowSymbolic = false } = {}) {
    if (
        !isPlainRecord(effect) ||
        !hasExactKeys(effect, LIFECYCLE_BLOCK_EFFECT_KEYS) ||
        effect.type !== 'block_cancel' ||
        effect.target_type !== 'schedule_block' ||
        !UUID_V4.test(effect.uid ?? '') ||
        effect.expected_revision !== null ||
        !isCasInteger(effect.expected_version) ||
        !validBlockBefore(effect.before) ||
        !validBlockCancelAfter(effect.after, { allowSymbolic }) ||
        effect.before.lock_policy === 'locked'
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (
        (effect.before.lock_policy === 'protected' &&
            !validCondition(effect.condition, effect.uid)) ||
        (effect.before.lock_policy === 'flexible' && effect.condition !== null)
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
}

function validateDirectBlockEffect(effect, { allowSymbolic = false } = {}) {
    if (
        !isPlainRecord(effect) ||
        !hasExactKeys(effect, BLOCK_EFFECT_KEYS) ||
        effect.type !== 'block_cancel' ||
        effect.target_type !== 'schedule_block' ||
        !UUID_V4.test(effect.uid ?? '') ||
        !isCasInteger(effect.expected_version) ||
        !validBlockBefore(effect.before) ||
        !validBlockCancelAfter(effect.after, { allowSymbolic })
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
}

function validateDirectPlannerBlockEffectForSelection(effect) {
    const directTypes = [
        'block_create',
        'block_move',
        'block_resize',
        'block_cancel',
        'block_restore',
        'block_outcome',
        'block_notification',
        'block_lock_change',
    ];
    if (
        !isPlainRecord(effect) ||
        !hasExactKeys(effect, BLOCK_EFFECT_KEYS) ||
        effect.target_type !== 'schedule_block' ||
        !directTypes.includes(effect.type) ||
        !UUID_V4.test(effect.uid ?? '') ||
        !isPlainRecord(effect.after) ||
        (effect.type === 'block_create'
            ? effect.expected_version !== null || effect.before !== null
            : !isCasInteger(effect.expected_version) ||
              !validFullBlockSnapshot(effect.before))
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (effect.type === 'block_cancel') {
        validateDirectBlockEffect(effect, { allowSymbolic: true });
    }
    try {
        assertSymbolicEffectTimestamps([effect]);
    } catch (_error) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
}

function validateRetainedBlockEffect(effect) {
    if (
        !isPlainRecord(effect) ||
        !hasExactKeys(effect, RETAINED_BLOCK_EFFECT_KEYS) ||
        effect.type !== 'block_retained' ||
        effect.target_type !== 'schedule_block' ||
        !UUID_V4.test(effect.uid ?? '') ||
        effect.expected_revision !== null ||
        !isCasInteger(effect.expected_version) ||
        !validBlockBefore(effect.before) ||
        effect.before.lock_policy !== 'locked' ||
        !equalJson(effect.before, effect.after) ||
        effect.condition !== null ||
        effect.reason !== 'locked'
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
}

function validateTaskEffectEnvelope(effect, { allowSymbolic = false } = {}) {
    if (
        !isPlainRecord(effect) ||
        !hasExactKeys(effect, TASK_EFFECT_KEYS) ||
        !['task_create', 'task_update', 'task_lifecycle'].includes(
            effect.type
        ) ||
        effect.target_type !== 'task' ||
        !isPersistedUid(effect.uid) ||
        effect.expected_version !== null ||
        !validTaskSnapshot(effect.after, { allowSymbolic })
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (effect.type === 'task_create') {
        if (
            !UUID_V4.test(effect.uid) ||
            effect.expected_revision !== null ||
            effect.before !== null
        ) {
            throw new PlannerError(422, 'INVALID_EFFECT');
        }
    } else if (
        !isCasInteger(effect.expected_revision) ||
        !validTaskSnapshot(effect.before)
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
}

function validateProtectedOptions(protectedOptions) {
    if (!isPlainRecord(protectedOptions)) {
        throw new PlannerError(422, 'INVALID_PROTECTED_CHOICES');
    }
    for (const [uid, option] of Object.entries(protectedOptions)) {
        if (
            !UUID_V4.test(uid) ||
            !isPlainRecord(option) ||
            !hasExactKeys(option, ['expected_version', 'choices']) ||
            !isCasInteger(option.expected_version) ||
            !Array.isArray(option.choices) ||
            option.choices.length !== 2 ||
            option.choices[0] !== 'keep' ||
            option.choices[1] !== 'cancel'
        ) {
            throw new PlannerError(422, 'INVALID_PROTECTED_CHOICES');
        }
    }
}

function selectProtectedEffects({
    effects: inputEffects,
    protectedOptions: inputProtectedOptions,
    protectedChoices: inputProtectedChoices,
}) {
    const effects = snapshotJson(inputEffects, 'INVALID_EFFECTS');
    const protectedOptions = snapshotJson(
        inputProtectedOptions,
        'INVALID_PROTECTED_CHOICES'
    );
    const protectedChoices = snapshotJson(
        inputProtectedChoices ?? {},
        'INVALID_PROTECTED_CHOICES'
    );
    if (!Array.isArray(effects) || !isPlainRecord(protectedChoices)) {
        throw new PlannerError(422, 'INVALID_PROTECTED_CHOICES');
    }
    validateProtectedOptions(protectedOptions);
    const optionKeys = Object.keys(protectedOptions).sort(compareText);
    const choiceKeys = Object.keys(protectedChoices).sort(compareText);
    if (!equalStringArrays(optionKeys, choiceKeys)) {
        throw new PlannerError(422, 'INVALID_PROTECTED_CHOICES');
    }
    for (const key of optionKeys) {
        if (!['keep', 'cancel'].includes(protectedChoices[key])) {
            throw new PlannerError(422, 'INVALID_PROTECTED_CHOICE');
        }
    }

    const seenProtected = new Set();
    const seenTargets = new Set();
    for (const effect of effects) {
        const targetKey = `${effect.target_type ?? ''}\u0000${effect.uid ?? ''}`;
        if (seenTargets.has(targetKey)) {
            throw new PlannerError(422, 'INVALID_EFFECTS');
        }
        seenTargets.add(targetKey);
        if (effect.type === 'block_retained') {
            validateRetainedBlockEffect(effect);
        } else if (
            effect.type === 'block_cancel' &&
            hasExactKeys(effect, LIFECYCLE_BLOCK_EFFECT_KEYS)
        ) {
            validateLifecycleBlockEffect(effect, { allowSymbolic: true });
            if (effect.condition) {
                const option = protectedOptions[effect.uid];
                if (
                    !option ||
                    option.expected_version !== effect.expected_version ||
                    seenProtected.has(effect.uid)
                ) {
                    throw new PlannerError(422, 'INVALID_PROTECTED_CHOICES');
                }
                seenProtected.add(effect.uid);
            }
        } else if (effect.target_type === 'schedule_block') {
            validateDirectPlannerBlockEffectForSelection(effect);
        } else {
            validateTaskEffectEnvelope(effect, { allowSymbolic: true });
        }
    }
    if (!equalStringArrays([...seenProtected].sort(compareText), optionKeys)) {
        throw new PlannerError(422, 'INVALID_PROTECTED_CHOICES');
    }

    return deepFreeze(
        effects.filter((effect) => {
            if (effect.type === 'block_retained') return false;
            if (!effect.condition) return true;
            return protectedChoices[effect.uid] === 'cancel';
        })
    );
}

function changedTaskFields(before, after) {
    return TASK_SNAPSHOT_KEYS.filter(
        (field) => field !== 'planner_revision'
    ).filter((field) => !equalJson(before[field], after[field]));
}

function normalizedMutableOperation({ effect, principal }) {
    const operation = {
        type: effect.type,
        uid: effect.uid,
        ...(effect.type === 'task_create'
            ? { expected_absent: true }
            : { expected_revision: effect.expected_revision }),
    };
    const fields =
        effect.type === 'task_create'
            ? TASK_MUTATION_FIELDS
            : changedTaskFields(effect.before, effect.after).filter((field) =>
                  TASK_MUTATION_FIELDS.includes(field)
              );
    for (const field of fields) operation[field] = effect.after[field];
    const normalized = normalizeOperation(operation, {
        actorKind: principal.kind,
        ownerTimeZone: principal.ownerTimeZone,
    });
    for (const field of fields) {
        const expected =
            field === 'tag_names'
                ? [...normalized[field]].sort(compareText)
                : normalized[field];
        if (!equalJson(expected, effect.after[field])) {
            throw new PlannerError(422, 'INVALID_EFFECT');
        }
    }
    return normalized;
}

function inferLifecycleOperation(effect) {
    const changed = changedTaskFields(effect.before, effect.after);
    if (changed.length === 0) throw new PlannerError(422, 'INVALID_EFFECT');
    if (changed.some((field) => TASK_MUTATION_FIELDS.includes(field))) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    if (
        effect.before.archived_at === null &&
        isCanonicalInstant(effect.after.archived_at, { nullable: false }) &&
        effect.before.status === effect.after.status &&
        effect.before.completed_at === effect.after.completed_at &&
        equalStringArrays(changed, ['archived_at'])
    ) {
        return { action: 'archive', requirePlanningActive: false };
    }
    if (
        isCanonicalInstant(effect.before.archived_at, { nullable: false }) &&
        effect.after.archived_at === null &&
        effect.before.status === effect.after.status &&
        effect.before.completed_at === effect.after.completed_at &&
        equalStringArrays(changed, ['archived_at'])
    ) {
        return { action: 'reactivate', requirePlanningActive: true };
    }
    const state = STATUS_TO_PUBLIC_STATE[effect.after.status];
    if (
        !state ||
        effect.before.archived_at !== null ||
        effect.after.archived_at !== null ||
        !changed.includes('status') ||
        changed.some((field) => !['status', 'completed_at'].includes(field)) ||
        (effect.after.status === Task.STATUS.DONE
            ? !isCanonicalInstant(effect.after.completed_at, {
                  nullable: false,
              })
            : effect.after.completed_at !== null)
    ) {
        throw new PlannerError(422, 'INVALID_EFFECT');
    }
    return {
        action: 'set_state',
        state,
        requirePlanningActive: ['open', 'waiting'].includes(state),
    };
}

function validateTaskEffectSemantics(effect, principal) {
    validateTaskEffectEnvelope(effect);
    if (effect.type === 'task_create') {
        if (
            effect.after.status !== Task.STATUS.NOT_STARTED ||
            effect.after.completed_at !== null ||
            effect.after.archived_at !== null
        ) {
            throw new PlannerError(422, 'INVALID_EFFECT');
        }
        const operation = normalizedMutableOperation({ effect, principal });
        return {
            operation,
            requirePlanningActive: true,
            eventType: 'created',
        };
    }
    if (effect.type === 'task_update') {
        const changed = changedTaskFields(effect.before, effect.after);
        if (
            effect.before.archived_at !== null ||
            effect.after.archived_at !== null ||
            changed.length === 0 ||
            changed.some((field) => !TASK_MUTATION_FIELDS.includes(field))
        ) {
            throw new PlannerError(422, 'INVALID_EFFECT');
        }
        const operation = normalizedMutableOperation({ effect, principal });
        return {
            operation,
            requirePlanningActive: true,
            eventType: 'status_changed',
        };
    }

    const lifecycle = inferLifecycleOperation(effect);
    const operation = normalizeOperation(
        {
            type: 'task_lifecycle',
            uid: effect.uid,
            expected_revision: effect.expected_revision,
            action: lifecycle.action,
            ...(lifecycle.action === 'set_state'
                ? { state: lifecycle.state }
                : {}),
        },
        {
            actorKind: principal.kind,
            ownerTimeZone: principal.ownerTimeZone,
        }
    );
    const eventType =
        lifecycle.action === 'archive'
            ? 'archived'
            : lifecycle.action === 'reactivate'
              ? 'restored'
              : lifecycle.state === 'done'
                ? 'completed'
                : 'status_changed';
    return {
        operation,
        requirePlanningActive: lifecycle.requirePlanningActive,
        eventType,
    };
}

async function resolvePlannerTags({ ownerUserId, tagNames, transaction }) {
    const names = normalizePlannerTagNames(tagNames);
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId < 1) {
        throw new PlannerError(422, 'INVALID_OWNER_USER_ID');
    }
    const tags = [];
    for (const name of names) {
        let tag = await Tag.findOne({
            where: { user_id: ownerUserId, name },
            transaction,
        });
        if (!tag) {
            try {
                tag = await Tag.create(
                    { user_id: ownerUserId, name },
                    { transaction }
                );
            } catch (error) {
                if (!(error instanceof UniqueConstraintError)) throw error;
                tag = await Tag.findOne({
                    where: { user_id: ownerUserId, name },
                    transaction,
                });
                if (!tag) throw error;
            }
        }
        tags.push(tag);
    }
    return tags;
}

function taskValues(after, linkIds) {
    return {
        name: after.name,
        note: after.note,
        priority: after.priority,
        due_date: after.due_date,
        defer_until: after.defer_until,
        estimated_minutes: after.estimated_minutes,
        status: after.status,
        completed_at: after.completed_at,
        archived_at: after.archived_at,
        parent_task_id: linkIds.parent_task_id,
        project_id: linkIds.project_id,
        goal_id: linkIds.goal_id,
        area_id: linkIds.area_id,
    };
}

async function preflightTaskEffect({
    effect,
    semantics,
    principal,
    transaction,
}) {
    let current = null;
    if (effect.type === 'task_create') {
        const existing = await Task.findOne({
            attributes: ['id'],
            where: { uid: effect.uid },
            transaction,
        });
        if (existing) throw new PlannerError(409, 'PRECONDITION_CHANGED');
    } else {
        current = await findTaskByUid({
            ownerUserId: principal.userId,
            taskUid: effect.uid,
            transaction,
            includeArchived: true,
        });
        if (
            !current ||
            Number(current.planner_revision) !== effect.expected_revision
        ) {
            throw new PlannerError(412, 'STALE_VERSION');
        }
        let currentSnapshot = taskSnapshot(current);
        if (current.parent_task_id != null && !current.ParentTask) {
            const hiddenParent = await Task.findOne({
                where: {
                    id: current.parent_task_id,
                    user_id: principal.userId,
                },
                transaction,
            });
            if (!hiddenParent)
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            currentSnapshot = taskSnapshot({
                ...current.get({ plain: true }),
                parent_task_uid: hiddenParent.uid,
                Project: current.Project,
                Goal: current.Goal,
                Area: current.Area,
                Tags: current.Tags,
            });
        }
        if (!equalJson(currentSnapshot, effect.before)) {
            throw new PlannerError(409, 'PRECONDITION_CHANGED');
        }
        if (effect.type === 'task_update' && current.archived_at != null) {
            throw new PlannerError(409, 'TASK_ARCHIVED');
        }
    }

    const operationWithLinks = {
        ...semantics.operation,
        ...Object.fromEntries(
            LINK_FIELDS.map((field) => [field, effect.after[field]])
        ),
    };
    const links = await resolveTaskLinks({
        operation: operationWithLinks,
        currentTask: current,
        ownerUserId: principal.userId,
        transaction,
        requirePlanningActive: semantics.requirePlanningActive,
        finalArchivedAt: effect.after.archived_at,
    });
    return { current, links };
}

async function preflightBlockCancel({ effect, principal, transaction }) {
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
        throw new PlannerError(412, 'STALE_VERSION');
    }
    if (Number(current.version) !== effect.expected_version) {
        throw new PlannerError(412, 'STALE_VERSION');
    }
    if (
        !current.Task ||
        !equalJson(blockSnapshot(current, current.Task.uid), effect.before)
    ) {
        throw new PlannerError(409, 'PRECONDITION_CHANGED');
    }
    if (current.state !== 'scheduled') {
        throw new PlannerError(409, 'INVALID_BLOCK_STATE');
    }
    if (current.lock_policy === 'locked') {
        throw new PlannerError(403, 'LOCKED_BY_POLICY');
    }
    return current;
}

async function assertFinalTaskOverlay({ ordered, principal, transaction }) {
    const taskItems = ordered.filter((item) => item.kind === 'task');
    if (taskItems.length === 0) return;

    const finalTaskById = new Map();
    for (const item of taskItems) {
        const current = item.preflight.current;
        const finalTask = {
            ...(current?.get?.({ plain: true }) ?? {}),
            id: current?.id ?? `new:${item.effect.uid}`,
            uid: item.effect.uid,
            user_id: principal.userId,
            habit_mode: false,
            archived_at: item.effect.after.archived_at,
            ...item.preflight.links.ids,
        };
        finalTaskById.set(finalTask.id, finalTask);
        item.finalTask = finalTask;
    }

    const persistedLoaders = buildPlannerLineageLoaders({
        ownerUserId: principal.userId,
        taskRows: [],
        transaction,
    });
    const loadParentById = async (id) =>
        finalTaskById.has(id)
            ? finalTaskById.get(id)
            : persistedLoaders.loadParentById(id);
    for (const item of taskItems) {
        await resolveEffectiveLineage({
            task: item.finalTask,
            ownerUserId: principal.userId,
            requirePlanningActive: item.semantics.requirePlanningActive,
            loadParentById,
            loadProjectById: persistedLoaders.loadProjectById,
            loadGoalById: persistedLoaders.loadGoalById,
            loadAreaById: persistedLoaders.loadAreaById,
        });
    }
}

async function applyOneTaskEffect({
    effect,
    semantics,
    preflight,
    principal,
    transaction,
}) {
    const { links } = preflight;
    let task;
    if (effect.type === 'task_create') {
        try {
            task = await Task.create(
                {
                    uid: effect.uid,
                    user_id: principal.userId,
                    habit_mode: false,
                    completion_based: false,
                    planner_revision: 1,
                    ...taskValues(effect.after, links.ids),
                },
                { transaction }
            );
        } catch (error) {
            if (error instanceof UniqueConstraintError) {
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            }
            throw error;
        }
    } else {
        await updateTaskCas({
            ownerUserId: principal.userId,
            taskUid: effect.uid,
            expectedRevision: effect.expected_revision,
            values: {
                ...taskValues(effect.after, links.ids),
                planner_revision: effect.expected_revision + 1,
            },
            transaction,
        });
        task = await findTaskByUid({
            ownerUserId: principal.userId,
            taskUid: effect.uid,
            transaction,
            includeArchived: true,
        });
    }

    const tagsChanged =
        effect.type === 'task_create'
            ? effect.after.tag_names.length > 0
            : !equalStringArrays(
                  effect.before.tag_names,
                  effect.after.tag_names
              );
    if (tagsChanged) {
        const tags = await resolvePlannerTags({
            ownerUserId: principal.userId,
            tagNames: effect.after.tag_names,
            transaction,
        });
        await task.setTags(tags, { transaction });
    }
    await logEvent({
        taskId: task.id,
        userId: principal.userId,
        eventType: semantics.eventType,
        oldValue: effect.before,
        newValue: effect.after,
        metadata: { source: 'life_planner', operation: effect.type },
        transaction,
    });
    return task;
}

function projectBlockCancelEffect(effect) {
    return deepFreeze({
        type: effect.type,
        target_type: effect.target_type,
        uid: effect.uid,
        expected_version: effect.expected_version,
        before: effect.before,
        after: effect.after,
    });
}

async function prepareTaskEffects({
    effects: inputEffects,
    actor,
    transaction,
}) {
    const principal = assertServiceActor(actor);
    assertActiveTransaction(transaction, 'INVALID_EFFECTS');
    const effects = snapshotJson(inputEffects, 'INVALID_EFFECTS');
    if (!Array.isArray(effects)) {
        throw new PlannerError(422, 'INVALID_EFFECTS');
    }
    const seenTargets = new Set();
    const prepared = effects.map((effect) => {
        const targetKey = `${effect.target_type ?? ''}\u0000${effect.uid ?? ''}`;
        if (seenTargets.has(targetKey)) {
            throw new PlannerError(422, 'INVALID_EFFECTS');
        }
        seenTargets.add(targetKey);
        if (effect.target_type === 'task') {
            return {
                effect,
                kind: 'task',
                semantics: validateTaskEffectSemantics(effect, principal),
            };
        }
        if (hasExactKeys(effect, LIFECYCLE_BLOCK_EFFECT_KEYS)) {
            validateLifecycleBlockEffect(effect);
        } else {
            validateDirectBlockEffect(effect);
        }
        return {
            effect,
            kind: 'block_cancel',
            projected: projectBlockCancelEffect(effect),
        };
    });
    const ordered = prepared.sort(
        (left, right) =>
            compareText(left.effect.target_type, right.effect.target_type) ||
            compareText(left.effect.uid, right.effect.uid) ||
            compareText(left.effect.type, right.effect.type)
    );
    for (const item of ordered) {
        item.preflight =
            item.kind === 'task'
                ? await preflightTaskEffect({
                      effect: item.effect,
                      semantics: item.semantics,
                      principal,
                      transaction,
                  })
                : await preflightBlockCancel({
                      effect: item.projected,
                      principal,
                      transaction,
                  });
    }
    await assertFinalTaskOverlay({ ordered, principal, transaction });
    return { principal, ordered };
}

async function preflightTaskEffects({ effects, actor, transaction }) {
    await prepareTaskEffects({ effects, actor, transaction });
}

async function applyTaskEffects({ effects: inputEffects, actor, transaction }) {
    const { principal, ordered } = await prepareTaskEffects({
        effects: inputEffects,
        actor,
        transaction,
    });
    const tasks = [];
    const blocks = [];
    for (const item of ordered) {
        if (item.kind === 'task') {
            tasks.push(
                await applyOneTaskEffect({
                    effect: item.effect,
                    semantics: item.semantics,
                    preflight: item.preflight,
                    principal,
                    transaction,
                })
            );
            continue;
        }
        blocks.push(
            await applyBlockEffect({
                effect: item.projected,
                actor: principal,
                transaction,
            })
        );
    }
    return Object.freeze({
        tasks: Object.freeze(tasks),
        blocks: Object.freeze(blocks),
    });
}

module.exports = {
    normalizePlannerTagNames,
    resolvePlannerTags,
    buildLifecycleStatePatch,
    previewTaskOperation,
    selectProtectedEffects,
    preflightTaskEffects,
    applyTaskEffects,
};

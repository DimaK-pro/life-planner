const { Op } = require('sequelize');
const {
    Task,
    ScheduleBlock,
    Project,
    Goal,
    Area,
    User,
} = require('../../../models');
const { PlannerError } = require('../domain/errors');
const { resolveEffectiveLineage } = require('../domain/lineage');
const {
    APPLY_TRANSACTION_TIME_V1,
    isApplyTransactionTimeV1,
    assertSymbolicEffectTimestamps,
} = require('../domain/effect-timestamps');
const { logEvent } = require('../../tasks/taskEventService');
const { normalizeSettingsAggregate } = require('../domain/settings');

const TASK_STATE = Object.freeze({
    open: Task.STATUS.NOT_STARTED,
    waiting: Task.STATUS.WAITING,
    done: Task.STATUS.DONE,
    cancelled: Task.STATUS.CANCELLED,
});
const OPEN_TASK_STATES = new Set([
    Task.STATUS.NOT_STARTED,
    Task.STATUS.IN_PROGRESS,
    Task.STATUS.WAITING,
    Task.STATUS.PLANNED,
]);
// Task 12 verifies lifecycle/recurrence storage separation byte-for-byte.
// prettier-ignore
const TASK_LIFECYCLE_STORAGE_FIELDS = Object.freeze([
    'status','completed_at','archived_at',
]);
const BLOCK_LIFECYCLE_STORAGE_FIELDS = Object.freeze([
    'state',
    'outcome',
    'cancelled_at',
    'reminder_status',
    'reminder_for_start_at',
    'reminder_due_at',
    'reminder_attempt_id',
    'reminder_attempting_at',
    'reminder_attempted_at',
    'reminder_failure_reason',
    'version',
]);
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const isoOrNull = (value) =>
    value == null ? null : new Date(value).toISOString();

function lifecycleTaskUid(operation) {
    return operation.type === 'recurrence_change'
        ? operation.task_uid
        : operation.uid;
}

function taskLifecycleBefore(task) {
    return {
        status: task.status,
        completed_at: isoOrNull(task.completed_at),
        archived_at: isoOrNull(task.archived_at),
        planner_revision: task.planner_revision,
    };
}

function blockImpactProjection(block, taskUid) {
    return {
        uid: block.uid,
        task_uid: taskUid,
        version: block.version,
        lock_policy: block.lock_policy,
        state: block.state,
        start_at: new Date(block.start_at).toISOString(),
        end_at: new Date(block.end_at).toISOString(),
    };
}

function cancelledBlockAfter(block) {
    return {
        state: 'cancelled',
        outcome: null,
        cancelled_at: APPLY_TRANSACTION_TIME_V1,
        reminder_status: 'not_eligible',
        reminder_for_start_at: null,
        reminder_due_at: null,
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
        version: block.version + 1,
    };
}

function taskEventDescriptor(effect) {
    if (effect.before.archived_at !== effect.after.archived_at)
        return {
            eventType: effect.after.archived_at ? 'archived' : 'restored',
            fieldName: 'status',
        };
    return {
        eventType:
            effect.after.status === Task.STATUS.DONE
                ? 'completed'
                : 'status_changed',
        fieldName: 'status',
    };
}

function overlayRow(rows, key, identity) {
    if (!rows) return undefined;
    const direct = rows instanceof Map ? rows.get(key) : rows[key];
    if (direct !== undefined) return direct;
    const values =
        rows instanceof Map ? [...rows.values()] : Object.values(rows);
    return values.find((row) => row?.[identity] === key);
}

async function createProgressivePlannerState({
    actor,
    operations,
    transaction,
}) {
    const [allTaskRows, areaRows, goalRows, projectRows, blockRows, user] =
        await Promise.all([
            Task.findAll({ where: { user_id: actor.userId }, transaction }),
            Area.findAll({ where: { user_id: actor.userId }, transaction }),
            Goal.findAll({ where: { user_id: actor.userId }, transaction }),
            Project.findAll({
                where: { user_id: actor.userId, is_template: false },
                transaction,
            }),
            ScheduleBlock.findAll({
                where: { user_id: actor.userId },
                transaction,
            }),
            User.findByPk(actor.userId, { transaction }),
        ]);
    if (!user || user.uid !== actor.ownerUid)
        throw new PlannerError(404, 'OWNER_NOT_FOUND');
    const areaUidById = new Map(areaRows.map((row) => [row.id, row.uid]));
    const goalUidById = new Map(goalRows.map((row) => [row.id, row.uid]));
    const projectUidById = new Map(projectRows.map((row) => [row.id, row.uid]));
    const taskUidById = new Map(allTaskRows.map((row) => [row.id, row.uid]));
    const plain = (row) => (row.get ? row.get({ plain: true }) : row);
    const normalizedLifePlanner = normalizeSettingsAggregate(user);
    const settingsPreimage = Object.freeze({
        ownerUid: actor.ownerUid,
        timezone: user.timezone,
        lifePlanner: normalizedLifePlanner,
    });
    const taskAncestry = new Map(
        allTaskRows.map((row) => [
            row.uid,
            {
                ...plain(row),
                parent_task_uid: taskUidById.get(row.parent_task_id) ?? null,
                project_uid: projectUidById.get(row.project_id) ?? null,
                goal_uid: goalUidById.get(row.goal_id) ?? null,
                area_uid: areaUidById.get(row.area_id) ?? null,
            },
        ])
    );
    const state = {
        ownerUser: user,
        tasks: new Map(
            [...taskAncestry].filter(([, row]) => row.habit_mode !== true)
        ),
        taskAncestry,
        lifecycleImpactedTaskUids: new Set(),
        scopes: {
            area: new Map(areaRows.map((row) => [row.uid, plain(row)])),
            goal: new Map(
                goalRows.map((row) => [
                    row.uid,
                    {
                        ...plain(row),
                        area_uid: areaUidById.get(row.area_id) ?? null,
                    },
                ])
            ),
            project: new Map(
                projectRows.map((row) => [
                    row.uid,
                    {
                        ...plain(row),
                        area_uid: areaUidById.get(row.area_id) ?? null,
                        goal_uid: goalUidById.get(row.goal_id) ?? null,
                    },
                ])
            ),
        },
        blocks: new Map(
            blockRows.map((row) => [
                row.uid,
                {
                    ...plain(row),
                    task_uid: taskUidById.get(row.task_id) ?? null,
                },
            ])
        ),
        settingsPreimage,
        settings: JSON.parse(JSON.stringify(normalizedLifePlanner)),
        settingsTimezone: user.timezone,
        normalizedSettingsOperations: [],
        settingsRefs: null,
        settingsOperationTypes: new Set(),
        settingsExpectedEtag: null,
        declaredAt: new Map(),
        effectOrder: new Map(),
        operationIndex: -1,
    };
    operations.forEach((operation, index) => {
        const declaration =
            operation.type === 'task_create'
                ? ['task', operation.uid]
                : operation.type === 'scope_create'
                  ? [operation.scope_type, operation.uid]
                  : operation.type === 'block_create'
                    ? ['block', operation.uid]
                    : null;
        if (declaration)
            state.declaredAt.set(declaration.join('\u0000'), index);
    });
    return state;
}

function stateMapFor(state, family) {
    if (family === 'task') return state.tasks;
    if (family === 'block') return state.blocks;
    return state.scopes[family];
}

function assertProgressiveReference({ state, family, uid }) {
    if (uid == null) return null;
    const current = stateMapFor(state, family).get(uid);
    if (current) return current;
    const declaredAt = state.declaredAt.get(`${family}\u0000${uid}`);
    if (declaredAt !== undefined && declaredAt > state.operationIndex) {
        throw new PlannerError(422, 'INVALID_BATCH_ORDER', {
            family,
            uid,
            required_before_index: state.operationIndex,
        });
    }
    return null;
}

function assertOperationReferencesAvailable({ state, operation }) {
    const target =
        operation.type === 'task_update' || operation.type === 'task_lifecycle'
            ? ['task', operation.uid]
            : operation.type === 'recurrence_change'
              ? ['task', operation.task_uid]
              : operation.type === 'scope_update' ||
                  operation.type === 'scope_lifecycle'
                ? [operation.scope_type, operation.uid]
                : operation.type.startsWith('block_') &&
                    operation.type !== 'block_create'
                  ? ['block', operation.uid]
                  : null;
    if (target)
        assertProgressiveReference({
            state,
            family: target[0],
            uid: target[1],
        });
    for (const [field, family] of [
        ['parent_task_uid', 'task'],
        ['task_uid', 'task'],
        ['project_uid', 'project'],
        ['goal_uid', 'goal'],
        ['area_uid', 'area'],
    ]) {
        if (Object.hasOwn(operation, field) && operation[field] !== null) {
            assertProgressiveReference({
                state,
                family,
                uid: operation[field],
            });
        }
    }
}

function advanceProgressivePlannerState({ state, actor, operation, effects }) {
    if (
        operation.type === 'agreement_ensure' &&
        operation.expected_pointer_absent === true
    ) {
        state.settings.agreements_note_uid = operation.note_uid;
    }
    const mapUidToId = (family, uid) => {
        if (uid == null) return null;
        const row =
            family === 'task'
                ? (state.tasks.get(uid) ?? state.taskAncestry?.get(uid))
                : state.scopes[family].get(uid);
        if (!row) throw new PlannerError(422, 'INVALID_BATCH_ORDER');
        return row.id ?? `proposed:${family}:${uid}`;
    };
    for (const effect of effects) {
        state.effectOrder.set(
            [effect.target_type, effect.uid, effect.type].join('\u0000'),
            state.operationIndex
        );
        if (effect.target_type === 'task') {
            const before = state.tasks.get(effect.uid) ?? {};
            const after = effect.after ?? {};
            const next = {
                ...before,
                ...after,
                id: before.id ?? `proposed:task:${effect.uid}`,
                uid: effect.uid,
                user_id: before.user_id ?? actor.userId,
                habit_mode: false,
                planner_revision:
                    after.planner_revision ??
                    (effect.expected_revision === null
                        ? 1
                        : effect.expected_revision + 1),
                status:
                    after.status ?? before.status ?? Task.STATUS.NOT_STARTED,
                expected_absent:
                    operation.type === 'task_create'
                        ? true
                        : before.expected_absent,
                archived_at: Object.hasOwn(after, 'archived_at')
                    ? after.archived_at
                    : (before.archived_at ?? null),
            };
            for (const [publicField, privateField, family] of [
                ['parent_task_uid', 'parent_task_id', 'task'],
                ['project_uid', 'project_id', 'project'],
                ['goal_uid', 'goal_id', 'goal'],
                ['area_uid', 'area_id', 'area'],
            ])
                if (Object.hasOwn(after, publicField)) {
                    next[privateField] = mapUidToId(family, after[publicField]);
                }
            state.tasks.set(effect.uid, next);
            state.taskAncestry.set(effect.uid, next);
        } else if (['area', 'goal', 'project'].includes(effect.target_type)) {
            const before =
                state.scopes[effect.target_type].get(effect.uid) ?? {};
            state.scopes[effect.target_type].set(effect.uid, {
                ...before,
                ...effect.after,
                id: before.id ?? `proposed:${effect.target_type}:${effect.uid}`,
                uid: effect.uid,
                user_id: before.user_id ?? actor.userId,
                expected_absent:
                    operation.type === 'scope_create'
                        ? true
                        : before.expected_absent,
                archived_at: Object.hasOwn(effect.after, 'archived_at')
                    ? effect.after.archived_at
                    : (before.archived_at ?? null),
            });
        } else if (effect.target_type === 'schedule_block') {
            const before = state.blocks.get(effect.uid) ?? {};
            if (effect.type === 'block_retained') continue;
            if (effect.condition) {
                state.blocks.set(effect.uid, {
                    ...before,
                    task_uid: effect.task_uid ?? before.task_uid,
                    condition: structuredClone(effect.condition),
                });
            } else {
                state.blocks.set(effect.uid, {
                    ...before,
                    ...effect.after,
                    uid: effect.uid,
                    task_uid:
                        effect.after.task_uid ??
                        effect.task_uid ??
                        before.task_uid,
                    condition: null,
                    expected_absent:
                        operation.type === 'block_create'
                            ? true
                            : before.expected_absent,
                });
            }
        }
    }
    return state;
}

async function assertLifecycleTaskEligible({
    actor,
    task,
    state = {},
    requirePlanningActive,
    transaction,
}) {
    const loadParentById = async (id) =>
        overlayRow(state.tasks, id, 'id') ??
        Task.findOne({ where: { id, user_id: actor.userId }, transaction });
    const loadScope = (scopeType, Model) => async (id) =>
        overlayRow(state.scopes?.[scopeType], id, 'id') ??
        Model.findOne({ where: { id, user_id: actor.userId }, transaction });
    return resolveEffectiveLineage({
        task,
        loadParentById,
        loadProjectById: loadScope('project', Project),
        loadGoalById: loadScope('goal', Goal),
        loadAreaById: loadScope('area', Area),
        ownerUserId: actor.userId,
        requirePlanningActive,
        transaction,
    });
}

async function collectOpenDescendantUids({
    actor,
    taskUid,
    state = {},
    transaction,
}) {
    const dbRows = await Task.findAll({
        where: { user_id: actor.userId },
        attributes: [
            'id',
            'uid',
            'parent_task_id',
            'status',
            'archived_at',
            'habit_mode',
        ],
        order: [['uid', 'ASC']],
        transaction,
    });
    const uidById = new Map(dbRows.map((row) => [row.id, row.uid]));
    const rowsByUid = new Map(
        dbRows.map((row) => [
            row.uid,
            {
                id: row.id,
                uid: row.uid,
                status: row.status,
                archived_at: row.archived_at,
                habit_mode: row.habit_mode,
                parent_task_uid: uidById.get(row.parent_task_id) ?? null,
            },
        ])
    );
    const ancestryEntries =
        state.taskAncestry instanceof Map
            ? [...state.taskAncestry.entries()]
            : Object.entries(state.taskAncestry || {});
    const publicEntries =
        state.tasks instanceof Map
            ? [...state.tasks.entries()]
            : Object.entries(state.tasks || {});
    const overlays = [...ancestryEntries, ...publicEntries];
    for (const [uid, patch] of overlays) {
        if (patch?.deleted === true) rowsByUid.delete(uid);
        else
            rowsByUid.set(uid, {
                ...(rowsByUid.get(uid) || { uid }),
                ...patch,
            });
    }
    const children = new Map();
    for (const row of rowsByUid.values()) {
        if (row.parent_task_uid == null) continue;
        const siblings = children.get(row.parent_task_uid) || [];
        siblings.push(row);
        children.set(row.parent_task_uid, siblings);
    }
    for (const siblings of children.values())
        siblings.sort((left, right) => compareText(left.uid, right.uid));
    const seen = new Set([taskUid]);
    const openUids = [];
    const visit = (parentUid) => {
        for (const child of children.get(parentUid) || []) {
            if (seen.has(child.uid))
                throw new PlannerError(422, 'INVALID_LINEAGE');
            seen.add(child.uid);
            if (
                child.habit_mode !== true &&
                child.archived_at == null &&
                OPEN_TASK_STATES.has(child.status)
            )
                openUids.push(child.uid);
            visit(child.uid);
        }
    };
    visit(taskUid);
    return openUids.sort(compareText);
}

function isTerminalTaskOperation(operation) {
    return (
        operation.type === 'task_lifecycle' &&
        (operation.action === 'archive' ||
            (operation.action === 'set_state' &&
                ['done', 'cancelled'].includes(operation.state)))
    );
}

async function buildLifecycleImpact({
    actor,
    operations,
    state = {},
    transactionNowMs,
    transaction,
}) {
    const candidates = operations.filter(
        (operation) =>
            isTerminalTaskOperation(operation) ||
            (operation.type === 'recurrence_change' &&
                operation.action === 'stop')
    );
    if (candidates.length === 0) {
        return { impacts: [], effects: [], protected_options: {} };
    }
    const targetUids = [...new Set(candidates.map(lifecycleTaskUid))].sort(
        compareText
    );
    const fromState = targetUids.map((uid) =>
        overlayRow(state.tasks, uid, 'uid')
    );
    const missingUids = targetUids.filter((_uid, index) => !fromState[index]);
    const loaded =
        missingUids.length === 0
            ? []
            : await Task.findAll({
                  where: {
                      user_id: actor.userId,
                      uid: { [Op.in]: missingUids },
                  },
                  transaction,
              });
    const loadedByUid = new Map(loaded.map((row) => [row.uid, row]));
    const tasks = targetUids
        .map((uid, index) => fromState[index] ?? loadedByUid.get(uid))
        .filter(Boolean);
    if (tasks.length !== targetUids.length)
        throw new PlannerError(404, 'TASK_NOT_FOUND');
    const taskByUid = new Map(tasks.map((task) => [task.uid, task]));
    const changedUids = new Set(
        candidates
            .filter((operation) => {
                const task = taskByUid.get(lifecycleTaskUid(operation));
                if (operation.type === 'recurrence_change')
                    return task.recurrence_type !== 'none';
                if (operation.action === 'archive')
                    return task.archived_at == null;
                return task.status !== TASK_STATE[operation.state];
            })
            .map(lifecycleTaskUid)
    );
    if (changedUids.size === 0) {
        return { impacts: [], effects: [], protected_options: {} };
    }
    const changedTasks = tasks.filter((task) => changedUids.has(task.uid));
    const taskUidById = new Map(
        changedTasks
            .filter(({ id }) => id != null)
            .map((row) => [row.id, row.uid])
    );
    const persistedBlocks =
        taskUidById.size === 0
            ? []
            : await ScheduleBlock.findAll({
                  where: {
                      user_id: actor.userId,
                      task_id: { [Op.in]: [...taskUidById.keys()] },
                  },
                  order: [['uid', 'ASC']],
                  transaction,
              });
    const blockByUid = new Map(
        persistedBlocks.map((row) => [
            row.uid,
            {
                ...(row.get ? row.get({ plain: true }) : row),
                task_uid: taskUidById.get(row.task_id),
            },
        ])
    );
    const overlays =
        state.blocks instanceof Map
            ? state.blocks.values()
            : Object.values(state.blocks || {});
    for (const row of overlays)
        if (changedUids.has(row.task_uid) && row.expected_absent !== true) {
            blockByUid.set(row.uid, {
                ...(blockByUid.get(row.uid) || {}),
                ...row,
            });
        }
    const blocks = [...blockByUid.values()]
        .filter((row) => row.state === 'scheduled')
        .sort((left, right) => compareText(left.uid, right.uid));
    const impacts = blocks
        .filter((block) => Date.parse(block.start_at) > transactionNowMs)
        .map((block) => blockImpactProjection(block, block.task_uid));
    const protected_options = {};
    const effects = [];
    for (const block of blocks.filter(
        (row) => Date.parse(row.start_at) > transactionNowMs
    )) {
        if (block.lock_policy === 'locked') {
            const before = blockImpactProjection(block, block.task_uid);
            effects.push({
                type: 'block_retained',
                target_type: 'schedule_block',
                lifecycle_impact: true,
                uid: block.uid,
                task_uid: block.task_uid,
                expected_version: block.version,
                before,
                after: before,
                reason: 'locked',
                condition: null,
            });
            continue;
        }
        if (block.lock_policy === 'protected') {
            protected_options[block.uid] = {
                expected_version: block.version,
                choices: ['keep', 'cancel'],
            };
        }
        effects.push({
            type: 'block_cancel',
            target_type: 'schedule_block',
            uid: block.uid,
            lifecycle_impact: true,
            task_uid: block.task_uid,
            expected_version: block.version,
            before: blockImpactProjection(block, block.task_uid),
            after: cancelledBlockAfter(block),
            condition:
                block.lock_policy === 'protected'
                    ? { choice_key: block.uid, equals: 'cancel' }
                    : null,
        });
    }
    assertSymbolicEffectTimestamps(effects);
    return { impacts, effects, protected_options };
}

async function previewTaskLifecycle({
    actor,
    operation,
    state = {},
    transaction,
    transactionNowMs,
}) {
    if (operation.type !== 'task_lifecycle') {
        throw new PlannerError(422, 'INVALID_TASK_LIFECYCLE');
    }
    const task =
        overlayRow(state.tasks, operation.uid, 'uid') ??
        (await Task.findOne({
            where: { uid: operation.uid, user_id: actor.userId },
            transaction,
        }));
    if (!task) throw new PlannerError(404, 'TASK_NOT_FOUND');
    if (task.planner_revision !== operation.expected_revision) {
        throw new PlannerError(412, 'STALE_VERSION');
    }
    const archived = task.archived_at != null;
    if (archived && operation.action !== 'reactivate') {
        if (operation.action === 'archive') return [];
        throw new PlannerError(422, 'ARCHIVED_TASK_READ_ONLY');
    }
    const requirePlanningActive =
        operation.action === 'reactivate' ||
        (operation.action === 'set_state' &&
            ['open', 'waiting'].includes(operation.state));
    const eligibilityTask =
        operation.action === 'reactivate'
            ? {
                  ...(task.get ? task.get({ plain: true }) : task),
                  archived_at: null,
              }
            : task;
    await assertLifecycleTaskEligible({
        actor,
        task: eligibilityTask,
        state,
        requirePlanningActive,
        transaction,
    });
    const before = taskLifecycleBefore(task);
    let after;
    if (operation.action === 'archive') {
        if (task.archived_at) return [];
        after = {
            ...before,
            archived_at: APPLY_TRANSACTION_TIME_V1,
            planner_revision: before.planner_revision + 1,
        };
    } else if (operation.action === 'reactivate') {
        if (!task.archived_at) return [];
        after = {
            ...before,
            archived_at: null,
            planner_revision: before.planner_revision + 1,
        };
    } else if (
        operation.action === 'set_state' &&
        Object.hasOwn(TASK_STATE, operation.state)
    ) {
        const status = TASK_STATE[operation.state];
        if (task.status === status) return [];
        after = {
            ...before,
            status,
            completed_at:
                operation.state === 'done' ? APPLY_TRANSACTION_TIME_V1 : null,
            planner_revision: before.planner_revision + 1,
        };
    } else {
        throw new PlannerError(422, 'INVALID_TASK_LIFECYCLE');
    }
    const effect = {
        type: 'task_lifecycle',
        target_type: 'task',
        uid: task.uid,
        expected_revision: operation.expected_revision,
        before,
        after,
        condition: null,
    };
    if (isTerminalTaskOperation(operation)) {
        effect.open_descendant_uids = [];
    }
    assertSymbolicEffectTimestamps([effect]);
    return [effect];
}

async function applyLifecycleEffects({
    actor,
    effects,
    state = {},
    transaction,
    transactionNowMs,
}) {
    if (!Number.isSafeInteger(transactionNowMs))
        throw new PlannerError(500, 'TRANSACTION_CLOCK_REQUIRED');
    const applied = [];
    for (const effect of effects) {
        if (effect.type === 'block_retained') continue;
        if (effect.target_type === 'task') {
            if (effect.type !== 'task_lifecycle')
                throw new PlannerError(422, 'UNKNOWN_OPERATION');
            if (
                [effect.after.completed_at, effect.after.archived_at].some(
                    isApplyTransactionTimeV1
                )
            )
                throw new Error('UNMATERIALIZED_EFFECT');
            const current = await Task.findOne({
                where: { uid: effect.uid, user_id: actor.userId },
                transaction,
            });
            if (
                !current ||
                current.planner_revision !== effect.expected_revision
            )
                throw new PlannerError(412, 'STALE_VERSION');
            if (Object.hasOwn(effect, 'open_descendant_uids')) {
                const currentOpenDescendants = await collectOpenDescendantUids({
                    actor,
                    taskUid: current.uid,
                    state,
                    transaction,
                });
                if (
                    !sameArray(
                        effect.open_descendant_uids,
                        currentOpenDescendants
                    )
                )
                    throw new PlannerError(409, 'PREVIEW_CHANGED');
            }
            // Task 12 verifies the reopen predicate byte-for-byte.
            // prettier-ignore
            const reopens = effect.before.status !== effect.after.status &&
                [Task.STATUS.NOT_STARTED, Task.STATUS.WAITING].includes(
                    effect.after.status
                );
            const reactivates =
                effect.before.archived_at != null &&
                effect.after.archived_at == null;
            const eligibilityTask = reactivates
                ? { ...current.get({ plain: true }), archived_at: null }
                : current;
            await assertLifecycleTaskEligible({
                actor,
                task: eligibilityTask,
                state,
                requirePlanningActive: reopens || reactivates,
                transaction,
            });
            const values = Object.fromEntries(
                TASK_LIFECYCLE_STORAGE_FIELDS.filter((key) =>
                    Object.hasOwn(effect.after, key)
                ).map((key) => [key, effect.after[key]])
            );
            const [changed] = await Task.update(
                { ...values, planner_revision: effect.expected_revision + 1 },
                {
                    where: {
                        uid: effect.uid,
                        user_id: actor.userId,
                        planner_revision: effect.expected_revision,
                    },
                    transaction,
                    silent: true,
                }
            );
            if (changed !== 1) throw new PlannerError(412, 'STALE_VERSION');
            const row = await Task.findOne({
                where: { uid: effect.uid, user_id: actor.userId },
                transaction,
            });
            const descriptor = taskEventDescriptor(effect);
            await logEvent({
                taskId: row.id,
                userId: actor.userId,
                eventType: descriptor.eventType,
                fieldName: descriptor.fieldName,
                oldValue: effect.before,
                newValue: taskLifecycleBefore(row),
                metadata: { source: 'life_planner' },
                transaction,
            });
            applied.push({ ...effect, after: taskLifecycleBefore(row) });
            continue;
        }
        if (isApplyTransactionTimeV1(effect.after.cancelled_at)) {
            throw new Error('UNMATERIALIZED_EFFECT');
        }
        const blockValues = Object.fromEntries(
            BLOCK_LIFECYCLE_STORAGE_FIELDS.filter((key) =>
                Object.hasOwn(effect.after, key)
            ).map((key) => [key, effect.after[key]])
        );
        const [changed] = await ScheduleBlock.update(blockValues, {
            where: {
                uid: effect.uid,
                user_id: actor.userId,
                version: effect.expected_version,
                state: 'scheduled',
            },
            transaction,
        });
        if (changed !== 1) throw new PlannerError(412, 'STALE_VERSION');
        applied.push(effect);
    }
    return applied;
}

function validateProtectedChoices({
    impact,
    protectedOptions,
    protectedChoices,
}) {
    const choices = protectedChoices ?? {};
    const rows = new Map(impact.impacts.map((row) => [row.uid, row]));
    const supplied = Object.keys(choices).sort(compareText);
    if (supplied.some((uid) => rows.get(uid)?.lock_policy === 'locked')) {
        throw new PlannerError(403, 'LOCKED_BY_POLICY');
    }
    const expected = Object.keys(protectedOptions).sort(compareText);
    if (!sameArray(expected, supplied)) {
        throw new PlannerError(422, 'PROTECTED_CONFIRMATION_REQUIRED');
    }
    if (
        supplied.some(
            (uid) => choices[uid] !== 'keep' && choices[uid] !== 'cancel'
        )
    ) {
        throw new PlannerError(422, 'INVALID_PROTECTED_CHOICE');
    }
}

function sameArray(left, right) {
    return (
        left.length === right.length &&
        left.every((value, index) => value === right[index])
    );
}

function resolveConditionalLifecycleEffects({ effects, protectedChoices }) {
    return effects.flatMap((effect) => {
        if (effect.type === 'block_retained') return [];
        if (effect.condition === null || effect.condition === undefined)
            return [effect];
        if (
            Object.keys(effect.condition).sort().join(',') !==
                'choice_key,equals' ||
            effect.condition.choice_key !== effect.uid ||
            effect.condition.equals !== 'cancel'
        ) {
            throw new Error('INVALID_CONDITIONAL_EFFECT');
        }
        if (protectedChoices[effect.uid] === 'keep') return [];
        if (protectedChoices[effect.uid] !== 'cancel') {
            throw new Error('INVALID_PROTECTED_CHOICE');
        }
        const { condition: _condition, ...unconditional } = effect;
        return [unconditional];
    });
}

module.exports = {
    createProgressivePlannerState,
    assertProgressiveReference,
    assertOperationReferencesAvailable,
    advanceProgressivePlannerState,
    buildLifecycleImpact,
    collectOpenDescendantUids,
    validateProtectedChoices,
    resolveConditionalLifecycleEffects,
    previewTaskLifecycle,
    applyLifecycleEffects,
};

'use strict';
const {
    Area,
    Goal,
    Project,
    Task,
    ScheduleBlock,
    User,
} = require('../../../models');
const { PlannerError } = require('../domain/errors');
const {
    SCOPE_MUTABLE_FIELDS,
    scopeProjection,
    computeScopeEtag,
    normalizeScopeOperation,
    assertGoalHorizonInvariant,
} = require('../domain/scopes');
const {
    APPLY_TRANSACTION_TIME_V1,
    isApplyTransactionTimeV1,
} = require('../domain/effect-timestamps');
const SCOPE_MODEL = Object.freeze({ area: Area, goal: Goal, project: Project });
function scopeIncludes(scopeType) {
    if (scopeType === 'goal')
        return [
            {
                model: Area,
                attributes: ['id', 'uid', 'archived_at'],
                required: false,
            },
        ];
    if (scopeType === 'project')
        return [
            {
                model: Area,
                attributes: ['id', 'uid', 'archived_at'],
                required: false,
            },
            {
                model: Goal,
                as: 'Goal',
                attributes: ['id', 'uid', 'status', 'archived_at'],
                required: false,
            },
        ];
    return [];
}
async function findOwnedScope(
    userId,
    scopeType,
    uid,
    transaction,
    lock = undefined
) {
    const Model = SCOPE_MODEL[scopeType];
    if (!Model) throw new PlannerError(422, 'INVALID_SCOPE_TYPE');
    const row = await Model.findOne({
        where: { uid, user_id: userId },
        include: scopeIncludes(scopeType),
        transaction,
        lock,
    });
    if (!row || (scopeType === 'project' && row.is_template))
        throw new PlannerError(404, 'NOT_FOUND');
    return row;
}
async function assertOwnedScopeAbsent(_userId, scopeType, uid, transaction) {
    const Model = SCOPE_MODEL[scopeType];
    if (!Model) throw new PlannerError(422, 'INVALID_SCOPE_TYPE');
    if (await Model.findOne({ where: { uid }, transaction }))
        throw new PlannerError(409, 'UID_EXISTS');
}
function normalizedScopePatch(operation) {
    const normalized = normalizeScopeOperation(operation);
    return Object.fromEntries(
        SCOPE_MUTABLE_FIELDS[normalized.scope_type]
            .filter((field) => Object.hasOwn(normalized, field))
            .map((field) => [field, normalized[field]])
    );
}
function normalizeCreateProjection(operation) {
    const patch = normalizedScopePatch(operation);
    const defaults =
        operation.scope_type === 'area'
            ? {
                  uid: operation.uid,
                  name: patch.name,
                  description: null,
                  color: null,
                  archived_at: null,
              }
            : operation.scope_type === 'goal'
              ? {
                    uid: operation.uid,
                    title: patch.title,
                    why: null,
                    horizon: 'season',
                    strategy_horizon_years: null,
                    target_date: null,
                    area_uid: null,
                    color: null,
                    status: 'active',
                    archived_at: null,
                }
              : {
                    uid: operation.uid,
                    name: patch.name,
                    description: null,
                    priority: null,
                    due_date_at: null,
                    area_uid: null,
                    goal_uid: null,
                    color: null,
                    status: 'not_started',
                    archived_at: null,
                };
    const after = { ...defaults, ...patch };
    if (operation.scope_type === 'goal' && after.strategy_horizon_years != null)
        after.horizon = 'year';
    if (operation.scope_type === 'goal') assertGoalHorizonInvariant(after);
    return after;
}
async function activeAncestor({
    Model,
    actor,
    uid,
    state,
    scopeType,
    transaction,
}) {
    if (uid == null) return null;
    const overlay = state?.scopes?.[scopeType];
    const overlaid = overlay instanceof Map ? overlay.get(uid) : overlay?.[uid];
    if (overlaid) {
        if (overlaid.user_id !== actor.userId || overlaid.archived_at !== null)
            throw new PlannerError(422, 'INACTIVE_SCOPE_ANCESTOR');
        if (Number.isSafeInteger(overlaid.id)) return overlaid;
        return (
            (await Model.findOne({
                where: { uid, user_id: actor.userId, archived_at: null },
                transaction,
            })) ?? overlaid
        );
    }
    const row = await Model.findOne({
        where: { uid, user_id: actor.userId, archived_at: null },
        transaction,
    });
    if (!row) throw new PlannerError(422, 'INACTIVE_SCOPE_ANCESTOR');
    return row;
}
async function assertFinalScopeAncestorsActive({
    actor,
    scopeType,
    row,
    state,
    transaction,
}) {
    const area =
        scopeType === 'area'
            ? null
            : await activeAncestor({
                  Model: Area,
                  actor,
                  uid: row.area_uid,
                  state,
                  scopeType: 'area',
                  transaction,
              });
    const goal =
        scopeType !== 'project'
            ? null
            : await activeAncestor({
                  Model: Goal,
                  actor,
                  uid: row.goal_uid,
                  state,
                  scopeType: 'goal',
                  transaction,
              });
    return { area, goal };
}
async function storagePatch({
    actor,
    scopeType,
    projection,
    state,
    transaction,
}) {
    const values = Object.fromEntries(
        SCOPE_MUTABLE_FIELDS[scopeType]
            .filter(
                (field) =>
                    !['area_uid', 'goal_uid'].includes(field) &&
                    Object.hasOwn(projection, field)
            )
            .map((field) => [field, projection[field]])
    );
    const ancestors = await assertFinalScopeAncestorsActive({
        actor,
        scopeType,
        row: projection,
        state,
        transaction,
    });
    if (scopeType !== 'area') values.area_id = ancestors.area?.id ?? null;
    if (scopeType === 'project') {
        values.goal_id = ancestors.goal?.id ?? null;
        values.is_template = false;
    }
    return values;
}
async function insertOwnedScope(actor, scopeType, after, state, transaction) {
    const Model = SCOPE_MODEL[scopeType];
    const values = await storagePatch({
        actor,
        scopeType,
        projection: after,
        state,
        transaction,
    });
    const row = await Model.create(
        { uid: after.uid, user_id: actor.userId, ...values },
        { transaction }
    );
    await row.reload({
        include: scopeIncludes(scopeType),
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    return {
        type: 'scope_create',
        target_type: scopeType,
        uid: after.uid,
        expected_absent: true,
        before: null,
        after: {
            ...scopeProjection(scopeType, row),
            etag: computeScopeEtag({
                ownerUid: actor.ownerUid,
                scopeType,
                row,
            }),
        },
    };
}
async function previewScopeMutation({
    actor,
    operation,
    state = {},
    transaction,
}) {
    if (operation.type === 'scope_create') {
        await assertOwnedScopeAbsent(
            actor.userId,
            operation.scope_type,
            operation.uid,
            transaction
        );
        const after = normalizeCreateProjection(operation);
        await assertFinalScopeAncestorsActive({
            actor,
            scopeType: operation.scope_type,
            row: after,
            state,
            transaction,
        });
        return {
            type: 'scope_create',
            target_type: operation.scope_type,
            uid: operation.uid,
            expected_absent: true,
            before: null,
            after,
        };
    }
    const row = await findOwnedScope(
        actor.userId,
        operation.scope_type,
        operation.uid,
        transaction
    );
    if (row.archived_at !== null)
        throw new PlannerError(422, 'ARCHIVED_SCOPE_READ_ONLY');
    if (
        computeScopeEtag({
            ownerUid: actor.ownerUid,
            scopeType: operation.scope_type,
            row,
        }) !== operation.expected_etag
    )
        throw new PlannerError(412, 'STALE_VERSION');
    const patch = normalizedScopePatch(operation);
    if (operation.scope_type === 'goal' && patch.strategy_horizon_years != null)
        patch.horizon = 'year';
    const before = scopeProjection(operation.scope_type, row);
    const after = { ...before, ...patch };
    if (operation.scope_type === 'goal') assertGoalHorizonInvariant(after);
    if (
        operation.scope_type === 'goal' &&
        after.strategy_horizon_years == null &&
        Object.hasOwn(state.settings?.goal_cadences ?? {}, operation.uid)
    ) {
        throw new PlannerError(422, 'INVALID_SETTINGS');
    }
    await assertFinalScopeAncestorsActive({
        actor,
        scopeType: operation.scope_type,
        row: after,
        state,
        transaction,
    });
    return {
        type: 'scope_update',
        target_type: operation.scope_type,
        uid: operation.uid,
        expected_etag: operation.expected_etag,
        before,
        after,
    };
}
async function applyScopeMutationEffect({
    actor,
    effect,
    state = {},
    transaction,
    transactionNowMs,
}) {
    if (!Number.isSafeInteger(transactionNowMs))
        throw new PlannerError(500, 'TRANSACTION_CLOCK_REQUIRED');
    if (effect.expected_absent) {
        await assertOwnedScopeAbsent(
            actor.userId,
            effect.target_type,
            effect.uid,
            transaction
        );
        return insertOwnedScope(
            actor,
            effect.target_type,
            effect.after,
            state,
            transaction
        );
    }
    const row = await findOwnedScope(
        actor.userId,
        effect.target_type,
        effect.uid,
        transaction,
        transaction.LOCK.UPDATE
    );
    if (
        computeScopeEtag({
            ownerUid: actor.ownerUid,
            scopeType: effect.target_type,
            row,
        }) !== effect.expected_etag
    )
        throw new PlannerError(412, 'STALE_VERSION');
    const values = await storagePatch({
        actor,
        scopeType: effect.target_type,
        projection: effect.after,
        state,
        transaction,
    });
    await row.update(values, { transaction });
    await row.reload({
        include: scopeIncludes(effect.target_type),
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    return {
        ...effect,
        after: {
            ...scopeProjection(effect.target_type, row),
            etag: computeScopeEtag({
                ownerUid: actor.ownerUid,
                scopeType: effect.target_type,
                row,
            }),
        },
    };
}
const OPEN_TASK_STATUSES = new Set([
    Task.STATUS.NOT_STARTED,
    Task.STATUS.IN_PROGRESS,
    Task.STATUS.WAITING,
    Task.STATUS.PLANNED,
]);

function overlayRows(rows, overlay) {
    const result = new Map(
        rows.map((row) => {
            const value = row.get ? row.get({ plain: true }) : row;
            return [value.uid, value];
        })
    );
    const entries =
        overlay instanceof Map
            ? [...overlay.entries()]
            : Object.entries(overlay || {});
    for (const [uid, patch] of entries) {
        if (patch?.deleted === true) result.delete(uid);
        else result.set(uid, { ...(result.get(uid) || { uid }), ...patch });
    }
    return [...result.values()];
}

function addRhythmAreaPaths(rows, targetUid, path, output) {
    if (!Array.isArray(rows)) return;
    rows.forEach((row, index) => {
        if (row?.primary_area_uid === targetUid)
            output.push(`${path}[${index}].primary_area_uid`);
    });
}

function settingsReferencePaths(settings, scopeType, targetUid) {
    const root = '$.ui_settings.life_planner';
    const output = [];
    if (scopeType === 'area') {
        if (Object.hasOwn(settings?.area_balance_targets ?? {}, targetUid))
            output.push(`${root}.area_balance_targets.${targetUid}`);
        addRhythmAreaPaths(
            settings?.weekly_rhythm,
            targetUid,
            `${root}.weekly_rhythm`,
            output
        );
        addRhythmAreaPaths(
            settings?.active_mode?.rhythm_override,
            targetUid,
            `${root}.active_mode.rhythm_override`,
            output
        );
        addRhythmAreaPaths(
            settings?.today_override?.rhythm_override,
            targetUid,
            `${root}.today_override.rhythm_override`,
            output
        );
    }
    if (
        scopeType === 'goal' &&
        Object.hasOwn(settings?.goal_cadences ?? {}, targetUid)
    ) {
        output.push(`${root}.goal_cadences.${targetUid}`);
    }
    return output;
}

async function collectScopeArchiveBlockers({
    actor,
    scopeType,
    scopeUid,
    transactionNowMs,
    state = {},
    transaction,
}) {
    if (!Number.isSafeInteger(transactionNowMs))
        throw new PlannerError(500, 'TRANSACTION_CLOCK_REQUIRED');
    const [areaRows, goalRows, projectRows, taskRows, blockRows, user] =
        await Promise.all([
            Area.findAll({ where: { user_id: actor.userId }, transaction }),
            Goal.findAll({ where: { user_id: actor.userId }, transaction }),
            Project.findAll({
                where: { user_id: actor.userId, is_template: false },
                transaction,
            }),
            Task.findAll({ where: { user_id: actor.userId }, transaction }),
            ScheduleBlock.findAll({
                where: { user_id: actor.userId, state: 'scheduled' },
                transaction,
            }),
            User.findByPk(actor.userId, { transaction }),
        ]);
    const areas = overlayRows(areaRows, state.scopes?.area);
    const areaUidById = new Map(
        areas.filter(({ id }) => id).map(({ id, uid }) => [id, uid])
    );
    const goals = overlayRows(
        goalRows.map((row) => ({
            ...row.get({ plain: true }),
            area_uid: areaUidById.get(row.area_id) ?? null,
        })),
        state.scopes?.goal
    );
    const goalUidById = new Map(
        goals.filter(({ id }) => id).map(({ id, uid }) => [id, uid])
    );
    const projects = overlayRows(
        projectRows.map((row) => ({
            ...row.get({ plain: true }),
            area_uid: areaUidById.get(row.area_id) ?? null,
            goal_uid: goalUidById.get(row.goal_id) ?? null,
        })),
        state.scopes?.project
    );
    const projectUidById = new Map(
        projects.filter(({ id }) => id).map(({ id, uid }) => [id, uid])
    );
    const goalByUid = new Map(goals.map((row) => [row.uid, row]));
    const projectByUid = new Map(projects.map((row) => [row.uid, row]));
    const taskUidById = new Map(taskRows.map((row) => [row.id, row.uid]));
    let tasks = overlayRows(
        taskRows.map((row) => ({
            ...row.get({ plain: true }),
            parent_task_uid: taskUidById.get(row.parent_task_id) ?? null,
            area_uid: areaUidById.get(row.area_id) ?? null,
            goal_uid: goalUidById.get(row.goal_id) ?? null,
            project_uid: projectUidById.get(row.project_id) ?? null,
        })),
        state.taskAncestry
    );
    tasks = overlayRows(tasks, state.tasks);
    const taskByUid = new Map(tasks.map((row) => [row.uid, row]));
    const blocks = overlayRows(
        blockRows.map((row) => ({
            ...row.get({ plain: true }),
            task_uid: taskUidById.get(row.task_id) ?? null,
        })),
        state.blocks
    );

    function resolveEffectiveTaskLineage(task) {
        const chain = [];
        const visited = new Set();
        for (
            let cursor = task;
            cursor;
            cursor = cursor.parent_task_uid
                ? taskByUid.get(cursor.parent_task_uid)
                : null
        ) {
            if (visited.has(cursor.uid))
                throw new PlannerError(500, 'CORRUPT_TASK_CYCLE', {
                    task_uids: [...visited, cursor.uid].sort((left, right) =>
                        left < right ? -1 : left > right ? 1 : 0
                    ),
                });
            visited.add(cursor.uid);
            chain.push(cursor);
        }
        const nearest = (field) => {
            const source = chain.find((row) => row[field] != null);
            return source
                ? {
                      uid: source[field],
                      inherited_from_task_uid:
                          source.uid === task.uid ? null : source.uid,
                  }
                : null;
        };
        const project = nearest('project_uid');
        const projectRow = project ? projectByUid.get(project.uid) : null;
        const explicitGoal = nearest('goal_uid');
        const goalUid = explicitGoal?.uid ?? projectRow?.goal_uid ?? null;
        const goalRow = goalUid ? goalByUid.get(goalUid) : null;
        const explicitArea = nearest('area_uid');
        const areaUid =
            explicitArea?.uid ??
            projectRow?.area_uid ??
            goalRow?.area_uid ??
            null;
        return {
            project,
            goal: goalUid
                ? {
                      uid: goalUid,
                      inherited_from_task_uid:
                          explicitGoal?.inherited_from_task_uid ??
                          project?.inherited_from_task_uid ??
                          null,
                  }
                : null,
            area: areaUid
                ? {
                      uid: areaUid,
                      inherited_from_task_uid:
                          explicitArea?.inherited_from_task_uid ??
                          explicitGoal?.inherited_from_task_uid ??
                          project?.inherited_from_task_uid ??
                          null,
                  }
                : null,
        };
    }

    function taskIsInside(task) {
        const effective = resolveEffectiveTaskLineage(task);
        if (scopeType === 'project') return effective.project?.uid === scopeUid;
        if (scopeType === 'goal') return effective.goal?.uid === scopeUid;
        return effective.area?.uid === scopeUid;
    }

    const insideTasks = tasks.filter(
        (row) => row.habit_mode !== true && taskIsInside(row)
    );
    const insideTaskUids = new Set(insideTasks.map(({ uid }) => uid));
    const childScopeUids =
        scopeType === 'project'
            ? []
            : scopeType === 'area'
              ? [
                    ...goals.filter(
                        (row) =>
                            row.area_uid === scopeUid &&
                            row.archived_at === null
                    ),
                    ...projects.filter(
                        (row) =>
                            (row.area_uid ??
                                goalByUid.get(row.goal_uid)?.area_uid ??
                                null) === scopeUid && row.archived_at === null
                    ),
                ].map(({ uid }) => uid)
              : projects
                    .filter(
                        (row) =>
                            row.goal_uid === scopeUid &&
                            row.archived_at === null
                    )
                    .map(({ uid }) => uid);
    const taskUids = insideTasks
        .filter(
            (row) =>
                row.archived_at === null && OPEN_TASK_STATUSES.has(row.status)
        )
        .map(({ uid }) => uid);
    const relevantBlocks = blocks.filter(
        (row) =>
            insideTaskUids.has(row.task_uid) &&
            row.state === 'scheduled' &&
            Date.parse(row.end_at) > transactionNowMs
    );
    const blockUids = relevantBlocks
        .filter((row) => row.condition == null)
        .map(({ uid }) => uid);
    const conditionalBlockUids = relevantBlocks
        .filter(
            (row) =>
                row.condition?.equals === 'cancel' &&
                row.condition?.choice_key === row.uid
        )
        .map(({ uid }) => uid);
    const settingsPaths = settingsReferencePaths(
        state.settings ?? user?.ui_settings?.life_planner ?? {},
        scopeType,
        scopeUid
    );
    const sortedUnique = (values) =>
        [...new Set(values)].sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0
        );
    return {
        child_scope_uids: sortedUnique(childScopeUids),
        task_uids: sortedUnique(taskUids),
        block_uids: sortedUnique(blockUids),
        conditional_block_uids: sortedUnique(conditionalBlockUids),
        settings_paths: sortedUnique(settingsPaths),
    };
}

function hasScopeBlockers(blockers) {
    return [
        'child_scope_uids',
        'task_uids',
        'block_uids',
        'settings_paths',
    ].some((key) => blockers[key].length > 0);
}

function assertScopeEtag(actor, scopeType, scope, expectedEtag) {
    if (
        computeScopeEtag({
            ownerUid: actor.ownerUid,
            scopeType,
            row: scope,
        }) !== expectedEtag
    )
        throw new PlannerError(412, 'STALE_VERSION');
}

function lifecycleEffect(actor, scope, scopeType, archivedAt) {
    const before = scopeProjection(scopeType, scope);
    return {
        type: 'scope_lifecycle',
        target_type: scopeType,
        uid: scope.uid,
        expected_etag: computeScopeEtag({
            ownerUid: actor.ownerUid,
            scopeType,
            row: scope,
        }),
        before,
        after: { ...before, archived_at: archivedAt },
    };
}

async function previewScopeLifecycle({
    actor,
    operation,
    state,
    transaction,
    transactionNowMs,
}) {
    const scope = await findOwnedScope(
        actor.userId,
        operation.scope_type,
        operation.uid,
        transaction
    );
    assertScopeEtag(
        actor,
        operation.scope_type,
        scope,
        operation.expected_etag
    );
    if (operation.action === 'reactivate') {
        if (scope.archived_at === null) return null;
        await assertFinalScopeAncestorsActive({
            actor,
            scopeType: operation.scope_type,
            row: scopeProjection(operation.scope_type, scope),
            state,
            transaction,
        });
        return lifecycleEffect(actor, scope, operation.scope_type, null);
    }
    if (operation.action !== 'archive')
        throw new PlannerError(422, 'INVALID_SCOPE_ACTION');
    if (scope.archived_at !== null) return null;
    const blockers = await collectScopeArchiveBlockers({
        actor,
        scopeType: operation.scope_type,
        scopeUid: operation.uid,
        transactionNowMs,
        state,
        transaction,
    });
    if (hasScopeBlockers(blockers))
        throw new PlannerError(422, 'SCOPE_NOT_EMPTY', blockers);
    return {
        ...lifecycleEffect(
            actor,
            scope,
            operation.scope_type,
            APPLY_TRANSACTION_TIME_V1
        ),
        required_protected_choice_uids: blockers.conditional_block_uids,
    };
}

async function applyScopeEffect({
    actor,
    effect,
    state,
    transaction,
    transactionNowMs,
}) {
    if (effect.type !== 'scope_lifecycle') {
        return applyScopeMutationEffect({
            actor,
            effect,
            state,
            transaction,
            transactionNowMs,
        });
    }
    if (isApplyTransactionTimeV1(effect.after.archived_at))
        throw new Error('UNMATERIALIZED_EFFECT');
    const scope = await findOwnedScope(
        actor.userId,
        effect.target_type,
        effect.uid,
        transaction,
        transaction.LOCK.UPDATE
    );
    if (
        computeScopeEtag({
            ownerUid: actor.ownerUid,
            scopeType: effect.target_type,
            row: scope,
        }) !== effect.expected_etag
    ) {
        throw new PlannerError(412, 'STALE_VERSION');
    }
    if (effect.after.archived_at !== null) {
        const blockers = await collectScopeArchiveBlockers({
            actor,
            scopeType: effect.target_type,
            scopeUid: effect.uid,
            transactionNowMs,
            state,
            transaction,
        });
        if (hasScopeBlockers(blockers))
            throw new PlannerError(422, 'SCOPE_NOT_EMPTY', blockers);
    }
    await scope.update(
        { archived_at: effect.after.archived_at },
        { transaction }
    );
    await scope.reload({
        include: scopeIncludes(effect.target_type),
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    return {
        ...effect,
        after: {
            ...scopeProjection(effect.target_type, scope),
            etag: computeScopeEtag({
                ownerUid: actor.ownerUid,
                scopeType: effect.target_type,
                row: scope,
            }),
        },
    };
}
module.exports = {
    scopeIncludes,
    findOwnedScope,
    previewScopeMutation,
    previewScopeLifecycle,
    collectScopeArchiveBlockers,
    applyScopeMutationEffect,
    applyScopeEffect,
};

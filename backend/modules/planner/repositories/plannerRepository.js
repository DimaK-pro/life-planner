'use strict';

const { types } = require('node:util');
const { Op, fn, col, where } = require('sequelize');
const {
    Task,
    Project,
    Goal,
    Area,
    Tag,
    ScheduleBlock,
} = require('../../../models');
const { PlannerError } = require('../domain/errors');
const { buildOrdinaryTaskWhere } = require('../domain/archiveFilter');
const { ACTIVE_TASK_STATUSES } = require('../domain/lifecycleState');
const { isPaymentTask } = require('../services/paymentDeadlineService');

const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_PERSISTED_UID_LENGTH = 255;
const MAX_LOOKUP_MATCHES = 50;
const MAX_TASK_DEPTH = 100;
const MAX_FOUR_DIGIT_INSTANT_MS = Date.parse('9999-12-31T23:59:59.999Z');

const TASK_CONTEXT_ATTRIBUTES = Object.freeze([
    'id',
    'uid',
    'name',
    'note',
    'status',
    'priority',
    'due_date',
    'defer_until',
    'estimated_minutes',
    'archived_at',
    'completed_at',
    'planner_revision',
    'parent_task_id',
    'project_id',
    'goal_id',
    'area_id',
    'user_id',
    'habit_mode',
]);
const PARENT_TASK_ATTRIBUTES = Object.freeze([
    'id',
    'uid',
    'parent_task_id',
    'project_id',
    'goal_id',
    'area_id',
    'user_id',
    'habit_mode',
    'archived_at',
]);

function assertOwnerUserId(ownerUserId) {
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId < 1) {
        throw new PlannerError(422, 'INVALID_OWNER_USER_ID');
    }
    return ownerUserId;
}

function assertNativeTaskUid(taskUid) {
    if (
        typeof taskUid !== 'string' ||
        taskUid.length < 1 ||
        taskUid.length > MAX_PERSISTED_UID_LENGTH
    ) {
        throw new PlannerError(422, 'INVALID_UID', { field: 'task_uid' });
    }
    return taskUid;
}

function assertUuidV4(value, field = 'block_uid') {
    if (typeof value !== 'string' || !UUID_V4.test(value)) {
        throw new PlannerError(422, 'INVALID_UUID', { field });
    }
    return value;
}

function assertBoolean(value, field) {
    if (typeof value !== 'boolean') {
        throw new PlannerError(422, 'INVALID_BOOLEAN', { field });
    }
    return value;
}

function assertCasInteger(value, field) {
    if (
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value >= Number.MAX_SAFE_INTEGER
    ) {
        throw new PlannerError(422, 'INVALID_INTEGER', { field });
    }
    return value;
}

function snapshotUpdateValues(values) {
    if (
        values === null ||
        typeof values !== 'object' ||
        types.isProxy(values) ||
        Array.isArray(values)
    ) {
        throw new PlannerError(422, 'INVALID_UPDATE_VALUES');
    }
    const prototype = Object.getPrototypeOf(values);
    if (prototype !== Object.prototype && prototype !== null) {
        throw new PlannerError(422, 'INVALID_UPDATE_VALUES');
    }

    const snapshot = {};
    for (const key of Reflect.ownKeys(values)) {
        const descriptor = Object.getOwnPropertyDescriptor(values, key);
        if (
            typeof key !== 'string' ||
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            throw new PlannerError(422, 'INVALID_UPDATE_VALUES');
        }
        snapshot[key] = descriptor.value;
    }
    return snapshot;
}

function assertNoReservedUpdates(values, reserved) {
    for (const field of reserved) {
        if (Object.hasOwn(values, field)) {
            throw new PlannerError(422, 'RESERVED_UPDATE_FIELD', { field });
        }
    }
}

function instantMilliseconds(value, field) {
    const milliseconds =
        value instanceof Date
            ? value.getTime()
            : typeof value === 'string'
              ? Date.parse(value)
              : Number.NaN;
    if (!Number.isFinite(milliseconds)) {
        throw new PlannerError(422, 'INVALID_INSTANT', { field });
    }
    return milliseconds;
}

function assertRange(startAt, endAt) {
    const start = instantMilliseconds(startAt, 'start_at');
    const end = instantMilliseconds(endAt, 'end_at');
    if (start >= end) throw new PlannerError(422, 'INVALID_BLOCK_RANGE');
}

function compareUid(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}

function taskIncludesForOwner(ownerUserId) {
    assertOwnerUserId(ownerUserId);
    return Object.freeze([
        {
            model: Task,
            as: 'ParentTask',
            required: false,
            where: { user_id: ownerUserId, habit_mode: false },
            attributes: PARENT_TASK_ATTRIBUTES,
        },
        {
            model: Project,
            required: false,
            where: { user_id: ownerUserId, is_template: false },
            attributes: [
                'id',
                'uid',
                'user_id',
                'goal_id',
                'area_id',
                'is_template',
                'archived_at',
            ],
        },
        {
            model: Goal,
            as: 'Goal',
            required: false,
            where: { user_id: ownerUserId },
            attributes: ['id', 'uid', 'user_id', 'area_id', 'archived_at'],
        },
        {
            model: Area,
            required: false,
            where: { user_id: ownerUserId },
            attributes: ['id', 'uid', 'user_id', 'archived_at'],
        },
        {
            model: Tag,
            required: false,
            where: { user_id: ownerUserId },
            through: { attributes: [] },
            attributes: ['name'],
        },
    ]);
}

function hasAllowedProject(task, ownerUserId) {
    if (task.project_id == null) return true;
    return Boolean(
        task.Project &&
            task.Project.user_id === ownerUserId &&
            task.Project.is_template === false
    );
}

function isVisibleOrdinaryTask(task, ownerUserId) {
    return Boolean(
        task &&
            task.user_id === ownerUserId &&
            task.habit_mode === false &&
            hasAllowedProject(task, ownerUserId)
    );
}

async function findTaskByUid({
    ownerUserId,
    taskUid,
    transaction,
    includeArchived = false,
}) {
    assertOwnerUserId(ownerUserId);
    assertNativeTaskUid(taskUid);
    assertBoolean(includeArchived, 'include_archived');

    const row = await Task.findOne({
        where: buildOrdinaryTaskWhere({
            ownerUserId,
            archive: includeArchived ? 'all' : 'active',
            extra: { uid: taskUid },
        }),
        include: taskIncludesForOwner(ownerUserId),
        transaction,
    });
    return isVisibleOrdinaryTask(row, ownerUserId) ? row : null;
}

function blockTaskInclude(ownerUserId) {
    return {
        model: Task,
        as: 'Task',
        required: true,
        where: buildOrdinaryTaskWhere({
            ownerUserId,
            archive: 'all',
        }),
        attributes: TASK_CONTEXT_ATTRIBUTES,
        include: taskIncludesForOwner(ownerUserId),
    };
}

async function findBlockByUid({ ownerUserId, blockUid, transaction }) {
    assertOwnerUserId(ownerUserId);
    assertUuidV4(blockUid);

    const row = await ScheduleBlock.findOne({
        where: { user_id: ownerUserId, uid: blockUid },
        include: [blockTaskInclude(ownerUserId)],
        transaction,
    });
    return row && isVisibleOrdinaryTask(row.Task, ownerUserId) ? row : null;
}

async function findOverlappingBlocks({
    ownerUserId,
    startAt,
    endAt,
    excludeBlockUid = null,
    transaction,
}) {
    assertOwnerUserId(ownerUserId);
    assertRange(startAt, endAt);
    if (excludeBlockUid !== null) assertUuidV4(excludeBlockUid);

    const blockWhere = {
        user_id: ownerUserId,
        state: 'scheduled',
        start_at: { [Op.lt]: endAt },
        end_at: { [Op.gt]: startAt },
    };
    if (excludeBlockUid !== null) {
        blockWhere.uid = { [Op.ne]: excludeBlockUid };
    }

    const rows = await ScheduleBlock.findAll({
        where: blockWhere,
        transaction,
    });
    return rows.sort((left, right) => compareUid(left.uid, right.uid));
}

async function updateTaskCas({
    ownerUserId,
    taskUid,
    expectedRevision,
    values,
    transaction,
}) {
    assertOwnerUserId(ownerUserId);
    assertNativeTaskUid(taskUid);
    assertCasInteger(expectedRevision, 'expected_revision');
    const updateValues = snapshotUpdateValues(values);
    assertNoReservedUpdates(updateValues, [
        'id',
        'uid',
        'user_id',
        'habit_mode',
    ]);

    const [count] = await Task.update(updateValues, {
        where: {
            user_id: ownerUserId,
            uid: taskUid,
            planner_revision: expectedRevision,
            habit_mode: false,
        },
        transaction,
    });
    if (count !== 1) throw new PlannerError(412, 'STALE_VERSION');
}

async function updateBlockCas({
    ownerUserId,
    blockUid,
    expectedVersion,
    values,
    transaction,
}) {
    assertOwnerUserId(ownerUserId);
    assertUuidV4(blockUid);
    assertCasInteger(expectedVersion, 'expected_version');
    const updateValues = snapshotUpdateValues(values);
    assertNoReservedUpdates(updateValues, ['id', 'uid', 'user_id']);

    const [count] = await ScheduleBlock.update(updateValues, {
        where: {
            user_id: ownerUserId,
            uid: blockUid,
            version: expectedVersion,
        },
        transaction,
    });
    if (count !== 1) throw new PlannerError(412, 'STALE_VERSION');
}

function assertSeedRows(seedRows, ownerUserId) {
    if (!Array.isArray(seedRows)) {
        throw new PlannerError(422, 'INVALID_LINEAGE');
    }
    for (const row of seedRows) {
        if (
            !row ||
            !Number.isSafeInteger(row.id) ||
            row.id < 1 ||
            !isVisibleOrdinaryTask(row, ownerUserId)
        ) {
            throw new PlannerError(422, 'INVALID_LINEAGE');
        }
    }
}

function assertAncestorClosure(seedRows, byId) {
    for (const seedRow of seedRows) {
        const visited = new Set();
        let cursor = seedRow;
        let depth = 0;

        while (cursor != null) {
            depth += 1;
            if (depth > MAX_TASK_DEPTH || visited.has(cursor.id)) {
                throw new PlannerError(422, 'INVALID_LINEAGE');
            }
            visited.add(cursor.id);

            if (cursor.parent_task_id == null) break;
            if (
                !Number.isSafeInteger(cursor.parent_task_id) ||
                cursor.parent_task_id < 1
            ) {
                throw new PlannerError(422, 'INVALID_LINEAGE');
            }
            cursor = byId.get(cursor.parent_task_id);
            if (!cursor) throw new PlannerError(422, 'INVALID_LINEAGE');
        }
    }
}

async function loadOwnerTaskAncestry({ ownerUserId, seedRows, transaction }) {
    assertOwnerUserId(ownerUserId);
    assertSeedRows(seedRows, ownerUserId);

    const byId = new Map(seedRows.map((row) => [row.id, row]));
    let frontier = seedRows
        .filter((row) => row.parent_task_id != null)
        .map((row) => row.parent_task_id);
    const queried = new Set();

    for (let depth = 0; frontier.length > 0; depth += 1) {
        if (depth >= MAX_TASK_DEPTH) {
            throw new PlannerError(422, 'INVALID_LINEAGE');
        }
        const ids = [...new Set(frontier.filter((id) => !byId.has(id)))];
        if (ids.length === 0) break;
        if (
            ids.some(
                (id) => !Number.isSafeInteger(id) || id < 1 || queried.has(id)
            )
        ) {
            throw new PlannerError(422, 'INVALID_LINEAGE');
        }
        ids.forEach((id) => queried.add(id));

        const rows = await Task.findAll({
            where: { user_id: ownerUserId, id: { [Op.in]: ids } },
            include: taskIncludesForOwner(ownerUserId),
            transaction,
        });
        if (
            rows.length !== ids.length ||
            rows.some(
                (row) =>
                    row.user_id !== ownerUserId ||
                    row.Project?.is_template === true
            )
        ) {
            throw new PlannerError(422, 'INVALID_LINEAGE');
        }
        rows.forEach((row) => byId.set(row.id, row));
        frontier = rows
            .filter((row) => row.parent_task_id != null)
            .map((row) => row.parent_task_id);
    }

    assertAncestorClosure(seedRows, byId);

    return [...byId.values()].sort((left, right) =>
        compareUid(left.uid, right.uid)
    );
}

async function appendAncestors(input) {
    return (await loadOwnerTaskAncestry(input)).filter(
        (row) => row.habit_mode !== true
    );
}

async function listPlannerContextRows({
    calendarUids = null,
    ownerUserId,
    startAt,
    endAt,
    transaction,
}) {
    assertOwnerUserId(ownerUserId);
    assertRange(startAt, endAt);
    const startMilliseconds = instantMilliseconds(startAt, 'start_at');
    const endMilliseconds = instantMilliseconds(endAt, 'end_at');

    const activeRows = await Task.findAll({
        where: buildOrdinaryTaskWhere({
            ownerUserId,
            extra: {
                [Op.or]: [
                    {
                        status: { [Op.in]: ACTIVE_TASK_STATUSES },
                        ...(calendarUids === null
                            ? {}
                            : {
                                  [Op.or]: [
                                      { due_date: { [Op.ne]: null } },
                                      { defer_until: { [Op.ne]: null } },
                                      { recurrence_type: { [Op.ne]: 'none' } },
                                      { priority: 2 },
                                      { uid: { [Op.in]: calendarUids } },
                                  ],
                              }),
                    },
                    {
                        status: Task.STATUS.DONE,
                        due_date: { [Op.gte]: startAt, [Op.lt]: endAt },
                    },
                ],
            },
        }),
        include: taskIncludesForOwner(ownerUserId),
        transaction,
    });
    const active = activeRows.filter(
        (task) =>
            isVisibleOrdinaryTask(task, ownerUserId) &&
            (task.status !== Task.STATUS.DONE || isPaymentTask(task))
    );

    const blockWhere = {
        user_id: ownerUserId,
        state: { [Op.in]: ScheduleBlock.STATES },
        end_at: { [Op.gt]: startAt },
    };
    if (endMilliseconds <= MAX_FOUR_DIGIT_INSTANT_MS) {
        blockWhere.start_at = { [Op.lt]: endAt };
    }

    const blockRows = await ScheduleBlock.findAll({
        where: blockWhere,
        include: [blockTaskInclude(ownerUserId)],
        transaction,
    });
    const blocks = blockRows
        .filter(
            (block) =>
                isVisibleOrdinaryTask(block.Task, ownerUserId) &&
                instantMilliseconds(block.start_at, 'start_at') <
                    endMilliseconds &&
                instantMilliseconds(block.end_at, 'end_at') > startMilliseconds
        )
        .sort((left, right) => compareUid(left.uid, right.uid));
    const referenced = blocks.map((block) => block.Task);
    const tasks = await appendAncestors({
        ownerUserId,
        seedRows: [...active, ...referenced],
        transaction,
    });

    return { tasks, blocks };
}

function assertScalarText(value) {
    if (typeof value !== 'string') {
        throw new PlannerError(422, 'INVALID_QUERY');
    }
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) {
                throw new PlannerError(422, 'INVALID_QUERY');
            }
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            throw new PlannerError(422, 'INVALID_QUERY');
        }
    }
}

function assertNormalizedQuery(normalizedQuery) {
    assertScalarText(normalizedQuery);
    const normalized = normalizedQuery
        .normalize('NFC')
        .trim()
        .replace(/\s+/gu, ' ');
    if (
        normalized !== normalizedQuery ||
        [...normalizedQuery].length < 1 ||
        [...normalizedQuery].length > 150
    ) {
        throw new PlannerError(422, 'INVALID_QUERY');
    }
}

function foldAscii(value) {
    return value.replace(/[A-Z]/g, (character) =>
        String.fromCharCode(character.charCodeAt(0) + 32)
    );
}

function seedProjectInclude(ownerUserId) {
    return {
        model: Project,
        required: false,
        where: { user_id: ownerUserId, is_template: false },
        attributes: ['id'],
    };
}

function templateSafeSeedPredicate() {
    return {
        [Op.or]: [{ project_id: null }, { '$Project.id$': { [Op.ne]: null } }],
    };
}

async function listTaskLookupMatches({
    ownerUserId,
    normalizedQuery,
    includeArchived = false,
    transaction,
}) {
    assertOwnerUserId(ownerUserId);
    assertNormalizedQuery(normalizedQuery);
    assertBoolean(includeArchived, 'include_archived');

    const foldedQuery = foldAscii(normalizedQuery);
    const contains = (columnName) =>
        where(fn('instr', fn('lower', col(columnName)), foldedQuery), {
            [Op.gt]: 0,
        });
    const ordinaryTaskWhere = buildOrdinaryTaskWhere({
        ownerUserId,
        archive: includeArchived ? 'all' : 'active',
    });
    const seeds = await Task.findAll({
        where: {
            [Op.and]: [
                ordinaryTaskWhere,
                {
                    [Op.or]: [contains('Task.name'), contains('Task.note')],
                },
                templateSafeSeedPredicate(),
            ],
        },
        attributes: ['id', 'uid'],
        include: [seedProjectInclude(ownerUserId)],
        order: [['uid', 'ASC']],
        limit: MAX_LOOKUP_MATCHES + 1,
        subQuery: false,
        transaction,
    });
    if (seeds.length > MAX_LOOKUP_MATCHES) {
        throw new PlannerError(413, 'CONTEXT_QUERY_TOO_LARGE', {
            limit: MAX_LOOKUP_MATCHES,
        });
    }
    if (seeds.length === 0) return [];

    const rows = await Task.findAll({
        where: buildOrdinaryTaskWhere({
            ownerUserId,
            archive: includeArchived ? 'all' : 'active',
            extra: { id: { [Op.in]: seeds.map((seed) => seed.id) } },
        }),
        include: taskIncludesForOwner(ownerUserId),
        transaction,
    });
    const hydrated = rows.filter((row) =>
        isVisibleOrdinaryTask(row, ownerUserId)
    );
    if (hydrated.length !== seeds.length) {
        throw new PlannerError(422, 'INVALID_LINEAGE');
    }
    return appendAncestors({ ownerUserId, seedRows: hydrated, transaction });
}

function validCachedTask(row, ownerUserId) {
    return (
        row &&
        Number.isSafeInteger(row.id) &&
        row.id > 0 &&
        isVisibleOrdinaryTask(row, ownerUserId)
    );
}

function buildPlannerLineageLoaders({
    ownerUserId,
    taskRows = [],
    transaction,
}) {
    assertOwnerUserId(ownerUserId);
    if (!Array.isArray(taskRows)) {
        throw new PlannerError(422, 'INVALID_LINEAGE');
    }

    const taskCache = new Map();
    for (const row of taskRows) {
        if (validCachedTask(row, ownerUserId)) taskCache.set(row.id, row);
    }
    const projectCache = new Map();
    const goalCache = new Map();
    const areaCache = new Map();

    async function loadParentById(id) {
        if (!Number.isSafeInteger(id) || id < 1) return null;
        if (taskCache.has(id)) return taskCache.get(id);
        const row = await Task.findOne({
            where: buildOrdinaryTaskWhere({
                ownerUserId,
                archive: 'all',
                extra: { id },
            }),
            include: taskIncludesForOwner(ownerUserId),
            transaction,
        });
        if (!validCachedTask(row, ownerUserId)) return null;
        taskCache.set(id, row);
        return row;
    }

    async function loadProjectById(id) {
        if (!Number.isSafeInteger(id) || id < 1) return null;
        if (!projectCache.has(id)) {
            projectCache.set(
                id,
                await Project.findOne({
                    where: {
                        id,
                        user_id: ownerUserId,
                        is_template: false,
                    },
                    transaction,
                })
            );
        }
        return projectCache.get(id);
    }

    async function loadGoalById(id) {
        if (!Number.isSafeInteger(id) || id < 1) return null;
        if (!goalCache.has(id)) {
            goalCache.set(
                id,
                await Goal.findOne({
                    where: { id, user_id: ownerUserId },
                    transaction,
                })
            );
        }
        return goalCache.get(id);
    }

    async function loadAreaById(id) {
        if (!Number.isSafeInteger(id) || id < 1) return null;
        if (!areaCache.has(id)) {
            areaCache.set(
                id,
                await Area.findOne({
                    where: { id, user_id: ownerUserId },
                    transaction,
                })
            );
        }
        return areaCache.get(id);
    }

    return Object.freeze({
        loadParentById,
        loadProjectById,
        loadGoalById,
        loadAreaById,
    });
}

module.exports = {
    taskIncludesForOwner,
    findTaskByUid,
    findBlockByUid,
    findOverlappingBlocks,
    updateTaskCas,
    updateBlockCas,
    appendAncestors,
    loadOwnerTaskAncestry,
    listPlannerContextRows,
    listTaskLookupMatches,
    buildPlannerLineageLoaders,
    compareUid,
};

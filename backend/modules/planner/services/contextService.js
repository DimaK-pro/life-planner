'use strict';

const { Op, QueryTypes, Transaction } = require('sequelize');
const { fromZonedTime, formatInTimeZone } = require('date-fns-tz');
const {
    sequelize,
    User,
    Task,
    Area,
    Goal,
    Project,
    Note,
    Tag,
} = require('../../../models');
const { assertServiceActor } = require('../domain/actor');
const { sha256Jcs, canonicalize } = require('../domain/canonical-json');
const { PlannerError } = require('../domain/errors');
const { storedLeadMinutes } = require('../domain/reminders');
const { computeTaskEtag, computeAgreementEtag } = require('../domain/etag');
const {
    normalizeSettingsAggregate,
    computeSettingsEtag,
} = require('../domain/settings');
const { scopeProjection, computeScopeEtag } = require('../domain/scopes');
const { resolveEffectiveLineage } = require('../domain/lineage');
const {
    ACTIVE_TASK_STATUSES,
    projectTaskState,
} = require('../domain/lifecycleState');
const { isTaskSchedulingEligible } = require('../domain/schedulingEligibility');
const { resolveRhythmForDate } = require('../domain/rhythm');
const { buildOrdinaryTaskWhere } = require('../domain/archiveFilter');
const { listTaskDeadlines } = require('./paymentDeadlineService');
const { findInboxItems } = require('./pilotActions');
// Task 12 verifies the hidden-ancestry import seam byte-for-byte.
// prettier-ignore
const { taskIncludesForOwner, appendAncestors, loadOwnerTaskAncestry,
    listPlannerContextRows } =
    require('../repositories/plannerRepository');

const BASE_TASK_CONTEXT_KEYS = Object.freeze([
    'uid',
    'name',
    'state',
    'priority',
    'due_date',
    'defer_until',
    'estimated_minutes',
    'archived_at',
    'completed_at',
    'parent_task_uid',
    'project_uid',
    'project_inherited_from_task_uid',
    'goal_uid',
    'goal_inherited_from_task_uid',
    'area_uid',
    'area_inherited_from_task_uid',
    'tag_names',
    'planner_revision',
    'etag',
]);
const TASK_CONTEXT_KEYS = BASE_TASK_CONTEXT_KEYS;
const CONTRACT_TASK_CONTEXT_KEYS = Object.freeze([
    ...BASE_TASK_CONTEXT_KEYS,
    'tags',
    'recurrence_type',
    'recurrence_interval',
    'recurrence_end_date',
    'recurrence_weekday',
    'recurrence_weekdays',
    'recurrence_month_day',
    'recurrence_week_of_month',
    'completion_based',
    'recurrence_conversion_required',
    'scheduling_eligible',
]);
const BLOCK_TASK_CONTEXT_KEYS = Object.freeze([
    'uid',
    'name',
    'state',
    'archived_at',
    'project_uid',
    'project_inherited_from_task_uid',
    'goal_uid',
    'goal_inherited_from_task_uid',
    'area_uid',
    'area_inherited_from_task_uid',
]);
const BLOCK_CONTEXT_KEYS = Object.freeze([
    'uid',
    'task_uid',
    'task',
    'kind',
    'start_at',
    'end_at',
    'state',
    'outcome',
    'lock_policy',
    'notification_mode',
    'notification_lead_minutes',
    'notification_at',
    'version',
]);
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_CONTEXT_LOCAL_DATES = 366;
const MAX_QUERY_SCALARS = 150;
const MAX_UID_CODE_UNITS = 255;
const CONTEXT_ETAG_INPUT_KEYS = Object.freeze([
    'ownerUid',
    'from',
    'to',
    'tasks',
    'blocks',
]);
const compareRawText = (left, right) =>
    left < right ? -1 : left > right ? 1 : 0;
const compareUid = (left, right) => compareRawText(left.uid, right.uid);
const isoOrNull = (value) =>
    value == null ? null : new Date(value).toISOString();
const foldAscii = (value) =>
    value.replace(/[A-Z]/g, (character) => character.toLowerCase());

function isScalarText(value, { min = 0, max = Infinity } = {}) {
    if (typeof value !== 'string') return false;
    let scalarCount = 0;
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
        scalarCount += 1;
        if (scalarCount > max) return false;
    }
    return scalarCount >= min;
}

function isBoundedUid(value) {
    return (
        isScalarText(value, { min: 1 }) && value.length <= MAX_UID_CODE_UNITS
    );
}

function assertScalarText(value) {
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff))
                throw new PlannerError(422, 'INVALID_QUERY');
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            throw new PlannerError(422, 'INVALID_QUERY');
        }
    }
}

function normalizeContextQuery(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new PlannerError(422, 'INVALID_QUERY');
    assertScalarText(value);
    const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (normalized === '') return null;
    if ([...normalized].length > 150)
        throw new PlannerError(422, 'INVALID_QUERY', { max_characters: 150 });
    return normalized;
}

function normalizeContextScopeLookup(value) {
    if (value === undefined || value === null) return null;
    if (
        !value ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).sort().join(',') !== 'type,uid' ||
        !['project', 'goal', 'area'].includes(value.type) ||
        typeof value.uid !== 'string' ||
        value.uid.length < 1 ||
        value.uid.length > 255
    ) {
        throw new PlannerError(422, 'INVALID_QUERY');
    }
    return Object.freeze({ type: value.type, uid: value.uid });
}

function assertContextQueryOptions({ query, scopeLookup, includeArchived }) {
    if (
        typeof includeArchived !== 'boolean' ||
        (query !== null && scopeLookup !== null) ||
        (includeArchived && query === null && scopeLookup === null)
    )
        throw new PlannerError(422, 'INVALID_QUERY');
}

function parseLocalDate(value) {
    const match = typeof value === 'string' ? LOCAL_DATE.exec(value) : null;
    if (!match || Number(match[1]) < 1)
        throw new PlannerError(422, 'INVALID_CONTEXT_RANGE');
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const utc = new Date(0);
    utc.setUTCFullYear(year, month - 1, day);
    utc.setUTCHours(0, 0, 0, 0);
    if (
        utc.getUTCFullYear() !== year ||
        utc.getUTCMonth() !== month - 1 ||
        utc.getUTCDate() !== day
    )
        throw new PlannerError(422, 'INVALID_CONTEXT_RANGE');
    return { ordinal: Math.floor(utc.getTime() / 86400000) };
}

function localDateFromOrdinal(ordinal) {
    const iso = new Date(ordinal * 86400000).toISOString();
    return iso.startsWith('+') ? iso.slice(0, 13) : iso.slice(0, 10);
}

function normalizeContextRange({ from, to, ownerTimeZone }) {
    if (typeof ownerTimeZone !== 'string')
        throw new PlannerError(422, 'INVALID_TIME_ZONE');
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: ownerTimeZone }).format(0);
    } catch (_error) {
        throw new PlannerError(422, 'INVALID_TIME_ZONE');
    }
    const first = parseLocalDate(from);
    const last = parseLocalDate(to);
    const localDateCount = last.ordinal - first.ordinal + 1;
    if (localDateCount < 1)
        throw new PlannerError(422, 'INVALID_CONTEXT_RANGE');
    if (localDateCount > MAX_CONTEXT_LOCAL_DATES)
        throw new PlannerError(422, 'CONTEXT_RANGE_TOO_LARGE', {
            max_local_dates: MAX_CONTEXT_LOCAL_DATES,
        });
    const next = localDateFromOrdinal(last.ordinal + 1);
    try {
        return Object.freeze({
            from,
            to,
            localDateCount,
            startAt: fromZonedTime(
                `${from}T00:00:00.000`,
                ownerTimeZone
            ).toISOString(),
            endAt: fromZonedTime(
                `${next}T00:00:00.000`,
                ownerTimeZone
            ).toISOString(),
        });
    } catch (_error) {
        throw new PlannerError(422, 'INVALID_TIME_ZONE');
    }
}

function invalidContextTask() {
    throw new PlannerError(500, 'INVALID_CONTEXT_TASK');
}
function invalidContextBlock() {
    throw new PlannerError(500, 'INVALID_CONTEXT_BLOCK');
}
function iso(value, invalid) {
    if (value === null || value === undefined) return null;
    try {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) invalid();
        return date.toISOString();
    } catch (_error) {
        invalid();
    }
}
function dimensionProjection(effectiveLineage, dimension) {
    const selected = effectiveLineage[dimension];
    if (selected === null) return Object.freeze({ uid: null, sourceUid: null });
    if (
        !selected ||
        typeof selected !== 'object' ||
        !isBoundedUid(selected.uid) ||
        !isBoundedUid(selected.inherited_from_task_uid)
    )
        invalidContextTask();
    return Object.freeze({
        uid: selected.uid,
        sourceUid: selected.inherited_from_task_uid,
    });
}

function projectContextTask(row, effectiveLineage) {
    if (
        !row ||
        typeof row !== 'object' ||
        !effectiveLineage ||
        typeof effectiveLineage !== 'object' ||
        row.habit_mode === true ||
        !isBoundedUid(row.uid) ||
        !isScalarText(row.name) ||
        !Number.isSafeInteger(row.planner_revision) ||
        row.planner_revision < 1 ||
        !(
            row.priority == null ||
            (Number.isSafeInteger(row.priority) &&
                row.priority >= 0 &&
                row.priority <= 2)
        ) ||
        !(
            row.estimated_minutes == null ||
            (Number.isSafeInteger(row.estimated_minutes) &&
                row.estimated_minutes >= 5 &&
                row.estimated_minutes <= 1440)
        )
    )
        invalidContextTask();
    const parentTaskUid = row.ParentTask?.uid ?? null;
    if (parentTaskUid !== null && !isBoundedUid(parentTaskUid))
        invalidContextTask();
    if (!Array.isArray(row.Tags)) invalidContextTask();
    const tagNames = [];
    for (const tag of row.Tags) {
        if (
            !tag ||
            typeof tag !== 'object' ||
            !isScalarText(tag.name, { min: 1 })
        )
            invalidContextTask();
        tagNames.push(tag.name);
    }
    tagNames.sort(compareRawText);
    const project = dimensionProjection(effectiveLineage, 'project');
    const goal = dimensionProjection(effectiveLineage, 'goal');
    const area = dimensionProjection(effectiveLineage, 'area');
    const dto = {
        uid: row.uid,
        name: row.name,
        state: projectTaskState(row.status),
        priority: row.priority ?? null,
        due_date: iso(row.due_date, invalidContextTask),
        defer_until: iso(row.defer_until, invalidContextTask),
        estimated_minutes: row.estimated_minutes ?? null,
        archived_at: iso(row.archived_at, invalidContextTask),
        completed_at: iso(row.completed_at, invalidContextTask),
        parent_task_uid: parentTaskUid,
        project_uid: project.uid,
        project_inherited_from_task_uid: project.sourceUid,
        goal_uid: goal.uid,
        goal_inherited_from_task_uid: goal.sourceUid,
        area_uid: area.uid,
        area_inherited_from_task_uid: area.sourceUid,
        tag_names: Object.freeze(tagNames),
        planner_revision: row.planner_revision,
        etag: computeTaskEtag({
            uid: row.uid,
            planner_revision: row.planner_revision,
        }),
    };
    if (Object.keys(dto).some((key, index) => key !== TASK_CONTEXT_KEYS[index]))
        throw new Error('TASK_CONTEXT_ALLOWLIST_DRIFT');
    return Object.freeze(dto);
}

function projectContextBlock(row, projectedTask) {
    if (
        !row ||
        typeof row !== 'object' ||
        !isBoundedUid(row.uid) ||
        !isBoundedUid(row.Task?.uid) ||
        row.Task.uid !== projectedTask?.uid ||
        !isScalarText(row.kind, { min: 1 }) ||
        !isScalarText(row.state, { min: 1 }) ||
        !(row.outcome === null || isScalarText(row.outcome, { min: 1 })) ||
        !isScalarText(row.lock_policy, { min: 1 }) ||
        !isScalarText(row.notification_mode, { min: 1 }) ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1
    )
        invalidContextBlock();
    const task = Object.freeze(
        Object.fromEntries(
            BLOCK_TASK_CONTEXT_KEYS.map((key) => [key, projectedTask[key]])
        )
    );
    const dto = {
        uid: row.uid,
        task_uid: row.Task.uid,
        task,
        kind: row.kind,
        start_at: iso(row.start_at, invalidContextBlock),
        end_at: iso(row.end_at, invalidContextBlock),
        state: row.state,
        outcome: row.outcome,
        lock_policy: row.lock_policy,
        notification_mode: row.notification_mode,
        notification_lead_minutes: storedLeadMinutes(row),
        notification_at:
            row.reminder_due_at == null
                ? null
                : iso(row.reminder_due_at, invalidContextBlock),
        version: row.version,
    };
    if (
        Object.keys(dto).some(
            (key, index) => key !== BLOCK_CONTEXT_KEYS[index]
        ) ||
        Object.keys(task).some(
            (key, index) => key !== BLOCK_TASK_CONTEXT_KEYS[index]
        )
    ) {
        throw new Error('BLOCK_CONTEXT_ALLOWLIST_DRIFT');
    }
    return Object.freeze(dto);
}

function memoizeLoader(load) {
    const cache = new Map();
    return (id) => {
        if (!cache.has(id)) cache.set(id, Promise.resolve(load(id)));
        return cache.get(id);
    };
}

async function projectContextRows({ rows, ownerUserId, transaction }) {
    const taskCache = new Map(
        (rows.taskAncestry ?? rows.tasks).map((row) => [row.id, row])
    );
    for (const block of rows.blocks)
        if (!taskCache.has(block.Task.id))
            taskCache.set(block.Task.id, block.Task);
    const loadParentById = memoizeLoader(
        async (id) =>
            taskCache.get(id) ??
            Task.findOne({ where: { id, user_id: ownerUserId }, transaction })
    );
    const loadProjectById = memoizeLoader((id) =>
        Project.findOne({
            where: {
                id,
                user_id: ownerUserId,
            },
            transaction,
        })
    );
    const loadGoalById = memoizeLoader((id) =>
        Goal.findOne({
            where: {
                id,
                user_id: ownerUserId,
            },
            transaction,
        })
    );
    const loadAreaById = memoizeLoader((id) =>
        Area.findOne({
            where: {
                id,
                user_id: ownerUserId,
            },
            transaction,
        })
    );
    const rawTasks = [
        ...new Map(rows.tasks.map((row) => [row.uid, row])).values(),
    ].sort(compareUid);
    const tasks = [];
    for (const row of rawTasks) {
        const lineage = await resolveEffectiveLineage({
            task: row,
            loadParentById,
            loadProjectById,
            loadGoalById,
            loadAreaById,
            ownerUserId,
            requirePlanningActive: false,
            allowHabitAncestors: true,
        });
        tasks.push(projectContextTask(row, lineage));
    }
    const taskByUid = new Map(tasks.map((task) => [task.uid, task]));
    const blocks = rows.blocks
        .map((row) => projectContextBlock(row, taskByUid.get(row.Task.uid)))
        .sort(compareUid);
    return Object.freeze({
        tasks: Object.freeze(tasks),
        blocks: Object.freeze(blocks),
    });
}

function invalidContextEtag() {
    throw new PlannerError(422, 'INVALID_CONTEXT_ETAG_INPUT');
}
function canonicalProjectionRows(rows) {
    if (!Array.isArray(rows)) invalidContextEtag();
    let snapshot;
    try {
        snapshot = JSON.parse(canonicalize(rows));
    } catch (_error) {
        invalidContextEtag();
    }
    const seen = new Set();
    for (const row of snapshot) {
        if (
            !row ||
            typeof row !== 'object' ||
            Array.isArray(row) ||
            !isBoundedUid(row.uid) ||
            seen.has(row.uid)
        )
            invalidContextEtag();
        seen.add(row.uid);
    }
    snapshot.sort((left, right) => compareRawText(left.uid, right.uid));
    return snapshot;
}
function computeContextEtag(input) {
    try {
        const snapshot = JSON.parse(canonicalize(input));
        if (
            !snapshot ||
            typeof snapshot !== 'object' ||
            Array.isArray(snapshot) ||
            Object.keys(snapshot).length !== CONTEXT_ETAG_INPUT_KEYS.length ||
            CONTEXT_ETAG_INPUT_KEYS.some(
                (key) => !Object.hasOwn(snapshot, key)
            ) ||
            !isBoundedUid(snapshot.ownerUid)
        )
            invalidContextEtag();
        const { ownerUid, from, to, tasks, blocks } = snapshot;
        const first = parseLocalDate(from);
        const last = parseLocalDate(to);
        const localDateCount = last.ordinal - first.ordinal + 1;
        if (localDateCount < 1 || localDateCount > MAX_CONTEXT_LOCAL_DATES)
            invalidContextEtag();
        return sha256Jcs({
            owner_uid: ownerUid,
            from,
            to,
            tasks: canonicalProjectionRows(tasks),
            blocks: canonicalProjectionRows(blocks),
        });
    } catch (error) {
        if (error?.code === 'INVALID_CONTEXT_ETAG_INPUT') throw error;
        invalidContextEtag();
    }
}

function nextLocalDate(localDate) {
    const noon = new Date(`${localDate}T12:00:00.000Z`);
    noon.setUTCDate(noon.getUTCDate() + 1);
    return noon.toISOString().slice(0, 10);
}

function addLocalDays(localDate, amount) {
    const value = new Date(`${localDate}T12:00:00.000Z`);
    value.setUTCDate(value.getUTCDate() + amount);
    return value.toISOString().slice(0, 10);
}

function localWeekStart(localDate, weekStartsOn) {
    const weekday = new Date(`${localDate}T12:00:00.000Z`).getUTCDay();
    return addLocalDays(localDate, -((weekday - weekStartsOn + 7) % 7));
}

function sortedBucket(rows) {
    return Object.fromEntries(
        [...rows.entries()]
            .sort(([left], [right]) => compareRawText(left, right))
            .map(([uid, row]) => [
                uid,
                {
                    planned_minutes: row.planned_minutes,
                    session_local_dates: [...row.session_local_dates].sort(
                        compareRawText
                    ),
                },
            ])
    );
}

function computeBalanceProjection({
    blocks,
    tasksById,
    fromLocalDate,
    toLocalDate,
    timezone,
    weekStartsOn,
}) {
    if (!Number.isInteger(weekStartsOn) || weekStartsOn < 0 || weekStartsOn > 6)
        throw new PlannerError(500, 'INVALID_WEEK_START');
    const weeks = new Map();
    const firstOrdinal = parseLocalDate(fromLocalDate).ordinal;
    const lastOrdinal = parseLocalDate(toLocalDate).ordinal;
    for (let ordinal = firstOrdinal; ordinal <= lastOrdinal; ordinal += 1) {
        const localDate = localDateFromOrdinal(ordinal);
        const dayStart = fromZonedTime(
            `${localDate}T00:00:00`,
            timezone
        ).getTime();
        const dayEnd = fromZonedTime(
            `${nextLocalDate(localDate)}T00:00:00`,
            timezone
        ).getTime();
        const weekStart = localWeekStart(localDate, weekStartsOn);
        const week = weeks.get(weekStart) || {
            areas: new Map(),
            goals: new Map(),
        };
        weeks.set(weekStart, week);
        for (const block of blocks) {
            if (block.state !== 'scheduled') continue;
            const start = Math.max(
                new Date(block.start_at).getTime(),
                dayStart
            );
            const end = Math.min(new Date(block.end_at).getTime(), dayEnd);
            if (!(end > start)) continue;
            const minutes = (end - start) / 60000;
            if (!Number.isInteger(minutes))
                throw new PlannerError(500, 'NON_WHOLE_MINUTE_BLOCK');
            const task = tasksById.get(block.task_id);
            for (const [bucket, scopeUid] of [
                [week.areas, task?.area_uid],
                [week.goals, task?.goal_uid],
            ]) {
                if (!scopeUid) continue;
                const row = bucket.get(scopeUid) || {
                    planned_minutes: 0,
                    session_local_dates: new Set(),
                };
                row.planned_minutes += minutes;
                row.session_local_dates.add(localDate);
                bucket.set(scopeUid, row);
            }
        }
    }
    return {
        weeks: [...weeks.entries()]
            .map(([weekStart, week]) => ({
                week_start_local_date: weekStart,
                week_end_local_date: addLocalDays(weekStart, 6),
                areas: sortedBucket(week.areas),
                goals: sortedBucket(week.goals),
            }))
            .sort((left, right) =>
                compareRawText(
                    left.week_start_local_date,
                    right.week_start_local_date
                )
            ),
    };
}

function subtractBusy(interval, busy) {
    let segments = [interval];
    for (const cut of busy) {
        segments = segments.flatMap(([start, end]) => {
            if (cut.end <= start || cut.start >= end) return [[start, end]];
            return [
                [start, Math.min(end, cut.start)],
                [Math.max(start, cut.end), end],
            ].filter(([left, right]) => right > left);
        });
    }
    return segments;
}

function projectVirtualContainers({
    fromLocalDate,
    toLocalDate,
    timezone,
    settings,
    realBlocks,
}) {
    const busy = realBlocks
        .filter(({ state }) => state === 'scheduled')
        .map(({ start_at, end_at }) => ({
            start: Date.parse(start_at),
            end: Date.parse(end_at),
        }))
        .sort(
            (left, right) => left.start - right.start || left.end - right.end
        );
    const result = [];
    const firstOrdinal = parseLocalDate(fromLocalDate).ordinal;
    const lastOrdinal = parseLocalDate(toLocalDate).ordinal;
    for (let ordinal = firstOrdinal; ordinal <= lastOrdinal; ordinal += 1) {
        const localDate = localDateFromOrdinal(ordinal);
        for (const window of resolveRhythmForDate({ localDate, settings })) {
            const start = fromZonedTime(
                `${localDate}T${window.start_local}:00`,
                timezone
            ).getTime();
            const end = fromZonedTime(
                `${localDate}T${window.end_local}:00`,
                timezone
            ).getTime();
            for (const [visibleStart, visibleEnd] of subtractBusy(
                [start, end],
                busy
            )) {
                result.push({
                    type: 'virtual_rhythm',
                    local_date: localDate,
                    start_at: new Date(visibleStart).toISOString(),
                    end_at: new Date(visibleEnd).toISOString(),
                    primary_area_uid: window.primary_area_uid,
                });
            }
        }
    }
    const raw = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
    return result.sort(
        (left, right) =>
            raw(left.local_date, right.local_date) ||
            raw(left.start_at, right.start_at) ||
            raw(left.end_at, right.end_at) ||
            raw(left.primary_area_uid, right.primary_area_uid)
    );
}

function scopeReadIncludes(scopeType) {
    if (scopeType === 'area') return [];
    if (scopeType === 'goal')
        return [
            {
                model: Area,
                required: false,
                attributes: ['id', 'uid', 'archived_at'],
            },
        ];
    return [
        {
            model: Area,
            required: false,
            attributes: ['id', 'uid', 'archived_at'],
        },
        {
            model: Goal,
            as: 'Goal',
            required: false,
            attributes: ['id', 'uid', 'status', 'archived_at'],
        },
    ];
}

async function loadExactScopeLookup({
    ownerUserId,
    scopeLookup,
    includeArchived,
    transaction,
}) {
    const definition = {
        area: { Model: Area, plural: 'areas' },
        goal: { Model: Goal, plural: 'goals' },
        project: { Model: Project, plural: 'projects' },
    }[scopeLookup.type];
    const where = {
        user_id: ownerUserId,
        uid: scopeLookup.uid,
        ...(includeArchived ? {} : { archived_at: null }),
        ...(scopeLookup.type === 'project' ? { is_template: false } : {}),
    };
    const row = await definition.Model.findOne({
        where,
        include: scopeReadIncludes(scopeLookup.type),
        transaction,
    });
    if (!row) throw new PlannerError(404, 'SCOPE_NOT_FOUND');
    const scopes = { areas: [], goals: [], projects: [] };
    scopes[definition.plural] = [row];
    return Object.freeze({
        tasks: Object.freeze([]),
        scopes: Object.freeze({
            areas: Object.freeze(scopes.areas),
            goals: Object.freeze(scopes.goals),
            projects: Object.freeze(scopes.projects),
        }),
    });
}

function projectScopeFact({ ownerUid, scopeType, row }) {
    const projection = scopeProjection(scopeType, row);
    return Object.freeze({
        ...projection,
        scope_etag: computeScopeEtag({ ownerUid, scopeType, row: projection }),
    });
}

function scopeFacts({ ownerUid, areas, goals, projects }) {
    return Object.freeze({
        areas: Object.freeze(
            areas
                .map((row) =>
                    projectScopeFact({ ownerUid, scopeType: 'area', row })
                )
                .sort(compareUid)
        ),
        goals: Object.freeze(
            goals
                .map((row) =>
                    projectScopeFact({ ownerUid, scopeType: 'goal', row })
                )
                .sort(compareUid)
        ),
        projects: Object.freeze(
            projects
                .map((row) =>
                    projectScopeFact({ ownerUid, scopeType: 'project', row })
                )
                .sort(compareUid)
        ),
    });
}

async function listCombinedLookupSeedKeys({
    ownerUserId,
    normalizedQuery,
    includeArchived,
    transaction,
}) {
    const activeTask = includeArchived ? '' : 'AND t.archived_at IS NULL';
    const activeArea = includeArchived ? '' : 'AND a.archived_at IS NULL';
    const activeGoal = includeArchived ? '' : 'AND g.archived_at IS NULL';
    const activeProject = includeArchived ? '' : 'AND p.archived_at IS NULL';
    const rows = await sequelize.query(
        `
        SELECT family, uid FROM (
            SELECT 'task' AS family, t.uid AS uid FROM tasks AS t
             WHERE t.user_id = :ownerUserId AND t.habit_mode = 0 ${activeTask}
               AND NOT EXISTS (SELECT 1 FROM projects AS tp
                   WHERE tp.id = t.project_id AND tp.is_template = 1)
               AND (instr(lower(COALESCE(t.name,'')), :needle) > 0
                    OR instr(lower(COALESCE(t.note,'')), :needle) > 0)
            UNION ALL
            SELECT 'area', a.uid FROM areas AS a
             WHERE a.user_id = :ownerUserId ${activeArea}
               AND (instr(lower(COALESCE(a.name,'')), :needle) > 0
                    OR instr(lower(COALESCE(a.description,'')), :needle) > 0)
            UNION ALL
            SELECT 'goal', g.uid FROM goals AS g
             WHERE g.user_id = :ownerUserId ${activeGoal}
               AND (instr(lower(COALESCE(g.title,'')), :needle) > 0
                    OR instr(lower(COALESCE(g.why,'')), :needle) > 0)
            UNION ALL
            SELECT 'project', p.uid FROM projects AS p
             WHERE p.user_id = :ownerUserId AND p.is_template = 0 ${activeProject}
               AND (instr(lower(COALESCE(p.name,'')), :needle) > 0
                    OR instr(lower(COALESCE(p.description,'')), :needle) > 0)
        ) AS planner_query_seeds
        ORDER BY uid COLLATE BINARY ASC, family COLLATE BINARY ASC
        LIMIT 51`,
        {
            replacements: { ownerUserId, needle: foldAscii(normalizedQuery) },
            type: QueryTypes.SELECT,
            transaction,
        }
    );
    if (rows.length > 50)
        throw new PlannerError(413, 'CONTEXT_QUERY_TOO_LARGE', { limit: 50 });
    return Object.freeze(
        rows.map(({ family, uid }) => Object.freeze({ family, uid }))
    );
}

async function loadCombinedLookupSeeds({
    ownerUserId,
    seeds,
    includeArchived,
    transaction,
}) {
    const uids = (family) =>
        seeds.filter((seed) => seed.family === family).map((seed) => seed.uid);
    const taskUids = uids('task');
    const areaUids = uids('area');
    const goalUids = uids('goal');
    const projectUids = uids('project');
    const [taskSeeds, areas, goals, projects] = await Promise.all([
        taskUids.length === 0
            ? []
            : Task.findAll({
                  where: buildOrdinaryTaskWhere({
                      ownerUserId,
                      archive: includeArchived ? 'all' : 'active',
                      extra: { uid: { [Op.in]: taskUids } },
                  }),
                  include: contextTaskIncludes(ownerUserId),
                  order: [['uid', 'ASC']],
                  transaction,
              }),
        areaUids.length === 0
            ? []
            : Area.findAll({
                  where: { user_id: ownerUserId, uid: { [Op.in]: areaUids } },
                  include: scopeReadIncludes('area'),
                  order: [['uid', 'ASC']],
                  transaction,
              }),
        goalUids.length === 0
            ? []
            : Goal.findAll({
                  where: { user_id: ownerUserId, uid: { [Op.in]: goalUids } },
                  include: scopeReadIncludes('goal'),
                  order: [['uid', 'ASC']],
                  transaction,
              }),
        projectUids.length === 0
            ? []
            : Project.findAll({
                  where: {
                      user_id: ownerUserId,
                      is_template: false,
                      uid: { [Op.in]: projectUids },
                  },
                  include: scopeReadIncludes('project'),
                  order: [['uid', 'ASC']],
                  transaction,
              }),
    ]);
    if (
        taskSeeds.length !== taskUids.length ||
        areas.length !== areaUids.length ||
        goals.length !== goalUids.length ||
        projects.length !== projectUids.length
    ) {
        throw new PlannerError(409, 'CONTEXT_CHANGED');
    }
    const tasks = await appendAncestors({
        ownerUserId,
        seedRows: taskSeeds,
        transaction,
    });
    return Object.freeze({ tasks, scopes: { areas, goals, projects } });
}

function mergeScopeRows(primary, required) {
    const byUid = new Map(primary.map((row) => [row.uid, row]));
    for (const row of required) byUid.set(row.uid, row);
    return [...byUid.values()].sort(compareUid);
}

function boundedUids(rows, key) {
    const uids = [
        ...new Set(
            rows
                .map((row) => row[key])
                .filter((value) => typeof value === 'string')
        ),
    ].sort(compareRawText);
    if (uids.length > 100) throw new PlannerError(413, 'CONTEXT_TOO_LARGE');
    return uids;
}

async function loadRequiredLineageScopes({
    principal,
    projectedTasks,
    transaction,
}) {
    const projectUids = boundedUids(projectedTasks, 'project_uid');
    const projects =
        projectUids.length === 0
            ? []
            : await Project.findAll({
                  where: {
                      uid: { [Op.in]: projectUids },
                      user_id: principal.userId,
                      is_template: false,
                  },
                  include: scopeReadIncludes('project'),
                  order: [['uid', 'ASC']],
                  transaction,
              });
    const goalUids = boundedUids(projectedTasks, 'goal_uid');
    const goals =
        goalUids.length === 0
            ? []
            : await Goal.findAll({
                  where: {
                      uid: { [Op.in]: goalUids },
                      user_id: principal.userId,
                  },
                  include: scopeReadIncludes('goal'),
                  order: [['uid', 'ASC']],
                  transaction,
              });
    const areaUids = boundedUids(projectedTasks, 'area_uid');
    const areas =
        areaUids.length === 0
            ? []
            : await Area.findAll({
                  where: {
                      uid: { [Op.in]: areaUids },
                      user_id: principal.userId,
                  },
                  include: scopeReadIncludes('area'),
                  order: [['uid', 'ASC']],
                  transaction,
              });
    return { areas, goals, projects };
}

async function readContextOwner({ principal, transaction, userPreimage }) {
    const user =
        userPreimage ??
        (await User.findOne({
            where: {
                id: principal.userId,
                uid: principal.ownerUid,
            },
            transaction,
        }));
    if (
        !user ||
        user.id !== principal.userId ||
        user.uid !== principal.ownerUid
    )
        throw new PlannerError(404, 'OWNER_NOT_FOUND');
    const lifePlanner = normalizeSettingsAggregate(user);
    const agreement =
        lifePlanner.agreements_note_uid === null
            ? null
            : await Note.findOne({
                  where: {
                      uid: lifePlanner.agreements_note_uid,
                      user_id: principal.userId,
                  },
                  transaction,
              });
    return { user, lifePlanner, agreement };
}

// The same lp-links-v1 record as plannerFocus.ts. Older clients without the
// opt-in still receive their complete v1 context.
function calendarTaskUids(agreement) {
    const raw = agreement?.content?.trimEnd() ?? '';
    const marker = '<!-- lp-links-v1 ';
    if (!raw.includes(marker) || !raw.endsWith(' -->')) return null;
    try {
        const links = JSON.parse(
            raw.slice(raw.lastIndexOf(marker) + marker.length, -4)
        );
        if (links?.backlog !== true) return null;
        return [
            ...new Set(
                [
                    ...(links.pinned || []),
                    ...(links.daily || []),
                    ...Object.keys(links.after || {}),
                    ...Object.values(links.after || {}).flat(),
                ].filter((uid) => typeof uid === 'string' && uid.length <= 255)
            ),
        ];
    } catch {
        return null;
    }
}

// Page by primary key, independent of titles, skipped rows and appended parents.
// Return only owner-scoped seed keys, then use the regular lineage projection.
async function undatedPage({
    principal,
    cursor,
    minutes,
    startAt,
    calendarUids,
    transaction,
}) {
    const rows = await sequelize.query(
        `
        SELECT t.id, t.uid,
         CASE WHEN t.status != :waiting AND t.priority != 2 AND t.defer_until IS NULL
          AND COALESCE(t.recurrence_type, 'none') = 'none'
          AND NOT EXISTS (SELECT 1 FROM schedule_blocks AS b
                WHERE b.user_id = :owner AND b.task_id = t.id
                  AND b.state = 'scheduled' AND b.end_at > :startAt)
          THEN 1 ELSE 0 END AS free
        FROM tasks AS t
        WHERE t.user_id = :owner AND t.id > :cursor
        AND t.habit_mode = 0 AND t.archived_at IS NULL
        AND t.status IN (:active) AND t.due_date IS NULL
        AND (:minutes IS NULL OR t.estimated_minutes BETWEEN 5 AND :minutes)
        AND NOT EXISTS (SELECT 1 FROM projects AS p
            WHERE p.id = t.project_id AND p.is_template = 1)
        ORDER BY t.id ASC LIMIT 41`,
        {
            replacements: {
                owner: principal.userId,
                cursor,
                minutes,
                startAt: new Date(startAt),
                active: ACTIVE_TASK_STATUSES,
                waiting: Task.STATUS.WAITING,
            },
            type: QueryTypes.SELECT,
            transaction,
        }
    );
    const batch = Array.from(rows).slice(0, 40);
    return {
        uids: batch.map((r) => r.uid),
        free_uids: batch
            .filter((r) => r.free && !calendarUids.includes(r.uid))
            .map((r) => r.uid),
        next_cursor: rows.length > 40 ? batch.at(-1).id : null,
    };
}

async function loadExpandedContextFacts({
    principal,
    normalizedQuery,
    projectedTasks,
    lookupScopes,
    transaction,
    owner,
}) {
    const scopeRows =
        normalizedQuery === null
            ? await Promise.all([
                  Area.findAll({
                      where: { user_id: principal.userId, archived_at: null },
                      include: scopeReadIncludes('area'),
                      order: [['uid', 'ASC']],
                      transaction,
                  }),
                  Goal.findAll({
                      where: { user_id: principal.userId, archived_at: null },
                      include: scopeReadIncludes('goal'),
                      order: [['uid', 'ASC']],
                      transaction,
                  }),
                  Project.findAll({
                      where: {
                          user_id: principal.userId,
                          archived_at: null,
                          is_template: false,
                      },
                      include: scopeReadIncludes('project'),
                      order: [['uid', 'ASC']],
                      transaction,
                  }),
              ]).then(([areas, goals, projects]) => ({
                  areas,
                  goals,
                  projects,
              }))
            : {
                  areas: [...lookupScopes.areas],
                  goals: [...lookupScopes.goals],
                  projects: [...lookupScopes.projects],
              };
    if (normalizedQuery === null && lookupScopes) {
        for (const family of ['areas', 'goals', 'projects']) {
            scopeRows[family] = mergeScopeRows(
                scopeRows[family],
                lookupScopes[family]
            );
        }
    }
    const required = await loadRequiredLineageScopes({
        principal,
        projectedTasks,
        transaction,
    });
    for (const family of ['areas', 'goals', 'projects']) {
        scopeRows[family] = mergeScopeRows(scopeRows[family], required[family]);
    }
    return { ...owner, scopeRows };
}

async function loadCanonicalTaskRows({ principal, taskUids, transaction }) {
    taskUids = [...new Set(taskUids)].sort(compareRawText);
    if (taskUids.length === 0) return [];
    const rows = await Task.findAll({
        where: buildOrdinaryTaskWhere({
            ownerUserId: principal.userId,
            archive: 'all',
            extra: { uid: { [Op.in]: taskUids } },
        }),
        include: contextTaskIncludes(principal.userId),
        order: [['uid', 'ASC']],
        transaction,
    });
    if (
        rows.length !== taskUids.length ||
        rows.some((row) => row.Project?.is_template === true)
    )
        throw new PlannerError(409, 'CONTEXT_CHANGED');
    return rows;
}

function contextTaskIncludes(ownerUserId) {
    return taskIncludesForOwner(ownerUserId).map((include) =>
        include.model === Tag
            ? { ...include, attributes: ['uid', 'name'] }
            : include
    );
}

function contextSchedulingFacts({
    ownerUserId,
    rawTask,
    projectedTask,
    rawTaskById,
    scopeByType,
}) {
    const ancestors = [];
    const visited = new Set();
    let cursor = rawTask;
    let lineageComplete = true;
    while (cursor?.parent_task_id != null) {
        if (visited.has(cursor.id)) {
            lineageComplete = false;
            break;
        }
        visited.add(cursor.id);
        const parent = rawTaskById.get(cursor.parent_task_id);
        if (!parent) {
            lineageComplete = false;
            break;
        }
        ancestors.push(parent);
        cursor = parent;
    }
    const effectiveScopes = [
        ['project', projectedTask.project_uid],
        ['goal', projectedTask.goal_uid],
        ['area', projectedTask.area_uid],
    ].map(([type, uid]) => ({
        type,
        uid,
        row: uid == null ? null : (scopeByType[type].get(uid) ?? null),
    }));
    return {
        ownerUserId,
        task: rawTask,
        ancestors,
        lineageComplete,
        effectiveScopes,
    };
}

function recurrenceContextFields(raw, ownerTimeZone) {
    const recurrenceType = raw.recurrence_type ?? 'none';
    const completionBased = raw.completion_based === true;
    return {
        recurrence_type: recurrenceType,
        recurrence_interval: raw.recurrence_interval ?? null,
        recurrence_end_date:
            raw.recurrence_end_date == null
                ? null
                : formatInTimeZone(
                      new Date(raw.recurrence_end_date),
                      ownerTimeZone,
                      'yyyy-MM-dd'
                  ),
        recurrence_weekday: raw.recurrence_weekday ?? null,
        recurrence_weekdays: Array.isArray(raw.recurrence_weekdays)
            ? Object.freeze(
                  [...raw.recurrence_weekdays].sort(
                      (left, right) => left - right
                  )
              )
            : null,
        recurrence_month_day: raw.recurrence_month_day ?? null,
        recurrence_week_of_month: raw.recurrence_week_of_month ?? null,
        completion_based: completionBased,
        recurrence_conversion_required:
            completionBased && recurrenceType !== 'none',
    };
}

function enrichProjectedTasks({
    ownerUserId,
    rawTasks,
    projectedTasks,
    rawScopes,
    scopes,
    ownerTimeZone,
}) {
    const rawByUid = new Map(rawTasks.map((row) => [row.uid, row]));
    const rawTaskById = new Map(rawTasks.map((row) => [row.id, row]));
    const scopeByType = {
        project: new Map(rawScopes.projects.map((row) => [row.uid, row])),
        goal: new Map(rawScopes.goals.map((row) => [row.uid, row])),
        area: new Map(rawScopes.areas.map((row) => [row.uid, row])),
    };
    const warnings = [];
    const tasks = projectedTasks
        .map((dto) => {
            const raw = rawByUid.get(dto.uid);
            if (!raw) throw new PlannerError(500, 'CONTEXT_TASK_JOIN_MISSING');
            const tags = (raw.Tags || [])
                .map((tag) => ({ uid: tag.uid, name: tag.name }))
                .sort(compareUid);
            const result = {
                ...dto,
                tags: Object.freeze(tags),
                ...recurrenceContextFields(raw, ownerTimeZone),
            };
            result.scheduling_eligible = isTaskSchedulingEligible(
                contextSchedulingFacts({
                    ownerUserId,
                    rawTask: raw,
                    projectedTask: dto,
                    rawTaskById,
                    scopeByType,
                })
            );
            if (
                Object.keys(result).some(
                    (key, index) => key !== CONTRACT_TASK_CONTEXT_KEYS[index]
                )
            ) {
                throw new Error('CONTRACT_TASK_CONTEXT_ALLOWLIST_DRIFT');
            }
            return Object.freeze(result);
        })
        .sort(compareUid);
    for (const task of tasks)
        if (task.recurrence_conversion_required)
            warnings.push({
                code: 'COMPLETION_RECURRENCE_REQUIRES_CONVERSION',
                task_uid: task.uid,
            });
    return {
        tasks: Object.freeze(tasks),
        warnings: Object.freeze(
            warnings.sort(
                (left, right) =>
                    compareRawText(left.code, right.code) ||
                    compareRawText(left.task_uid, right.task_uid)
            )
        ),
    };
}

function computeExpandedContextEtag({ ownerUid, context }) {
    const seal = {
        contract_version: 1,
        owner_uid: ownerUid,
        from: context.from,
        to: context.to,
        settings: context.settings,
        agreement: context.agreement,
        ...(context.backlog_page ? { backlog_page: context.backlog_page } : {}),
        areas: context.areas,
        goals: context.goals,
        projects: context.projects,
        tasks: context.tasks,
        blocks: context.blocks,
        balance: context.balance,
        virtual_containers: context.virtual_containers,
        warnings: context.warnings,
        ...(context.payment_deadlines
            ? { payment_deadlines: context.payment_deadlines }
            : {}),
        ...(context.due_reminders
            ? { due_reminders: context.due_reminders }
            : {}),
    };
    return sha256Jcs(seal);
}

async function getPlannerContext({
    actor,
    from,
    to,
    query = null,
    scopeLookup = null,
    includeArchived = false,
    transaction = null,
    userPreimage = null,
}) {
    const principal = assertServiceActor(actor);
    const range = normalizeContextRange({
        from,
        to,
        ownerTimeZone: principal.ownerTimeZone,
    });
    const normalizedQuery = normalizeContextQuery(query);
    const normalizedScopeLookup = normalizeContextScopeLookup(scopeLookup);
    assertContextQueryOptions({
        query: normalizedQuery,
        scopeLookup: normalizedScopeLookup,
        includeArchived,
    });
    const assemble = async (activeTransaction) => {
        const owner = await readContextOwner({
            principal,
            transaction: activeTransaction,
            userPreimage,
        });
        const calendarUids = calendarTaskUids(owner.agreement);
        const pageQuery =
            calendarUids &&
            !includeArchived &&
            /^backlog:(0|[1-9][0-9]{0,14})(?::([1-9][0-9]{0,3}))?$/.exec(
                normalizedQuery
            );
        const page = pageQuery
            ? await undatedPage({
                  principal,
                  cursor: Number(pageQuery[1]),
                  minutes: pageQuery[2] ? Number(pageQuery[2]) : null,
                  startAt: range.startAt,
                  calendarUids,
                  transaction: activeTransaction,
              })
            : null;
        const lookup =
            normalizedQuery !== null
                ? await loadCombinedLookupSeeds({
                      ownerUserId: principal.userId,
                      seeds: page
                          ? page.uids.map((uid) => ({ family: 'task', uid }))
                          : await listCombinedLookupSeedKeys({
                                ownerUserId: principal.userId,
                                normalizedQuery,
                                includeArchived,
                                transaction: activeTransaction,
                            }),
                      includeArchived,
                      transaction: activeTransaction,
                  })
                : normalizedScopeLookup === null
                  ? null
                  : await loadExactScopeLookup({
                        ownerUserId: principal.userId,
                        scopeLookup: normalizedScopeLookup,
                        includeArchived,
                        transaction: activeTransaction,
                    });
        const selectedRows =
            normalizedQuery === null
                ? await listPlannerContextRows({
                      calendarUids,
                      ownerUserId: principal.userId,
                      startAt: range.startAt,
                      endAt: range.endAt,
                      transaction: activeTransaction,
                  })
                : { tasks: lookup.tasks, blocks: [] };
        const canonicalTasks = await loadCanonicalTaskRows({
            principal,
            taskUids: selectedRows.tasks.map(({ uid }) => uid),
            transaction: activeTransaction,
        });
        const taskAncestry = await loadOwnerTaskAncestry({
            ownerUserId: principal.userId,
            seedRows: canonicalTasks,
            transaction: activeTransaction,
        });
        const baseRows = {
            tasks: canonicalTasks,
            taskAncestry,
            blocks: selectedRows.blocks,
        };
        const projectedBase = await projectContextRows({
            rows: baseRows,
            ownerUserId: principal.userId,
            transaction: activeTransaction,
        });
        const facts = await loadExpandedContextFacts({
            principal,
            normalizedQuery,
            projectedTasks: projectedBase.tasks,
            lookupScopes: lookup?.scopes ?? null,
            transaction: activeTransaction,
            owner,
        });
        const scopes = scopeFacts({
            ownerUid: principal.ownerUid,
            ...facts.scopeRows,
        });
        const expanded = enrichProjectedTasks({
            ownerUserId: principal.userId,
            rawTasks: taskAncestry,
            projectedTasks: projectedBase.tasks,
            rawScopes: facts.scopeRows,
            scopes,
            ownerTimeZone: principal.ownerTimeZone,
        });
        const blocks = Object.freeze(
            [...projectedBase.blocks].sort(compareUid)
        );
        const expandedByUid = new Map(
            expanded.tasks.map((task) => [task.uid, task])
        );
        const tasksById = new Map(
            canonicalTasks.map((raw) => [raw.id, expandedByUid.get(raw.uid)])
        );
        const settings = {
            timezone: facts.user.timezone,
            life_planner: facts.lifePlanner,
            etag: computeSettingsEtag({
                ownerUid: principal.ownerUid,
                timezone: facts.user.timezone,
                lifePlanner: facts.lifePlanner,
            }),
        };
        const agreement = facts.agreement
            ? {
                  uid: facts.agreement.uid,
                  content: facts.agreement.content || '',
                  etag: computeAgreementEtag(facts.agreement),
              }
            : null;
        const balance = computeBalanceProjection({
            blocks: selectedRows.blocks,
            tasksById,
            fromLocalDate: from,
            toLocalDate: to,
            timezone: principal.ownerTimeZone,
            weekStartsOn: Number(facts.user.first_day_of_week),
        });
        const virtualContainers = projectVirtualContainers({
            fromLocalDate: from,
            toLocalDate: to,
            timezone: principal.ownerTimeZone,
            settings: facts.lifePlanner,
            realBlocks: blocks,
        });
        const { paymentDeadlines, dueReminders } = await listTaskDeadlines({
            tasks: expanded.tasks,
            rawTasks: canonicalTasks,
            areaUid:
                normalizedScopeLookup?.type === 'area'
                    ? normalizedScopeLookup.uid
                    : undefined,
            from,
            to,
            timezone: principal.ownerTimeZone,
            transaction: activeTransaction,
        });
        const inboxItems =
            normalizedQuery === null || includeArchived || page
                ? []
                : await findInboxItems({
                      actor: principal,
                      query: normalizedQuery,
                      transaction: activeTransaction,
                  });
        const context = {
            contract_version: 1,
            from,
            to,
            settings,
            agreement,
            ...(page
                ? { backlog_page: page }
                : calendarUids && normalizedQuery === null
                  ? { backlog_paged: true }
                  : {}),
            ...scopes,
            tasks: expanded.tasks,
            blocks,
            balance,
            virtual_containers: virtualContainers,
            warnings: expanded.warnings,
            ...(inboxItems.length ? { inbox_items: inboxItems } : {}),
            ...(paymentDeadlines.length
                ? { payment_deadlines: paymentDeadlines }
                : {}),
            ...(dueReminders ? { due_reminders: dueReminders } : {}),
        };
        const contextEtag = computeExpandedContextEtag({
            ownerUid: principal.ownerUid,
            context,
        });
        const response = Object.freeze({
            ...context,
            context_etag: contextEtag,
        });
        if (Buffer.byteLength(canonicalize(response), 'utf8') > 262144)
            throw new PlannerError(413, 'CONTEXT_TOO_LARGE');
        return response;
    };
    return transaction
        ? assemble(transaction)
        : sequelize.transaction(
              {
                  type: Transaction.TYPES.DEFERRED,
                  readOnly: true,
              },
              assemble
          );
}

async function readPlannerContext({
    actor,
    from,
    to,
    query,
    scopeLookup,
    includeArchived,
}) {
    return sequelize.transaction(
        { type: Transaction.TYPES.DEFERRED, readOnly: true },
        (transaction) =>
            getPlannerContext({
                actor,
                from,
                to,
                query,
                scopeLookup,
                includeArchived,
                transaction,
            })
    );
}

module.exports = {
    TASK_CONTEXT_KEYS,
    CONTRACT_TASK_CONTEXT_KEYS,
    BLOCK_TASK_CONTEXT_KEYS,
    BLOCK_CONTEXT_KEYS,
    normalizeContextQuery,
    normalizeContextScopeLookup,
    normalizeContextRange,
    projectContextTask,
    projectContextBlock,
    projectContextRows,
    listCombinedLookupSeedKeys,
    loadCombinedLookupSeeds,
    loadExactScopeLookup,
    projectScopeFact,
    scopeFacts,
    contextSchedulingFacts,
    computeContextEtag,
    computeExpandedContextEtag,
    computeBalanceProjection,
    projectVirtualContainers,
    getPlannerContext,
    readPlannerContext,
};

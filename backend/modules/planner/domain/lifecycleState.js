'use strict';

const { Task } = require('../../../models');
const { Op } = require('sequelize');
const { PlannerError } = require('./errors');

const TASK_LIFECYCLE_ROWS = Object.freeze([
    Object.freeze([Task.STATUS.NOT_STARTED, 'open']),
    Object.freeze([Task.STATUS.IN_PROGRESS, 'open']),
    Object.freeze([Task.STATUS.PLANNED, 'open']),
    Object.freeze([Task.STATUS.WAITING, 'waiting']),
    Object.freeze([Task.STATUS.DONE, 'done']),
    Object.freeze([Task.STATUS.CANCELLED, 'cancelled']),
]);
const TASK_LIFECYCLE_STATE_BY_STATUS = Object.freeze(
    Object.fromEntries(TASK_LIFECYCLE_ROWS)
);

function statusesForProjectedState(state) {
    return Object.freeze(
        TASK_LIFECYCLE_ROWS.filter(([, projected]) => projected === state).map(
            ([status]) => status
        )
    );
}

const OPEN_TASK_STATUSES = statusesForProjectedState('open');
const WAITING_TASK_STATUSES = statusesForProjectedState('waiting');
const DONE_TASK_STATUSES = statusesForProjectedState('done');
const CANCELLED_TASK_STATUSES = statusesForProjectedState('cancelled');
const ACTIVE_TASK_STATUSES = Object.freeze([
    ...OPEN_TASK_STATUSES,
    ...WAITING_TASK_STATUSES,
]);
const ALL_CANONICAL_TASK_STATUSES = Object.freeze(
    TASK_LIFECYCLE_ROWS.map(([status]) => status)
);

function buildCanonicalTaskReadWhere(ordinaryTaskWhere) {
    if (
        ordinaryTaskWhere === null ||
        typeof ordinaryTaskWhere !== 'object' ||
        Array.isArray(ordinaryTaskWhere)
    ) {
        throw new PlannerError(500, 'ORDINARY_TASK_WHERE_REQUIRED');
    }
    const existingAnd = ordinaryTaskWhere[Op.and];
    return {
        ...ordinaryTaskWhere,
        [Op.and]: [
            ...(existingAnd === undefined
                ? []
                : Array.isArray(existingAnd)
                  ? existingAnd
                  : [existingAnd]),
            { status: { [Op.in]: ALL_CANONICAL_TASK_STATUSES } },
        ],
    };
}

function unknownStatus(status) {
    const canExposeStatus =
        status === null ||
        typeof status === 'string' ||
        typeof status === 'boolean' ||
        (typeof status === 'number' && Number.isFinite(status));
    throw new PlannerError(
        500,
        'UNKNOWN_NATIVE_TASK_STATUS',
        canExposeStatus ? { status } : null
    );
}

function projectTaskState(status) {
    if (!Number.isInteger(status)) unknownStatus(status);
    if (status === Task.STATUS.ARCHIVED) {
        throw new PlannerError(500, 'LEGACY_ARCHIVED_STATUS_AFTER_MIGRATION');
    }
    const state = TASK_LIFECYCLE_STATE_BY_STATUS[status];
    if (state === undefined) unknownStatus(status);
    return state;
}

function taskStatusesForFilter(value) {
    if (typeof value !== 'string') {
        throw new PlannerError(422, 'INVALID_TASK_STATUS_FILTER', {
            status: value === undefined ? null : value,
        });
    }
    const normalized = value === 'completed' ? 'done' : value;
    if (normalized === 'all') return ALL_CANONICAL_TASK_STATUSES;
    if (normalized === 'active') return ACTIVE_TASK_STATUSES;
    const statuses = {
        open: OPEN_TASK_STATUSES,
        waiting: WAITING_TASK_STATUSES,
        done: DONE_TASK_STATUSES,
        cancelled: CANCELLED_TASK_STATUSES,
    }[normalized];
    if (!statuses) {
        throw new PlannerError(422, 'INVALID_TASK_STATUS_FILTER', {
            status: value === undefined ? null : value,
        });
    }
    return statuses;
}

function projectTaskLifecycleRow(row) {
    const plain = row?.toJSON ? row.toJSON() : row;
    if (plain === null || typeof plain !== 'object' || Array.isArray(plain)) {
        throw new PlannerError(500, 'INVALID_TASK_ROW');
    }
    const state = projectTaskState(plain.status);
    return { ...plain, status: state, state };
}

function parseTaskCount(row) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
        throw new PlannerError(500, 'INVALID_TASK_COUNT');
    }

    const count = Object.hasOwn(row, 'count') ? row.count : 1;
    if (typeof count === 'number') {
        if (Number.isSafeInteger(count) && count >= 0) return count;
    } else if (typeof count === 'string' && /^(?:0|[1-9][0-9]*)$/.test(count)) {
        const numeric = Number(count);
        if (Number.isSafeInteger(numeric)) return numeric;
    }

    throw new PlannerError(500, 'INVALID_TASK_COUNT');
}

function aggregateTaskLifecycleRows(rows) {
    if (!Array.isArray(rows)) {
        throw new PlannerError(500, 'INVALID_TASK_ROWS');
    }
    const states = [...new Set(TASK_LIFECYCLE_ROWS.map(([, state]) => state))];
    const counts = Object.fromEntries(states.map((state) => [state, 0]));
    let total = 0;

    for (const row of rows) {
        const count = parseTaskCount(row);
        const state = projectTaskState(row.status);
        if (
            !Number.isSafeInteger(counts[state] + count) ||
            !Number.isSafeInteger(total + count)
        ) {
            throw new PlannerError(500, 'INVALID_TASK_COUNT');
        }
        counts[state] += count;
        total += count;
    }

    return Object.freeze({ total, ...counts });
}

module.exports = {
    TASK_LIFECYCLE_ROWS,
    TASK_LIFECYCLE_STATE_BY_STATUS,
    OPEN_TASK_STATUSES,
    WAITING_TASK_STATUSES,
    DONE_TASK_STATUSES,
    CANCELLED_TASK_STATUSES,
    ACTIVE_TASK_STATUSES,
    ALL_CANONICAL_TASK_STATUSES,
    buildCanonicalTaskReadWhere,
    projectTaskState,
    taskStatusesForFilter,
    projectTaskLifecycleRow,
    aggregateTaskLifecycleRows,
};

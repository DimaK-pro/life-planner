'use strict';

const { types } = require('node:util');
const { Op } = require('sequelize');
const { PlannerError } = require('./errors');

const ARCHIVE_MODES = Object.freeze(['active', 'only', 'all']);
const TASK_PREDICATE_OPTION_KEYS = Object.freeze([
    'ownerUserId',
    'archive',
    'extra',
]);
const RESERVED_TASK_PREDICATE_KEYS = Object.freeze([
    'user_id',
    'habit_mode',
    'archived_at',
]);

function invalidTaskPredicate() {
    throw new PlannerError(422, 'INVALID_TASK_PREDICATE');
}

function assertPlainDataRecord(value) {
    if (
        value === null ||
        typeof value !== 'object' ||
        types.isProxy(value) ||
        Array.isArray(value)
    ) {
        invalidTaskPredicate();
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        invalidTaskPredicate();
    }

    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            invalidTaskPredicate();
        }
    }
}

function readTaskPredicateOptions(options) {
    assertPlainDataRecord(options);
    const keys = Reflect.ownKeys(options);
    if (
        keys.some(
            (key) =>
                typeof key !== 'string' ||
                !TASK_PREDICATE_OPTION_KEYS.includes(key)
        ) ||
        !keys.includes('ownerUserId')
    ) {
        invalidTaskPredicate();
    }

    return {
        ownerUserId: options.ownerUserId,
        archive: keys.includes('archive') ? options.archive : 'active',
        extra: keys.includes('extra') ? options.extra : {},
    };
}

function normalizeArchiveMode(value) {
    if (value === undefined || value === null || value === '') return 'active';
    if (!ARCHIVE_MODES.includes(value)) {
        throw new PlannerError(422, 'INVALID_ARCHIVE_FILTER', {
            field: 'archive',
            allowed: ARCHIVE_MODES,
        });
    }
    return value;
}

function buildArchivedAtWhere(mode) {
    const normalized = normalizeArchiveMode(mode);
    if (normalized === 'active') return { archived_at: null };
    if (normalized === 'only') {
        return { archived_at: { [Op.ne]: null } };
    }
    return {};
}

function buildOrdinaryTaskWhere(options) {
    const { ownerUserId, archive, extra } = readTaskPredicateOptions(options);
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId < 1) {
        invalidTaskPredicate();
    }
    assertPlainDataRecord(extra);

    for (const field of RESERVED_TASK_PREDICATE_KEYS) {
        if (Object.hasOwn(extra, field)) {
            throw new PlannerError(422, 'RESERVED_TASK_PREDICATE', {
                field,
            });
        }
    }

    return {
        ...extra,
        user_id: ownerUserId,
        habit_mode: false,
        ...buildArchivedAtWhere(archive),
    };
}

module.exports = {
    ARCHIVE_MODES,
    normalizeArchiveMode,
    buildArchivedAtWhere,
    buildOrdinaryTaskWhere,
};

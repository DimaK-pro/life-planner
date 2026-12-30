'use strict';

const { formatInTimeZone } = require('date-fns-tz');
const { validateTagName } = require('../../tags/validation');
const { canonicalize } = require('../domain/canonical-json');
const { PlannerError } = require('../domain/errors');
const { validateHashField } = require('../domain/hash-fields');
const {
    OPERATION_TYPES,
    getOperationContract,
    validateOperationContract,
    strictGregorianLocalDate,
} = require('./operations');

const LEGACY_OPERATION_FIELDS = Object.freeze({
    task_create: Object.freeze([
        'type',
        'uid',
        'expected_absent',
        'name',
        'note',
        'priority',
        'due_date',
        'defer_until',
        'estimated_minutes',
        'parent_task_uid',
        'project_uid',
        'goal_uid',
        'area_uid',
        'tag_names',
    ]),
    task_update: Object.freeze([
        'type',
        'uid',
        'expected_revision',
        'name',
        'note',
        'priority',
        'due_date',
        'defer_until',
        'estimated_minutes',
        'parent_task_uid',
        'project_uid',
        'goal_uid',
        'area_uid',
        'tag_names',
    ]),
    task_lifecycle: Object.freeze([
        'type',
        'uid',
        'expected_revision',
        'action',
        'state',
    ]),
    block_create: Object.freeze([
        'type',
        'uid',
        'task_uid',
        'kind',
        'start_at',
        'end_at',
        'lock_policy',
        'notification_mode',
        'expected_absent',
    ]),
    block_move: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'start_at',
        'end_at',
    ]),
    block_resize: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'start_at',
        'end_at',
    ]),
    block_cancel: Object.freeze(['type', 'uid', 'expected_version']),
    block_restore: Object.freeze(['type', 'uid', 'expected_version']),
    block_outcome: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'outcome',
    ]),
    block_notification: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'notification_mode',
    ]),
    block_lock_change: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'lock_policy',
        'manual_unlock_confirmed',
    ]),
});

const LEGACY_REQUIRED_OPERATION_FIELDS = Object.freeze({
    task_create: Object.freeze(['type', 'uid', 'expected_absent', 'name']),
    task_update: Object.freeze(['type', 'uid', 'expected_revision']),
    task_lifecycle: Object.freeze([
        'type',
        'uid',
        'expected_revision',
        'action',
    ]),
    block_create: Object.freeze([
        'type',
        'uid',
        'task_uid',
        'kind',
        'start_at',
        'end_at',
        'lock_policy',
        'expected_absent',
    ]),
    block_move: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'start_at',
        'end_at',
    ]),
    block_resize: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'start_at',
        'end_at',
    ]),
    block_cancel: Object.freeze(['type', 'uid', 'expected_version']),
    block_restore: Object.freeze(['type', 'uid', 'expected_version']),
    block_outcome: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'outcome',
    ]),
    block_notification: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'notification_mode',
    ]),
    block_lock_change: Object.freeze([
        'type',
        'uid',
        'expected_version',
        'lock_policy',
    ]),
});

const OPERATION_FIELDS = Object.freeze(
    Object.fromEntries(
        OPERATION_TYPES.map((type) => [
            type,
            getOperationContract(type).allowedKeys,
        ])
    )
);
const REQUIRED_OPERATION_FIELDS = Object.freeze(
    Object.fromEntries(
        OPERATION_TYPES.map((type) => [
            type,
            getOperationContract(type).requiredKeys,
        ])
    )
);
void LEGACY_OPERATION_FIELDS;
void LEGACY_REQUIRED_OPERATION_FIELDS;

const TASK_MUTABLE_FIELDS = Object.freeze([
    'name',
    'note',
    'priority',
    'due_date',
    'defer_until',
    'estimated_minutes',
    'parent_task_uid',
    'project_uid',
    'goal_uid',
    'area_uid',
    'tag_names',
]);
const PREVIEW_FIELDS = Object.freeze([
    'contract_version',
    'request_id',
    'context_from',
    'context_to',
    'context_etag',
    'operations',
]);
const APPLY_FIELDS = Object.freeze([
    'contract_version',
    'context_from',
    'context_to',
    'context_etag',
    'operations',
    'preview_hash',
    'impact_hash',
    'protected_choices',
]);
const PREVIEW_REQUIRED_FIELDS = Object.freeze(
    PREVIEW_FIELDS.filter((field) => field !== 'request_id')
);
const OPERATION_TYPE_SET = new Set(OPERATION_TYPES);
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_PLANNER_BODY_BYTES = 262144;
const MAX_PERSISTED_UID_LENGTH = 255;

function jsonSnapshot(value) {
    let serialized;
    try {
        serialized = canonicalize(value);
    } catch (_error) {
        throw new PlannerError(422, 'INVALID_JSON_VALUE');
    }
    return { value: JSON.parse(serialized), serialized };
}

function assertScalarString(value, field) {
    if (typeof value !== 'string') {
        throw new PlannerError(422, 'INVALID_TEXT', { field });
    }
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) {
                throw new PlannerError(422, 'INVALID_TEXT', { field });
            }
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            throw new PlannerError(422, 'INVALID_TEXT', { field });
        }
    }
}

function normalizeNameOrTitle(value, field) {
    if (!['name', 'title'].includes(field)) {
        throw new TypeError('INVALID_NAME_FIELD');
    }
    assertScalarString(value, field);
    const normalized = value.normalize('NFC').trim();
    const length = [...normalized].length;
    if (length < 1 || length > 150) {
        throw new PlannerError(422, 'INVALID_TEXT_LENGTH', {
            field,
            min: 1,
            max: 150,
        });
    }
    return normalized;
}

function normalizeOtherText(value, field, { nullable = false } = {}) {
    if (value === null && nullable) return null;
    assertScalarString(value, field);
    const normalized = value.normalize('NFC');
    if ([...normalized].length > 20000) {
        throw new PlannerError(422, 'INVALID_TEXT_LENGTH', {
            field,
            min: 0,
            max: 20000,
        });
    }
    return normalized;
}

function assertOnlyKeys(value, allowed) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new PlannerError(422, 'INVALID_OBJECT');
    }
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) {
            throw new PlannerError(422, 'UNKNOWN_FIELD', { field: key });
        }
    }
}

function assertOnlyOperationFields(operation) {
    if (
        operation === null ||
        typeof operation !== 'object' ||
        Array.isArray(operation)
    ) {
        throw new PlannerError(422, 'INVALID_OBJECT');
    }
    const type = operation.type;
    if (typeof type !== 'string' || !Object.hasOwn(OPERATION_FIELDS, type)) {
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    }
    const allowed = OPERATION_FIELDS[type];
    for (const field of Object.keys(operation)) {
        if (!allowed.includes(field)) {
            throw new PlannerError(422, 'UNKNOWN_FIELD', { field });
        }
    }
    for (const field of REQUIRED_OPERATION_FIELDS[type]) {
        if (!Object.hasOwn(operation, field)) {
            throw new PlannerError(422, 'MISSING_FIELD', { field });
        }
    }
}

function uuid(value, field) {
    if (typeof value !== 'string' || !UUID_V4.test(value)) {
        throw new PlannerError(422, 'INVALID_UUID', { field });
    }
    return value;
}

function persistedUid(value, field) {
    if (
        typeof value !== 'string' ||
        value.length < 1 ||
        value.length > MAX_PERSISTED_UID_LENGTH
    ) {
        throw new PlannerError(422, 'INVALID_UID', { field });
    }
    return value;
}

function casInteger(value, field) {
    if (
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value >= Number.MAX_SAFE_INTEGER
    ) {
        throw new PlannerError(422, 'INVALID_INTEGER', { field });
    }
    return value;
}

function estimatedMinutes(value, field) {
    if (value === null) return null;
    if (!Number.isSafeInteger(value) || value < 5 || value > 1440) {
        throw new PlannerError(422, 'INVALID_INTEGER', { field });
    }
    return value;
}

function utcInstant(value, field, { nullable = false } = {}) {
    if (nullable && value === null) return null;
    if (typeof value !== 'string' || !UTC_INSTANT.test(value)) {
        throw new PlannerError(422, 'INVALID_INSTANT', { field });
    }
    const milliseconds = Date.parse(value);
    if (
        !Number.isFinite(milliseconds) ||
        new Date(milliseconds).toISOString() !== value
    ) {
        throw new PlannerError(422, 'INVALID_INSTANT', { field });
    }
    return value;
}

function nullableUid(value, field) {
    return value === null ? null : persistedUid(value, field);
}

function enumValue(value, allowed, field, code = 'INVALID_ENUM') {
    if (!allowed.includes(value)) {
        throw new PlannerError(422, code, { field, allowed });
    }
    return value;
}

function optional(source, target, field, normalize) {
    if (Object.hasOwn(source, field)) {
        target[field] = normalize(source[field], field);
    }
}

function isIanaTimeZone(value) {
    if (typeof value !== 'string' || value.length === 0) return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
        return value === 'UTC' || value.includes('/');
    } catch (_error) {
        return false;
    }
}

function parseContextLocalDate(value, field) {
    const match = typeof value === 'string' ? LOCAL_DATE.exec(value) : null;
    if (!match || Number(match[1]) < 1) {
        throw new PlannerError(422, 'INVALID_LOCAL_DATE', { field });
    }
    const milliseconds = Date.parse(`${value}T00:00:00.000Z`);
    if (
        !Number.isFinite(milliseconds) ||
        new Date(milliseconds).toISOString().slice(0, 10) !== value
    ) {
        throw new PlannerError(422, 'INVALID_LOCAL_DATE', { field });
    }
    return Math.floor(milliseconds / 86400000);
}

function normalizeContextTriple({
    contextFrom,
    contextTo,
    contextEtag,
    actorKind,
    operationCount,
}) {
    const allNull =
        contextFrom === null && contextTo === null && contextEtag === null;
    const allPresent =
        contextFrom !== null && contextTo !== null && contextEtag !== null;
    if (!allNull && !allPresent) {
        throw new PlannerError(422, 'INVALID_CONTEXT_RANGE');
    }
    if (allNull) {
        if (actorKind !== 'ui' || operationCount !== 1) {
            throw new PlannerError(422, 'CONTEXT_REQUIRED');
        }
        return Object.freeze({
            context_from: null,
            context_to: null,
            context_etag: null,
        });
    }
    const first = parseContextLocalDate(contextFrom, 'context_from');
    const last = parseContextLocalDate(contextTo, 'context_to');
    const localDateCount = last - first + 1;
    if (localDateCount < 1 || localDateCount > 366) {
        throw new PlannerError(422, 'INVALID_CONTEXT_RANGE');
    }
    return Object.freeze({
        context_from: contextFrom,
        context_to: contextTo,
        context_etag: validateHashField(contextEtag, 'context_etag'),
    });
}

function normalizePlannerTagNames(tagNames) {
    const safe = jsonSnapshot(tagNames).value;
    if (!Array.isArray(safe) || safe.length > 20) {
        throw new PlannerError(422, 'INVALID_TAG_NAMES');
    }
    const unique = [];
    const seen = new Set();
    for (const raw of safe) {
        if (typeof raw !== 'string') {
            throw new PlannerError(422, 'INVALID_TAG_NAMES');
        }
        assertScalarString(raw, 'tag_names');
        let normalized;
        try {
            normalized = validateTagName(raw.normalize('NFC'));
        } catch (error) {
            throw new PlannerError(422, 'INVALID_TAG_NAME', {
                message: error.message,
            });
        }
        if (!seen.has(normalized)) {
            seen.add(normalized);
            unique.push(normalized);
        }
    }
    return Object.freeze(unique);
}

function normalizeBlockIntervalCore(
    { startAt, endAt, ownerTimeZone },
    { enforceOwnerLocalDay }
) {
    const start = utcInstant(startAt, 'start_at');
    const end = utcInstant(endAt, 'end_at');
    if (!isIanaTimeZone(ownerTimeZone)) {
        throw new PlannerError(422, 'INVALID_TIME_ZONE');
    }
    const startMs = Date.parse(start);
    const endMs = Date.parse(end);
    if (startMs % 60000 !== 0 || endMs % 60000 !== 0) {
        throw new PlannerError(422, 'BLOCK_NOT_WHOLE_MINUTE');
    }
    const durationMinutes = (endMs - startMs) / 60000;
    if (
        !Number.isInteger(durationMinutes) ||
        durationMinutes < 1 ||
        durationMinutes > 1440
    ) {
        throw new PlannerError(422, 'INVALID_BLOCK_DURATION');
    }
    if (
        enforceOwnerLocalDay !== false &&
        formatInTimeZone(startMs, ownerTimeZone, 'yyyy-MM-dd') !==
            formatInTimeZone(endMs - 1, ownerTimeZone, 'yyyy-MM-dd')
    ) {
        throw new PlannerError(422, 'OVERNIGHT_BLOCK');
    }
    return Object.freeze({
        startAt: start,
        endAt: end,
        durationMinutes,
    });
}

function normalizeBlockInterval({ startAt, endAt, ownerTimeZone }) {
    return normalizeBlockIntervalCore(
        { startAt, endAt, ownerTimeZone },
        { enforceOwnerLocalDay: true }
    );
}

function normalizeOperationCore(
    operation,
    { actorKind, ownerTimeZone, enforceOwnerLocalDay }
) {
    const source = jsonSnapshot(operation).value;
    assertOnlyOperationFields(source);
    if (!['ui', 'hermes'].includes(actorKind)) {
        throw new PlannerError(401, 'INVALID_ACTOR');
    }

    const normalized = { type: source.type };
    if (Object.hasOwn(source, 'notification_lead_minutes')) {
        normalized.notification_lead_minutes = source.notification_lead_minutes;
    }

    if (source.type === 'task_create') {
        normalized.uid = uuid(source.uid, 'uid');
        if (source.expected_absent !== true) {
            throw new PlannerError(422, 'INVALID_PRECONDITION');
        }
        normalized.expected_absent = true;
        normalized.name = normalizeNameOrTitle(source.name, 'name');
    } else if (source.type.startsWith('task_')) {
        normalized.uid = persistedUid(source.uid, 'uid');
        normalized.expected_revision = casInteger(
            source.expected_revision,
            'expected_revision'
        );
        if (
            source.type === 'task_update' &&
            !TASK_MUTABLE_FIELDS.some((field) => Object.hasOwn(source, field))
        ) {
            throw new PlannerError(422, 'EMPTY_OPERATION');
        }
    } else if (source.type === 'block_create') {
        normalized.uid = uuid(source.uid, 'uid');
        if (source.expected_absent !== true) {
            throw new PlannerError(422, 'INVALID_PRECONDITION');
        }
        normalized.task_uid = persistedUid(source.task_uid, 'task_uid');
        normalized.kind = enumValue(
            source.kind,
            ['task', 'fixed_event', 'rest'],
            'kind'
        );
        const interval = normalizeBlockIntervalCore(
            {
                startAt: source.start_at,
                endAt: source.end_at,
                ownerTimeZone,
            },
            { enforceOwnerLocalDay }
        );
        normalized.start_at = interval.startAt;
        normalized.end_at = interval.endAt;
        normalized.lock_policy = enumValue(
            source.lock_policy,
            ['flexible', 'protected', 'locked'],
            'lock_policy'
        );
        normalized.notification_mode = Object.hasOwn(
            source,
            'notification_mode'
        )
            ? enumValue(
                  source.notification_mode,
                  ['default', 'muted'],
                  'notification_mode'
              )
            : 'default';
        normalized.expected_absent = true;
        if (actorKind === 'hermes' && normalized.lock_policy === 'locked') {
            throw new PlannerError(403, 'LOCKED_BY_POLICY');
        }
        return Object.freeze(normalized);
    } else {
        normalized.uid = uuid(source.uid, 'uid');
        normalized.expected_version = casInteger(
            source.expected_version,
            'expected_version'
        );
    }

    if (source.type === 'task_create' || source.type === 'task_update') {
        if (source.type === 'task_update') {
            optional(source, normalized, 'name', normalizeNameOrTitle);
        }
        optional(source, normalized, 'note', (value, field) =>
            normalizeOtherText(value, field, { nullable: true })
        );
        optional(source, normalized, 'priority', (value, field) => {
            if (!Number.isInteger(value) || value < 0 || value > 2) {
                throw new PlannerError(422, 'INVALID_INTEGER', { field });
            }
            return value;
        });
        optional(source, normalized, 'due_date', (value, field) =>
            utcInstant(value, field, { nullable: true })
        );
        optional(source, normalized, 'defer_until', (value, field) =>
            utcInstant(value, field, { nullable: true })
        );
        optional(source, normalized, 'estimated_minutes', estimatedMinutes);
        for (const field of [
            'parent_task_uid',
            'project_uid',
            'goal_uid',
            'area_uid',
        ]) {
            optional(source, normalized, field, nullableUid);
        }
        optional(source, normalized, 'tag_names', normalizePlannerTagNames);
    } else if (source.type === 'task_lifecycle') {
        normalized.action = enumValue(
            source.action,
            ['archive', 'reactivate', 'set_state'],
            'action'
        );
        if (normalized.action === 'set_state') {
            normalized.state = enumValue(
                source.state,
                ['open', 'waiting', 'done', 'cancelled'],
                'state'
            );
        } else if (Object.hasOwn(source, 'state')) {
            throw new PlannerError(422, 'UNKNOWN_FIELD', { field: 'state' });
        }
    } else if (source.type === 'block_move' || source.type === 'block_resize') {
        const interval = normalizeBlockIntervalCore(
            {
                startAt: source.start_at,
                endAt: source.end_at,
                ownerTimeZone,
            },
            { enforceOwnerLocalDay }
        );
        normalized.start_at = interval.startAt;
        normalized.end_at = interval.endAt;
    } else if (source.type === 'block_outcome') {
        normalized.outcome =
            source.outcome === null
                ? null
                : enumValue(source.outcome, ['done', 'not_done'], 'outcome');
    } else if (source.type === 'block_notification') {
        normalized.notification_mode = enumValue(
            source.notification_mode,
            ['default', 'muted'],
            'notification_mode'
        );
    } else if (source.type === 'block_lock_change') {
        if (actorKind !== 'ui') {
            throw new PlannerError(403, 'LOCKED_BY_POLICY');
        }
        normalized.lock_policy = enumValue(
            source.lock_policy,
            ['flexible', 'protected', 'locked'],
            'lock_policy'
        );
        if (Object.hasOwn(source, 'manual_unlock_confirmed')) {
            if (source.manual_unlock_confirmed !== true) {
                throw new PlannerError(422, 'INVALID_CONFIRMATION');
            }
            normalized.manual_unlock_confirmed = true;
        }
    }

    return Object.freeze(normalized);
}

function normalizeFoundationOperation(operation, { actorKind, ownerTimeZone }) {
    return normalizeOperationCore(operation, {
        actorKind,
        ownerTimeZone,
        enforceOwnerLocalDay: true,
    });
}

function legacyLogicalTargetKey(operation) {
    const source = jsonSnapshot(operation).value;
    if (!OPERATION_TYPE_SET.has(source?.type)) {
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    }
    if (source.type === 'task_create') {
        return `task\u0000${uuid(source.uid, 'uid')}`;
    }
    if (source.type === 'task_update' || source.type === 'task_lifecycle') {
        return `task\u0000${persistedUid(source.uid, 'uid')}`;
    }
    if (source.type.startsWith('block_')) {
        return `schedule_block\u0000${uuid(source.uid, 'uid')}`;
    }
    throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
}

const FOUNDATION_OPERATION_TYPES = new Set([
    'task_create',
    'task_update',
    'task_lifecycle',
    'block_create',
    'block_move',
    'block_resize',
    'block_cancel',
    'block_restore',
    'block_outcome',
    'block_notification',
    'block_lock_change',
]);

function normalizeOperationWithPolicy(
    operation,
    { actorKind, ownerTimeZone, enforceOwnerLocalDay = true }
) {
    const source = jsonSnapshot(operation).value;
    if (source === null || typeof source !== 'object' || Array.isArray(source))
        throw new PlannerError(422, 'INVALID_OBJECT');
    if (!OPERATION_TYPES.includes(source.type))
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    if (!FOUNDATION_OPERATION_TYPES.has(source.type)) {
        if (!['ui', 'hermes'].includes(actorKind))
            throw new PlannerError(401, 'INVALID_ACTOR');
        const normalized = { ...source };
        if (source.type === 'occurrence_complete')
            parseContextLocalDate(
                source.occurrence_local_date,
                'occurrence_local_date'
            );
        for (const field of ['name', 'title'])
            optional(source, normalized, field, normalizeNameOrTitle);
        for (const field of ['description', 'why', 'color'])
            optional(source, normalized, field, (value, key) =>
                normalizeOtherText(value, key, { nullable: true })
            );
        for (const field of ['initial_content', 'content'])
            optional(source, normalized, field, normalizeOtherText);
        try {
            return validateOperationContract(normalized, { actorKind });
        } catch (error) {
            if (
                source.type === 'recurrence_change' &&
                error instanceof PlannerError &&
                error.code === 'INVALID_FIELD'
            ) {
                throw new PlannerError(
                    422,
                    'INVALID_RECURRENCE',
                    error.details
                );
            }
            throw error;
        }
    }
    let normalized = normalizeOperationCore(source, {
        actorKind,
        ownerTimeZone,
        enforceOwnerLocalDay,
    });
    if (
        source.type === 'block_create' &&
        Object.hasOwn(source, 'occurrence_local_date')
    ) {
        parseContextLocalDate(
            source.occurrence_local_date,
            'occurrence_local_date'
        );
        normalized = Object.freeze({
            ...normalized,
            occurrence_local_date: source.occurrence_local_date,
        });
    }
    return validateOperationContract(normalized, { actorKind });
}

function normalizeOperation(operation, { actorKind, ownerTimeZone }) {
    return normalizeOperationWithPolicy(operation, {
        actorKind,
        ownerTimeZone,
        enforceOwnerLocalDay: true,
    });
}

function logicalTargetKey(operation) {
    const source = operation;
    if (source === null || typeof source !== 'object' || Array.isArray(source))
        throw new PlannerError(422, 'INVALID_OBJECT');
    if (!OPERATION_TYPES.includes(source.type))
        throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
    if (source.type === 'task_create')
        return `task\u0000${uuid(source.uid, 'uid')}`;
    if (['task_update', 'task_lifecycle'].includes(source.type))
        return `task\u0000${persistedUid(source.uid, 'uid')}`;
    if (source.type === 'recurrence_change')
        return `task\u0000${persistedUid(source.task_uid, 'task_uid')}`;
    if (source.type === 'occurrence_complete')
        return `task\u0000${persistedUid(source.task_uid, 'task_uid')}`;
    if (source.type === 'inbox_capture')
        return `inbox_item\u0000${uuid(source.uid, 'uid')}`;
    if (source.type === 'scope_create')
        return `${source.scope_type}\u0000${uuid(source.uid, 'uid')}`;
    if (['scope_update', 'scope_lifecycle'].includes(source.type))
        return `${source.scope_type}\u0000${persistedUid(source.uid, 'uid')}`;
    if (source.type.startsWith('block_'))
        return `schedule_block\u0000${uuid(source.uid, 'uid')}`;
    if (['day_constraints', 'planning_settings'].includes(source.type))
        return `settings\u0000${source.type}`;
    if (source.type === 'agreement_ensure')
        return `agreement\u0000${uuid(source.note_uid, 'note_uid')}`;
    if (source.type === 'agreement_update')
        return `agreement\u0000${persistedUid(source.note_uid, 'note_uid')}`;
    throw new PlannerError(422, 'UNKNOWN_OPERATION_TYPE');
}

function assertComposableLogicalTargets(operations) {
    const groups = new Map();
    for (const operation of operations) {
        const key = logicalTargetKey(operation);
        const group = groups.get(key) || [];
        group.push(operation);
        groups.set(key, group);
    }
    for (const [key, group] of groups) {
        if (group.length === 1) continue;
        const types = new Set(group.map(({ type }) => type));
        const stopCount = group.filter(
            ({ type, action }) =>
                type === 'recurrence_change' && action === 'stop'
        ).length;
        const followUps = group
            .slice(1)
            .map(({ type }) => type)
            .join(',');
        const recurringCreate =
            operations.length === 2 &&
            group.length === 2 &&
            group[0].type === 'task_create' &&
            group[0].expected_absent === true &&
            group[1].type === 'recurrence_change' &&
            group[1].action === 'set' &&
            group[1].expected_revision === 1;
        const composable =
            recurringCreate ||
            (key.startsWith('task\u0000') &&
                stopCount === 1 &&
                group[0].type === 'recurrence_change' &&
                group[0].action === 'stop' &&
                !types.has('task_create') &&
                types.size === group.length &&
                [
                    'task_update',
                    'task_lifecycle',
                    'task_update,task_lifecycle',
                ].includes(followUps));
        if (!composable) throw new PlannerError(422, 'DUPLICATE_TARGET');
    }
}

function normalizePlannerEnvelopeCore(
    input,
    { mode, actorKind, headerRequestId, ownerTimeZone, enforceOwnerLocalDay }
) {
    if (!['preview', 'apply'].includes(mode)) {
        throw new TypeError('INVALID_NORMALIZATION_MODE');
    }
    const { value: source, serialized } = jsonSnapshot(input);
    const allowedFields = mode === 'preview' ? PREVIEW_FIELDS : APPLY_FIELDS;
    const requiredFields =
        mode === 'preview' ? PREVIEW_REQUIRED_FIELDS : APPLY_FIELDS;
    assertOnlyKeys(source, allowedFields);
    for (const field of requiredFields) {
        if (!Object.hasOwn(source, field)) {
            throw new PlannerError(422, 'MISSING_FIELD', { field });
        }
    }
    if (source.contract_version !== 1) {
        throw new PlannerError(422, 'UNSUPPORTED_CONTRACT_VERSION');
    }
    if (!['ui', 'hermes'].includes(actorKind)) {
        throw new PlannerError(401, 'INVALID_ACTOR');
    }
    if (
        !Array.isArray(source.operations) ||
        source.operations.length < 1 ||
        source.operations.length > 100
    ) {
        throw new PlannerError(422, 'INVALID_OPERATIONS');
    }
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PLANNER_BODY_BYTES) {
        throw new PlannerError(413, 'PLANNER_BODY_TOO_LARGE');
    }

    const result = { contract_version: 1 };
    if (mode === 'preview' && Object.hasOwn(source, 'request_id')) {
        result.request_id = uuid(source.request_id, 'request_id');
    }
    if (mode === 'apply') {
        result.request_id = uuid(headerRequestId, 'Idempotency-Key');
    }
    Object.assign(
        result,
        normalizeContextTriple({
            contextFrom: source.context_from,
            contextTo: source.context_to,
            contextEtag: source.context_etag,
            actorKind,
            operationCount: source.operations.length,
        })
    );
    result.operations = Object.freeze(
        source.operations.map((value) =>
            normalizeOperationWithPolicy(value, {
                actorKind,
                ownerTimeZone,
                enforceOwnerLocalDay,
            })
        )
    );
    assertComposableLogicalTargets(result.operations);

    if (mode === 'apply') {
        result.preview_hash = validateHashField(
            source.preview_hash,
            'preview_hash'
        );
        result.impact_hash = validateHashField(
            source.impact_hash,
            'impact_hash'
        );
        if (
            source.protected_choices === null ||
            typeof source.protected_choices !== 'object' ||
            Array.isArray(source.protected_choices)
        ) {
            throw new PlannerError(422, 'INVALID_OBJECT');
        }
        result.protected_choices = Object.freeze(
            Object.fromEntries(
                Object.entries(source.protected_choices).map(
                    ([key, choice]) => [
                        uuid(key, 'protected_choice_uid'),
                        enumValue(
                            choice,
                            ['keep', 'cancel'],
                            'protected_choice',
                            'INVALID_PROTECTED_CHOICE'
                        ),
                    ]
                )
            )
        );
    }

    return Object.freeze(result);
}

function normalizePlannerEnvelope(
    input,
    { mode, actorKind, headerRequestId, ownerTimeZone }
) {
    return normalizePlannerEnvelopeCore(input, {
        mode,
        actorKind,
        headerRequestId,
        ownerTimeZone,
        enforceOwnerLocalDay: true,
    });
}

function normalizePlannerApplyEnvelopeForReceiptLookup(
    input,
    { actorKind, headerRequestId, ownerTimeZone }
) {
    return normalizePlannerEnvelopeCore(input, {
        mode: 'apply',
        actorKind,
        headerRequestId,
        ownerTimeZone,
        enforceOwnerLocalDay: false,
    });
}

function deepFreeze(value) {
    if (!value || typeof value !== 'object') return value;
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
    return value;
}

function operationJsonSchema(type) {
    const { allowedKeys, requiredKeys, jsonSchemaByKey } =
        getOperationContract(type);
    const properties = {};
    for (const key of allowedKeys)
        properties[key] = structuredClone(jsonSchemaByKey[key]);
    return deepFreeze({
        type: 'object',
        additionalProperties: false,
        required: [...requiredKeys],
        properties,
    });
}

const UUID_V4_SCHEMA = {
    type: 'string',
    pattern:
        '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
};
const HASH_SCHEMA = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const LOCAL_DATE_SCHEMA = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const CONTEXT_PROPERTIES = {
    context_from: { ...LOCAL_DATE_SCHEMA },
    context_to: { ...LOCAL_DATE_SCHEMA },
    context_etag: HASH_SCHEMA,
};
const OPERATION_ONE_OF = OPERATION_TYPES.filter(
    (type) => type !== 'block_lock_change'
).map((type) => operationJsonSchema(type));
const MCP_CONTEXT_INPUT_SCHEMA = deepFreeze({
    type: 'object',
    additionalProperties: false,
    required: ['from', 'to'],
    properties: {
        from: LOCAL_DATE_SCHEMA,
        to: LOCAL_DATE_SCHEMA,
        query: {
            anyOf: [{ type: 'string', maxLength: 150 }, { type: 'null' }],
        },
        include_archived: { type: 'boolean' },
    },
});
const MCP_PREVIEW_INPUT_SCHEMA = deepFreeze({
    type: 'object',
    additionalProperties: false,
    required: [
        'contract_version',
        'operations',
        'context_from',
        'context_to',
        'context_etag',
    ],
    properties: {
        contract_version: { const: 1 },
        request_id: UUID_V4_SCHEMA,
        ...CONTEXT_PROPERTIES,
        operations: {
            type: 'array',
            minItems: 1,
            maxItems: 100,
            items: { oneOf: OPERATION_ONE_OF },
        },
    },
});
const MCP_APPLY_INPUT_SCHEMA = deepFreeze({
    type: 'object',
    additionalProperties: false,
    required: [
        'contract_version',
        'request_id',
        'operations',
        'context_from',
        'context_to',
        'context_etag',
        'preview_hash',
        'impact_hash',
        'protected_choices',
    ],
    properties: {
        contract_version: { const: 1 },
        request_id: UUID_V4_SCHEMA,
        ...CONTEXT_PROPERTIES,
        preview_hash: HASH_SCHEMA,
        impact_hash: { anyOf: [HASH_SCHEMA, { type: 'null' }] },
        protected_choices: {
            type: 'object',
            propertyNames: UUID_V4_SCHEMA,
            additionalProperties: { enum: ['keep', 'cancel'] },
        },
        operations: {
            type: 'array',
            minItems: 1,
            maxItems: 100,
            items: { oneOf: OPERATION_ONE_OF },
        },
    },
});

function validateMcpContextArguments(value) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype)
        throw new PlannerError(422, 'INVALID_QUERY');
    const allowed = new Set(['from', 'to', 'query', 'include_archived']);
    const unknown = Object.keys(value).find((key) => !allowed.has(key));
    if (unknown)
        throw new PlannerError(422, 'UNKNOWN_FIELD', { field: unknown });
    if (
        !strictGregorianLocalDate(value.from) ||
        !strictGregorianLocalDate(value.to) ||
        value.from > value.to ||
        (value.query !== undefined &&
            value.query !== null &&
            (typeof value.query !== 'string' ||
                [...value.query].length > 150)) ||
        (value.include_archived !== undefined &&
            typeof value.include_archived !== 'boolean')
    )
        throw new PlannerError(422, 'INVALID_QUERY');
    return Object.freeze({
        from: value.from,
        to: value.to,
        query: value.query ?? null,
        include_archived: value.include_archived ?? false,
    });
}
function assertMcpContextEtag(value) {
    if (
        typeof value?.context_etag !== 'string' ||
        !/^[0-9a-f]{64}$/.test(value.context_etag)
    )
        throw new PlannerError(422, 'INVALID_CONTEXT_ETAG');
}
function validateMcpPreviewEnvelope(value, actor) {
    assertMcpContextEtag(value);
    return normalizePlannerEnvelope(value, {
        mode: 'preview',
        actorKind: 'hermes',
        headerRequestId: null,
        ownerTimeZone: actor.ownerTimeZone,
    });
}
function validateMcpApplyEnvelope(value, actor) {
    if (
        !value ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        typeof value.request_id !== 'string'
    )
        throw new PlannerError(422, 'INVALID_REQUEST_ID');
    assertMcpContextEtag(value);
    const { request_id: requestId, ...body } = value;
    return normalizePlannerEnvelope(body, {
        mode: 'apply',
        actorKind: 'hermes',
        headerRequestId: requestId,
        ownerTimeZone: actor.ownerTimeZone,
    });
}

void legacyLogicalTargetKey;

module.exports = {
    OPERATION_TYPES,
    OPERATION_FIELDS,
    normalizePlannerEnvelope,
    normalizePlannerApplyEnvelopeForReceiptLookup,
    normalizeOperation,
    normalizeBlockInterval,
    normalizeNameOrTitle,
    normalizeOtherText,
    normalizePlannerTagNames,
    normalizeContextTriple,
    logicalTargetKey,
    operationJsonSchema,
    MCP_CONTEXT_INPUT_SCHEMA,
    MCP_PREVIEW_INPUT_SCHEMA,
    MCP_APPLY_INPUT_SCHEMA,
    validateMcpContextArguments,
    validateMcpPreviewEnvelope,
    validateMcpApplyEnvelope,
};

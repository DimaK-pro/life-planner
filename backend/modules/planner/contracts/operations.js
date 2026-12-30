'use strict';

const { PlannerError } = require('../domain/errors');
const { MAX_NOTIFICATION_LEAD_MINUTES } = require('../domain/notificationLead');

const UUID = {
    type: 'string',
    pattern:
        '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
};
const PERSISTED_UID = {
    type: 'string',
    minLength: 1,
    maxLength: 255,
    format: 'persisted-uid',
};
const HASH = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const DATE = {
    type: 'string',
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    format: 'strict-gregorian-local-date',
};
const INSTANT = {
    type: 'string',
    pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$',
    format: 'canonical-utc-instant',
};
const START_CLOCK = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' };
const END_CLOCK = {
    type: 'string',
    pattern: '^([01]\\d|2[0-3]):[0-5]\\d$|^24:00$',
};
const TEXT = {
    anyOf: [{ type: 'string', maxLength: 20000 }, { type: 'null' }],
};
const NAME = { type: 'string', minLength: 1, maxLength: 150 };
const NULLABLE_UID = { anyOf: [PERSISTED_UID, { type: 'null' }] };
const NULLABLE_DATE = { anyOf: [DATE, { type: 'null' }] };
const NULLABLE_INSTANT = { anyOf: [INSTANT, { type: 'null' }] };
const WINDOW = {
    type: 'array',
    minItems: 2,
    maxItems: 2,
    prefixItems: [START_CLOCK, END_CLOCK],
    items: false,
};
const WINDOWS = { type: 'array', maxItems: 8, items: WINDOW };
const RHYTHM_ROW = {
    type: 'object',
    additionalProperties: false,
    required: ['weekday', 'start_local', 'end_local', 'primary_area_uid'],
    // Task 12 verifies the paired clock schema byte-for-byte.
    // prettier-ignore
    properties: {
        weekday: { enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] },
        start_local: START_CLOCK, end_local: END_CLOCK,
        primary_area_uid: PERSISTED_UID,
    },
};
const RHYTHM = { type: 'array', items: RHYTHM_ROW };
const AVAILABILITY = {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [
            day,
            WINDOWS,
        ])
    ),
};
const TODAY = {
    anyOf: [
        { type: 'null' },
        {
            type: 'object',
            additionalProperties: false,
            required: ['local_date', 'windows', 'max_load_minutes'],
            properties: {
                local_date: DATE,
                windows: WINDOWS,
                max_load_minutes: {
                    type: 'integer',
                    minimum: 0,
                    maximum: 1440,
                },
                rhythm_override: RHYTHM,
            },
        },
    ],
};
const AREA_TARGET = {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: {
        min_minutes_per_week: { type: 'integer', minimum: 0, maximum: 10080 },
        target_min_minutes_per_week: {
            type: 'integer',
            minimum: 0,
            maximum: 10080,
        },
        target_max_minutes_per_week: {
            type: 'integer',
            minimum: 0,
            maximum: 10080,
        },
        max_minutes_per_week: { type: 'integer', minimum: 0, maximum: 10080 },
        min_sessions_per_week: { type: 'integer', minimum: 0, maximum: 14 },
    },
};
const GOAL_CADENCE = {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    properties: {
        min_sessions_per_week: { type: 'integer', minimum: 0, maximum: 14 },
        target_minutes_per_week: {
            type: 'integer',
            minimum: 0,
            maximum: 10080,
        },
    },
};
const UID_MAP = (value) => ({
    type: 'object',
    propertyNames: PERSISTED_UID,
    additionalProperties: value,
});
const DATED_MODE = {
    anyOf: [
        { type: 'null' },
        {
            type: 'object',
            additionalProperties: false,
            required: ['scope', 'starts_on', 'ends_on', 'rhythm_override'],
            properties: {
                scope: { const: 'dated_mode' },
                starts_on: DATE,
                ends_on: DATE,
                rhythm_override: RHYTHM,
            },
        },
    ],
};
const TAG_NAMES = {
    type: 'array',
    maxItems: 20,
    items: { type: 'string', minLength: 1, maxLength: 50 },
};

const F = Object.freeze({
    type: { type: 'string' },
    uid: UUID,
    task_uid: PERSISTED_UID,
    note_uid: PERSISTED_UID,
    expected_absent: { const: true },
    expected_pointer_absent: { const: true },
    expected_revision: {
        type: 'integer',
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER - 1,
    },
    expected_version: {
        type: 'integer',
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER - 1,
    },
    expected_etag: HASH,
    expected_settings_etag: HASH,
    expected_note_etag: HASH,
    name: NAME,
    title: NAME,
    note: TEXT,
    description: TEXT,
    why: TEXT,
    initial_content: { type: 'string', maxLength: 20000 },
    content: { type: 'string', maxLength: 20000 },
    priority: {
        anyOf: [{ type: 'integer', minimum: 0, maximum: 2 }, { type: 'null' }],
    },
    due_date: NULLABLE_INSTANT,
    defer_until: NULLABLE_INSTANT,
    estimated_minutes: {
        anyOf: [
            { type: 'integer', minimum: 5, maximum: 1440 },
            { type: 'null' },
        ],
    },
    parent_task_uid: NULLABLE_UID,
    project_uid: NULLABLE_UID,
    goal_uid: NULLABLE_UID,
    area_uid: NULLABLE_UID,
    tag_names: TAG_NAMES,
    scope_type: { enum: ['project', 'goal', 'area'] },
    color: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }] },
    status: {
        enum: [
            'not_started',
            'in_progress',
            'done',
            'waiting',
            'cancelled',
            'planned',
            'active',
            'achieved',
            'paused',
            'dropped',
        ],
    },
    due_date_at: NULLABLE_INSTANT,
    horizon: { enum: ['season', 'year'] },
    strategy_horizon_years: { anyOf: [{ enum: [1, 3, 5] }, { type: 'null' }] },
    target_date: NULLABLE_DATE,
    kind: { enum: ['task', 'fixed_event', 'rest'] },
    start_at: INSTANT,
    end_at: INSTANT,
    lock_policy: { enum: ['flexible', 'protected', 'locked'] },
    notification_mode: { enum: ['default', 'muted'] },
    notification_lead_minutes: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_NOTIFICATION_LEAD_MINUTES,
        description:
            'Minutes before this block starts. Use 120 for two hours or 1440 for one day. Incompatible with muted notifications.',
    },
    occurrence_local_date: DATE,
    outcome: { anyOf: [{ enum: ['done', 'not_done'] }, { type: 'null' }] },
    manual_unlock_confirmed: { const: true },
    action: { enum: ['set_state', 'archive', 'reactivate', 'set', 'stop'] },
    state: { enum: ['open', 'waiting', 'done', 'cancelled'] },
    recurrence_type: {
        enum: [
            'daily',
            'weekly',
            'monthly',
            'monthly_weekday',
            'monthly_last_day',
        ],
    },
    recurrence_interval: { type: 'integer', minimum: 1, maximum: 99 },
    recurrence_end_date: NULLABLE_DATE,
    recurrence_weekday: {
        anyOf: [{ type: 'integer', minimum: 0, maximum: 6 }, { type: 'null' }],
    },
    recurrence_weekdays: {
        anyOf: [
            {
                type: 'array',
                minItems: 1,
                maxItems: 7,
                uniqueItems: true,
                items: { type: 'integer', minimum: 0, maximum: 6 },
            },
            { type: 'null' },
        ],
    },
    recurrence_month_day: {
        anyOf: [{ type: 'integer', minimum: 1, maximum: 31 }, { type: 'null' }],
    },
    recurrence_week_of_month: {
        anyOf: [{ enum: [1, 2, 3, 4, 5, -1] }, { type: 'null' }],
    },
    timezone: { type: 'string', minLength: 1, maxLength: 100 },
    weekly_availability: AVAILABILITY,
    default_max_load_minutes: { type: 'integer', minimum: 0, maximum: 1440 },
    today_override: TODAY,
    area_balance_targets: UID_MAP(AREA_TARGET),
    goal_cadences: UID_MAP(GOAL_CADENCE),
    weekly_rhythm: RHYTHM,
    active_mode: DATED_MODE,
});

function deepFreeze(value) {
    if (!value || typeof value !== 'object') return value;
    for (const child of Object.values(value)) deepFreeze(child);
    if (!Object.isFrozen(value)) Object.freeze(value);
    return value;
}
function define(allowedKeys, requiredKeys, overrides = {}) {
    return deepFreeze({
        allowedKeys: [...allowedKeys],
        requiredKeys: [...requiredKeys],
        jsonSchemaByKey: Object.fromEntries(
            allowedKeys.map((key) => [key, overrides[key] ?? F[key]])
        ),
    });
}
const TASK_MUTABLE = [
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
];
const SCOPE_MUTABLE = [
    'name',
    'description',
    'priority',
    'due_date_at',
    'area_uid',
    'goal_uid',
    'color',
    'title',
    'why',
    'horizon',
    'strategy_horizon_years',
    'target_date',
    'status',
];
const SCOPE_CREATE_MUTABLE = SCOPE_MUTABLE.filter((key) => key !== 'status');
const RECURRENCE_MUTABLE = [
    'recurrence_type',
    'recurrence_interval',
    'recurrence_end_date',
    'recurrence_weekday',
    'recurrence_weekdays',
    'recurrence_month_day',
    'recurrence_week_of_month',
];
const RECURRENCE_SELECTORS = Object.freeze([
    'recurrence_weekday',
    'recurrence_weekdays',
    'recurrence_month_day',
    'recurrence_week_of_month',
]);
// Task 12 verifies the closed task actions byte-for-byte.
// prettier-ignore
const TASK_LIFECYCLE_ACTION = { action: { enum: ['set_state','archive','reactivate'] } };
// Task 12 verifies the closed scope actions byte-for-byte.
// prettier-ignore
const SCOPE_LIFECYCLE_ACTION = { action: { enum: ['archive','reactivate'] } };
const RECURRENCE_SELECTOR_MATRIX = Object.freeze({
    daily: Object.freeze({
        required: Object.freeze([]),
        allowed: Object.freeze([]),
        maxInterval: 30,
    }),
    weekly: Object.freeze({
        required: Object.freeze(['recurrence_weekdays']),
        allowed: Object.freeze(['recurrence_weekdays']),
        maxInterval: 52,
    }),
    monthly: Object.freeze({
        required: Object.freeze(['recurrence_month_day']),
        allowed: Object.freeze(['recurrence_month_day']),
        maxInterval: 24,
    }),
    monthly_weekday: Object.freeze({
        required: Object.freeze([
            'recurrence_weekday',
            'recurrence_week_of_month',
        ]),
        allowed: Object.freeze([
            'recurrence_weekday',
            'recurrence_week_of_month',
        ]),
        maxInterval: 24,
    }),
    monthly_last_day: Object.freeze({
        required: Object.freeze([]),
        allowed: Object.freeze([]),
        maxInterval: 24,
    }),
});
const RAW_OPERATION_DEFINITIONS = Object.freeze({
    task_create: define(
        ['type', 'uid', 'expected_absent', ...TASK_MUTABLE],
        ['type', 'uid', 'expected_absent', 'name'],
        { priority: { type: 'integer', minimum: 0, maximum: 2 } }
    ),
    task_update: define(
        ['type', 'uid', 'expected_revision', ...TASK_MUTABLE],
        ['type', 'uid', 'expected_revision'],
        {
            uid: PERSISTED_UID,
            priority: { type: 'integer', minimum: 0, maximum: 2 },
        }
    ),
    task_lifecycle: define(
        ['type', 'uid', 'expected_revision', 'action', 'state'],
        ['type', 'uid', 'expected_revision', 'action'],
        { uid: PERSISTED_UID, ...TASK_LIFECYCLE_ACTION }
    ),
    recurrence_change: define(
        [
            'type',
            'task_uid',
            'expected_revision',
            'action',
            ...RECURRENCE_MUTABLE,
        ],
        ['type', 'task_uid', 'expected_revision', 'action'],
        // Task 12 verifies the closed recurrence actions byte-for-byte.
        // prettier-ignore
        { action: { enum: ['set','stop'] } }
    ),
    occurrence_complete: define(
        ['type', 'task_uid', 'expected_revision', 'occurrence_local_date'],
        ['type', 'task_uid', 'expected_revision', 'occurrence_local_date'],
        { task_uid: PERSISTED_UID }
    ),
    inbox_capture: define(
        ['type', 'uid', 'title', 'content'],
        ['type', 'uid', 'title', 'content'],
        { content: { type: 'string', minLength: 1, maxLength: 4000 } }
    ),
    scope_create: define(
        [
            'type',
            'scope_type',
            'uid',
            'expected_absent',
            ...SCOPE_CREATE_MUTABLE,
        ],
        ['type', 'scope_type', 'uid', 'expected_absent']
    ),
    scope_update: define(
        ['type', 'scope_type', 'uid', 'expected_etag', ...SCOPE_MUTABLE],
        ['type', 'scope_type', 'uid', 'expected_etag'],
        { uid: PERSISTED_UID }
    ),
    scope_lifecycle: define(
        ['type', 'scope_type', 'uid', 'expected_etag', 'action'],
        ['type', 'scope_type', 'uid', 'expected_etag', 'action'],
        { uid: PERSISTED_UID, ...SCOPE_LIFECYCLE_ACTION }
    ),
    block_create: define(
        [
            'type',
            'uid',
            'task_uid',
            'kind',
            'start_at',
            'end_at',
            'lock_policy',
            'notification_mode',
            'notification_lead_minutes',
            'occurrence_local_date',
            'expected_absent',
        ],
        [
            'type',
            'uid',
            'task_uid',
            'kind',
            'start_at',
            'end_at',
            'lock_policy',
            'expected_absent',
        ]
    ),
    block_move: define(
        [
            'type',
            'uid',
            'expected_version',
            'start_at',
            'end_at',
            'notification_lead_minutes',
        ],
        ['type', 'uid', 'expected_version', 'start_at', 'end_at']
    ),
    block_resize: define(
        [
            'type',
            'uid',
            'expected_version',
            'start_at',
            'end_at',
            'notification_lead_minutes',
        ],
        ['type', 'uid', 'expected_version', 'start_at', 'end_at']
    ),
    block_cancel: define(
        ['type', 'uid', 'expected_version'],
        ['type', 'uid', 'expected_version']
    ),
    block_restore: define(
        ['type', 'uid', 'expected_version'],
        ['type', 'uid', 'expected_version']
    ),
    block_outcome: define(
        ['type', 'uid', 'expected_version', 'outcome'],
        ['type', 'uid', 'expected_version', 'outcome']
    ),
    block_notification: define(
        [
            'type',
            'uid',
            'expected_version',
            'notification_mode',
            'notification_lead_minutes',
        ],
        ['type', 'uid', 'expected_version', 'notification_mode']
    ),
    block_lock_change: define(
        [
            'type',
            'uid',
            'expected_version',
            'lock_policy',
            'manual_unlock_confirmed',
        ],
        ['type', 'uid', 'expected_version', 'lock_policy']
    ),
    day_constraints: define(
        [
            'type',
            'expected_settings_etag',
            'timezone',
            'weekly_availability',
            'default_max_load_minutes',
            'today_override',
        ],
        ['type', 'expected_settings_etag']
    ),
    planning_settings: define(
        [
            'type',
            'expected_settings_etag',
            'area_balance_targets',
            'goal_cadences',
            'weekly_rhythm',
            'active_mode',
        ],
        ['type', 'expected_settings_etag']
    ),
    agreement_ensure: define(
        [
            'type',
            'expected_settings_etag',
            'expected_pointer_absent',
            'note_uid',
            'initial_content',
        ],
        [
            'type',
            'expected_settings_etag',
            'expected_pointer_absent',
            'note_uid',
            'initial_content',
        ],
        { note_uid: UUID }
    ),
    agreement_update: define(
        ['type', 'note_uid', 'expected_note_etag', 'content'],
        ['type', 'note_uid', 'expected_note_etag', 'content']
    ),
});
const OPERATION_DEFINITIONS = deepFreeze(
    Object.fromEntries(
        Object.entries(RAW_OPERATION_DEFINITIONS).map(([type, definition]) => [
            type,
            {
                ...definition,
                jsonSchemaByKey: {
                    ...definition.jsonSchemaByKey,
                    type: Object.freeze({ const: type }),
                },
            },
        ])
    )
);
const OPERATION_TYPES = Object.freeze(Object.keys(OPERATION_DEFINITIONS));

function strictGregorianLocalDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    if (!match || Number(match[1]) < 1) return false;
    const instant = new Date(`${value}T00:00:00.000Z`);
    return (
        Number.isFinite(instant.getTime()) &&
        instant.toISOString().slice(0, 10) === value
    );
}
function canonicalUtcInstant(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    )
        return false;
    const instant = new Date(value);
    return (
        Number.isFinite(instant.getTime()) && instant.toISOString() === value
    );
}
function validateMergedRecurrenceRule(rule) {
    if (!rule || Object.getPrototypeOf(rule) !== Object.prototype)
        throw new PlannerError(422, 'INVALID_RECURRENCE');
    const matrix = RECURRENCE_SELECTOR_MATRIX[rule.recurrence_type];
    if (
        !matrix ||
        !Number.isInteger(rule.recurrence_interval) ||
        rule.recurrence_interval < 1 ||
        rule.recurrence_interval > matrix.maxInterval ||
        (rule.recurrence_end_date !== null &&
            !strictGregorianLocalDate(rule.recurrence_end_date))
    )
        throw new PlannerError(422, 'INVALID_RECURRENCE');
    for (const field of RECURRENCE_SELECTORS) {
        const value = rule[field] ?? null;
        if (matrix.required.includes(field) && value === null)
            throw new PlannerError(422, 'INVALID_RECURRENCE', { field });
        if (!matrix.allowed.includes(field) && value !== null)
            throw new PlannerError(422, 'INVALID_RECURRENCE', { field });
    }
    return Object.freeze(JSON.parse(JSON.stringify(rule)));
}

function validateClosedValue(value, schema, path) {
    if (schema.anyOf) {
        if (
            !schema.anyOf.some((candidate) => {
                try {
                    validateClosedValue(value, candidate, path);
                    return true;
                } catch (_error) {
                    return false;
                }
            })
        )
            throw new PlannerError(422, 'INVALID_FIELD', { field: path });
        return;
    }
    if (Object.hasOwn(schema, 'const') && value !== schema.const)
        throw new PlannerError(422, 'INVALID_FIELD', { field: path });
    if (schema.enum && !schema.enum.includes(value))
        throw new PlannerError(422, 'INVALID_FIELD', { field: path });
    if (schema.type === 'null' && value !== null)
        throw new PlannerError(422, 'INVALID_FIELD', { field: path });
    if (schema.type === 'string') {
        if (
            typeof value !== 'string' ||
            (schema.pattern && !new RegExp(schema.pattern).test(value)) ||
            (schema.minLength != null &&
                [...value].length < schema.minLength) ||
            (schema.maxLength != null && [...value].length > schema.maxLength)
        )
            throw new PlannerError(422, 'INVALID_FIELD', { field: path });
        if (
            (schema.format === 'strict-gregorian-local-date' &&
                !strictGregorianLocalDate(value)) ||
            (schema.format === 'canonical-utc-instant' &&
                !canonicalUtcInstant(value)) ||
            (schema.format === 'persisted-uid' &&
                (value.length < 1 || value.length > 255))
        )
            throw new PlannerError(422, 'INVALID_FIELD', { field: path });
    }
    if (
        schema.type === 'integer' &&
        (!Number.isSafeInteger(value) ||
            (schema.minimum != null && value < schema.minimum) ||
            (schema.maximum != null && value > schema.maximum))
    )
        throw new PlannerError(422, 'INVALID_FIELD', { field: path });
    if (schema.type === 'array') {
        if (
            !Array.isArray(value) ||
            (schema.minItems != null && value.length < schema.minItems) ||
            (schema.maxItems != null && value.length > schema.maxItems) ||
            (schema.uniqueItems &&
                new Set(value.map((item) => JSON.stringify(item))).size !==
                    value.length)
        )
            throw new PlannerError(422, 'INVALID_FIELD', { field: path });
        if (schema.prefixItems)
            schema.prefixItems.forEach((item, index) =>
                validateClosedValue(value[index], item, `${path}[${index}]`)
            );
        else if (schema.items && schema.items !== false)
            value.forEach((item, index) =>
                validateClosedValue(item, schema.items, `${path}[${index}]`)
            );
    }
    if (schema.type === 'object') {
        if (
            !value ||
            Object.getPrototypeOf(value) !== Object.prototype ||
            (schema.minProperties != null &&
                Object.keys(value).length < schema.minProperties)
        )
            throw new PlannerError(422, 'INVALID_FIELD', { field: path });
        for (const key of schema.required || [])
            if (!Object.hasOwn(value, key))
                throw new PlannerError(422, 'MISSING_FIELD', {
                    field: `${path}.${key}`,
                });
        for (const [key, child] of Object.entries(value)) {
            if (schema.propertyNames)
                validateClosedValue(
                    key,
                    schema.propertyNames,
                    `${path}.${key}`
                );
            const direct = schema.properties?.[key];
            const fallback =
                schema.additionalProperties &&
                typeof schema.additionalProperties === 'object'
                    ? schema.additionalProperties
                    : null;
            if (!direct && !fallback && schema.additionalProperties === false)
                throw new PlannerError(422, 'UNKNOWN_FIELD', {
                    field: `${path}.${key}`,
                });
            if (direct || fallback)
                validateClosedValue(
                    child,
                    direct || fallback,
                    `${path}.${key}`
                );
        }
    }
}

function getOperationContract(type) {
    if (typeof type !== 'string' || !Object.hasOwn(OPERATION_DEFINITIONS, type))
        throw new PlannerError(422, 'UNKNOWN_OPERATION');
    return OPERATION_DEFINITIONS[type];
}
function freezeClone(value) {
    if (!value || typeof value !== 'object') return value;
    for (const child of Object.values(value)) freezeClone(child);
    return Object.freeze(value);
}
function validateOperationContract(operation, { actorKind }) {
    if (!operation || Object.getPrototypeOf(operation) !== Object.prototype)
        throw new PlannerError(422, 'INVALID_OPERATION');
    const definition = getOperationContract(operation.type);
    const unknown = Object.keys(operation).find(
        (key) => !definition.allowedKeys.includes(key)
    );
    if (unknown)
        throw new PlannerError(422, 'UNKNOWN_FIELD', { field: unknown });
    for (const key of definition.requiredKeys)
        if (!Object.hasOwn(operation, key))
            throw new PlannerError(422, 'MISSING_FIELD', { field: key });
    for (const key of Object.keys(operation))
        validateClosedValue(
            operation[key],
            definition.jsonSchemaByKey[key],
            key
        );
    if (
        operation.notification_mode === 'muted' &&
        Object.hasOwn(operation, 'notification_lead_minutes')
    )
        throw new PlannerError(422, 'INVALID_FIELD', {
            field: 'notification_lead_minutes',
        });
    const mutable = definition.allowedKeys.filter(
        (key) =>
            ![
                'type',
                'uid',
                'task_uid',
                'note_uid',
                'scope_type',
                'expected_absent',
                'expected_revision',
                'expected_version',
                'expected_etag',
                'expected_settings_etag',
                'expected_note_etag',
            ].includes(key)
    );
    if (
        [
            'task_update',
            'scope_update',
            'day_constraints',
            'planning_settings',
        ].includes(operation.type) &&
        !mutable.some((key) => Object.hasOwn(operation, key))
    )
        throw new PlannerError(422, 'EMPTY_OPERATION');
    if (
        actorKind === 'hermes' &&
        (operation.type === 'block_lock_change' ||
            (operation.type === 'block_create' &&
                operation.lock_policy === 'locked'))
    )
        throw new PlannerError(403, 'LOCKED_BY_POLICY');
    if (
        operation.type === 'task_lifecycle' &&
        (operation.action === 'set_state') !== Object.hasOwn(operation, 'state')
    )
        throw new PlannerError(422, 'INVALID_TASK_LIFECYCLE');
    if (['scope_create', 'scope_update'].includes(operation.type)) {
        const byType = {
            area: ['name', 'description', 'color'],
            goal: [
                'title',
                'why',
                'horizon',
                'strategy_horizon_years',
                'target_date',
                'area_uid',
                'color',
                'status',
            ],
            project: [
                'name',
                'description',
                'priority',
                'due_date_at',
                'area_uid',
                'goal_uid',
                'color',
                'status',
            ],
        };
        const bad = SCOPE_MUTABLE.find(
            (key) =>
                Object.hasOwn(operation, key) &&
                !byType[operation.scope_type].includes(key)
        );
        if (
            bad ||
            (operation.type === 'scope_create' &&
                !Object.hasOwn(
                    operation,
                    operation.scope_type === 'goal' ? 'title' : 'name'
                ))
        )
            throw new PlannerError(
                422,
                bad ? 'UNKNOWN_FIELD' : 'MISSING_FIELD',
                { field: bad }
            );
    }
    if (operation.type === 'recurrence_change') {
        const supplied = RECURRENCE_MUTABLE.filter((key) =>
            Object.hasOwn(operation, key)
        );
        if (operation.action === 'stop' && supplied.length)
            throw new PlannerError(422, 'INVALID_RECURRENCE', {
                field: supplied[0],
            });
        if (operation.action === 'set' && !supplied.length)
            throw new PlannerError(422, 'EMPTY_OPERATION');
    }
    return freezeClone(JSON.parse(JSON.stringify(operation)));
}

module.exports = {
    OPERATION_TYPES,
    OPERATION_DEFINITIONS,
    RECURRENCE_SELECTOR_MATRIX,
    getOperationContract,
    validateOperationContract,
    strictGregorianLocalDate,
    canonicalUtcInstant,
    validateMergedRecurrenceRule,
};

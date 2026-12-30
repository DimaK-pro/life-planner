/* eslint jest/expect-expect: ["error", { "assertFunctionNames": ["expect", "expectPlannerError"] }] */

const schemas = require('../../../../modules/planner/contracts/schemas');
const operationsContract = require('../../../../modules/planner/contracts/operations');
const { PlannerError } = require('../../../../modules/planner/domain/errors');
const {
    canonicalize,
} = require('../../../../modules/planner/domain/canonical-json');

const {
    OPERATION_TYPES,
    normalizePlannerEnvelope,
    normalizePlannerApplyEnvelopeForReceiptLookup,
    normalizeOperation,
    normalizeBlockInterval,
    normalizeNameOrTitle,
    normalizeOtherText,
    logicalTargetKey,
} = schemas;

const requestId = '00000000-0000-4000-8000-000000000014';
const taskUid = '00000000-0000-4000-8000-000000000114';

function indexedUid(index) {
    return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function expectPlannerError(action, status, code) {
    let error;
    try {
        action();
    } catch (thrown) {
        error = thrown;
    }
    expect(error).toBeInstanceOf(PlannerError);
    expect(error).toMatchObject({ status, code });
}

function previewEnvelope(operation, overrides = {}) {
    return {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [operation],
        ...overrides,
    };
}

function applyEnvelope(operation, overrides = {}) {
    return {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [operation],
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_choices: {},
        ...overrides,
    };
}

function normalizePreview(input) {
    return normalizePlannerEnvelope(input, {
        mode: 'preview',
        actorKind: 'ui',
        headerRequestId: null,
        ownerTimeZone: 'Europe/Moscow',
    });
}

function normalizeApply(input, headerRequestId) {
    const resolvedHeaderRequestId =
        arguments.length === 1 ? requestId : headerRequestId;
    return normalizePlannerEnvelope(input, {
        mode: 'apply',
        actorKind: 'ui',
        headerRequestId: resolvedHeaderRequestId,
        ownerTimeZone: 'Europe/Moscow',
    });
}

const FOUNDATION_OPERATION_TYPES = Object.freeze([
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

test('preserves the exact Foundation operation subset', () => {
    expect(
        OPERATION_TYPES.filter((type) =>
            FOUNDATION_OPERATION_TYPES.includes(type)
        )
    ).toEqual(FOUNDATION_OPERATION_TYPES);
});

test('normalizes an apply envelope and injects only the header request ID', () => {
    const normalized = normalizePlannerEnvelope(
        {
            contract_version: 1,
            context_from: '2026-09-01',
            context_to: '2026-09-07',
            context_etag: 'c'.repeat(64),
            operations: [
                {
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 3,
                    name: 'Focused work',
                },
            ],
            preview_hash: 'a'.repeat(64),
            impact_hash: 'b'.repeat(64),
            protected_choices: {},
        },
        {
            mode: 'apply',
            actorKind: 'ui',
            headerRequestId: requestId,
            ownerTimeZone: 'Europe/Moscow',
        }
    );
    expect(normalized).toMatchObject({
        contract_version: 1,
        request_id: requestId,
        context_from: '2026-09-01',
        context_to: '2026-09-07',
    });
    expect(normalized.operations[0]).toEqual({
        type: 'task_update',
        uid: taskUid,
        expected_revision: 3,
        name: 'Focused work',
    });
});

test.each([
    {
        type: 'task_create',
        uid: '00000000-0000-4000-8000-000000000115',
        expected_absent: true,
    },
    { type: 'task_update', uid: taskUid, expected_revision: 3 },
])('preserves the exact $type field and UID-link payload', (identity) => {
    const payload = {
        ...identity,
        name: 'Focused work',
        note: 'One concrete outcome',
        priority: 2,
        due_date: '2026-09-04T12:00:00.000Z',
        defer_until: '2026-09-02T06:00:00.000Z',
        estimated_minutes: 45,
        parent_task_uid: '00000000-0000-4000-8000-000000000116',
        project_uid: '00000000-0000-4000-8000-000000000117',
        goal_uid: '00000000-0000-4000-8000-000000000118',
        area_uid: '00000000-0000-4000-8000-000000000119',
        tag_names: ['deep-work'],
    };
    expect(
        normalizeOperation(payload, {
            actorKind: 'ui',
            ownerTimeZone: 'Europe/Moscow',
        })
    ).toEqual(payload);
});

test.each([
    ['Tududi nanoid', '0123456789abcde'],
    ['legacy opaque UID', 'legacy-task-123'],
    ['CalDAV Unicode UID', 'caldav:задача:📅'],
    ['byte-exact spaced Unicode UID', '  caldav:задача:📅  '],
    ['maximum-length Task UID', 'x'.repeat(255)],
])('accepts an authoritative persisted %s', (_label, uid) => {
    const normalized = normalizePreview(
        previewEnvelope({
            type: 'task_update',
            uid,
            expected_revision: 3,
            name: 'Existing task',
        })
    );

    expect(normalized.operations[0].uid).toBe(uid);
    expect(logicalTargetKey(normalized.operations[0])).toBe(`task\0${uid}`);
});

test('accepts an opaque persisted Task UID for lifecycle operations', () => {
    expect(
        normalizeOperation(
            {
                type: 'task_lifecycle',
                uid: 'caldav:lifecycle:задача',
                expected_revision: 4,
                action: 'archive',
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        ).uid
    ).toBe('caldav:lifecycle:задача');
});

test('preserves opaque persisted UIDs in Task links and block Task references', () => {
    const links = {
        parent_task_uid: 'caldav:parent:задача',
        project_uid: '123456789abcdef',
        goal_uid: '23456789abcdefg',
        area_uid: '3456789abcdefgh',
    };
    expect(
        normalizeOperation(
            {
                type: 'task_update',
                uid: 'legacy-task-123',
                expected_revision: 3,
                ...links,
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        )
    ).toMatchObject(links);
    expect(
        normalizeOperation(
            {
                type: 'task_create',
                uid: indexedUid(121),
                expected_absent: true,
                name: 'New linked task',
                ...links,
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        )
    ).toMatchObject(links);

    expect(
        normalizeOperation(
            {
                type: 'block_create',
                uid: indexedUid(120),
                task_uid: 'caldav:задача:📅',
                kind: 'task',
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T08:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        ).task_uid
    ).toBe('caldav:задача:📅');
});

test.each([
    ['empty target UID', { uid: '' }],
    ['overlong target UID', { uid: 'x'.repeat(256) }],
    ['non-string target UID', { uid: 42 }],
    ['empty link UID', { parent_task_uid: '' }],
    ['overlong link UID', { project_uid: 'x'.repeat(256) }],
])('rejects an invalid persisted %s', (_label, fields) => {
    expectPlannerError(
        () =>
            normalizeOperation(
                {
                    type: 'task_update',
                    uid: 'legacy-task-123',
                    expected_revision: 3,
                    name: 'Existing task',
                    ...fields,
                },
                { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
            ),
        422,
        'INVALID_UID'
    );
});

test.each(['legacy-task-123', 'caldav:task:external'])(
    'still requires a canonical UUID-v4 for a new Task UID %s',
    (uid) => {
        expectPlannerError(
            () =>
                normalizeOperation(
                    {
                        type: 'task_create',
                        uid,
                        expected_absent: true,
                        name: 'New task',
                    },
                    { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
                ),
            422,
            'INVALID_UUID'
        );
        expectPlannerError(
            () => logicalTargetKey({ type: 'task_create', uid }),
            422,
            'INVALID_UUID'
        );
        expectPlannerError(
            () =>
                normalizeOperation(
                    {
                        type: 'block_create',
                        uid,
                        task_uid: 'legacy-task-123',
                        kind: 'task',
                        start_at: '2026-09-03T08:00:00.000Z',
                        end_at: '2026-09-03T08:30:00.000Z',
                        lock_policy: 'flexible',
                        expected_absent: true,
                    },
                    { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
                ),
            422,
            'INVALID_UUID'
        );
    }
);

test.each([
    [
        'Task revision at the non-incrementable limit',
        {
            type: 'task_update',
            uid: taskUid,
            expected_revision: Number.MAX_SAFE_INTEGER,
            name: 'A',
        },
    ],
    [
        'unsafe Task revision',
        {
            type: 'task_update',
            uid: taskUid,
            expected_revision: Number.MAX_SAFE_INTEGER + 1,
            name: 'A',
        },
    ],
    [
        'block version at the non-incrementable limit',
        {
            type: 'block_cancel',
            uid: '00000000-0000-4000-8000-000000000221',
            expected_version: Number.MAX_SAFE_INTEGER,
        },
    ],
    [
        'unsafe block version',
        {
            type: 'block_cancel',
            uid: '00000000-0000-4000-8000-000000000222',
            expected_version: Number.MAX_SAFE_INTEGER + 1,
        },
    ],
])('rejects %s before CAS successor arithmetic', (_label, operation) => {
    expect(() =>
        normalizeOperation(operation, {
            actorKind: 'ui',
            ownerTimeZone: 'Europe/Moscow',
        })
    ).toThrow('INVALID_INTEGER');
});

test.each([
    'user_id',
    'habit_mode',
    'completed_at',
    'planner_revision',
    'recurrence_instance_key',
])('rejects forbidden nested field %s', (field) => {
    expect(() =>
        normalizePlannerEnvelope(
            {
                contract_version: 1,
                context_from: '2026-09-01',
                context_to: '2026-09-07',
                context_etag: 'c'.repeat(64),
                operations: [
                    {
                        type: 'task_update',
                        uid: taskUid,
                        expected_revision: 3,
                        name: 'Focused work',
                        [field]: 'forbidden',
                    },
                ],
                preview_hash: 'a'.repeat(64),
                impact_hash: 'b'.repeat(64),
                protected_choices: {},
            },
            {
                mode: 'apply',
                actorKind: 'ui',
                headerRequestId: requestId,
                ownerTimeZone: 'Europe/Moscow',
            }
        )
    ).toThrow('UNKNOWN_FIELD');
});

test('rejects a Hermes locked create before repository access', () => {
    expect(() =>
        normalizePlannerEnvelope(
            {
                contract_version: 1,
                context_from: '2026-09-01',
                context_to: '2026-09-07',
                context_etag: 'c'.repeat(64),
                operations: [
                    {
                        type: 'block_create',
                        uid: '00000000-0000-4000-8000-000000000214',
                        task_uid: taskUid,
                        kind: 'task',
                        start_at: '2026-09-02T08:00:00.000Z',
                        end_at: '2026-09-02T08:30:00.000Z',
                        lock_policy: 'locked',
                        expected_absent: true,
                    },
                ],
                preview_hash: 'a'.repeat(64),
                impact_hash: 'b'.repeat(64),
                protected_choices: {},
            },
            {
                mode: 'apply',
                actorKind: 'hermes',
                headerRequestId: requestId,
                ownerTimeZone: 'Europe/Moscow',
            }
        )
    ).toThrow('LOCKED_BY_POLICY');
});

test('rejects an overnight owner-local interval', () => {
    expect(() =>
        normalizeBlockInterval({
            startAt: '2026-09-03T20:30:00.000Z',
            endAt: '2026-09-03T21:30:00.000Z',
            ownerTimeZone: 'Europe/Moscow',
        })
    ).toThrow('OVERNIGHT_BLOCK');
});

test('keeps the public interval normalizer strict when a caller supplies a bypass flag', () => {
    expect(() =>
        normalizeBlockInterval({
            startAt: '2026-09-03T20:30:00.000Z',
            endAt: '2026-09-03T21:30:00.000Z',
            ownerTimeZone: 'Europe/Moscow',
            enforceOwnerLocalDay: false,
        })
    ).toThrow('OVERNIGHT_BLOCK');
});

test('keeps the public operation normalizer strict when a caller supplies a bypass flag', () => {
    expect(() =>
        normalizeOperation(
            {
                type: 'block_move',
                uid: '00000000-0000-4000-8000-000000000514',
                expected_version: 2,
                start_at: '2026-09-03T20:30:00.000Z',
                end_at: '2026-09-03T21:30:00.000Z',
            },
            {
                actorKind: 'ui',
                ownerTimeZone: 'Europe/Moscow',
                enforceOwnerLocalDay: false,
            }
        )
    ).toThrow('OVERNIGHT_BLOCK');
});

test('keeps the public envelope normalizer strict when a caller supplies a bypass flag', () => {
    expect(() =>
        normalizePlannerEnvelope(
            previewEnvelope({
                type: 'block_create',
                uid: '00000000-0000-4000-8000-000000000515',
                task_uid: taskUid,
                kind: 'task',
                start_at: '2026-09-03T20:30:00.000Z',
                end_at: '2026-09-03T21:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            }),
            {
                mode: 'preview',
                actorKind: 'ui',
                headerRequestId: null,
                ownerTimeZone: 'Europe/Moscow',
                enforceOwnerLocalDay: false,
            }
        )
    ).toThrow('OVERNIGHT_BLOCK');
});

test('normalizes an overnight apply envelope only for receipt lookup', () => {
    const normalized = normalizePlannerApplyEnvelopeForReceiptLookup(
        applyEnvelope({
            type: 'block_create',
            uid: '00000000-0000-4000-8000-000000000516',
            task_uid: taskUid,
            kind: 'task',
            start_at: '2026-09-03T20:30:00.000Z',
            end_at: '2026-09-03T21:30:00.000Z',
            lock_policy: 'flexible',
            expected_absent: true,
        }),
        {
            actorKind: 'ui',
            headerRequestId: requestId,
            ownerTimeZone: 'Europe/Moscow',
        }
    );

    expect(normalized).toMatchObject({
        contract_version: 1,
        request_id: requestId,
        preview_hash: 'a'.repeat(64),
        operations: [
            {
                type: 'block_create',
                start_at: '2026-09-03T20:30:00.000Z',
                end_at: '2026-09-03T21:30:00.000Z',
                notification_mode: 'default',
            },
        ],
    });
});

test('keeps receipt-lookup normalization hard-wired to the apply contract', () => {
    expectPlannerError(
        () =>
            normalizePlannerApplyEnvelopeForReceiptLookup(
                previewEnvelope({
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 2,
                    name: 'Focused work',
                }),
                {
                    actorKind: 'ui',
                    headerRequestId: requestId,
                    ownerTimeZone: 'Europe/Moscow',
                }
            ),
        422,
        'MISSING_FIELD'
    );
});

test.each([
    [
        'unknown apply field',
        {
            input: {
                ...applyEnvelope({
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 2,
                    name: 'Focused work',
                }),
                unexpected: true,
            },
        },
        'UNKNOWN_FIELD',
    ],
    [
        'invalid create UUID',
        {
            input: applyEnvelope({
                type: 'block_create',
                uid: 'not-a-uuid',
                task_uid: taskUid,
                kind: 'task',
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T09:00:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            }),
        },
        'INVALID_UUID',
    ],
    [
        'invalid CAS value',
        {
            input: applyEnvelope({
                type: 'block_move',
                uid: '00000000-0000-4000-8000-000000000518',
                expected_version: 0,
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T09:00:00.000Z',
            }),
        },
        'INVALID_INTEGER',
    ],
    [
        'invalid protected choice',
        {
            input: applyEnvelope(
                {
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 2,
                    name: 'Focused work',
                },
                {
                    protected_choices: {
                        '00000000-0000-4000-8000-000000000519': 'later',
                    },
                }
            ),
        },
        'INVALID_PROTECTED_CHOICE',
    ],
    [
        'invalid actor',
        {
            input: applyEnvelope({
                type: 'task_update',
                uid: taskUid,
                expected_revision: 2,
                name: 'Focused work',
            }),
            options: { actorKind: 'system' },
        },
        'INVALID_ACTOR',
    ],
    [
        'invalid idempotency key',
        {
            input: applyEnvelope({
                type: 'task_update',
                uid: taskUid,
                expected_revision: 2,
                name: 'Focused work',
            }),
            options: { headerRequestId: 'not-a-uuid' },
        },
        'INVALID_UUID',
    ],
])('receipt-lookup normalization still rejects %s', (_label, fixture, code) => {
    expectPlannerError(
        () =>
            normalizePlannerApplyEnvelopeForReceiptLookup(fixture.input, {
                actorKind: 'ui',
                headerRequestId: requestId,
                ownerTimeZone: 'Europe/Moscow',
                ...fixture.options,
            }),
        code === 'INVALID_ACTOR' ? 401 : 422,
        code
    );
});

test.each([
    [
        'a non-canonical UTC instant',
        '2026-09-03T20:30:00Z',
        '2026-09-03T21:30:00.000Z',
        'Europe/Moscow',
        'INVALID_INSTANT',
    ],
    [
        'a fractional minute',
        '2026-09-03T20:30:00.001Z',
        '2026-09-03T21:30:00.000Z',
        'Europe/Moscow',
        'BLOCK_NOT_WHOLE_MINUTE',
    ],
    [
        'zero duration',
        '2026-09-03T20:30:00.000Z',
        '2026-09-03T20:30:00.000Z',
        'Europe/Moscow',
        'INVALID_BLOCK_DURATION',
    ],
    [
        'duration over 1440 minutes',
        '2026-09-03T20:30:00.000Z',
        '2026-09-04T20:31:00.000Z',
        'Europe/Moscow',
        'INVALID_BLOCK_DURATION',
    ],
    [
        'a non-IANA owner time zone',
        '2026-09-03T20:30:00.000Z',
        '2026-09-03T21:30:00.000Z',
        '+03:00',
        'INVALID_TIME_ZONE',
    ],
])(
    'receipt-lookup normalization still rejects %s',
    (_label, startAt, endAt, ownerTimeZone, code) => {
        expectPlannerError(
            () =>
                normalizePlannerApplyEnvelopeForReceiptLookup(
                    applyEnvelope({
                        type: 'block_create',
                        uid: '00000000-0000-4000-8000-000000000517',
                        task_uid: taskUid,
                        kind: 'task',
                        start_at: startAt,
                        end_at: endAt,
                        lock_policy: 'flexible',
                        expected_absent: true,
                    }),
                    {
                        actorKind: 'ui',
                        headerRequestId: requestId,
                        ownerTimeZone,
                    }
                ),
            422,
            code
        );
    }
);

test.each([
    ['zero', '2026-09-01T08:00:00.000Z', '2026-09-01T08:00:00.000Z'],
    ['negative', '2026-09-01T08:30:00.000Z', '2026-09-01T08:00:00.000Z'],
    ['over 24 hours', '2026-09-01T08:00:00.000Z', '2026-09-02T08:01:00.000Z'],
    [
        'fractional start',
        '2026-09-01T08:00:00.001Z',
        '2026-09-01T08:30:00.000Z',
    ],
    ['fractional end', '2026-09-01T08:00:00.000Z', '2026-09-01T08:30:00.001Z'],
])('rejects %s interval', (_label, startAt, endAt) => {
    expect(() =>
        normalizeBlockInterval({
            startAt,
            endAt,
            ownerTimeZone: 'Europe/Moscow',
        })
    ).toThrow();
});

test.each([
    [
        { type: 'task_update', uid: taskUid, expected_revision: 3, name: 'A' },
        {
            type: 'task_lifecycle',
            uid: taskUid,
            expected_revision: 3,
            action: 'archive',
        },
    ],
    [
        {
            type: 'block_move',
            uid: '00000000-0000-4000-8000-000000000215',
            expected_version: 1,
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
        },
        {
            type: 'block_cancel',
            uid: '00000000-0000-4000-8000-000000000215',
            expected_version: 1,
        },
    ],
])('rejects two operation types for one logical target', (first, second) => {
    const operations = [first, second];
    expect(() =>
        normalizePlannerEnvelope(
            {
                contract_version: 1,
                context_from: '2026-09-01',
                context_to: '2026-09-07',
                context_etag: 'c'.repeat(64),
                operations,
            },
            {
                mode: 'preview',
                actorKind: 'ui',
                headerRequestId: null,
                ownerTimeZone: 'Europe/Moscow',
            }
        )
    ).toThrow('DUPLICATE_TARGET');
});

test('lifecycle cannot precede another mutation of the same Task', () => {
    const operations = [
        {
            type: 'recurrence_change',
            task_uid: taskUid,
            expected_revision: 4,
            action: 'stop',
        },
        {
            type: 'task_lifecycle',
            uid: taskUid,
            expected_revision: 5,
            action: 'set_state',
            state: 'done',
        },
        {
            type: 'task_update',
            uid: taskUid,
            expected_revision: 6,
            name: 'Too late',
        },
    ];
    expectPlannerError(
        () =>
            normalizePreview({
                contract_version: 1,
                context_from: '2026-09-01',
                context_to: '2026-09-08',
                context_etag: 'c'.repeat(64),
                operations,
            }),
        422,
        'DUPLICATE_TARGET'
    );
});

test.each([
    [
        'partial range',
        'ui',
        { context_from: '2026-09-01', context_to: null, context_etag: null },
        [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                name: 'A',
            },
        ],
        'INVALID_CONTEXT_RANGE',
    ],
    [
        'range without ETag',
        'ui',
        {
            context_from: '2026-09-01',
            context_to: '2026-09-07',
            context_etag: null,
        },
        [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                name: 'A',
            },
        ],
        'INVALID_CONTEXT_RANGE',
    ],
    [
        'Hermes null context',
        'hermes',
        { context_from: null, context_to: null, context_etag: null },
        [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                name: 'A',
            },
        ],
        'CONTEXT_REQUIRED',
    ],
    [
        'UI multi-operation null context',
        'ui',
        { context_from: null, context_to: null, context_etag: null },
        [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                name: 'A',
            },
            {
                type: 'block_notification',
                uid: '00000000-0000-4000-8000-000000000220',
                expected_version: 1,
                notification_mode: 'muted',
            },
        ],
        'CONTEXT_REQUIRED',
    ],
    [
        'impossible date',
        'ui',
        {
            context_from: '2026-02-30',
            context_to: '2026-03-01',
            context_etag: 'c'.repeat(64),
        },
        [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                name: 'A',
            },
        ],
        'INVALID_LOCAL_DATE',
    ],
    [
        'reversed range',
        'ui',
        {
            context_from: '2026-09-07',
            context_to: '2026-09-01',
            context_etag: 'c'.repeat(64),
        },
        [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                name: 'A',
            },
        ],
        'INVALID_CONTEXT_RANGE',
    ],
])(
    'rejects %s before any service boundary',
    (_label, actorKind, context, operations, code) => {
        expect(() =>
            normalizePlannerEnvelope(
                { contract_version: 1, ...context, operations },
                {
                    mode: 'preview',
                    actorKind,
                    headerRequestId: null,
                    ownerTimeZone: 'Europe/Moscow',
                }
            )
        ).toThrow(code);
    }
);

test('only a one-operation UI envelope admits the all-null context triple', () => {
    const normalized = normalizePlannerEnvelope(
        {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [
                {
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 3,
                    name: 'A',
                },
            ],
        },
        {
            mode: 'preview',
            actorKind: 'ui',
            headerRequestId: null,
            ownerTimeZone: 'Europe/Moscow',
        }
    );
    expect([
        normalized.context_from,
        normalized.context_to,
        normalized.context_etag,
    ]).toEqual([null, null, null]);
});

test('preview rejects choices and apply accepts only exact keep|cancel choices', () => {
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_lifecycle',
                uid: taskUid,
                expected_revision: 3,
                action: 'set_state',
                state: 'done',
            },
        ],
    };
    expect(() =>
        normalizePlannerEnvelope(
            { ...base, protected_choices: {} },
            {
                mode: 'preview',
                actorKind: 'ui',
                headerRequestId: null,
                ownerTimeZone: 'Europe/Moscow',
            }
        )
    ).toThrow('UNKNOWN_FIELD');
    expectPlannerError(
        () =>
            normalizePlannerEnvelope(
                {
                    ...base,
                    preview_hash: 'a'.repeat(64),
                    impact_hash: null,
                    protected_choices: {
                        '00000000-0000-4000-8000-000000000216': 'later',
                    },
                },
                {
                    mode: 'apply',
                    actorKind: 'ui',
                    headerRequestId: requestId,
                    ownerTimeZone: 'Europe/Moscow',
                }
            ),
        422,
        'INVALID_PROTECTED_CHOICE'
    );
});

test('request timestamp values cannot impersonate the server symbolic token', () => {
    expect(() =>
        normalizeOperation(
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                due_date: {
                    $life_planner_apply_time: 'transaction_now_iso_v1',
                },
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        )
    ).toThrow('INVALID_INSTANT');
});

test('a locked UI block has a standalone confirmed manual unlock shape', () => {
    const uid = '00000000-0000-4000-8000-000000000217';
    expect(
        normalizeOperation(
            {
                type: 'block_lock_change',
                uid,
                expected_version: 2,
                lock_policy: 'protected',
                manual_unlock_confirmed: true,
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        )
    ).toEqual({
        type: 'block_lock_change',
        uid,
        expected_version: 2,
        lock_policy: 'protected',
        manual_unlock_confirmed: true,
    });
    expect(() =>
        normalizeOperation(
            {
                type: 'block_lock_change',
                uid,
                expected_version: 2,
                lock_policy: 'protected',
                manual_unlock_confirmed: true,
            },
            { actorKind: 'hermes', ownerTimeZone: 'Europe/Moscow' }
        )
    ).toThrow('LOCKED_BY_POLICY');
});

test.each([
    ['name', 'x', 1],
    ['name', 'x'.repeat(150), 150],
    ['title', 'é'.repeat(150), 150],
    ['name', '🚀'.repeat(150), 150],
])('%s accepts a valid %i-scalar value', (field, value, expectedLength) => {
    expect([...normalizeNameOrTitle(value, field)].length).toBe(expectedLength);
});

test.each([
    ['name', ''],
    ['title', '   '],
    ['name', 'x'.repeat(151)],
    ['title', '🚀'.repeat(151)],
])('%s rejects empty or over-150 text', (field, value) => {
    expect(() => normalizeNameOrTitle(value, field)).toThrow(
        'INVALID_TEXT_LENGTH'
    );
});

test('other text accepts 20000 scalars and rejects 20001', () => {
    expect(normalizeOtherText('x'.repeat(20000), 'note')).toHaveLength(20000);
    expect(() => normalizeOtherText('x'.repeat(20001), 'note')).toThrow(
        'INVALID_TEXT_LENGTH'
    );
    expect(normalizeOtherText(null, 'note', { nullable: true })).toBeNull();
});

test.each(['block_outcome', 'block_notification'])(
    'locked factual %s has no client lock override field',
    (type) => {
        const operation =
            type === 'block_outcome'
                ? {
                      type,
                      uid: '00000000-0000-4000-8000-000000000218',
                      expected_version: 4,
                      outcome: 'done',
                  }
                : {
                      type,
                      uid: '00000000-0000-4000-8000-000000000219',
                      expected_version: 4,
                      notification_mode: 'muted',
                  };
        expect(
            normalizeOperation(operation, {
                actorKind: 'hermes',
                ownerTimeZone: 'Europe/Moscow',
            })
        ).toEqual(operation);
    }
);

test('re-exports the same frozen operation union owned by operations.js', () => {
    expect(OPERATION_TYPES).toBe(operationsContract.OPERATION_TYPES);
    expect(schemas.OPERATION_TYPES).toBe(operationsContract.OPERATION_TYPES);
    expect(Object.isFrozen(OPERATION_TYPES)).toBe(true);
});

test.each(['constructor', 'toString', '__proto__'])(
    'rejects hostile operation type %s with a stable planner error',
    (type) => {
        expectPlannerError(
            () =>
                normalizeOperation(
                    { type, uid: taskUid },
                    { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
                ),
            422,
            'UNKNOWN_OPERATION_TYPE'
        );
    }
);

describe('per-block reminder lead', () => {
    const actor = { actorKind: 'hermes', ownerTimeZone: 'Europe/Moscow' };
    const target = { uid: indexedUid(230), expected_version: 1 };
    const time = {
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
    };
    const create = {
        type: 'block_create',
        uid: target.uid,
        task_uid: taskUid,
        kind: 'task',
        lock_policy: 'flexible',
        expected_absent: true,
        ...time,
    };
    const notify = {
        type: 'block_notification',
        ...target,
        notification_mode: 'default',
    };

    test.each([
        [create, 1440],
        [{ type: 'block_move', ...target, ...time }, 120],
        [{ type: 'block_resize', ...target, ...time }, 1],
        [notify, 525600],
    ])('accepts an explicit lead on %j and preserves omission', (op, lead) => {
        const schema = schemas.operationJsonSchema(op.type);
        expect(schema.properties.notification_lead_minutes).toMatchObject({
            type: 'integer',
            minimum: 1,
            maximum: 525600,
        });
        expect(schema.required).not.toContain('notification_lead_minutes');
        const legacy = normalizeOperation(op, actor);
        expect(legacy).not.toHaveProperty('notification_lead_minutes');
        expect(
            normalizeOperation(
                { ...op, notification_lead_minutes: lead },
                actor
            )
        ).toEqual({ ...legacy, notification_lead_minutes: lead });
    });

    test.each([0, -1, 525601, 1.5, '120', null, false])(
        'rejects invalid lead %p',
        (lead) => {
            expectPlannerError(
                () =>
                    normalizeOperation(
                        { ...notify, notification_lead_minutes: lead },
                        actor
                    ),
                422,
                'INVALID_FIELD'
            );
        }
    );

    test.each([create, notify])('rejects a muted lead on $type', (op) => {
        expectPlannerError(
            () =>
                normalizeOperation(
                    {
                        ...op,
                        notification_mode: 'muted',
                        notification_lead_minutes: 120,
                    },
                    actor
                ),
            422,
            'INVALID_FIELD'
        );
    });
});

test('block_create defaults notification_mode only when the field is omitted', () => {
    const operation = {
        type: 'block_create',
        uid: '00000000-0000-4000-8000-000000000223',
        task_uid: taskUid,
        kind: 'task',
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
        lock_policy: 'flexible',
        expected_absent: true,
    };

    expect(
        normalizeOperation(operation, {
            actorKind: 'ui',
            ownerTimeZone: 'Europe/Moscow',
        }).notification_mode
    ).toBe('default');
});

test.each([
    [null, 'INVALID_ENUM'],
    [undefined, 'INVALID_JSON_VALUE'],
])(
    'block_create rejects an explicitly supplied notification_mode value %p',
    (notificationMode, code) => {
        const operation = {
            type: 'block_create',
            uid: '00000000-0000-4000-8000-000000000224',
            task_uid: taskUid,
            kind: 'task',
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            lock_policy: 'flexible',
            notification_mode: notificationMode,
            expected_absent: true,
        };

        expectPlannerError(
            () =>
                normalizeOperation(operation, {
                    actorKind: 'ui',
                    ownerTimeZone: 'Europe/Moscow',
                }),
            422,
            code
        );
    }
);

test.each([
    '2026-02-30T08:00:00.000Z',
    '2026-13-01T08:00:00.000Z',
    '2026-01-01T25:00:00.000Z',
])(
    'rejects impossible or out-of-range UTC instant %s without a native error',
    (dueDate) => {
        expectPlannerError(
            () =>
                normalizeOperation(
                    {
                        type: 'task_update',
                        uid: taskUid,
                        expected_revision: 3,
                        due_date: dueDate,
                    },
                    { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
                ),
            422,
            'INVALID_INSTANT'
        );
    }
);

test('rejects an invalid owner timezone with a stable planner error', () => {
    expectPlannerError(
        () =>
            normalizeBlockInterval({
                startAt: '2026-09-02T08:00:00.000Z',
                endAt: '2026-09-02T08:30:00.000Z',
                ownerTimeZone: 'Mars/Olympus_Mons',
            }),
        422,
        'INVALID_TIME_ZONE'
    );
});

test('rejects a lone surrogate in an envelope as an invalid JSON value', () => {
    expectPlannerError(
        () =>
            normalizePreview(
                previewEnvelope({
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 3,
                    name: '\ud800',
                })
            ),
        422,
        'INVALID_JSON_VALUE'
    );
});

test('rejects hostile JSON containers without invoking accessors', () => {
    const valid = previewEnvelope({
        type: 'task_update',
        uid: taskUid,
        expected_revision: 3,
        name: 'A',
    });
    const cyclic = { ...valid };
    cyclic.self = cyclic;
    const inherited = Object.assign(Object.create({ inherited: true }), valid);
    const proxied = new Proxy(valid, {});
    const getter = jest.fn(() => 1);
    const accessor = {};
    Object.defineProperty(accessor, 'contract_version', {
        enumerable: true,
        get: getter,
    });

    for (const input of [cyclic, inherited, proxied, accessor]) {
        expectPlannerError(
            () => normalizePreview(input),
            422,
            'INVALID_JSON_VALUE'
        );
    }
    expect(getter).not.toHaveBeenCalled();
});

test('rejects a lone surrogate passed directly to a text helper', () => {
    expectPlannerError(
        () => normalizeNameOrTitle('\ud800', 'name'),
        422,
        'INVALID_TEXT'
    );
});

test('rejects task_update without a mutable field', () => {
    expectPlannerError(
        () =>
            normalizeOperation(
                { type: 'task_update', uid: taskUid, expected_revision: 3 },
                { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
            ),
        422,
        'EMPTY_OPERATION'
    );
});

test.each([5, 1440, null])(
    'accepts estimated_minutes value %p',
    (estimatedMinutes) => {
        expect(
            normalizeOperation(
                {
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 3,
                    estimated_minutes: estimatedMinutes,
                },
                { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
            ).estimated_minutes
        ).toBe(estimatedMinutes);
    }
);

test.each([4, 1441, 5.5, '5'])(
    'rejects invalid estimated_minutes value %p',
    (estimatedMinutes) => {
        expectPlannerError(
            () =>
                normalizeOperation(
                    {
                        type: 'task_update',
                        uid: taskUid,
                        expected_revision: 3,
                        estimated_minutes: estimatedMinutes,
                    },
                    { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
                ),
            422,
            'INVALID_INTEGER'
        );
    }
);

test.each([0, 1, 2])('accepts canonical priority %i', (priority) => {
    expect(
        normalizeOperation(
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 3,
                priority,
            },
            { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
        ).priority
    ).toBe(priority);
});

test.each([null, -1, 3, 1.5, '1'])(
    'rejects non-canonical priority %p',
    (priority) => {
        expectPlannerError(
            () =>
                normalizeOperation(
                    {
                        type: 'task_update',
                        uid: taskUid,
                        expected_revision: 3,
                        priority,
                    },
                    { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
                ),
            422,
            'INVALID_INTEGER'
        );
    }
);

test.each(['0001-01-01', '0099-12-31'])(
    'accepts %s as a real local context date',
    (localDate) => {
        const normalized = normalizePreview({
            contract_version: 1,
            context_from: localDate,
            context_to: localDate,
            context_etag: 'c'.repeat(64),
            operations: [
                {
                    type: 'task_update',
                    uid: taskUid,
                    expected_revision: 3,
                    name: 'A',
                },
            ],
        });

        expect([normalized.context_from, normalized.context_to]).toEqual([
            localDate,
            localDate,
        ]);
    }
);

test('rejects year 0000 as a local context date', () => {
    expectPlannerError(
        () =>
            normalizePreview({
                contract_version: 1,
                context_from: '0000-01-01',
                context_to: '0000-01-01',
                context_etag: 'c'.repeat(64),
                operations: [
                    {
                        type: 'task_update',
                        uid: taskUid,
                        expected_revision: 3,
                        name: 'A',
                    },
                ],
            }),
        422,
        'INVALID_LOCAL_DATE'
    );
});

test.each(['task_future', 'block_future'])(
    'logicalTargetKey rejects unknown prefixed operation type %s',
    (type) => {
        expectPlannerError(
            () => logicalTargetKey({ type, uid: taskUid }),
            422,
            'UNKNOWN_OPERATION_TYPE'
        );
    }
);

test('returns a deeply frozen result detached from the caller input', () => {
    const choiceUid = '00000000-0000-4000-8000-000000000225';
    const input = applyEnvelope({
        type: 'task_update',
        uid: taskUid,
        expected_revision: 3,
        name: 'Before',
        tag_names: ['deep-work'],
    });
    input.protected_choices[choiceUid] = 'keep';

    const normalized = normalizeApply(input);

    expect(normalized).not.toBe(input);
    expect(normalized.operations).not.toBe(input.operations);
    expect(normalized.operations[0]).not.toBe(input.operations[0]);
    expect(normalized.operations[0].tag_names).not.toBe(
        input.operations[0].tag_names
    );
    expect(normalized.protected_choices).not.toBe(input.protected_choices);
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(Object.isFrozen(normalized.operations)).toBe(true);
    expect(Object.isFrozen(normalized.operations[0])).toBe(true);
    expect(Object.isFrozen(normalized.operations[0].tag_names)).toBe(true);
    expect(Object.isFrozen(normalized.protected_choices)).toBe(true);

    input.operations[0].name = 'After';
    input.operations[0].tag_names.push('mutated');
    input.protected_choices[choiceUid] = 'cancel';

    expect(normalized.operations[0].name).toBe('Before');
    expect(normalized.operations[0].tag_names).toEqual(['deep-work']);
    expect(normalized.protected_choices).toEqual({ [choiceUid]: 'keep' });
});

test('rejects an unknown root envelope field with exact status and code', () => {
    expectPlannerError(
        () =>
            normalizePreview(
                previewEnvelope(
                    {
                        type: 'task_update',
                        uid: taskUid,
                        expected_revision: 3,
                        name: 'A',
                    },
                    { surprise: true }
                )
            ),
        422,
        'UNKNOWN_FIELD'
    );
});

test('rejects a missing required root envelope field with exact status and code', () => {
    const input = previewEnvelope({
        type: 'task_update',
        uid: taskUid,
        expected_revision: 3,
        name: 'A',
    });
    delete input.context_etag;

    expectPlannerError(() => normalizePreview(input), 422, 'MISSING_FIELD');
});

test('apply rejects request_id in the body even when it matches the header', () => {
    const input = applyEnvelope(
        { type: 'task_update', uid: taskUid, expected_revision: 3, name: 'A' },
        { request_id: requestId }
    );

    expectPlannerError(
        () => normalizeApply(input, requestId),
        422,
        'UNKNOWN_FIELD'
    );
});

test.each([null, undefined, 'not-a-uuid'])(
    'apply rejects invalid or missing Idempotency-Key value %p',
    (headerRequestId) => {
        const input = applyEnvelope({
            type: 'task_update',
            uid: taskUid,
            expected_revision: 3,
            name: 'A',
        });

        expectPlannerError(
            () => normalizeApply(input, headerRequestId),
            422,
            'INVALID_UUID'
        );
    }
);

test.each([0, 101])('rejects an operation count of %i', (operationCount) => {
    const operation = {
        type: 'task_update',
        uid: taskUid,
        expected_revision: 3,
        name: 'A',
    };
    const input = previewEnvelope(operation, {
        operations: Array.from({ length: operationCount }, () => ({
            ...operation,
        })),
    });

    expectPlannerError(
        () => normalizePreview(input),
        422,
        'INVALID_OPERATIONS'
    );
});

test.each([
    [
        {
            type: 'task_create',
            uid: indexedUid(301),
            expected_absent: true,
            name: 'A',
        },
        {
            type: 'task_create',
            uid: indexedUid(301),
            expected_absent: true,
            name: 'A',
        },
    ],
    [
        {
            type: 'task_update',
            uid: indexedUid(302),
            expected_revision: 1,
            name: 'A',
        },
        {
            type: 'task_update',
            uid: indexedUid(302),
            expected_revision: 1,
            name: 'A',
        },
    ],
    [
        {
            type: 'task_lifecycle',
            uid: indexedUid(303),
            expected_revision: 1,
            action: 'archive',
        },
        {
            type: 'task_lifecycle',
            uid: indexedUid(303),
            expected_revision: 1,
            action: 'archive',
        },
    ],
    [
        {
            type: 'block_create',
            uid: indexedUid(304),
            task_uid: indexedUid(305),
            kind: 'task',
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            lock_policy: 'flexible',
            expected_absent: true,
        },
        {
            type: 'block_create',
            uid: indexedUid(304),
            task_uid: indexedUid(305),
            kind: 'task',
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
            lock_policy: 'flexible',
            notification_mode: 'default',
            expected_absent: true,
        },
    ],
    [
        {
            type: 'block_move',
            uid: indexedUid(306),
            expected_version: 1,
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
        },
        {
            type: 'block_move',
            uid: indexedUid(306),
            expected_version: 1,
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
        },
    ],
    [
        {
            type: 'block_resize',
            uid: indexedUid(307),
            expected_version: 1,
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
        },
        {
            type: 'block_resize',
            uid: indexedUid(307),
            expected_version: 1,
            start_at: '2026-09-02T08:00:00.000Z',
            end_at: '2026-09-02T08:30:00.000Z',
        },
    ],
    [
        { type: 'block_cancel', uid: indexedUid(308), expected_version: 1 },
        { type: 'block_cancel', uid: indexedUid(308), expected_version: 1 },
    ],
    [
        { type: 'block_restore', uid: indexedUid(309), expected_version: 1 },
        { type: 'block_restore', uid: indexedUid(309), expected_version: 1 },
    ],
    [
        {
            type: 'block_outcome',
            uid: indexedUid(310),
            expected_version: 1,
            outcome: 'done',
        },
        {
            type: 'block_outcome',
            uid: indexedUid(310),
            expected_version: 1,
            outcome: 'done',
        },
    ],
    [
        {
            type: 'block_notification',
            uid: indexedUid(311),
            expected_version: 1,
            notification_mode: 'default',
        },
        {
            type: 'block_notification',
            uid: indexedUid(311),
            expected_version: 1,
            notification_mode: 'default',
        },
    ],
    [
        {
            type: 'block_lock_change',
            uid: indexedUid(312),
            expected_version: 1,
            lock_policy: 'flexible',
        },
        {
            type: 'block_lock_change',
            uid: indexedUid(312),
            expected_version: 1,
            lock_policy: 'flexible',
        },
    ],
])('normalizes an exact minimal operation payload', (input, expected) => {
    expect(
        normalizeOperation(input, {
            actorKind: 'ui',
            ownerTimeZone: 'Europe/Moscow',
        })
    ).toEqual(expected);
});

test.each([
    ['block_outcome', 'lock_policy', 'flexible'],
    ['block_outcome', 'manual_unlock_confirmed', true],
    ['block_outcome', 'notification_lead_minutes', 60],
    ['block_notification', 'lock_policy', 'flexible'],
    ['block_notification', 'manual_unlock_confirmed', true],
])('rejects %s.%s as an unknown field', (type, field, value) => {
    const operation =
        type === 'block_outcome'
            ? {
                  type,
                  uid: indexedUid(313),
                  expected_version: 1,
                  outcome: 'done',
              }
            : {
                  type,
                  uid: indexedUid(314),
                  expected_version: 1,
                  notification_mode: 'default',
              };
    operation[field] = value;

    expectPlannerError(
        () =>
            normalizeOperation(operation, {
                actorKind: 'ui',
                ownerTimeZone: 'Europe/Moscow',
            }),
        422,
        'UNKNOWN_FIELD'
    );
});

test.each([
    ['expected_revision', 1],
    ['expected_revision', Number.MAX_SAFE_INTEGER - 1],
    ['expected_version', 1],
    ['expected_version', Number.MAX_SAFE_INTEGER - 1],
])('accepts CAS boundary %s=%p', (field, value) => {
    const operation =
        field === 'expected_revision'
            ? {
                  type: 'task_update',
                  uid: indexedUid(315),
                  expected_revision: value,
                  name: 'A',
              }
            : {
                  type: 'block_cancel',
                  uid: indexedUid(316),
                  expected_version: value,
              };

    expect(
        normalizeOperation(operation, {
            actorKind: 'ui',
            ownerTimeZone: 'Europe/Moscow',
        })[field]
    ).toBe(value);
});

test.each([
    ['expected_revision', 0],
    ['expected_revision', 1.5],
    ['expected_revision', '1'],
    ['expected_version', 0],
    ['expected_version', 1.5],
    ['expected_version', '1'],
])('rejects invalid CAS value %s=%p', (field, value) => {
    const operation =
        field === 'expected_revision'
            ? {
                  type: 'task_update',
                  uid: indexedUid(317),
                  expected_revision: value,
                  name: 'A',
              }
            : {
                  type: 'block_cancel',
                  uid: indexedUid(318),
                  expected_version: value,
              };

    expectPlannerError(
        () =>
            normalizeOperation(operation, {
                actorKind: 'ui',
                ownerTimeZone: 'Europe/Moscow',
            }),
        422,
        'INVALID_INTEGER'
    );
});

test('accepts an inclusive context range of exactly 366 local dates', () => {
    const normalized = normalizePreview({
        contract_version: 1,
        context_from: '2024-01-01',
        context_to: '2024-12-31',
        context_etag: 'c'.repeat(64),
        operations: [
            {
                type: 'task_update',
                uid: indexedUid(319),
                expected_revision: 1,
                name: 'A',
            },
        ],
    });

    expect([normalized.context_from, normalized.context_to]).toEqual([
        '2024-01-01',
        '2024-12-31',
    ]);
});

test('rejects an inclusive context range of 367 local dates', () => {
    expectPlannerError(
        () =>
            normalizePreview({
                contract_version: 1,
                context_from: '2024-01-01',
                context_to: '2025-01-01',
                context_etag: 'c'.repeat(64),
                operations: [
                    {
                        type: 'task_update',
                        uid: indexedUid(320),
                        expected_revision: 1,
                        name: 'A',
                    },
                ],
            }),
        422,
        'INVALID_CONTEXT_RANGE'
    );
});

test('accepts the 23-hour spring-forward local day', () => {
    expect(
        normalizeBlockInterval({
            startAt: '2026-03-08T05:00:00.000Z',
            endAt: '2026-03-09T04:00:00.000Z',
            ownerTimeZone: 'America/New_York',
        })
    ).toEqual({
        startAt: '2026-03-08T05:00:00.000Z',
        endAt: '2026-03-09T04:00:00.000Z',
        durationMinutes: 1380,
    });
});

test('rejects the full 25-hour fall-back local day by duration', () => {
    expectPlannerError(
        () =>
            normalizeBlockInterval({
                startAt: '2026-11-01T04:00:00.000Z',
                endAt: '2026-11-02T05:00:00.000Z',
                ownerTimeZone: 'America/New_York',
            }),
        422,
        'INVALID_BLOCK_DURATION'
    );
});

test('accepts an interval across the repeated fall-back hour on one local day', () => {
    expect(
        normalizeBlockInterval({
            startAt: '2026-11-01T05:30:00.000Z',
            endAt: '2026-11-01T06:30:00.000Z',
            ownerTimeZone: 'America/New_York',
        })
    ).toEqual({
        startAt: '2026-11-01T05:30:00.000Z',
        endAt: '2026-11-01T06:30:00.000Z',
        durationMinutes: 60,
    });
});

test('rejects a short interval that crosses owner-local midnight', () => {
    expectPlannerError(
        () =>
            normalizeBlockInterval({
                startAt: '2026-03-09T03:45:00.000Z',
                endAt: '2026-03-09T04:15:00.000Z',
                ownerTimeZone: 'America/New_York',
            }),
        422,
        'OVERNIGHT_BLOCK'
    );
});

test('trims, NFC-normalizes, and deduplicates tag names in first-seen order', () => {
    const normalized = normalizeOperation(
        {
            type: 'task_update',
            uid: indexedUid(321),
            expected_revision: 1,
            tag_names: ['  Café  ', 'Cafe\u0301', 'deep-work', 'deep-work'],
        },
        { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
    );

    expect(normalized.tag_names).toEqual(['Café', 'deep-work']);
});

test('accepts exactly 20 distinct tag names', () => {
    const tagNames = Array.from({ length: 20 }, (_, index) => `tag-${index}`);
    const normalized = normalizeOperation(
        {
            type: 'task_update',
            uid: indexedUid(322),
            expected_revision: 1,
            tag_names: tagNames,
        },
        { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
    );

    expect(normalized.tag_names).toEqual(tagNames);
});

test('rejects 21 tag names', () => {
    const tagNames = Array.from({ length: 21 }, (_, index) => `tag-${index}`);

    expectPlannerError(
        () =>
            normalizeOperation(
                {
                    type: 'task_update',
                    uid: indexedUid(323),
                    expected_revision: 1,
                    tag_names: tagNames,
                },
                { actorKind: 'ui', ownerTimeZone: 'Europe/Moscow' }
            ),
        422,
        'INVALID_TAG_NAMES'
    );
});

test.each([1, 100])(
    'accepts %i operations with unique UUIDs',
    (operationCount) => {
        const operations = Array.from(
            { length: operationCount },
            (_, index) => ({
                type: 'task_update',
                uid: indexedUid(400 + index),
                expected_revision: 1,
                name: `Task ${index + 1}`,
            })
        );
        const input = {
            contract_version: 1,
            context_from: operationCount === 1 ? null : '2026-09-01',
            context_to: operationCount === 1 ? null : '2026-09-01',
            context_etag: operationCount === 1 ? null : 'c'.repeat(64),
            operations,
        };

        const normalized = normalizePreview(input);

        expect(normalized.operations).toHaveLength(operationCount);
        expect(normalized.operations.map(({ uid }) => uid)).toEqual(
            operations.map(({ uid }) => uid)
        );
    }
);

function envelopeWithCanonicalByteLength(targetBytes) {
    const operations = Array.from({ length: 100 }, (_, index) => ({
        type: 'task_update',
        uid: indexedUid(600 + index),
        expected_revision: 1,
        note: '',
    }));
    const envelope = {
        contract_version: 1,
        context_from: '2026-09-01',
        context_to: '2026-09-01',
        context_etag: 'c'.repeat(64),
        operations,
    };
    let remaining =
        targetBytes - Buffer.byteLength(canonicalize(envelope), 'utf8');
    for (const operation of operations) {
        const chunkLength = Math.min(remaining, 20000);
        operation.note = 'x'.repeat(chunkLength);
        remaining -= chunkLength;
        if (remaining === 0) break;
    }
    if (remaining !== 0) throw new Error('UNREACHABLE_CANONICAL_BYTE_TARGET');
    return envelope;
}

test('accepts a canonical request body of exactly 262144 UTF-8 bytes', () => {
    const input = envelopeWithCanonicalByteLength(262144);
    expect(Buffer.byteLength(canonicalize(input), 'utf8')).toBe(262144);
    expect(normalizePreview(input).operations).toHaveLength(100);
});

test('rejects a canonical request body of 262145 UTF-8 bytes', () => {
    const input = envelopeWithCanonicalByteLength(262145);
    expect(Buffer.byteLength(canonicalize(input), 'utf8')).toBe(262145);
    expectPlannerError(
        () => normalizePreview(input),
        413,
        'PLANNER_BODY_TOO_LARGE'
    );
});

const atomicRecurringCreate = () => [
    {
        type: 'task_create',
        uid: taskUid,
        expected_absent: true,
        name: 'Recurring create',
        due_date: '2026-09-01T09:00:00.000Z',
    },
    {
        type: 'recurrence_change',
        task_uid: taskUid,
        expected_revision: 1,
        action: 'set',
        recurrence_type: 'daily',
        recurrence_interval: 1,
    },
];
const atomicRecurringEnvelope = (operations) => ({
    contract_version: 1,
    context_from: '2026-09-01',
    context_to: '2026-09-08',
    context_etag: 'c'.repeat(64),
    operations,
});

test.each(['ui', 'hermes'])(
    'atomic recurring create is the exact same-UID two-operation exception for %s',
    (actorKind) => {
        const operations = atomicRecurringCreate();
        const input = atomicRecurringEnvelope(operations);
        expect(
            normalizePlannerEnvelope(input, {
                mode: 'preview',
                actorKind,
                headerRequestId: null,
                ownerTimeZone: 'UTC',
            }).operations
        ).toEqual(operations);
    }
);
test.each([
    ['reverse order', ([create, set]) => [set, create]],
    [
        'third operation on another target',
        ([create, set]) => [
            create,
            set,
            {
                type: 'task_create',
                uid: indexedUid(119),
                expected_absent: true,
                name: 'Third',
            },
        ],
    ],
    [
        'third operation on the same target',
        ([create, set]) => [
            create,
            set,
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 2,
                name: 'Third',
            },
        ],
    ],
    [
        'stop instead of set',
        ([create]) => [
            create,
            {
                type: 'recurrence_change',
                task_uid: taskUid,
                expected_revision: 1,
                action: 'stop',
            },
        ],
    ],
    [
        'wrong progressive revision',
        ([create, set]) => [create, { ...set, expected_revision: 2 }],
    ],
    ['duplicate create', ([create]) => [create, { ...create }]],
])(
    'atomic recurring create rejects %s without relaxing duplicate targets',
    (_label, change) => {
        expectPlannerError(
            () =>
                normalizePreview(
                    atomicRecurringEnvelope(change(atomicRecurringCreate()))
                ),
            422,
            'DUPLICATE_TARGET'
        );
    }
);
test('atomic recurring create still requires a context seal', () => {
    expectPlannerError(
        () =>
            normalizePreview({
                contract_version: 1,
                context_from: null,
                context_to: null,
                context_etag: null,
                operations: atomicRecurringCreate(),
            }),
        422,
        'CONTEXT_REQUIRED'
    );
});

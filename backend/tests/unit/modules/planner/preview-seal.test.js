'use strict';

const {
    buildPreviewSeal,
    computePreviewHash,
    buildFutureImpactSeal,
    computeImpactHash,
} = require('../../../../modules/planner/services/previewService');
const {
    APPLY_TRANSACTION_TIME_V1,
} = require('../../../../modules/planner/domain/effect-timestamps');
const {
    buildApplyReceiptSeal,
    computeApplyRequestHash,
} = require('../../../../modules/planner/domain/apply-receipt-seal');

const taskUid = '00000000-0000-4000-8000-000000000701';
const blockUid = '00000000-0000-4000-8000-000000000702';
const noteUid = '00000000-0000-4000-8000-000000000703';
const scopeUid = '00000000-0000-4000-8000-000000000709';
const absentUid = '00000000-0000-4000-8000-000000000710';

function previewSealFixture() {
    return {
        contract_version: 1,
        owner_uid: 'owner-seal',
        context_from: '2026-09-01',
        context_to: '2026-09-07',
        context_etag: '1'.repeat(64),
        normalized_operations: [
            {
                type: 'task_update',
                uid: taskUid,
                expected_revision: 4,
                name: 'After',
            },
        ],
        preconditions: [
            {
                kind: 'note',
                uid: noteUid,
                expected_note_etag: '5'.repeat(64),
            },
            {
                kind: 'row',
                target_type: 'project',
                uid: scopeUid,
                expected_etag: '3'.repeat(64),
            },
            {
                kind: 'row',
                target_type: 'schedule_block',
                uid: blockUid,
                expected_version: 2,
            },
            {
                kind: 'row',
                target_type: 'task',
                uid: taskUid,
                expected_revision: 4,
            },
            {
                kind: 'row',
                target_type: 'task',
                uid: absentUid,
                expected_absent: true,
            },
            {
                kind: 'settings',
                owner_uid: 'owner-seal',
                expected_settings_etag: '4'.repeat(64),
            },
        ],
        normalized_effects: [
            {
                type: 'task_lifecycle',
                target_type: 'task',
                uid: taskUid,
                expected_revision: 4,
                expected_version: null,
                before: { archived_at: null },
                after: { archived_at: APPLY_TRANSACTION_TIME_V1 },
            },
        ],
        impact_hash: 'a'.repeat(64),
        protected_options: {
            [blockUid]: {
                expected_version: 2,
                choices: ['keep', 'cancel'],
            },
        },
    };
}

const previewMutations = [
    [
        'contract_version',
        (seal) => {
            seal.contract_version = 2;
        },
    ],
    [
        'owner_uid',
        (seal) => {
            seal.owner_uid = 'owner-seal-2';
        },
    ],
    [
        'context_from',
        (seal) => {
            seal.context_from = '2026-09-02';
        },
    ],
    [
        'context_to',
        (seal) => {
            seal.context_to = '2026-09-08';
        },
    ],
    [
        'context_etag',
        (seal) => {
            seal.context_etag = '2'.repeat(64);
        },
    ],
    [
        'normalized_operations',
        (seal) => {
            seal.normalized_operations[0].name = 'Changed operation';
        },
    ],
    [
        'Task row precondition',
        (seal) => {
            seal.preconditions[3].expected_revision = 5;
        },
    ],
    [
        'ScheduleBlock row precondition',
        (seal) => {
            seal.preconditions[2].expected_version = 3;
        },
    ],
    [
        'scope row precondition',
        (seal) => {
            seal.preconditions[1].expected_etag = '6'.repeat(64);
        },
    ],
    [
        'row absence precondition',
        (seal) => {
            seal.preconditions[4].uid = '00000000-0000-4000-8000-000000000711';
        },
    ],
    [
        'settings precondition',
        (seal) => {
            seal.preconditions[5].expected_settings_etag = '7'.repeat(64);
        },
    ],
    [
        'Note precondition',
        (seal) => {
            seal.preconditions[0].expected_note_etag = '8'.repeat(64);
        },
    ],
    [
        'normalized_effects',
        (seal) => {
            seal.normalized_effects[0].after.archived_at = null;
        },
    ],
    [
        'impact_hash',
        (seal) => {
            seal.impact_hash = 'b'.repeat(64);
        },
    ],
    [
        'protected_options',
        (seal) => {
            seal.protected_options[blockUid].expected_version = 3;
        },
    ],
];

test('PreviewSealV1 has only the canonical ten flat fields', () => {
    const seal = buildPreviewSeal(previewSealFixture());

    expect(Object.keys(seal)).toEqual([
        'contract_version',
        'owner_uid',
        'context_from',
        'context_to',
        'context_etag',
        'normalized_operations',
        'preconditions',
        'normalized_effects',
        'impact_hash',
        'protected_options',
    ]);
    expect(() =>
        buildPreviewSeal({
            ...previewSealFixture(),
            request_id: '00000000-0000-4000-8000-000000000704',
        })
    ).toThrow('UNKNOWN_PREVIEW_SEAL_FIELD');
    expect(() =>
        buildPreviewSeal({
            ...previewSealFixture(),
            context: {
                from: '2026-09-01',
                to: '2026-09-07',
                etag: '1'.repeat(64),
            },
        })
    ).toThrow('UNKNOWN_PREVIEW_SEAL_FIELD');
});

test('PreviewSealV1 is a detached recursively frozen snapshot', () => {
    const input = previewSealFixture();
    const seal = buildPreviewSeal(input);
    input.normalized_operations[0].name = 'Mutated';
    input.preconditions[0].expected_note_etag = 'f'.repeat(64);
    input.protected_options[blockUid].choices.reverse();

    expect(seal.normalized_operations[0].name).toBe('After');
    expect(seal.preconditions[0].expected_note_etag).toBe('5'.repeat(64));
    expect(seal.protected_options[blockUid].choices).toEqual([
        'keep',
        'cancel',
    ]);
    expect(Object.isFrozen(seal)).toBe(true);
    expect(Object.isFrozen(seal.normalized_operations[0])).toBe(true);
    expect(Object.isFrozen(seal.protected_options[blockUid].choices)).toBe(
        true
    );
});

test.each([
    [
        'non UUID choice key',
        (seal) => {
            seal.protected_options.invalid = seal.protected_options[blockUid];
            delete seal.protected_options[blockUid];
        },
    ],
    [
        'non incrementable choice version',
        (seal) => {
            seal.protected_options[blockUid].expected_version =
                Number.MAX_SAFE_INTEGER;
        },
    ],
    [
        'reordered choices',
        (seal) => {
            seal.protected_options[blockUid].choices = ['cancel', 'keep'];
        },
    ],
    [
        'extra choice field',
        (seal) => {
            seal.protected_options[blockUid].extra = true;
        },
    ],
])('rejects protected_options with %s', (_label, mutate) => {
    const seal = previewSealFixture();
    mutate(seal);

    expect(() => buildPreviewSeal(seal)).toThrow('INVALID_PROTECTED_OPTIONS');
});

test.each([
    [
        'partial null triple',
        (seal) => {
            seal.context_from = null;
        },
    ],
    [
        'invalid local date',
        (seal) => {
            seal.context_from = '2026-02-30';
        },
    ],
    [
        'reverse range',
        (seal) => {
            seal.context_from = '2026-09-08';
        },
    ],
    [
        'range longer than 366 days',
        (seal) => {
            seal.context_from = '2025-09-01';
        },
    ],
])('rejects %s in the sealed context triple', (_label, mutate) => {
    const seal = previewSealFixture();
    mutate(seal);

    expect(() => buildPreviewSeal(seal)).toThrow('INVALID_CONTEXT_RANGE');
});

test('rejects hostile preview values without invoking their traps or getters', () => {
    let touches = 0;
    const poison = () => {
        touches += 1;
        throw new Error('HOSTILE_VALUE_TOUCHED');
    };
    const topProxy = new Proxy(previewSealFixture(), {
        get: poison,
        getOwnPropertyDescriptor: poison,
        getPrototypeOf: poison,
        ownKeys: poison,
    });
    expect(() => buildPreviewSeal(topProxy)).toThrow(
        'UNKNOWN_PREVIEW_SEAL_FIELD'
    );
    expect(touches).toBe(0);

    const accessor = previewSealFixture();
    Object.defineProperty(accessor, 'context_from', {
        enumerable: true,
        get: poison,
    });
    expect(() => buildPreviewSeal(accessor)).toThrow(
        'UNKNOWN_PREVIEW_SEAL_FIELD'
    );
    expect(touches).toBe(0);

    const nestedProxy = previewSealFixture();
    nestedProxy.normalized_operations[0] = new Proxy(
        nestedProxy.normalized_operations[0],
        {
            get: poison,
            getOwnPropertyDescriptor: poison,
            getPrototypeOf: poison,
            ownKeys: poison,
        }
    );
    expect(() => buildPreviewSeal(nestedProxy)).toThrow('INVALID_PREVIEW_SEAL');
    expect(touches).toBe(0);
});

test.each([
    ['Task revision', 3, 'expected_revision'],
    ['ScheduleBlock version', 2, 'expected_version'],
])('rejects a non-incrementable %s precondition', (_label, index, field) => {
    for (const value of [
        Number.MAX_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER + 1,
    ]) {
        const input = previewSealFixture();
        input.preconditions[index][field] = value;

        expect(() => buildPreviewSeal(input)).toThrow('INVALID_PRECONDITION');
    }
});

test.each(previewMutations)(
    '%s independently changes preview_hash',
    (_label, mutate) => {
        const baseline = previewSealFixture();
        const changed = JSON.parse(JSON.stringify(baseline));
        mutate(changed);

        expect(computePreviewHash(changed)).not.toBe(
            computePreviewHash(baseline)
        );
    }
);

test('symbolic apply time prevents raw preview/apply clock drift', () => {
    const atPreviewClock = previewSealFixture();
    const atLaterApplyClock = previewSealFixture();

    expect(atPreviewClock.normalized_effects[0].after.archived_at).toBe(
        APPLY_TRANSACTION_TIME_V1
    );
    expect(computePreviewHash(buildPreviewSeal(atLaterApplyClock))).toBe(
        computePreviewHash(buildPreviewSeal(atPreviewClock))
    );
});

const ongoingUid = '00000000-0000-4000-8000-000000000712';
const startsNowUid = '00000000-0000-4000-8000-000000000713';
const tiedFutureUid = '00000000-0000-4000-8000-000000000714';
const insertedFutureUid = '00000000-0000-4000-8000-000000000715';

function blockSnapshotFixture() {
    return [
        {
            uid: ongoingUid,
            task_uid: taskUid,
            state: 'scheduled',
            version: 1,
            lock_policy: 'flexible',
            start_at: '2026-09-01T07:45:00.000Z',
            end_at: '2026-09-01T08:15:00.000Z',
        },
        {
            uid: startsNowUid,
            task_uid: taskUid,
            state: 'scheduled',
            version: 1,
            lock_policy: 'flexible',
            start_at: '2026-09-01T08:00:00.000Z',
            end_at: '2026-09-01T08:30:00.000Z',
        },
        {
            uid: blockUid,
            task_uid: taskUid,
            state: 'scheduled',
            version: 2,
            lock_policy: 'protected',
            start_at: '2026-09-01T09:00:00.000Z',
            end_at: '2026-09-01T09:30:00.000Z',
        },
        {
            uid: tiedFutureUid,
            task_uid: taskUid,
            state: 'scheduled',
            version: 3,
            lock_policy: 'locked',
            start_at: '2026-09-01T09:00:00.000Z',
            end_at: '2026-09-01T10:00:00.000Z',
        },
    ];
}

function scheduledCandidateFixture(snapshot = blockSnapshotFixture()) {
    return snapshot
        .filter((row) => row.state === 'scheduled')
        .map(({ state: _state, ...row }) => row);
}

test('future impact seal uses a strict DB-clock cut with stable start/UID tie ordering', () => {
    const seal = buildFutureImpactSeal({
        scheduledCandidates: scheduledCandidateFixture(),
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });

    expect(seal.future_boundary).toEqual({
        clock_source: 'sqlite_transaction_now_ms',
        predicate: 'start_at_gt',
        cut: [
            {
                uid: ongoingUid,
                task_uid: taskUid,
                expected_version: 1,
                start_at: '2026-09-01T07:45:00.000Z',
                side: 'nonfuture',
            },
            {
                uid: startsNowUid,
                task_uid: taskUid,
                expected_version: 1,
                start_at: '2026-09-01T08:00:00.000Z',
                side: 'nonfuture',
            },
            {
                uid: blockUid,
                task_uid: taskUid,
                expected_version: 2,
                start_at: '2026-09-01T09:00:00.000Z',
                side: 'future',
            },
            {
                uid: tiedFutureUid,
                task_uid: taskUid,
                expected_version: 3,
                start_at: '2026-09-01T09:00:00.000Z',
                side: 'future',
            },
        ],
    });
    expect(seal.impacts.map((impact) => impact.uid)).toEqual([
        blockUid,
        tiedFutureUid,
    ]);
    expect(
        seal.impacts.every((impact) => impact.expected_revision === null)
    ).toBe(true);
});

test('future impact hash is stable inside one cut interval and changes at equality', () => {
    const candidates = scheduledCandidateFixture();
    const atEight = buildFutureImpactSeal({
        scheduledCandidates: candidates,
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });
    const atEightThirty = buildFutureImpactSeal({
        scheduledCandidates: candidates,
        transactionNowMs: Date.parse('2026-09-01T08:30:00.000Z'),
    });
    const atNine = buildFutureImpactSeal({
        scheduledCandidates: candidates,
        transactionNowMs: Date.parse('2026-09-01T09:00:00.000Z'),
    });

    expect(computeImpactHash(atEightThirty)).toBe(computeImpactHash(atEight));
    expect(computeImpactHash(atNine)).not.toBe(computeImpactHash(atEight));
    expect(
        atNine.future_boundary.cut
            .filter((row) => row.start_at === '2026-09-01T09:00:00.000Z')
            .every((row) => row.side === 'nonfuture')
    ).toBe(true);
    expect(atNine.impacts).toEqual([]);
});

const candidateMutations = [
    [
        'insert',
        (rows) => [
            ...rows,
            {
                uid: insertedFutureUid,
                task_uid: taskUid,
                state: 'scheduled',
                version: 1,
                lock_policy: 'flexible',
                start_at: '2026-09-01T10:00:00.000Z',
                end_at: '2026-09-01T10:30:00.000Z',
            },
        ],
    ],
    ['delete', (rows) => rows.filter((row) => row.uid !== tiedFutureUid)],
    [
        'state scheduled-to-cancelled',
        (rows) =>
            rows.map((row) =>
                row.uid === blockUid
                    ? { ...row, state: 'cancelled', version: 3 }
                    : row
            ),
    ],
    [
        'version',
        (rows) =>
            rows.map((row) =>
                row.uid === blockUid ? { ...row, version: 4 } : row
            ),
    ],
    [
        'start',
        (rows) =>
            rows.map((row) =>
                row.uid === blockUid
                    ? {
                          ...row,
                          start_at: '2026-09-01T09:15:00.000Z',
                          end_at: '2026-09-01T09:45:00.000Z',
                      }
                    : row
            ),
    ],
];

test.each(candidateMutations)(
    '%s changes the future cut or impacts',
    (_label, mutate) => {
        const baseline = blockSnapshotFixture();
        const changed = mutate(JSON.parse(JSON.stringify(baseline)));
        const now = Date.parse('2026-09-01T08:00:00.000Z');

        expect(
            computeImpactHash(
                buildFutureImpactSeal({
                    scheduledCandidates: scheduledCandidateFixture(changed),
                    transactionNowMs: now,
                })
            )
        ).not.toBe(
            computeImpactHash(
                buildFutureImpactSeal({
                    scheduledCandidates: scheduledCandidateFixture(baseline),
                    transactionNowMs: now,
                })
            )
        );
    }
);

test('future boundary rule is hash-sensitive without hashing raw clock milliseconds', () => {
    const baseline = buildFutureImpactSeal({
        scheduledCandidates: scheduledCandidateFixture(),
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });

    expect(Object.hasOwn(baseline.future_boundary, 'transaction_now_ms')).toBe(
        false
    );
    const changed = JSON.parse(JSON.stringify(baseline));
    changed.future_boundary.predicate = 'start_at_gte';
    expect(computeImpactHash(changed)).not.toBe(computeImpactHash(baseline));
});

test('future impact reads native Date instants without consulting hostile own methods', () => {
    let touches = 0;
    const start = new Date('2026-09-01T09:00:00.000Z');
    Object.defineProperty(start, 'getTime', {
        get() {
            touches += 1;
            throw new Error('HOSTILE_DATE_METHOD_TOUCHED');
        },
    });
    const candidate = scheduledCandidateFixture()[2];
    candidate.start_at = start;

    const seal = buildFutureImpactSeal({
        scheduledCandidates: [candidate],
        transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
    });

    expect(touches).toBe(0);
    expect(seal.impacts[0].start_at).toBe('2026-09-01T09:00:00.000Z');
});

test.each([
    [
        'duplicate UID',
        () => {
            const candidate = scheduledCandidateFixture()[0];
            return [candidate, { ...candidate }];
        },
    ],
    [
        'extra candidate field',
        () => [{ ...scheduledCandidateFixture()[0], state: 'scheduled' }],
    ],
    [
        'invalid block UID',
        () => [{ ...scheduledCandidateFixture()[0], uid: 'opaque-block' }],
    ],
    [
        'invalid Task UID unicode',
        () => [{ ...scheduledCandidateFixture()[0], task_uid: '\ud800' }],
    ],
    [
        'non incrementable version',
        () => [
            {
                ...scheduledCandidateFixture()[0],
                version: Number.MAX_SAFE_INTEGER,
            },
        ],
    ],
    [
        'unknown lock policy',
        () => [{ ...scheduledCandidateFixture()[0], lock_policy: 'surprise' }],
    ],
    [
        'empty interval',
        () => [
            {
                ...scheduledCandidateFixture()[0],
                end_at: scheduledCandidateFixture()[0].start_at,
            },
        ],
    ],
])('rejects future candidate with %s', (_label, makeCandidates) => {
    expect(() =>
        buildFutureImpactSeal({
            scheduledCandidates: makeCandidates(),
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    ).toThrow('INVALID_FUTURE_IMPACT_INPUT');
});

test('rejects hostile future inputs without invoking traps or accessors', () => {
    let touches = 0;
    const poison = () => {
        touches += 1;
        throw new Error('HOSTILE_FUTURE_INPUT_TOUCHED');
    };
    const root = new Proxy(
        {
            scheduledCandidates: [],
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        },
        {
            get: poison,
            getOwnPropertyDescriptor: poison,
            getPrototypeOf: poison,
            ownKeys: poison,
        }
    );
    expect(() => buildFutureImpactSeal(root)).toThrow(
        'INVALID_FUTURE_IMPACT_INPUT'
    );
    expect(touches).toBe(0);

    const candidate = scheduledCandidateFixture()[0];
    Object.defineProperty(candidate, 'start_at', {
        enumerable: true,
        get: poison,
    });
    expect(() =>
        buildFutureImpactSeal({
            scheduledCandidates: [candidate],
            transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
        })
    ).toThrow('INVALID_FUTURE_IMPACT_INPUT');
    expect(touches).toBe(0);
});

test('apply request_id changes only the receipt request hash', () => {
    const previewHash = computePreviewHash(
        buildPreviewSeal(previewSealFixture())
    );
    const receipt = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000705',
        actor_kind: 'ui',
        principal_record_id: 'owner-seal',
        context_from: '2026-09-01',
        context_to: '2026-09-07',
        context_etag: '1'.repeat(64),
        preview_hash: previewHash,
        impact_hash: 'a'.repeat(64),
        normalized_operations: previewSealFixture().normalized_operations,
        preconditions: previewSealFixture().preconditions,
        protected_choices: { [blockUid]: 'cancel' },
    };
    const otherApplyId = {
        ...receipt,
        request_id: '00000000-0000-4000-8000-000000000706',
    };

    expect(
        computeApplyRequestHash(buildApplyReceiptSeal(otherApplyId))
    ).not.toBe(computeApplyRequestHash(buildApplyReceiptSeal(receipt)));
    expect(computePreviewHash(buildPreviewSeal(previewSealFixture()))).toBe(
        previewHash
    );
});

test('apply receipt hash is bound to authenticated principal identity', () => {
    const base = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000716',
        actor_kind: 'ui',
        principal_record_id: 'owner-seal',
        context_from: null,
        context_to: null,
        context_etag: null,
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        normalized_operations: previewSealFixture().normalized_operations,
        preconditions: previewSealFixture().preconditions,
        protected_choices: {},
    };

    expect(
        computeApplyRequestHash(
            buildApplyReceiptSeal({
                ...base,
                principal_record_id: 'owner-other',
            })
        )
    ).not.toBe(computeApplyRequestHash(buildApplyReceiptSeal(base)));
});

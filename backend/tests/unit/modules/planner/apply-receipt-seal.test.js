'use strict';

const {
    canonicalize,
    sha256Jcs,
} = require('../../../../modules/planner/domain/canonical-json');
const receiptSealModule = require('../../../../modules/planner/domain/apply-receipt-seal');

const { APPLY_RECEIPT_KEYS, buildApplyReceiptSeal, computeApplyRequestHash } =
    receiptSealModule;

const VALID_SEAL = {
    contract_version: 1,
    request_id: '00000000-0000-4000-8000-000000001301',
    actor_kind: 'ui',
    principal_record_id: 'owner-receipt',
    context_from: '2026-09-01',
    context_to: '2026-09-07',
    context_etag: 'c'.repeat(64),
    preview_hash: 'a'.repeat(64),
    impact_hash: null,
    normalized_operations: [
        {
            type: 'task_update',
            uid: '00000000-0000-4000-8000-000000001302',
            expected_revision: 1,
            patch: { name: 'After' },
        },
    ],
    preconditions: [
        {
            kind: 'row',
            target_type: 'task',
            uid: '00000000-0000-4000-8000-000000001302',
            expected_revision: 1,
        },
    ],
    protected_choices: {},
};

function cloneSeal(overrides = {}) {
    return {
        ...JSON.parse(JSON.stringify(VALID_SEAL)),
        ...overrides,
    };
}

function withoutField(field) {
    const value = cloneSeal();
    delete value[field];
    return value;
}

function createTrapCountingProxy(target) {
    let trapCount = 0;
    const count = (operation) =>
        function trap(...args) {
            trapCount += 1;
            return Reflect[operation](...args);
        };
    return {
        proxy: new Proxy(target, {
            get: count('get'),
            getOwnPropertyDescriptor: count('getOwnPropertyDescriptor'),
            getPrototypeOf: count('getPrototypeOf'),
            has: count('has'),
            ownKeys: count('ownKeys'),
        }),
        getTrapCount: () => trapCount,
    };
}

describe('apply receipt seal', () => {
    test('exposes only the immutable key contract and its two operations', () => {
        expect(Object.keys(receiptSealModule).sort()).toEqual([
            'APPLY_RECEIPT_KEYS',
            'buildApplyReceiptSeal',
            'computeApplyRequestHash',
        ]);
        expect(APPLY_RECEIPT_KEYS).toEqual([
            'contract_version',
            'request_id',
            'actor_kind',
            'principal_record_id',
            'context_from',
            'context_to',
            'context_etag',
            'preview_hash',
            'impact_hash',
            'normalized_operations',
            'preconditions',
            'protected_choices',
        ]);
        expect(Object.isFrozen(APPLY_RECEIPT_KEYS)).toBe(true);
    });

    test('builds exactly twelve deeply frozen fields in contract order', () => {
        const built = buildApplyReceiptSeal(VALID_SEAL);

        expect(Object.keys(built)).toEqual(APPLY_RECEIPT_KEYS);
        expect(built).toEqual(VALID_SEAL);
        expect(Object.isFrozen(built)).toBe(true);
        expect(Object.isFrozen(built.normalized_operations)).toBe(true);
        expect(Object.isFrozen(built.normalized_operations[0].patch)).toBe(
            true
        );
        expect(Object.isFrozen(built.preconditions)).toBe(true);
        expect(Object.isFrozen(built.protected_choices)).toBe(true);
    });

    test('takes a detached canonical snapshot before freezing it', () => {
        const input = cloneSeal();
        const built = buildApplyReceiptSeal(input);

        input.normalized_operations[0].patch.name = 'Mutated';
        input.preconditions[0].expected_revision = 99;
        input.protected_choices.extra = 'cancel';

        expect(built.normalized_operations[0].patch.name).toBe('After');
        expect(built.preconditions[0].expected_revision).toBe(1);
        expect(built.protected_choices).toEqual({});
        expect(built.normalized_operations).not.toBe(
            input.normalized_operations
        );
    });

    test('accepts an exact key set in any insertion order and emits one hash', () => {
        const reversed = Object.fromEntries(
            [...APPLY_RECEIPT_KEYS]
                .reverse()
                .map((key) => [key, cloneSeal()[key]])
        );
        const built = buildApplyReceiptSeal(reversed);

        expect(Object.keys(built)).toEqual(APPLY_RECEIPT_KEYS);
        expect(built).toEqual(VALID_SEAL);
        expect(computeApplyRequestHash(reversed)).toBe(
            computeApplyRequestHash(VALID_SEAL)
        );
        expect(computeApplyRequestHash(built)).toBe(sha256Jcs(built));
        expect(computeApplyRequestHash(built)).toMatch(/^[0-9a-f]{64}$/);
    });

    test.each([
        ['missing field', withoutField('context_to')],
        ['extra field', { ...cloneSeal(), extra: true }],
    ])('rejects an inexact top-level key set: %s', (_label, input) => {
        expect(() => buildApplyReceiptSeal(input)).toThrow(
            'UNKNOWN_APPLY_RECEIPT_SEAL_FIELD'
        );
    });

    test.each([
        ['null', null],
        ['array', []],
        ['string', 'seal'],
        ['number', 1],
        ['undefined', undefined],
    ])('rejects a non-object root: %s', (_label, input) => {
        expect(() => buildApplyReceiptSeal(input)).toThrow(
            'INVALID_APPLY_RECEIPT_SEAL'
        );
    });

    test.each([
        ['wrong contract version', { contract_version: 2 }],
        [
            'uppercase request UUID',
            { request_id: 'AAAAAAAA-0000-4000-8000-000000001301' },
        ],
        [
            'non-v4 request UUID',
            { request_id: '00000000-0000-3000-8000-000000001301' },
        ],
        ['unknown actor', { actor_kind: 'worker' }],
        ['empty principal', { principal_record_id: '' }],
        ['timestamp context', { context_from: '2026-09-01T00:00:00Z' }],
        ['impossible context date', { context_to: '2026-02-29' }],
        ['object context', { context_from: {} }],
        ['object operations', { normalized_operations: {} }],
        ['object preconditions', { preconditions: {} }],
        ['null choices', { protected_choices: null }],
        ['array choices', { protected_choices: [] }],
    ])('rejects invalid outer semantics: %s', (_label, overrides) => {
        expect(() => buildApplyReceiptSeal(cloneSeal(overrides))).toThrow();
    });

    test('accepts both actor kinds, nullable range/hash fields, and opaque nested JSON', () => {
        const built = buildApplyReceiptSeal(
            cloneSeal({
                actor_kind: 'hermes',
                principal_record_id: '17',
                context_from: null,
                context_to: null,
                context_etag: null,
                impact_hash: 'b'.repeat(64),
                normalized_operations: [
                    { future_contract_shape: { credential: ['opaque'] } },
                ],
                preconditions: [{ future_precondition: { revision: 0 } }],
                protected_choices: { arbitrary_uid: 'future-value' },
            })
        );

        expect(built.actor_kind).toBe('hermes');
        expect(built.context_from).toBeNull();
        expect(built.normalized_operations[0]).toEqual({
            future_contract_shape: { credential: ['opaque'] },
        });
    });

    test.each([
        ['bad context hash', { context_etag: 'c'.repeat(63) }],
        ['null preview hash', { preview_hash: null }],
        ['uppercase preview hash', { preview_hash: 'A'.repeat(64) }],
        ['bad impact hash', { impact_hash: 'not-a-hash' }],
    ])(
        'enforces hash nullability and lowercase SHA-256: %s',
        (_label, overrides) => {
            expect(() => buildApplyReceiptSeal(cloneSeal(overrides))).toThrow(
                'INVALID_SHA256'
            );
        }
    );

    test('rejects accessors without invoking them', () => {
        let calls = 0;
        const input = cloneSeal();
        Object.defineProperty(input.normalized_operations[0], 'unsafe', {
            enumerable: true,
            get() {
                calls += 1;
                return 'observed';
            },
        });

        expect(() => buildApplyReceiptSeal(input)).toThrow('NON_JSON_VALUE');
        expect(calls).toBe(0);
    });

    test('rejects Proxy values without triggering observable traps', () => {
        const { proxy, getTrapCount } = createTrapCountingProxy({ value: 1 });
        const input = cloneSeal({ normalized_operations: [proxy] });

        expect(() => buildApplyReceiptSeal(input)).toThrow('NON_JSON_VALUE');
        expect(getTrapCount()).toBe(0);

        const revocable = Proxy.revocable({ value: 1 }, {});
        revocable.revoke();
        expect(() =>
            buildApplyReceiptSeal(
                cloneSeal({ normalized_operations: [revocable.proxy] })
            )
        ).toThrow('NON_JSON_VALUE');
    });

    test.each([
        ['custom prototype', Object.create({ inherited: true })],
        ['date', new Date(0)],
        ['map', new Map([['key', 'value']])],
        ['undefined', undefined],
        ['function', () => true],
        ['bigint', 1n],
        ['NaN', NaN],
        ['infinity', Infinity],
        ['lone surrogate', '\ud800'],
    ])('rejects unsafe nested JSON: %s', (_label, value) => {
        expect(() =>
            buildApplyReceiptSeal(
                cloneSeal({ normalized_operations: [{ value }] })
            )
        ).toThrow();
    });

    test('rejects cycles, sparse arrays, symbols, and hidden properties', () => {
        const cyclic = {};
        cyclic.self = cyclic;

        const sparse = new Array(2);
        sparse[1] = 'present';

        const symbol = { visible: true };
        symbol[Symbol('hidden')] = true;

        const hidden = { visible: true };
        Object.defineProperty(hidden, 'hidden', {
            enumerable: false,
            value: true,
        });

        for (const value of [cyclic, sparse, symbol, hidden]) {
            expect(() =>
                buildApplyReceiptSeal(
                    cloneSeal({ normalized_operations: [{ value }] })
                )
            ).toThrow();
        }
    });

    test('the canonical hash changes when any sealed nested fact changes', () => {
        const baseline = computeApplyRequestHash(VALID_SEAL);
        const changed = cloneSeal();
        changed.preconditions[0].expected_revision = 2;

        expect(computeApplyRequestHash(changed)).not.toBe(baseline);
        expect(canonicalize(buildApplyReceiptSeal(changed))).not.toBe(
            canonicalize(buildApplyReceiptSeal(VALID_SEAL))
        );
    });
});

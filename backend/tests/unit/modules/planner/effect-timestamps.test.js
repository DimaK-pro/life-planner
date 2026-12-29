'use strict';

const {
    sha256Jcs,
} = require('../../../../modules/planner/domain/canonical-json');
const {
    APPLY_TRANSACTION_TIME_V1,
    isApplyTransactionTimeV1,
    assertSymbolicEffectTimestamps,
    materializeApplyTimestamps,
} = require('../../../../modules/planner/domain/effect-timestamps');

const APPLY_TIME_KEY = '$life_planner_apply_time';
const APPLY_TIME_VALUE = 'transaction_now_iso_v1';

function createTrapCountingProxy(target) {
    let trapCount = 0;
    const count = (operation) =>
        function trap(...args) {
            trapCount += 1;
            return Reflect[operation](...args);
        };
    const proxy = new Proxy(target, {
        get: count('get'),
        getOwnPropertyDescriptor: count('getOwnPropertyDescriptor'),
        getPrototypeOf: count('getPrototypeOf'),
        has: count('has'),
        isExtensible: count('isExtensible'),
        ownKeys: count('ownKeys'),
    });

    return { proxy, getTrapCount: () => trapCount };
}

function effect(after, extra = {}) {
    return {
        type: 'task_lifecycle',
        target_type: 'task',
        uid: '00000000-0000-4000-8000-000000000802',
        after,
        ...extra,
    };
}

describe('symbolic effect timestamps', () => {
    test('exports one frozen exact token', () => {
        expect(APPLY_TRANSACTION_TIME_V1).toEqual({
            [APPLY_TIME_KEY]: APPLY_TIME_VALUE,
        });
        expect(Reflect.ownKeys(APPLY_TRANSACTION_TIME_V1)).toEqual([
            APPLY_TIME_KEY,
        ]);
        expect(Object.isFrozen(APPLY_TRANSACTION_TIME_V1)).toBe(true);
        expect(isApplyTransactionTimeV1(APPLY_TRANSACTION_TIME_V1)).toBe(true);
        expect(
            isApplyTransactionTimeV1({ [APPLY_TIME_KEY]: APPLY_TIME_VALUE })
        ).toBe(true);

        const nullPrototypeToken = Object.assign(Object.create(null), {
            [APPLY_TIME_KEY]: APPLY_TIME_VALUE,
        });
        expect(isApplyTransactionTimeV1(nullPrototypeToken)).toBe(true);
    });

    test('accepts the token only in the four top-level effect.after timestamp fields', () => {
        const effects = [
            effect({
                archived_at: APPLY_TRANSACTION_TIME_V1,
                completed_at: { [APPLY_TIME_KEY]: APPLY_TIME_VALUE },
                cancelled_at: APPLY_TRANSACTION_TIME_V1,
                confirmed_at: { [APPLY_TIME_KEY]: APPLY_TIME_VALUE },
                state: 'cancelled',
                metadata: { tags: ['one', 'two'] },
            }),
        ];

        expect(() => assertSymbolicEffectTimestamps(effects)).not.toThrow();
        expect(() => assertSymbolicEffectTimestamps([])).not.toThrow();
    });

    test('is stable in hashes and materializes every token to one apply time', () => {
        const effects = [
            effect({
                archived_at: APPLY_TRANSACTION_TIME_V1,
                completed_at: null,
            }),
            effect(
                {
                    cancelled_at: { [APPLY_TIME_KEY]: APPLY_TIME_VALUE },
                    confirmed_at: APPLY_TRANSACTION_TIME_V1,
                },
                { uid: '00000000-0000-4000-8000-000000000803' }
            ),
        ];
        const previewHash = sha256Jcs(effects);
        const expectedIso = '2026-09-01T08:00:00.000Z';

        const materialized = materializeApplyTimestamps({
            effects,
            transactionNowMs: Date.parse(expectedIso),
        });

        expect(materialized).not.toBe(effects);
        expect(materialized[0]).not.toBe(effects[0]);
        expect(materialized[0].after).not.toBe(effects[0].after);
        expect(materialized[0].after.archived_at).toBe(expectedIso);
        expect(materialized[1].after.cancelled_at).toBe(expectedIso);
        expect(materialized[1].after.confirmed_at).toBe(expectedIso);
        expect(
            new Set([
                materialized[0].after.archived_at,
                materialized[1].after.cancelled_at,
                materialized[1].after.confirmed_at,
            ])
        ).toEqual(new Set([expectedIso]));

        expect(sha256Jcs(effects)).toBe(previewHash);
        expect(effects[0].after.archived_at).toBe(APPLY_TRANSACTION_TIME_V1);
        expect(effects[1].after.cancelled_at).toEqual({
            [APPLY_TIME_KEY]: APPLY_TIME_VALUE,
        });
    });

    test('uses the supplied apply clock rather than preview time', () => {
        const effects = [effect({ cancelled_at: APPLY_TRANSACTION_TIME_V1 })];

        expect(
            materializeApplyTimestamps({
                effects,
                transactionNowMs: Date.parse('2026-09-01T08:01:00.000Z'),
            })[0].after.cancelled_at
        ).toBe('2026-09-01T08:01:00.000Z');
    });

    test.each([-8640000000000000, 8640000000000000])(
        'accepts the inclusive JavaScript Date boundary %i',
        (transactionNowMs) => {
            const effects = [
                effect({ archived_at: APPLY_TRANSACTION_TIME_V1 }),
            ];

            expect(
                materializeApplyTimestamps({ effects, transactionNowMs })[0]
                    .after.archived_at
            ).toBe(new Date(transactionNowMs).toISOString());
        }
    );

    test('accepts shared and null-prototype non-cyclic effect data', () => {
        const shared = Object.assign(Object.create(null), { value: 'safe' });
        const after = Object.assign(Object.create(null), {
            archived_at: APPLY_TRANSACTION_TIME_V1,
            first: shared,
            second: shared,
        });
        const effects = [effect(after)];

        expect(() => assertSymbolicEffectTimestamps(effects)).not.toThrow();
        expect(
            materializeApplyTimestamps({
                effects,
                transactionNowMs: Date.parse('2026-09-01T08:00:00.000Z'),
            })[0].after.archived_at
        ).toBe('2026-09-01T08:00:00.000Z');
    });

    test.each([
        [
            'a non-timestamp after field',
            effect({ name: APPLY_TRANSACTION_TIME_V1 }),
            'SYMBOLIC_TIME_FIELD_NOT_ALLOWED',
        ],
        [
            'effect.before',
            effect(
                { archived_at: null },
                { before: { archived_at: APPLY_TRANSACTION_TIME_V1 } }
            ),
            'SYMBOLIC_TIME_FIELD_NOT_ALLOWED',
        ],
        [
            'a nested after object',
            effect({ metadata: { archived_at: APPLY_TRANSACTION_TIME_V1 } }),
            'SYMBOLIC_TIME_FIELD_NOT_ALLOWED',
        ],
        [
            'a nested allowed field value',
            effect({ archived_at: { nested: APPLY_TRANSACTION_TIME_V1 } }),
            'SYMBOLIC_TIME_FIELD_NOT_ALLOWED',
        ],
        [
            'another top-level effect field',
            effect(
                { archived_at: null },
                { condition: APPLY_TRANSACTION_TIME_V1 }
            ),
            'SYMBOLIC_TIME_FIELD_NOT_ALLOWED',
        ],
    ])('finds and rejects an exact token in %s', (_label, value, code) => {
        const call = () => assertSymbolicEffectTimestamps([value]);

        expect(call).toThrow(code);
    });

    test.each([
        ['wrong token version', { [APPLY_TIME_KEY]: 'other' }],
        [
            'extra enumerable key',
            { [APPLY_TIME_KEY]: APPLY_TIME_VALUE, extra: true },
        ],
        [
            'array token',
            Object.assign([APPLY_TIME_VALUE], {
                [APPLY_TIME_KEY]: APPLY_TIME_VALUE,
            }),
        ],
    ])('rejects malformed token: %s', (_label, token) => {
        const call = () =>
            assertSymbolicEffectTimestamps([effect({ archived_at: token })]);

        expect(isApplyTransactionTimeV1(token)).toBe(false);
        expect(call).toThrow('INVALID_SYMBOLIC_TIME');
    });

    test.each([
        ['exact token', APPLY_TRANSACTION_TIME_V1],
        ['malformed token', { [APPLY_TIME_KEY]: 'other' }],
    ])(
        'gives structural precedence when an %s occupies an effect slot',
        (_label, value) => {
            expect(() => assertSymbolicEffectTimestamps([value])).toThrow(
                'INVALID_EFFECTS'
            );
        }
    );

    test('rejects hidden and symbol token extras', () => {
        const hiddenExtra = { [APPLY_TIME_KEY]: APPLY_TIME_VALUE };
        Object.defineProperty(hiddenExtra, 'hidden', {
            enumerable: false,
            value: true,
        });

        const symbolExtra = { [APPLY_TIME_KEY]: APPLY_TIME_VALUE };
        symbolExtra[Symbol('extra')] = true;

        for (const token of [hiddenExtra, symbolExtra]) {
            expect(isApplyTransactionTimeV1(token)).toBe(false);
            expect(() =>
                assertSymbolicEffectTimestamps([effect({ archived_at: token })])
            ).toThrow('INVALID_SYMBOLIC_TIME');
        }
    });

    test('does not invoke token accessors', () => {
        let calls = 0;
        const token = {};
        Object.defineProperty(token, APPLY_TIME_KEY, {
            enumerable: true,
            get() {
                calls += 1;
                return APPLY_TIME_VALUE;
            },
        });

        expect(isApplyTransactionTimeV1(token)).toBe(false);
        expect(() =>
            assertSymbolicEffectTimestamps([effect({ archived_at: token })])
        ).toThrow();
        expect(calls).toBe(0);
    });

    test('rejects Proxy effect data without triggering observable traps', () => {
        const proxiedRoot = createTrapCountingProxy([
            effect({ archived_at: APPLY_TRANSACTION_TIME_V1 }),
        ]);
        expect(() => assertSymbolicEffectTimestamps(proxiedRoot.proxy)).toThrow(
            'INVALID_EFFECTS'
        );
        expect(proxiedRoot.getTrapCount()).toBe(0);

        const proxiedEffect = createTrapCountingProxy(
            effect({ archived_at: APPLY_TRANSACTION_TIME_V1 })
        );
        expect(() =>
            assertSymbolicEffectTimestamps([proxiedEffect.proxy])
        ).toThrow('INVALID_EFFECTS');
        expect(proxiedEffect.getTrapCount()).toBe(0);
    });

    test('rejects revoked Proxy effect data with the stable effects error', () => {
        const root = Proxy.revocable([], {});
        root.revoke();
        expect(() => assertSymbolicEffectTimestamps(root.proxy)).toThrow(
            'INVALID_EFFECTS'
        );

        const after = Proxy.revocable({ archived_at: null }, {});
        after.revoke();
        expect(() =>
            assertSymbolicEffectTimestamps([effect(after.proxy)])
        ).toThrow('INVALID_EFFECTS');
    });

    test.each([
        ['non-array root', () => ({ effects: {} })],
        ['null effect', () => ({ effects: [null] })],
        [
            'sparse effects array',
            () => {
                const effects = new Array(2);
                effects[1] = effect({ archived_at: null });
                return { effects };
            },
        ],
        ['non-plain effect', () => ({ effects: [new Date(0)] })],
        ['non-plain after value', () => ({ effects: [effect(new Date(0))] })],
        ['null after value', () => ({ effects: [effect(null)] })],
        ['array after value', () => ({ effects: [effect([])] })],
        [
            'nested sparse array',
            () => ({
                effects: [effect({ metadata: { values: new Array(1) } })],
            }),
        ],
        [
            'nested non-plain object',
            () => ({ effects: [effect({ metadata: new Map() })] }),
        ],
        [
            'nested undefined',
            () => ({ effects: [effect({ metadata: { value: undefined } })] }),
        ],
        [
            'nested function',
            () => ({ effects: [effect({ metadata: { value: () => 1 } })] }),
        ],
        [
            'nested symbol',
            () => ({
                effects: [effect({ metadata: { value: Symbol('value') } })],
            }),
        ],
        [
            'nested bigint',
            () => ({ effects: [effect({ metadata: { value: 1n } })] }),
        ],
        [
            'nested non-finite number',
            () => ({ effects: [effect({ metadata: { value: Infinity } })] }),
        ],
        [
            'array string property',
            () => {
                const values = ['dense'];
                values.extra = true;
                return { effects: [effect({ metadata: { values } })] };
            },
        ],
        [
            'symbol effect property',
            () => {
                const value = effect({ archived_at: null });
                value[Symbol('hidden')] = true;
                return { effects: [value] };
            },
        ],
        [
            'non-enumerable after property',
            () => {
                const after = { archived_at: null };
                Object.defineProperty(after, 'hidden', {
                    enumerable: false,
                    value: true,
                });
                return { effects: [effect(after)] };
            },
        ],
        [
            'cyclic nested data',
            () => {
                const metadata = {};
                metadata.self = metadata;
                return { effects: [effect({ metadata })] };
            },
        ],
    ])('rejects non-dense or non-plain effect data: %s', (_label, create) => {
        const { effects } = create();
        expect(() => assertSymbolicEffectTimestamps(effects)).toThrow(
            'INVALID_EFFECTS'
        );
    });

    test('rejects effect accessors without invoking them', () => {
        let calls = 0;
        const value = effect({ archived_at: null });
        Object.defineProperty(value.after, 'metadata', {
            enumerable: true,
            get() {
                calls += 1;
                return {};
            },
        });

        expect(() => assertSymbolicEffectTimestamps([value])).toThrow(
            'INVALID_EFFECTS'
        );
        expect(calls).toBe(0);
    });

    test.each([
        ['fractional', 1.5],
        ['NaN', NaN],
        ['infinite', Infinity],
        ['null', null],
        ['missing', undefined],
        ['string', '1788250000000'],
        ['above Date range', 8640000000000001],
        ['below Date range', -8640000000000001],
    ])(
        'rejects an invalid or out-of-range %s clock with a stable error',
        (_label, transactionNowMs) => {
            const call = () =>
                materializeApplyTimestamps({
                    effects: [
                        effect({ archived_at: APPLY_TRANSACTION_TIME_V1 }),
                    ],
                    transactionNowMs,
                });

            expect(call).toThrow('INVALID_TRANSACTION_TIME');
        }
    );
});

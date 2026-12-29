'use strict';

const {
    HASH_FIELD_NULLABILITY,
    assertSha256Hex,
    assertNullableSha256Hex,
    validateHashField,
} = require('../../../../modules/planner/domain/hash-fields');

const VALID_SHA256 = 'a'.repeat(64);

describe('planner hash fields', () => {
    test('freezes the exact SHA-256 field nullability contract', () => {
        expect(HASH_FIELD_NULLABILITY).toEqual({
            context_etag: true,
            scope_etag: false,
            settings_etag: false,
            preview_hash: false,
            impact_hash: true,
        });
        expect(Object.isFrozen(HASH_FIELD_NULLABILITY)).toBe(true);
        expect(Reflect.ownKeys(HASH_FIELD_NULLABILITY).sort()).toEqual([
            'context_etag',
            'impact_hash',
            'preview_hash',
            'scope_etag',
            'settings_etag',
        ]);
    });

    test('validates lowercase SHA-256 for every declared field', () => {
        for (const field of Object.keys(HASH_FIELD_NULLABILITY)) {
            expect(validateHashField(VALID_SHA256, field)).toBe(VALID_SHA256);
        }
    });

    test.each(['context_etag', 'impact_hash'])(
        'accepts null for nullable field %s',
        (field) => {
            expect(validateHashField(null, field)).toBeNull();
        }
    );

    test.each(['scope_etag', 'settings_etag', 'preview_hash'])(
        'rejects null for non-nullable field %s',
        (field) => {
            expect.hasAssertions();
            expectInvalidSha(() => validateHashField(null, field), field);
        }
    );

    test.each([
        ['63 characters', 'a'.repeat(63)],
        ['65 characters', 'a'.repeat(65)],
        ['uppercase', 'A'.repeat(64)],
        ['mixed case', `${'a'.repeat(63)}A`],
        ['non-hex', 'g'.repeat(64)],
        ['leading whitespace', ` ${'a'.repeat(64)}`],
        ['trailing newline', `${'a'.repeat(64)}\n`],
        ['strong Task ETag', `"task:${'a'.repeat(64)}:1"`],
        ['object', { value: VALID_SHA256 }],
        ['array', [VALID_SHA256]],
        ['number', 7],
        ['boolean', true],
        ['missing', undefined],
    ])('rejects %s for every SHA-256 field', (_label, value) => {
        expect.hasAssertions();
        for (const field of Object.keys(HASH_FIELD_NULLABILITY)) {
            expectInvalidSha(() => validateHashField(value, field), field);
        }
    });

    test('non-nullable validator accepts only lowercase 64-hex strings', () => {
        expect(assertSha256Hex('b'.repeat(64), 'preview_hash')).toBe(
            'b'.repeat(64)
        );

        for (const value of [null, undefined, 'B'.repeat(64), {}, []]) {
            expectInvalidSha(
                () => assertSha256Hex(value, 'preview_hash'),
                'preview_hash'
            );
        }
    });

    test('nullable validator accepts only null or lowercase 64-hex strings', () => {
        expect(assertNullableSha256Hex(null, 'context_etag')).toBeNull();
        expect(assertNullableSha256Hex('b'.repeat(64), 'impact_hash')).toBe(
            'b'.repeat(64)
        );

        for (const value of [undefined, 'B'.repeat(64), {}, []]) {
            expectInvalidSha(
                () => assertNullableSha256Hex(value, 'impact_hash'),
                'impact_hash'
            );
        }
    });

    test.each(['unknown', '', null, undefined, Symbol('field')])(
        'rejects unknown field %p with the stable programmer error',
        (field) => {
            const call = () => validateHashField(VALID_SHA256, field);

            expect(call).toThrow(TypeError);
            expect(call).toThrow('UNKNOWN_HASH_FIELD');
        }
    );

    test('rejects object field names without coercion or Proxy observation', () => {
        let conversions = 0;
        const coercible = {
            toString() {
                conversions += 1;
                return 'context_etag';
            },
        };
        const revoked = Proxy.revocable(coercible, {});
        revoked.revoke();

        for (const field of [coercible, revoked.proxy]) {
            const call = () => validateHashField(VALID_SHA256, field);
            expect(call).toThrow(TypeError);
            expect(call).toThrow('UNKNOWN_HASH_FIELD');
        }
        expect(conversions).toBe(0);
    });
});

function expectInvalidSha(call, field) {
    expect(call).toThrow('INVALID_SHA256');

    try {
        call();
    } catch (error) {
        expect(error).toMatchObject({
            name: 'PlannerError',
            status: 422,
            code: 'INVALID_SHA256',
            details: { field },
        });
    }
}

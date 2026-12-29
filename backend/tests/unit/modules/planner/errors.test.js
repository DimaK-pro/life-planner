'use strict';

const { PlannerError } = require('../../../../modules/planner/domain/errors');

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

describe('PlannerError', () => {
    test('exposes the direct typed error shape and freezes the instance', () => {
        const error = new PlannerError(422, 'INVALID_OPERATION', {
            field: 'type',
        });

        expect(error).toBeInstanceOf(Error);
        expect(error).toBeInstanceOf(PlannerError);
        expect(error).toMatchObject({
            name: 'PlannerError',
            message: 'INVALID_OPERATION',
            status: 422,
            code: 'INVALID_OPERATION',
            details: { field: 'type' },
        });
        expect(Object.isFrozen(error)).toBe(true);
        expect(new PlannerError(404, 'NOT_FOUND').details).toBeNull();
    });

    test('deeply clones and deeply freezes JSON details', () => {
        const source = {
            field: 'operations',
            context: {
                allowed: ['create', { type: 'update' }],
                limits: { minimum: 1, maximum: 100 },
            },
        };
        const error = new PlannerError(422, 'INVALID_OPERATIONS', source);

        expect(error.details).toEqual(source);
        expect(error.details).not.toBe(source);
        expect(error.details.context).not.toBe(source.context);
        expect(error.details.context.allowed).not.toBe(source.context.allowed);
        expect(Object.isFrozen(error.details)).toBe(true);
        expect(Object.isFrozen(error.details.context)).toBe(true);
        expect(Object.isFrozen(error.details.context.allowed)).toBe(true);
        expect(Object.isFrozen(error.details.context.allowed[1])).toBe(true);
        expect(Object.isFrozen(error.details.context.limits)).toBe(true);

        source.field = 'mutated';
        source.context.allowed[0] = 'delete';
        source.context.limits.maximum = 999;
        expect(error.details).toEqual({
            field: 'operations',
            context: {
                allowed: ['create', { type: 'update' }],
                limits: { minimum: 1, maximum: 100 },
            },
        });
    });

    test.each([
        ['top-level token', { apiToken: 'do-not-log' }],
        ['nested secret', { context: { client_secret: 'do-not-log' } }],
        [
            'deep password',
            { context: [{ diagnostic: { PASSWORD_HINT: 'do-not-log' } }] },
        ],
    ])('rejects unsafe %s detail keys at any depth', (_label, details) => {
        expect(() => new PlannerError(500, 'INTERNAL_ERROR', details)).toThrow(
            'UNSAFE_ERROR_DETAILS'
        );
    });

    test('accepts explicitly redacted credential metadata', () => {
        const error = new PlannerError(401, 'INVALID_CREDENTIAL', {
            credential: { id: 31, credential_prefix: 'lp_abc' },
        });

        expect(error.details).toEqual({
            credential: { id: 31, credential_prefix: 'lp_abc' },
        });
        expect(Object.isFrozen(error.details.credential)).toBe(true);
    });

    test('rejects an accessor detail without invoking it', () => {
        let calls = 0;
        const details = { safe: true };
        Object.defineProperty(details, 'diagnostic', {
            enumerable: true,
            get() {
                calls += 1;
                return 'unsafe';
            },
        });

        expect(
            () => new PlannerError(500, 'INTERNAL_ERROR', details)
        ).toThrow();
        expect(calls).toBe(0);
    });

    test('rejects Proxy details without triggering any observable traps', () => {
        const { proxy, getTrapCount } = createTrapCountingProxy({
            field: 'operation',
        });

        expect(
            () => new PlannerError(422, 'INVALID_OPERATION', proxy)
        ).toThrow();
        expect(getTrapCount()).toBe(0);
    });

    test('rejects revoked Proxy details with the stable JSON error', () => {
        const { proxy, revoke } = Proxy.revocable({ field: 'operation' }, {});
        revoke();

        expect(() => new PlannerError(422, 'INVALID_OPERATION', proxy)).toThrow(
            'NON_JSON_VALUE'
        );
    });

    test('rejects symbol and non-enumerable detail keys', () => {
        const withSymbol = { safe: true };
        withSymbol[Symbol('hidden')] = 'value';

        const withNonEnumerable = { safe: true };
        Object.defineProperty(withNonEnumerable, 'hidden', {
            enumerable: false,
            value: 'value',
        });

        expect(
            () => new PlannerError(500, 'INTERNAL_ERROR', withSymbol)
        ).toThrow();
        expect(
            () => new PlannerError(500, 'INTERNAL_ERROR', withNonEnumerable)
        ).toThrow();
    });

    test('rejects cyclic details', () => {
        const details = { field: 'operation' };
        details.self = details;

        expect(
            () => new PlannerError(422, 'INVALID_OPERATION', details)
        ).toThrow();
    });

    test.each([
        ['undefined property', { value: undefined }],
        ['function property', { value: () => 1 }],
        ['symbol value', { value: Symbol('value') }],
        ['bigint', { value: 1n }],
        ['NaN', { value: NaN }],
        ['infinity', { value: Infinity }],
        ['sparse array', { value: new Array(1) }],
        [
            'extended array',
            {
                value: Object.assign(['visible'], { hidden: 'extra' }),
            },
        ],
        ['date', { value: new Date(0) }],
        ['map', { value: new Map([['key', 'value']]) }],
        ['set', { value: new Set(['value']) }],
        ['custom prototype', { value: Object.create({ inherited: true }) }],
    ])('rejects non-JSON details containing %s', (_label, details) => {
        expect(
            () => new PlannerError(422, 'INVALID_DETAILS', details)
        ).toThrow();
    });

    test.each([
        ['fractional status', 422.5, 'INVALID'],
        ['string status', '422', 'INVALID'],
        ['NaN status', NaN, 'INVALID'],
        ['empty code', 422, ''],
        ['null code', 422, null],
        ['numeric code', 422, 7],
    ])('rejects invalid constructor argument: %s', (_label, status, code) => {
        const call = () => new PlannerError(status, code);

        expect(call).toThrow(TypeError);
        expect(call).toThrow('INVALID_PLANNER_ERROR');
    });
});

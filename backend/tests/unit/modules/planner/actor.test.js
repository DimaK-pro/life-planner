'use strict';

const {
    assertServiceActor,
} = require('../../../../modules/planner/domain/actor');

const UI_ACTOR = Object.freeze({
    kind: 'ui',
    userId: 7,
    ownerUid: 'owner-actor',
    ownerTimeZone: 'Europe/Moscow',
    apiTokenId: null,
});
const HERMES_ACTOR = Object.freeze({
    kind: 'hermes',
    userId: 7,
    ownerUid: 'owner-actor',
    ownerTimeZone: 'America/New_York',
    apiTokenId: 31,
});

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

function expectInvalidActor(actor) {
    const call = () => assertServiceActor(actor);
    expect(call).toThrow('INVALID_ACTOR');

    try {
        call();
    } catch (error) {
        expect(error).toMatchObject({
            name: 'PlannerError',
            status: 401,
            code: 'INVALID_ACTOR',
        });
    }
}

describe('assertServiceActor', () => {
    test.each([
        ['ui', UI_ACTOR],
        ['hermes', HERMES_ACTOR],
    ])(
        'returns a frozen five-field copy for a valid %s actor',
        (_kind, actor) => {
            const input = { ...actor };
            const value = assertServiceActor(input);

            expect(value).toEqual(actor);
            expect(value).not.toBe(input);
            expect(Reflect.ownKeys(value).sort()).toEqual([
                'apiTokenId',
                'kind',
                'ownerTimeZone',
                'ownerUid',
                'userId',
            ]);
            expect(Object.isFrozen(value)).toBe(true);

            input.ownerUid = 'mutated-after-validation';
            expect(value.ownerUid).toBe(actor.ownerUid);
        }
    );

    test('accepts the exact actor record with a null prototype', () => {
        const actor = Object.assign(Object.create(null), UI_ACTOR);

        expect(assertServiceActor(actor)).toEqual(UI_ACTOR);
    });

    test.each([
        ['null', () => null],
        ['array', () => []],
        [
            'missing key',
            () => {
                const { apiTokenId: _omitted, ...rest } = UI_ACTOR;
                return rest;
            },
        ],
        ['extra key', () => ({ ...UI_ACTOR, role: 'owner' })],
        ['wrong kind', () => ({ ...UI_ACTOR, kind: 'worker' })],
        ['zero user id', () => ({ ...UI_ACTOR, userId: 0 })],
        ['fractional user id', () => ({ ...UI_ACTOR, userId: 1.5 })],
        [
            'unsafe user id',
            () => ({ ...UI_ACTOR, userId: Number.MAX_SAFE_INTEGER + 1 }),
        ],
        ['numeric owner UID', () => ({ ...UI_ACTOR, ownerUid: 7 })],
        ['empty owner UID', () => ({ ...UI_ACTOR, ownerUid: '' })],
        [
            'too-long owner UID',
            () => ({ ...UI_ACTOR, ownerUid: 'x'.repeat(256) }),
        ],
        [
            'invalid timezone',
            () => ({ ...UI_ACTOR, ownerTimeZone: 'Mars/Olympus' }),
        ],
        ['UI token', () => ({ ...UI_ACTOR, apiTokenId: 1 })],
        ['Hermes null token', () => ({ ...HERMES_ACTOR, apiTokenId: null })],
        ['Hermes zero token', () => ({ ...HERMES_ACTOR, apiTokenId: 0 })],
        [
            'Hermes fractional token',
            () => ({ ...HERMES_ACTOR, apiTokenId: 1.5 }),
        ],
        [
            'Hermes unsafe token',
            () => ({
                ...HERMES_ACTOR,
                apiTokenId: Number.MAX_SAFE_INTEGER + 1,
            }),
        ],
    ])('rejects %s before a service can read', (_label, createActor) => {
        expect.hasAssertions();
        expectInvalidActor(createActor());
    });

    test('rejects an accessor without invoking it', () => {
        let calls = 0;
        const actor = { ...UI_ACTOR };
        Object.defineProperty(actor, 'ownerUid', {
            enumerable: true,
            get() {
                calls += 1;
                return UI_ACTOR.ownerUid;
            },
        });

        expectInvalidActor(actor);
        expect(calls).toBe(0);
    });

    test('rejects a Proxy actor without triggering any observable traps', () => {
        const { proxy, getTrapCount } = createTrapCountingProxy({
            ...UI_ACTOR,
        });

        expectInvalidActor(proxy);
        expect(getTrapCount()).toBe(0);
    });

    test('rejects a revoked Proxy actor with the stable actor error', () => {
        expect.hasAssertions();
        const { proxy, revoke } = Proxy.revocable({ ...UI_ACTOR }, {});
        revoke();

        expectInvalidActor(proxy);
    });

    test('rejects symbol and non-enumerable properties', () => {
        expect.hasAssertions();
        const symbolExtra = { ...UI_ACTOR };
        symbolExtra[Symbol('role')] = 'owner';

        const hiddenExtra = { ...UI_ACTOR };
        Object.defineProperty(hiddenExtra, 'role', {
            value: 'owner',
            enumerable: false,
        });

        const hiddenRequired = { ...UI_ACTOR };
        Object.defineProperty(hiddenRequired, 'ownerUid', {
            value: UI_ACTOR.ownerUid,
            enumerable: false,
        });

        for (const actor of [symbolExtra, hiddenExtra, hiddenRequired]) {
            expectInvalidActor(actor);
        }
    });

    test.each([
        [
            'inherited prototype',
            () => Object.assign(Object.create({ role: 'owner' }), UI_ACTOR),
        ],
        [
            'class instance',
            () => {
                class Actor {}
                return Object.assign(new Actor(), UI_ACTOR);
            },
        ],
    ])('rejects %s records', (_label, createActor) => {
        expect.hasAssertions();
        expectInvalidActor(createActor());
    });
});

'use strict';

const {
    canonicalize,
    sha256Jcs,
} = require('../../../../modules/planner/domain/canonical-json');
const { computeTaskEtag } = require('../../../../modules/planner/domain/etag');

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

describe('canonical JSON', () => {
    test('matches the RFC 8785 UTF-16 property-order vector', () => {
        const input = {
            '\u20ac': 'Euro Sign',
            '\r': 'Carriage Return',
            '\ufb33': 'Hebrew Letter Dalet With Dagesh',
            1: 'One',
            '\ud83d\ude00': 'Emoji: Grinning Face',
            '\u0080': 'Control',
            '\u00f6': 'Latin Small Letter O With Diaeresis',
        };

        expect(canonicalize(input)).toBe(
            '{"\\r":"Carriage Return","1":"One",' +
                '"\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis",' +
                '"\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face",' +
                '"\ufb33":"Hebrew Letter Dalet With Dagesh"}'
        );
    });

    test('sorts keys by raw UTF-16 code units rather than Unicode code points', () => {
        expect(
            canonicalize({ '\ue000': 'bmp', '\ud83d\ude00': 'astral' })
        ).toBe('{"\ud83d\ude00":"astral","\ue000":"bmp"}');
    });

    test('matches RFC 8785 escaping and ECMAScript finite-number serialization', () => {
        expect(canonicalize({ value: '\u000f\n"\\/' })).toBe(
            '{"value":"\\u000f\\n\\"\\\\/"}'
        );
        expect(
            canonicalize([-0, 333333333.33333329, 1e30, 4.5, 2e-3, 1e-27])
        ).toBe('[0,333333333.3333333,1e+30,4.5,0.002,1e-27]');
        expect(canonicalize([null, true, false, 0, -42.25])).toBe(
            '[null,true,false,0,-42.25]'
        );
    });

    test.each([NaN, Infinity, -Infinity])(
        'rejects non-finite number %p',
        (value) => {
            expect(() => canonicalize(value)).toThrow('NON_FINITE_NUMBER');
        }
    );

    test.each([
        ['high surrogate value', '\ud800'],
        ['low surrogate value', '\udc00'],
        ['nested high surrogate', { value: '\ud800' }],
        ['low surrogate key', { ['\udc00']: 'bad key' }],
    ])('rejects lone UTF-16 surrogate in %s', (_label, value) => {
        expect(() => canonicalize(value)).toThrow('INVALID_UNICODE');
    });

    test.each([
        ['undefined', undefined],
        ['function', () => 1],
        ['symbol', Symbol('value')],
        ['bigint', 1n],
        ['nested undefined', { value: undefined }],
        ['array function', [() => 1]],
    ])('rejects unsupported primitive %s', (_label, value) => {
        expect(() => canonicalize(value)).toThrow('NON_JSON_VALUE');
    });

    test('rejects direct and indirect cycles while accepting a shared reference', () => {
        const direct = {};
        direct.self = direct;

        const indirect = { child: {} };
        indirect.child.parent = indirect;

        expect(() => canonicalize(direct)).toThrow('CYCLIC_JSON');
        expect(() => canonicalize(indirect)).toThrow('CYCLIC_JSON');

        const shared = { answer: 42 };
        expect(canonicalize({ first: shared, second: shared })).toBe(
            '{"first":{"answer":42},"second":{"answer":42}}'
        );
    });

    test('rejects sparse arrays and arrays with extra own properties', () => {
        const sparse = new Array(2);
        sparse[1] = 'present';

        const stringExtra = ['value'];
        stringExtra.extra = true;

        const symbolExtra = ['value'];
        symbolExtra[Symbol('extra')] = true;

        const hiddenExtra = ['value'];
        Object.defineProperty(hiddenExtra, 'extra', {
            enumerable: false,
            value: true,
        });

        for (const value of [sparse, stringExtra, symbolExtra, hiddenExtra]) {
            expect(() => canonicalize(value)).toThrow('NON_JSON_VALUE');
        }
    });

    test('rejects accessors without invoking them', () => {
        let calls = 0;
        const object = {};
        Object.defineProperty(object, 'value', {
            enumerable: true,
            get() {
                calls += 1;
                return 'unsafe';
            },
        });

        const array = ['placeholder'];
        Object.defineProperty(array, 0, {
            enumerable: true,
            get() {
                calls += 1;
                return 'unsafe';
            },
        });

        expect(() => canonicalize(object)).toThrow('NON_JSON_VALUE');
        expect(() => canonicalize(array)).toThrow('NON_JSON_VALUE');
        expect(calls).toBe(0);
    });

    test('rejects symbol and non-enumerable object properties', () => {
        const withSymbol = { visible: true };
        withSymbol[Symbol('hidden')] = true;

        const withNonEnumerable = { visible: true };
        Object.defineProperty(withNonEnumerable, 'hidden', {
            value: true,
            enumerable: false,
        });

        expect(() => canonicalize(withSymbol)).toThrow('NON_JSON_VALUE');
        expect(() => canonicalize(withNonEnumerable)).toThrow('NON_JSON_VALUE');
    });

    test.each([
        ['date', new Date(0)],
        ['map', new Map([['key', 'value']])],
        ['set', new Set(['value'])],
        ['custom prototype', Object.create({ inherited: true })],
    ])('rejects non-plain %s objects', (_label, value) => {
        expect(() => canonicalize(value)).toThrow('NON_JSON_VALUE');
    });

    test('accepts a null-prototype object', () => {
        const value = Object.create(null);
        value.z = 2;
        value.a = 1;

        expect(canonicalize(value)).toBe('{"a":1,"z":2}');
    });

    test('rejects a Proxy without triggering any observable traps', () => {
        const { proxy, getTrapCount } = createTrapCountingProxy({
            a: 1,
            b: 2,
        });

        expect(() => canonicalize(proxy)).toThrow('NON_JSON_VALUE');
        expect(getTrapCount()).toBe(0);
    });

    test('rejects a revoked Proxy with the stable JSON error', () => {
        const { proxy, revoke } = Proxy.revocable({ value: true }, {});
        revoke();

        expect(() => canonicalize(proxy)).toThrow('NON_JSON_VALUE');
    });

    test('produces a deterministic lowercase SHA-256 digest', () => {
        const expected =
            '43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777';

        expect(sha256Jcs({ b: 2, a: 1 })).toBe(expected);
        expect(sha256Jcs({ a: 1, b: 2 })).toBe(expected);
        expect(sha256Jcs({ a: 1, b: 2 })).toMatch(/^[0-9a-f]{64}$/);
    });
});

describe('task ETags', () => {
    test.each([
        ['nanoid', 'V1StGXR8_Z5jdHi6B-myT'],
        ['UUID', '00000000-0000-4000-8000-000000000801'],
        ['Unicode/external UID', 'caldav:задача:📅'],
        ['header-control characters', 'unsafe"\r\nX-Injected: yes'],
        ['maximum length', 'x'.repeat(255)],
    ])('hashes a valid %s into a header-safe opaque value', (_label, uid) => {
        const value = computeTaskEtag({ uid, planner_revision: 7 });

        expect(value).toBe(`"task:${sha256Jcs(uid)}:7"`);
        expect(value).toMatch(/^"task:[0-9a-f]{64}:[1-9][0-9]*"$/);
    });

    test('is stable and changes when either UID or revision changes', () => {
        const projection = { uid: 'external-task-1', planner_revision: 1 };
        const first = computeTaskEtag(projection);

        expect(computeTaskEtag({ ...projection })).toBe(first);
        expect(
            computeTaskEtag({ ...projection, planner_revision: 2 })
        ).not.toBe(first);
        expect(
            computeTaskEtag({ ...projection, uid: 'external-task-2' })
        ).not.toBe(first);
    });

    test('uses a fixed digest and remains header-safe for an injection UID', () => {
        const value = computeTaskEtag({
            uid: 'unsafe"\r\nX-Injected: yes',
            planner_revision: 17,
        });

        expect(value).toBe(
            '"task:d89a25174b20ef2197127b90d96e72172f506742f981af82f2c786488c1ab14e:17"'
        );
        expect(value).toMatch(/^"task:[0-9a-f]{64}:[1-9][0-9]*"$/);
        expect(value).not.toMatch(/[\r\n]/);
    });

    test('counts UID length in UTF-16 units at an astral boundary', () => {
        const exactly255 = `${'x'.repeat(253)}\ud83d\ude00`;
        const exactly256 = `${'x'.repeat(254)}\ud83d\ude00`;

        expect(exactly255.length).toBe(255);
        expect(exactly256.length).toBe(256);
        expect(
            computeTaskEtag({ uid: exactly255, planner_revision: 1 })
        ).toMatch(/^"task:[0-9a-f]{64}:1"$/);

        const invalidCall = () =>
            computeTaskEtag({ uid: exactly256, planner_revision: 1 });
        expect(invalidCall).toThrow(TypeError);
        expect(invalidCall).toThrow('INVALID_TASK_ETAG_INPUT');
    });

    test('accepts only positive safe-integer planner revisions', () => {
        expect(
            computeTaskEtag({
                uid: 'external-task',
                planner_revision: Number.MAX_SAFE_INTEGER,
            })
        ).toBe(
            `"task:1ef146a5985cd380efab33a97ab3b178d2ba592fdc849691714229124fb4b030:${Number.MAX_SAFE_INTEGER}"`
        );

        const unsafeCall = () =>
            computeTaskEtag({
                uid: 'external-task',
                planner_revision: Number.MAX_SAFE_INTEGER + 1,
            });
        expect(unsafeCall).toThrow(TypeError);
        expect(unsafeCall).toThrow('INVALID_TASK_ETAG_INPUT');
    });

    test.each([
        ['empty', ''],
        ['too long', 'x'.repeat(256)],
        ['lone high surrogate', '\ud800'],
        ['lone low surrogate', '\udc00'],
        ['null', null],
        ['number', 17],
        ['object', { uid: 'nested' }],
        ['undefined', undefined],
    ])('rejects %s task UID', (_label, uid) => {
        const call = () => computeTaskEtag({ uid, planner_revision: 1 });

        expect(call).toThrow(TypeError);
        expect(call).toThrow('INVALID_TASK_ETAG_INPUT');
    });

    test.each([
        ['zero', 0],
        ['negative', -1],
        ['fractional', 1.5],
        ['NaN', NaN],
        ['infinite', Infinity],
        ['numeric string', '1'],
        ['null', null],
        ['missing', undefined],
    ])('rejects %s planner revision', (_label, plannerRevision) => {
        const call = () =>
            computeTaskEtag({
                uid: 'external-task',
                planner_revision: plannerRevision,
            });

        expect(call).toThrow(TypeError);
        expect(call).toThrow('INVALID_TASK_ETAG_INPUT');
    });

    test.each([null, undefined, [], 'task'])(
        'rejects invalid projection %p',
        (value) => {
            expect(() => computeTaskEtag(value)).toThrow();
        }
    );

    test('rejects a revoked Proxy projection with the stable ETag error', () => {
        const { proxy, revoke } = Proxy.revocable(
            { uid: 'external-task', planner_revision: 1 },
            {}
        );
        revoke();

        const call = () => computeTaskEtag(proxy);
        expect(call).toThrow(TypeError);
        expect(call).toThrow('INVALID_TASK_ETAG_INPUT');
    });
});

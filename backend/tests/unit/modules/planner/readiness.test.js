'use strict';

const vm = require('node:vm');

const {
    EXPECTED_PLANNER_SCHEMA_V1,
    assertPlannerSchemaSnapshot,
    assertLifePlannerReadiness,
    assertLifePlannerReadinessSnapshot,
    setLifePlannerReadiness,
    getLifePlannerReadiness,
    resetLifePlannerReadinessForTests,
    requireLifePlannerReady,
} = require('../../../../modules/planner/readiness');

const User = { count: jest.fn(), findOne: jest.fn() };
const sequelize = { query: jest.fn() };
const runtimeFacts = Object.freeze({
    sqliteVersion: '3.42.0',
    foreignKeys: 1,
    journalMode: 'wal',
    synchronous: 2,
    busyTimeout: 5000,
    ordinaryTaskCompletionMismatches: 0,
    migrations: [
        '20260901000001-add-life-planner-scope-columns.js',
        '20260901000002-create-schedule-blocks.js',
        '20260901000003-create-life-planner-receipt-index.js',
        '20260901000004-create-web-push-subscriptions.js',
    ],
});
const readRuntimeFacts = jest.fn();
const inspectSchema = jest.fn();
const probeWriteRollback = jest.fn();

beforeEach(() => {
    jest.clearAllMocks();
    resetLifePlannerReadinessForTests();
    readRuntimeFacts.mockResolvedValue(runtimeFacts);
    inspectSchema.mockImplementation(async () =>
        structuredClone(EXPECTED_PLANNER_SCHEMA_V1)
    );
    probeWriteRollback.mockResolvedValue(undefined);
    User.findOne.mockResolvedValue({ id: 7, uid: 'owner-uid' });
});

test.each([0, 2])('refuses owner count %i', async (ownerCount) => {
    User.count.mockResolvedValue(ownerCount);
    await expect(
        assertLifePlannerReadiness({
            sequelize,
            User,
            readRuntimeFacts,
            inspectSchema,
            probeWriteRollback,
        })
    ).rejects.toMatchObject({ code: 'OWNER_COUNT_NOT_ONE' });
});

test.each([
    [{ id: 0, uid: 'owner-uid' }],
    [{ id: 7, uid: '' }],
    [{ id: 7, uid: null }],
])('refuses malformed owner principal %p', async (owner) => {
    User.count.mockResolvedValue(1);
    User.findOne.mockResolvedValue(owner);

    await expect(
        assertLifePlannerReadiness({
            sequelize,
            User,
            readRuntimeFacts,
            inspectSchema,
            probeWriteRollback,
        })
    ).rejects.toMatchObject({ code: 'OWNER_PRINCIPAL_INVALID' });
});

test('requires exact SQLite, task invariant, migration, schema, and owner facts', async () => {
    User.count.mockResolvedValue(1);

    await expect(
        assertLifePlannerReadiness({
            sequelize,
            User,
            readRuntimeFacts,
            inspectSchema,
            probeWriteRollback,
        })
    ).resolves.toEqual({
        ownerUserId: 7,
        ownerUid: 'owner-uid',
        sqliteVersion: '3.42.0',
    });
    expect(readRuntimeFacts).toHaveBeenCalledWith(sequelize);
    expect(inspectSchema).toHaveBeenCalledWith(sequelize);
    expect(probeWriteRollback).toHaveBeenCalledWith(sequelize);
});

test.each([
    ['old SQLite', { sqliteVersion: '3.41.2' }, 'SQLITE_VERSION_UNSUPPORTED'],
    [
        'malformed SQLite',
        { sqliteVersion: '3.42' },
        'SQLITE_VERSION_UNSUPPORTED',
    ],
    ['foreign keys off', { foreignKeys: 0 }, 'SQLITE_RUNTIME_MISMATCH'],
    ['non-WAL journal', { journalMode: 'delete' }, 'SQLITE_RUNTIME_MISMATCH'],
    ['non-FULL synchronous', { synchronous: 1 }, 'SQLITE_RUNTIME_MISMATCH'],
    ['wrong busy timeout', { busyTimeout: 0 }, 'SQLITE_RUNTIME_MISMATCH'],
    [
        'completion invariant drift',
        { ordinaryTaskCompletionMismatches: 1 },
        'TASK_COMPLETION_INVARIANT_MISMATCH',
    ],
    [
        'malformed completion count',
        { ordinaryTaskCompletionMismatches: '0' },
        'TASK_COMPLETION_INVARIANT_MISMATCH',
    ],
    [
        'missing completion count',
        { ordinaryTaskCompletionMismatches: undefined },
        'TASK_COMPLETION_INVARIANT_MISMATCH',
    ],
    [
        'negative completion count',
        { ordinaryTaskCompletionMismatches: -1 },
        'TASK_COMPLETION_INVARIANT_MISMATCH',
    ],
    [
        'NaN completion count',
        { ordinaryTaskCompletionMismatches: Number.NaN },
        'TASK_COMPLETION_INVARIANT_MISMATCH',
    ],
    [
        'missing migration',
        { migrations: runtimeFacts.migrations.slice(0, 3) },
        'PLANNER_MIGRATIONS_MISMATCH',
    ],
    [
        'reordered migrations',
        {
            migrations: [
                runtimeFacts.migrations[1],
                runtimeFacts.migrations[0],
                runtimeFacts.migrations[2],
                runtimeFacts.migrations[3],
            ],
        },
        'PLANNER_MIGRATIONS_MISMATCH',
    ],
    [
        'extra planner migration',
        {
            migrations: [
                ...runtimeFacts.migrations,
                '20260901000005-unknown.js',
            ],
        },
        'PLANNER_MIGRATIONS_MISMATCH',
    ],
])('rejects %s', async (_label, change, code) => {
    User.count.mockResolvedValue(1);
    const changedFacts = { ...runtimeFacts, ...change };
    const readChangedFacts = jest.fn(async () => changedFacts);

    await expect(
        assertLifePlannerReadiness({
            sequelize,
            User,
            readRuntimeFacts: readChangedFacts,
            inspectSchema,
            probeWriteRollback,
        })
    ).rejects.toMatchObject({ code });
});

test('write/rollback probe failure closes readiness before owner publication', async () => {
    User.count.mockResolvedValue(1);
    probeWriteRollback.mockRejectedValue(
        Object.assign(new Error('SQLITE_WRITE_ROLLBACK_FAILED'), {
            code: 'SQLITE_WRITE_ROLLBACK_FAILED',
        })
    );

    await expect(
        assertLifePlannerReadiness({
            sequelize,
            User,
            readRuntimeFacts,
            inspectSchema,
            probeWriteRollback,
        })
    ).rejects.toMatchObject({ code: 'SQLITE_WRITE_ROLLBACK_FAILED' });
    expect(User.count).not.toHaveBeenCalled();
});

test.each([
    [
        'missing scope column',
        (schema) => {
            delete schema.tables.tasks.columns.archived_at;
        },
    ],
    [
        'wrong schedule default',
        (schema) => {
            schema.tables.schedule_blocks.columns.version.default = '2';
        },
    ],
    [
        'wrong schedule index order',
        (schema) => {
            schema.indexes.schedule_blocks_user_state_range.columns = [
                'state',
                'user_id',
                'start_at',
                'end_at',
            ];
        },
    ],
    [
        'wrong Task FK action',
        (schema) => {
            schema.foreign_keys.schedule_blocks.task_id.on_delete = 'CASCADE';
        },
    ],
    [
        'wrong receipt predicate',
        (schema) => {
            schema.indexes.life_planner_receipt_actor_resource_uid_unique.predicate =
                "resource_type = 'other'";
        },
    ],
    [
        'missing push table',
        (schema) => {
            delete schema.tables.web_push_subscriptions;
        },
    ],
    [
        'wrong push crypto check',
        (schema) => {
            schema.tables.web_push_subscriptions.checks[0] =
                'crypto_version = 2';
        },
    ],
    [
        'wrong active subscription index',
        (schema) => {
            schema.indexes.web_push_subscriptions_owner_active_endpoint_unique.columns.reverse();
        },
    ],
    [
        'wrong push FK delete action',
        (schema) => {
            schema.foreign_keys.web_push_subscriptions.user_id.on_delete =
                'CASCADE';
        },
    ],
    [
        'wrong external receipt predicate',
        (schema) => {
            schema.indexes.life_planner_external_receipt_actor_resource_uid_unique.predicate =
                "resource_type = 'other'";
        },
    ],
    [
        'failed integrity check',
        (schema) => {
            schema.integrity = ['row 4 missing from index'];
        },
    ],
])('rejects %s', (_label, mutate) => {
    const schema = structuredClone(EXPECTED_PLANNER_SCHEMA_V1);
    mutate(schema);
    expect(() => assertPlannerSchemaSnapshot(schema)).toThrow(
        'PLANNER_SCHEMA_MISMATCH'
    );
});

test('stores an immutable readiness snapshot and gates requests', () => {
    const source = {
        ownerUserId: 7,
        ownerUid: 'owner-uid',
        sqliteVersion: '3.42.0',
    };
    setLifePlannerReadiness(source);
    source.ownerUid = 'mutated';

    const snapshot = getLifePlannerReadiness();
    expect(snapshot).toEqual({
        ownerUserId: 7,
        ownerUid: 'owner-uid',
        sqliteVersion: '3.42.0',
    });
    expect(Object.isFrozen(snapshot)).toBe(true);

    const next = jest.fn();
    requireLifePlannerReady({}, {}, next);
    expect(next).toHaveBeenCalledTimes(1);
});

function validReadinessSnapshot() {
    return {
        ownerUserId: 7,
        ownerUid: 'owner-uid',
        sqliteVersion: '3.42.0',
    };
}

const fingerprint = (character) => character.repeat(64);

test.each([
    { enabled: false },
    {
        enabled: true,
        public_key_fingerprint: fingerprint('a'),
        subscription_key_fingerprint: fingerprint('b'),
    },
])('accepts and recursively freezes exact push readiness %p', (push) => {
    const source = { ...validReadinessSnapshot(), push: { ...push } };

    const validated = assertLifePlannerReadinessSnapshot(source);
    setLifePlannerReadiness(source);

    expect(validated).toEqual(source);
    expect(validated).not.toBe(source);
    expect(validated.push).not.toBe(source.push);
    expect(Object.isFrozen(validated)).toBe(true);
    expect(Object.isFrozen(validated.push)).toBe(true);
    expect(Object.isFrozen(getLifePlannerReadiness().push)).toBe(true);
});

test.each([
    { enabled: false, privateKey: 'forbidden' },
    { enabled: false, public_key_fingerprint: fingerprint('a') },
    { enabled: true },
    {
        enabled: true,
        public_key_fingerprint: fingerprint('A'),
        subscription_key_fingerprint: fingerprint('b'),
    },
    {
        enabled: true,
        public_key_fingerprint: fingerprint('a').slice(1),
        subscription_key_fingerprint: fingerprint('b'),
    },
    {
        enabled: true,
        public_key_fingerprint: fingerprint('a'),
        subscription_key_fingerprint: fingerprint('g'),
    },
    {
        enabled: true,
        public_key_fingerprint: [fingerprint('a')],
        subscription_key_fingerprint: fingerprint('b'),
    },
    {
        enabled: true,
        public_key_fingerprint: fingerprint('a'),
        subscription_key_fingerprint: [fingerprint('b')],
    },
])('rejects non-closed or secret-bearing push readiness %p', (push) => {
    const source = { ...validReadinessSnapshot(), push };

    expect(() => assertLifePlannerReadinessSnapshot(source)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(() => setLifePlannerReadiness(source)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expectReadinessGateClosed();
});

function expectReadinessGateClosed() {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const next = jest.fn();

    requireLifePlannerReady({}, { status }, next);

    expect(getLifePlannerReadiness()).toBeNull();
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'NOT_READY' });
}

test.each([
    [
        'Date with exact enumerable fields',
        () =>
            Object.assign(
                new Date('2026-09-01T00:00:00.000Z'),
                validReadinessSnapshot()
            ),
    ],
    ['Proxy', () => new Proxy(validReadinessSnapshot(), {})],
    [
        'symbol-bearing object',
        () => {
            const snapshot = validReadinessSnapshot();
            snapshot[Symbol('hidden')] = true;
            return snapshot;
        },
    ],
    [
        'object with an extra string key',
        () => ({ ...validReadinessSnapshot(), extra: true }),
    ],
])('rejects exotic readiness input: %s', (_label, createSnapshot) => {
    const snapshot = createSnapshot();

    expect(() => assertLifePlannerReadinessSnapshot(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(() => setLifePlannerReadiness(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expectReadinessGateClosed();
});

test('rejects an accessor without invoking it', () => {
    const getter = jest.fn(() => 'owner-uid');
    const snapshot = validReadinessSnapshot();
    Object.defineProperty(snapshot, 'ownerUid', {
        enumerable: true,
        configurable: true,
        get: getter,
    });

    expect(() => assertLifePlannerReadinessSnapshot(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(() => setLifePlannerReadiness(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(getter).not.toHaveBeenCalled();
    expectReadinessGateClosed();
});

test('rejects a proxy prototype without invoking its traps', () => {
    const getPrototypeOf = jest.fn(() => {
        throw new Error('PROTOTYPE_TRAP_INVOKED');
    });
    const getOwnPropertyDescriptor = jest.fn(() => {
        throw new Error('DESCRIPTOR_TRAP_INVOKED');
    });
    const proxyPrototype = new Proxy(
        {},
        { getPrototypeOf, getOwnPropertyDescriptor }
    );
    const snapshot = Object.assign(
        Object.create(proxyPrototype),
        validReadinessSnapshot()
    );

    expect(() => assertLifePlannerReadinessSnapshot(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(() => setLifePlannerReadiness(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(getPrototypeOf).not.toHaveBeenCalled();
    expect(getOwnPropertyDescriptor).not.toHaveBeenCalled();
    expectReadinessGateClosed();
});

test.each([
    [
        'cross-realm object',
        () =>
            vm.runInNewContext(
                "({ ownerUserId: 7, ownerUid: 'owner-uid', sqliteVersion: '3.42.0' })"
            ),
    ],
    [
        'null-prototype object',
        () => Object.assign(Object.create(null), validReadinessSnapshot()),
    ],
])('stores a detached frozen copy of a valid %s', (_label, createSnapshot) => {
    const source = createSnapshot();

    const validated = assertLifePlannerReadinessSnapshot(source);
    setLifePlannerReadiness(source);
    source.ownerUid = 'mutated';

    expect(validated).toEqual(validReadinessSnapshot());
    expect(validated).not.toBe(source);
    expect(Object.isFrozen(validated)).toBe(true);
    const stored = getLifePlannerReadiness();
    expect(stored).toEqual(validReadinessSnapshot());
    expect(stored).not.toBe(source);
    expect(Object.isFrozen(stored)).toBe(true);
});

test.each([
    null,
    {},
    { ownerUserId: 0, ownerUid: 'owner', sqliteVersion: '3.42.0' },
    { ownerUserId: 1, ownerUid: '', sqliteVersion: '3.42.0' },
    { ownerUserId: 1, ownerUid: 'owner', sqliteVersion: '3.41.9' },
    {
        ownerUserId: 1,
        ownerUid: 'owner',
        sqliteVersion: '3.42.0',
        extra: true,
    },
])('never accepts malformed readiness snapshot %p', (snapshot) => {
    expect(() => assertLifePlannerReadinessSnapshot(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(() => setLifePlannerReadiness(snapshot)).toThrow(
        'INVALID_READINESS_SNAPSHOT'
    );
    expect(getLifePlannerReadiness()).toBeNull();
});

test('returns 503 while readiness has not been sealed', () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));

    requireLifePlannerReady({}, { status }, jest.fn());

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({ code: 'NOT_READY' });
});

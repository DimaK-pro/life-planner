const crypto = require('node:crypto');
const webPush = require('web-push');
const {
    readPushConfig,
    validatePushReadiness,
    setLifePlannerReadiness,
    getLifePlannerReadiness,
    clearLifePlannerReadiness,
    EXPECTED_PLANNER_SCHEMA_V1,
    assertLifePlannerReadiness,
} = require('../../../modules/planner/readiness');
const app = require('../../../app');

function validEnv() {
    const pair = webPush.generateVAPIDKeys();
    return {
        WEB_PUSH_ENABLED: 'true',
        WEB_PUSH_VAPID_PUBLIC_KEY: pair.publicKey,
        WEB_PUSH_VAPID_PRIVATE_KEY: pair.privateKey,
        WEB_PUSH_VAPID_SUBJECT: 'mailto:owner@example.test',
        WEB_PUSH_SUBSCRIPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
        WEB_PUSH_ALLOWED_HOSTS: 'push.example.test,push2.example.test',
    };
}
test('disabled push needs no secret and enabled push returns fingerprints only', () => {
    expect(
        validatePushReadiness(readPushConfig({ WEB_PUSH_ENABLED: 'false' }))
    ).toEqual({ enabled: false });
    const valid = validEnv();
    const ready = validatePushReadiness(readPushConfig(valid));
    expect(ready).toEqual({
        enabled: true,
        public_key_fingerprint: crypto
            .createHash('sha256')
            .update(valid.WEB_PUSH_VAPID_PUBLIC_KEY)
            .digest('hex'),
        subscription_key_fingerprint: crypto
            .createHash('sha256')
            .update(Buffer.alloc(32, 4))
            .digest('hex'),
    });
    expect(JSON.stringify(ready)).not.toContain(
        valid.WEB_PUSH_VAPID_PRIVATE_KEY
    );
});
test('rejects a cryptographically mismatched VAPID pair', () => {
    const first = validEnv();
    const second = validEnv();
    expect(() =>
        validatePushReadiness(
            readPushConfig({
                ...first,
                WEB_PUSH_VAPID_PRIVATE_KEY: second.WEB_PUSH_VAPID_PRIVATE_KEY,
            })
        )
    ).toThrow('WEB_PUSH_VAPID_PAIR_MISMATCH');
});
test.each([
    [{ WEB_PUSH_ENABLED: 'treu' }, 'WEB_PUSH_ENABLED'],
    [{ WEB_PUSH_ENABLED: 'TRUE' }, 'WEB_PUSH_ENABLED'],
    [{ WEB_PUSH_ENABLED: 'true' }, 'WEB_PUSH_VAPID_PUBLIC_KEY'],
    [
        { ...validEnv(), WEB_PUSH_VAPID_SUBJECT: 'owner@example.test' },
        'WEB_PUSH_VAPID_SUBJECT',
    ],
    [
        { ...validEnv(), WEB_PUSH_VAPID_SUBJECT: 'mailto:' },
        'WEB_PUSH_VAPID_SUBJECT',
    ],
    [
        { ...validEnv(), WEB_PUSH_VAPID_SUBJECT: 'https:' },
        'WEB_PUSH_VAPID_SUBJECT',
    ],
    [
        {
            ...validEnv(),
            WEB_PUSH_SUBSCRIPTION_KEY: Buffer.alloc(31).toString('base64'),
        },
        'WEB_PUSH_SUBSCRIPTION_KEY_LENGTH',
    ],
    [{ ...validEnv(), WEB_PUSH_ALLOWED_HOSTS: '' }, 'WEB_PUSH_ALLOWED_HOSTS'],
])('fails closed for invalid push config', (env, code) => {
    expect(() => validatePushReadiness(readPushConfig(env))).toThrow(code);
});
const migrations = [
    '20260901000001-add-life-planner-scope-columns.js',
    '20260901000002-create-schedule-blocks.js',
    '20260901000003-create-life-planner-receipt-index.js',
    '20260901000004-create-web-push-subscriptions.js',
];

function actualReadiness({
    migrationList = migrations,
    mutateSchema,
    ownerCount = 1,
    probeWriteRollback = async () => undefined,
} = {}) {
    const schema = structuredClone(EXPECTED_PLANNER_SCHEMA_V1);
    mutateSchema?.(schema);
    return assertLifePlannerReadiness({
        sequelize: {},
        User: {
            count: async () => ownerCount,
            findOne: async () => ({ id: 1, uid: 'owner' }),
        },
        readRuntimeFacts: async () => ({
            sqliteVersion: '3.42.0',
            foreignKeys: 1,
            journalMode: 'wal',
            synchronous: 2,
            busyTimeout: 5000,
            ordinaryTaskCompletionMismatches: 0,
            migrations: migrationList,
        }),
        inspectSchema: async () => schema,
        probeWriteRollback,
    });
}

function runtimeDependenciesForReadiness(readinessInput) {
    return {
        configureDatabase: async () => undefined,
        assertReady: () => actualReadiness(readinessInput),
        assertPrincipalPartitionInstalled: async () => undefined,
        assertCanonicalDenialsInstalled: async () => undefined,
        syncSessionStore: async () => undefined,
        initializeEmail: async () => undefined,
        validateAuthConfiguration: async () => ({
            passwordAuthEnabled: true,
            oidcEnabled: false,
        }),
    };
}

test.each([
    [
        'missing migration',
        { migrationList: migrations.slice(0, 3) },
        'PLANNER_MIGRATIONS_MISMATCH',
    ],
    [
        'missing web push table',
        {
            mutateSchema: (schema) => {
                delete schema.tables.web_push_subscriptions;
            },
        },
        'PLANNER_SCHEMA_MISMATCH',
    ],
    ['missing singleton owner', { ownerCount: 0 }, 'OWNER_COUNT_NOT_ONE'],
])(
    'disabled push rejects actual %s readiness before listen',
    async (_label, readinessInput, code) => {
        const listen = jest.fn();
        const previous = process.env.WEB_PUSH_ENABLED;
        process.env.WEB_PUSH_ENABLED = 'false';
        try {
            await expect(
                app.startServer({
                    runtimeDependencies:
                        runtimeDependenciesForReadiness(readinessInput),
                    listen,
                })
            ).rejects.toMatchObject({ code });
            expect(listen).not.toHaveBeenCalled();
        } finally {
            if (previous === undefined) delete process.env.WEB_PUSH_ENABLED;
            else process.env.WEB_PUSH_ENABLED = previous;
        }
    }
);
test('write/rollback probe failure prevents publication and listen', async () => {
    const listen = jest.fn();
    clearLifePlannerReadiness();
    await expect(
        app.startServer({
            runtimeDependencies: runtimeDependenciesForReadiness({
                probeWriteRollback: async () => {
                    throw Object.assign(
                        new Error('SQLITE_WRITE_ROLLBACK_FAILED'),
                        { code: 'SQLITE_WRITE_ROLLBACK_FAILED' }
                    );
                },
            }),
            listen,
        })
    ).rejects.toMatchObject({ code: 'SQLITE_WRITE_ROLLBACK_FAILED' });
    expect(getLifePlannerReadiness()).toBeNull();
    expect(listen).not.toHaveBeenCalled();
});
test('a failure after publication clears the route-visible readiness snapshot', async () => {
    clearLifePlannerReadiness();
    await expect(
        app.startServer({
            initializeLifePlanner: async () => {
                setLifePlannerReadiness({
                    ownerUserId: 1,
                    ownerUid: 'owner',
                    sqliteVersion: '3.42.0',
                });
                throw new Error('AFTER_PUBLICATION');
            },
            listen: jest.fn(),
        })
    ).rejects.toThrow('AFTER_PUBLICATION');
    expect(getLifePlannerReadiness()).toBeNull();
});

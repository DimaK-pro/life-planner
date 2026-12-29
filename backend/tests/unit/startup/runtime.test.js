'use strict';

const {
    SESSION_EXPIRY_INTERVAL_MS,
    createDeferredSessionStore,
    initializeRuntime,
    registerCalDavRoutes,
    syncSessionStoreAndStartExpiration,
    assertLifePlannerSecurityConfiguration,
} = require('../../../startup/runtime');
const { getConfig } = require('../../../config/config');
const webPush = require('web-push');
const { EventEmitter } = require('node:events');

test('session store construction disables its eager cleanup timer', () => {
    const sequelize = {};
    const SequelizeStore = jest.fn(function Store(options) {
        this.options = options;
    });

    const store = createDeferredSessionStore({ SequelizeStore, sequelize });

    expect(SequelizeStore).toHaveBeenCalledWith({
        db: sequelize,
        checkExpirationInterval: 0,
    });
    expect(store.options.checkExpirationInterval).toBe(0);
});

function dependencies(overrides = {}) {
    const calls = [];
    const readiness = {
        ownerUserId: 1,
        ownerUid: 'owner',
        sqliteVersion: '3.42.0',
    };
    const authConfiguration = {
        passwordAuthEnabled: true,
        oidcEnabled: false,
    };
    return {
        calls,
        readiness,
        values: {
            lifePlannerEnabled: true,
            configureDatabase: async () => calls.push('database'),
            assertReady: async () => (calls.push('ready'), readiness),
            assertRestoreJournalReady: async () =>
                calls.push('restore-journal'),
            finalizeRestoredInstance: async () =>
                calls.push('restore-finalization'),
            consumeRestoredPushRevocation: async () =>
                calls.push('restored-push-revocation'),
            assertPrincipalPartitionInstalled: async () =>
                calls.push('principal'),
            assertCanonicalDenialsInstalled: async () => calls.push('deny'),
            syncSessionStore: async () => calls.push('session'),
            initializeEmail: () => calls.push('email'),
            initializeTelegram: async () => calls.push('telegram'),
            initializeTaskScheduler: async () => calls.push('tasks'),
            initializeCalDavScheduler: async () => calls.push('caldav'),
            validateAuthConfiguration: () => (
                calls.push('auth'),
                authConfiguration
            ),
            assertLifePlannerSecurityConfiguration: () => calls.push('secrets'),
            validatePush: () => (
                calls.push('push'),
                Object.freeze({ enabled: false })
            ),
            initializePush: async () => calls.push('push-runtime'),
            recoverExternalAttempts: async () => calls.push('recovery'),
            publishReadiness: async () => calls.push('publish'),
            startReminderScheduler: async () => calls.push('reminders'),
            ...overrides,
        },
    };
}

test('readiness precedes session writes, auth validation, and listener eligibility', async () => {
    const { calls, readiness, values } = dependencies();

    const validatedReadiness = await initializeRuntime(values);

    expect(validatedReadiness).toEqual({
        ...readiness,
        push: { enabled: false },
    });
    expect(validatedReadiness).not.toBe(readiness);
    expect(Object.isFrozen(validatedReadiness)).toBe(true);
    expect(calls).toEqual([
        'database',
        'ready',
        'restore-journal',
        'restore-finalization',
        'restored-push-revocation',
        'principal',
        'deny',
        'session',
        'email',
        'auth',
        'secrets',
        'push',
        'push-runtime',
        'recovery',
        'publish',
        'reminders',
    ]);
});

test.each([
    [{ enabled: false }],
    [
        {
            enabled: true,
            public_key_fingerprint: 'a'.repeat(64),
            subscription_key_fingerprint: 'b'.repeat(64),
        },
    ],
])(
    'real runtime publishes recursively frozen push state before reminders',
    async (push) => {
        let published;
        const { calls, values } = dependencies({
            validatePush: () => (calls.push('push'), push),
            publishReadiness: async (snapshot) => {
                calls.push('publish');
                published = snapshot;
            },
            startReminderScheduler: async ({ readiness }) => {
                calls.push('reminders');
                expect(readiness).toBe(published);
            },
        });

        const result = await initializeRuntime(values);

        expect(result).toBe(published);
        expect(result.push).toEqual(push);
        expect(Object.isFrozen(result)).toBe(true);
        expect(Object.isFrozen(result.push)).toBe(true);
        expect(calls.indexOf('publish')).toBeLessThan(
            calls.indexOf('reminders')
        );
    }
);

test('a Life Planner security gate failure prevents every writer', async () => {
    const { calls, values } = dependencies({
        assertPrincipalPartitionInstalled: async () => {
            calls.push('principal');
            throw new Error('SECURITY_GATES_INCOMPLETE');
        },
    });

    await expect(initializeRuntime(values)).rejects.toThrow(
        'SECURITY_GATES_INCOMPLETE'
    );
    expect(calls).toEqual([
        'database',
        'ready',
        'restore-journal',
        'restore-finalization',
        'restored-push-revocation',
        'principal',
    ]);
});

test('a canonical denial gate failure prevents every writer', async () => {
    const { calls, values } = dependencies({
        assertCanonicalDenialsInstalled: async () => {
            calls.push('deny');
            throw new Error('CANONICAL_DENIALS_NOT_INSTALLED');
        },
    });

    await expect(initializeRuntime(values)).rejects.toThrow(
        'CANONICAL_DENIALS_NOT_INSTALLED'
    );
    expect(calls).toEqual([
        'database',
        'ready',
        'restore-journal',
        'restore-finalization',
        'restored-push-revocation',
        'principal',
        'deny',
    ]);
});

test.each([null, {}, { ownerUserId: 0 }])(
    'invalid readiness %p stops before security gates and writers',
    async (invalidReadiness) => {
        const { calls, values } = dependencies({
            assertReady: async () => {
                calls.push('ready');
                return invalidReadiness;
            },
        });

        await expect(initializeRuntime(values)).rejects.toThrow(
            'INVALID_READINESS_SNAPSHOT'
        );
        expect(calls).toEqual(['database', 'ready']);
    }
);

test('session cleanup starts only after its table is ready', async () => {
    const calls = [];
    const sessionStore = {
        options: { checkExpirationInterval: 0 },
        sync: jest.fn(async () => calls.push('sync')),
        startExpiringSessions: jest.fn(() => calls.push('start')),
    };

    await syncSessionStoreAndStartExpiration({ sessionStore });

    expect(calls).toEqual(['sync', 'start']);
    expect(sessionStore.options.checkExpirationInterval).toBe(
        SESSION_EXPIRY_INTERVAL_MS
    );
});

test('failed session sync never schedules the cleanup writer', async () => {
    const sessionStore = {
        options: { checkExpirationInterval: 0 },
        sync: jest.fn(async () => {
            throw new Error('SESSION_SYNC_FAILED');
        }),
        startExpiringSessions: jest.fn(),
    };

    await expect(
        syncSessionStoreAndStartExpiration({ sessionStore })
    ).rejects.toThrow('SESSION_SYNC_FAILED');
    expect(sessionStore.startExpiringSessions).not.toHaveBeenCalled();
    expect(sessionStore.options.checkExpirationInterval).toBe(0);
});

test('baseline preserves the exact upstream startup order', async () => {
    const { calls, values } = dependencies({ lifePlannerEnabled: false });
    const config = getConfig();
    const previousLifePlannerEnabled = config.lifePlannerEnabled;

    config.lifePlannerEnabled = false;
    try {
        await expect(initializeRuntime(values)).resolves.toBeNull();
        expect(calls).toEqual([
            'database',
            'session',
            'email',
            'telegram',
            'tasks',
            'caldav',
            'auth',
        ]);
    } finally {
        config.lifePlannerEnabled = previousLifePlannerEnabled;
    }
});

test('authoritative Life Planner mode cannot be downgraded by an injected false flag', async () => {
    const { calls, readiness, values } = dependencies({
        lifePlannerEnabled: false,
    });

    await expect(initializeRuntime(values)).resolves.toEqual({
        ...readiness,
        push: { enabled: false },
    });
    expect(calls).toEqual([
        'database',
        'ready',
        'restore-journal',
        'restore-finalization',
        'restored-push-revocation',
        'principal',
        'deny',
        'session',
        'email',
        'auth',
        'secrets',
        'push',
        'push-runtime',
        'recovery',
        'publish',
        'reminders',
    ]);
});

test('Life Planner secret gate accepts only the configured session secret and a usable auth mode', () => {
    const sessionSecret = 'configured-session-value';
    expect(
        assertLifePlannerSecurityConfiguration({
            sessionSecret,
            configuredSessionSecret: sessionSecret,
            authConfiguration: {
                passwordAuthEnabled: true,
                oidcEnabled: false,
            },
        })
    ).toEqual({
        sessionSecretConfigured: true,
        passwordAuthEnabled: true,
        oidcEnabled: false,
    });
});

test.each([
    [
        undefined,
        'runtime-session',
        { passwordAuthEnabled: true, oidcEnabled: false },
        'LIFE_PLANNER_SESSION_SECRET_REQUIRED',
    ],
    [
        'different-session',
        'runtime-session',
        { passwordAuthEnabled: true, oidcEnabled: false },
        'LIFE_PLANNER_SESSION_SECRET_MISMATCH',
    ],
    [
        'runtime-session',
        'runtime-session',
        { passwordAuthEnabled: false, oidcEnabled: false },
        'LIFE_PLANNER_AUTH_CONFIGURATION_INVALID',
    ],
    [
        'runtime-session',
        'runtime-session',
        { passwordAuthEnabled: 'true', oidcEnabled: false },
        'LIFE_PLANNER_AUTH_CONFIGURATION_INVALID',
    ],
])(
    'Life Planner secret gate fails closed without exposing secret input %#',
    (configuredSessionSecret, sessionSecret, authConfiguration, code) => {
        let error;
        try {
            assertLifePlannerSecurityConfiguration({
                sessionSecret,
                configuredSessionSecret,
                authConfiguration,
            });
        } catch (caught) {
            error = caught;
        }
        expect(error).toMatchObject({ code });
        expect(JSON.stringify(error)).not.toContain(
            String(configuredSessionSecret)
        );
        expect(JSON.stringify(error)).not.toContain(sessionSecret);
    }
);

test('secret gate failure prevents push, publication, reminders, and listener eligibility', async () => {
    const { calls, values } = dependencies({
        assertLifePlannerSecurityConfiguration: async () => {
            calls.push('secrets');
            throw Object.assign(
                new Error('LIFE_PLANNER_SESSION_SECRET_REQUIRED'),
                { code: 'LIFE_PLANNER_SESSION_SECRET_REQUIRED' }
            );
        },
    });

    await expect(initializeRuntime(values)).rejects.toMatchObject({
        code: 'LIFE_PLANNER_SESSION_SECRET_REQUIRED',
    });
    expect(calls).toEqual([
        'database',
        'ready',
        'restore-journal',
        'restore-finalization',
        'restored-push-revocation',
        'principal',
        'deny',
        'session',
        'email',
        'auth',
        'secrets',
    ]);
});

test('Life Planner mode never mounts the early CalDAV router', () => {
    const app = { use: jest.fn() };
    const caldavRoutes = jest.fn();
    const config = getConfig();
    const previousLifePlannerEnabled = config.lifePlannerEnabled;

    try {
        config.lifePlannerEnabled = true;
        for (const lifePlannerEnabled of [true, false]) {
            registerCalDavRoutes({
                app,
                lifePlannerEnabled,
                caldavRoutes,
            });
        }
        expect(app.use).not.toHaveBeenCalled();

        config.lifePlannerEnabled = false;
        registerCalDavRoutes({
            app,
            lifePlannerEnabled: false,
            caldavRoutes,
        });
        expect(app.use).toHaveBeenCalledTimes(1);
        expect(app.use).toHaveBeenCalledWith(caldavRoutes);
    } finally {
        config.lifePlannerEnabled = previousLifePlannerEnabled;
    }
});

test('Life Planner fails closed when the configured API version is not v1', () => {
    const originalApiVersion = process.env.API_VERSION;

    try {
        process.env.API_VERSION = 'v2';
        jest.isolateModules(() => {
            expect(() => require('../../../app')).toThrow(
                'LIFE_PLANNER_API_VERSION_UNSUPPORTED'
            );
        });
    } finally {
        jest.resetModules();
        if (originalApiVersion === undefined) {
            delete process.env.API_VERSION;
        } else {
            process.env.API_VERSION = originalApiVersion;
        }
    }
});

test('actual app starts only after both Life Planner security gates are installed', async () => {
    const originalFlag = process.env.LIFE_PLANNER_ENABLED;
    const originalSessionSecret = process.env.TUDUDI_SESSION_SECRET;
    const originalPushEnabled = process.env.WEB_PUSH_ENABLED;
    const readySnapshot = {
        ownerUserId: 1,
        ownerUid: 'owner',
        sqliteVersion: '3.42.0',
    };
    let readinessState = { ...readySnapshot };
    const configureDatabase = jest.fn(async () => ({}));
    const assertReady = jest.fn(async () => readySnapshot);
    const clearReadiness = jest.fn(() => {
        readinessState = null;
    });
    const setReadiness = jest.fn((snapshot) => {
        readinessState = snapshot;
    });
    const sessionSync = jest.fn();
    const sessionTimer = jest.fn();
    const initializeEmail = jest.fn();
    const initializeTelegram = jest.fn();
    const initializeTasks = jest.fn();
    const initializeCalDav = jest.fn();
    const validateAuth = jest.fn();
    const unexpectedExit = new Error('UNEXPECTED_TEST_PROCESS_EXIT');
    const processExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw unexpectedExit;
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    const mockedModules = [
        '../../../models',
        '../../../modules/planner/readiness',
        '../../../services/emailService',
        '../../../modules/telegram/telegramInitializer',
        '../../../modules/tasks/taskScheduler',
        '../../../modules/caldav/services/sync-scheduler',
        '../../../config/authConfig',
        'connect-session-sequelize',
    ];

    try {
        process.env.LIFE_PLANNER_ENABLED = 'true';
        process.env.TUDUDI_SESSION_SECRET = 'runtime-test-session-secret';
        process.env.WEB_PUSH_ENABLED = 'false';
        jest.doMock('../../../models', () => ({
            ...jest.requireActual('../../../models'),
            configureSqliteRuntime: configureDatabase,
        }));
        jest.doMock('../../../modules/planner/readiness', () => ({
            ...jest.requireActual('../../../modules/planner/readiness'),
            assertLifePlannerReadiness: assertReady,
            clearLifePlannerReadiness: clearReadiness,
            setLifePlannerReadiness: setReadiness,
            getLifePlannerReadiness: () => readinessState,
        }));
        jest.doMock('../../../services/emailService', () => ({
            initializeEmailService: initializeEmail,
        }));
        jest.doMock('../../../modules/telegram/telegramInitializer', () => ({
            initializeTelegramPolling: initializeTelegram,
        }));
        jest.doMock('../../../modules/tasks/taskScheduler', () => ({
            initialize: initializeTasks,
        }));
        jest.doMock('../../../modules/caldav/services/sync-scheduler', () => ({
            initialize: initializeCalDav,
        }));
        jest.doMock('../../../config/authConfig', () => ({
            validateAuthConfiguration: validateAuth.mockReturnValue({
                passwordAuthEnabled: true,
                oidcEnabled: false,
            }),
        }));
        jest.doMock(
            'connect-session-sequelize',
            () => (Store) =>
                class DeferredTestStore extends Store {
                    constructor(options) {
                        super(options);
                        this.options = options;
                        this.sync = sessionSync;
                        this.startExpiringSessions = sessionTimer;
                    }
                }
        );

        await jest.isolateModulesAsync(async () => {
            const app = require('../../../app');
            const caldavRoutes = require('../../../modules/caldav/routes');
            const server = new EventEmitter();
            jest.spyOn(server, 'on');
            const writerLease = {
                assertHeld: jest.fn(),
                race: async (work) => work(),
                stop: jest.fn(async () => undefined),
            };
            const listen = jest
                .spyOn(app, 'listen')
                .mockImplementation((_port, _host, onReady) => {
                    onReady();
                    return server;
                });

            expect(typeof app).toBe('function');
            expect(typeof app.startServer).toBe('function');
            expect(
                app._router.stack.some((layer) => layer.handle === caldavRoutes)
            ).toBe(false);

            await expect(
                app.startServer({ adoptLease: () => writerLease })
            ).resolves.toBe(server);

            expect(configureDatabase).toHaveBeenCalledTimes(1);
            expect(assertReady).toHaveBeenCalledTimes(1);
            expect(clearReadiness).toHaveBeenCalledTimes(1);
            expect(readinessState).toEqual({
                ...readySnapshot,
                push: { enabled: false },
            });
            expect(Object.isFrozen(readinessState)).toBe(true);
            expect(setReadiness).toHaveBeenCalledTimes(1);
            expect(sessionSync).toHaveBeenCalledTimes(1);
            expect(sessionTimer).toHaveBeenCalledTimes(1);
            expect(initializeEmail).toHaveBeenCalledTimes(1);
            expect(initializeTelegram).not.toHaveBeenCalled();
            expect(initializeTasks).not.toHaveBeenCalled();
            expect(initializeCalDav).not.toHaveBeenCalled();
            expect(validateAuth).toHaveBeenCalledTimes(1);
            expect(listen).toHaveBeenCalledTimes(1);
            expect(server.keepAliveTimeout).toBe(120_000);
            expect(server.headersTimeout).toBe(125_000);
            expect(server.on).toHaveBeenCalledWith(
                'error',
                expect.any(Function)
            );
            expect(processExit).not.toHaveBeenCalled();
            expect(consoleError).not.toHaveBeenCalled();
            server.emit('close');
        });
    } finally {
        for (const moduleName of mockedModules) jest.dontMock(moduleName);
        jest.resetModules();
        processExit.mockRestore();
        consoleError.mockRestore();
        if (originalFlag === undefined) {
            delete process.env.LIFE_PLANNER_ENABLED;
        } else {
            process.env.LIFE_PLANNER_ENABLED = originalFlag;
        }
        if (originalSessionSecret === undefined) {
            delete process.env.TUDUDI_SESSION_SECRET;
        } else {
            process.env.TUDUDI_SESSION_SECRET = originalSessionSecret;
        }
        if (originalPushEnabled === undefined) {
            delete process.env.WEB_PUSH_ENABLED;
        } else {
            process.env.WEB_PUSH_ENABLED = originalPushEnabled;
        }
    }
});

test.each([false, true])(
    'real app/runtime/readiness composition publishes push enabled=%s before listen',
    async (pushEnabled) => {
        const names = [
            'LIFE_PLANNER_ENABLED',
            'TUDUDI_SESSION_SECRET',
            'WEB_PUSH_ENABLED',
            'WEB_PUSH_VAPID_PUBLIC_KEY',
            'WEB_PUSH_VAPID_PRIVATE_KEY',
            'WEB_PUSH_VAPID_SUBJECT',
            'WEB_PUSH_SUBSCRIPTION_KEY',
            'WEB_PUSH_ALLOWED_HOSTS',
        ];
        const previous = Object.fromEntries(
            names.map((name) => [name, process.env[name]])
        );
        const vapid = webPush.generateVAPIDKeys();
        Object.assign(process.env, {
            LIFE_PLANNER_ENABLED: 'true',
            TUDUDI_SESSION_SECRET: 'composition-session-secret',
            WEB_PUSH_ENABLED: String(pushEnabled),
            WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
            WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
            WEB_PUSH_VAPID_SUBJECT: 'mailto:composition@example.test',
            WEB_PUSH_SUBSCRIPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
            WEB_PUSH_ALLOWED_HOSTS: 'push.example.test',
        });
        jest.resetModules();

        try {
            await jest.isolateModulesAsync(async () => {
                const readiness = require('../../../modules/planner/readiness');
                const app = require('../../../app');
                readiness.clearLifePlannerReadiness();
                const events = [];
                const server = new EventEmitter();
                const runtimeDependencies = {
                    configureDatabase: async () => events.push('database'),
                    assertReady: async () => (
                        events.push('ready'),
                        {
                            ownerUserId: 1,
                            ownerUid: 'owner',
                            sqliteVersion: '3.42.0',
                        }
                    ),
                    assertPrincipalPartitionInstalled: async () =>
                        events.push('principal'),
                    assertCanonicalDenialsInstalled: async () =>
                        events.push('deny'),
                    syncSessionStore: async () => events.push('session'),
                    initializeEmail: async () => events.push('email'),
                    validateAuthConfiguration: async () => (
                        events.push('auth'),
                        { passwordAuthEnabled: true, oidcEnabled: false }
                    ),
                    initializePush: async (push) => {
                        events.push('push-runtime');
                        expect(push.enabled).toBe(pushEnabled);
                    },
                    recoverExternalAttempts: async () =>
                        events.push('recovery'),
                    startReminderScheduler: async () =>
                        events.push('reminders'),
                };

                await expect(
                    app.startServer({
                        runtimeDependencies,
                        adoptLease: () => ({
                            assertHeld: jest.fn(),
                            race: async (work) => work(),
                            stop: jest.fn(async () => undefined),
                        }),
                        listen: (_port, _host, ready) => {
                            const snapshot =
                                readiness.getLifePlannerReadiness();
                            expect(snapshot.push.enabled).toBe(pushEnabled);
                            expect(Object.isFrozen(snapshot)).toBe(true);
                            expect(Object.isFrozen(snapshot.push)).toBe(true);
                            events.push('listen');
                            ready();
                            return server;
                        },
                    })
                ).resolves.toBe(server);
                expect(events.at(-1)).toBe('listen');
                expect(events).toContain('reminders');
                expect(events.indexOf('reminders')).toBeLessThan(
                    events.indexOf('listen')
                );
            });
        } finally {
            jest.resetModules();
            for (const name of names) {
                if (previous[name] === undefined) delete process.env[name];
                else process.env[name] = previous[name];
            }
        }
    }
);

test('real app rejects a generated session-secret fallback before publication and listen', async () => {
    const names = [
        'LIFE_PLANNER_ENABLED',
        'TUDUDI_SESSION_SECRET',
        'WEB_PUSH_ENABLED',
    ];
    const previous = Object.fromEntries(
        names.map((name) => [name, process.env[name]])
    );
    process.env.LIFE_PLANNER_ENABLED = 'true';
    delete process.env.TUDUDI_SESSION_SECRET;
    process.env.WEB_PUSH_ENABLED = 'false';
    jest.resetModules();

    try {
        await jest.isolateModulesAsync(async () => {
            const readiness = require('../../../modules/planner/readiness');
            const app = require('../../../app');
            const listen = jest.fn();
            await expect(
                app.startServer({
                    adoptLease: () => ({
                        assertHeld: jest.fn(),
                        race: async (work) => work(),
                        stop: jest.fn(async () => undefined),
                    }),
                    runtimeDependencies: {
                        configureDatabase: async () => undefined,
                        assertReady: async () => ({
                            ownerUserId: 1,
                            ownerUid: 'owner',
                            sqliteVersion: '3.42.0',
                        }),
                        assertPrincipalPartitionInstalled: async () =>
                            undefined,
                        assertCanonicalDenialsInstalled: async () => undefined,
                        syncSessionStore: async () => undefined,
                        initializeEmail: async () => undefined,
                        validateAuthConfiguration: async () => ({
                            passwordAuthEnabled: true,
                            oidcEnabled: false,
                        }),
                    },
                    listen,
                })
            ).rejects.toMatchObject({
                code: 'LIFE_PLANNER_SESSION_SECRET_REQUIRED',
            });
            expect(readiness.getLifePlannerReadiness()).toBeNull();
            expect(listen).not.toHaveBeenCalled();
        });
    } finally {
        jest.resetModules();
        for (const name of names) {
            if (previous[name] === undefined) delete process.env[name];
            else process.env[name] = previous[name];
        }
    }
});

test.each([
    ['restore-journal', 'assertRestoreJournalReady'],
    ['restore-finalization', 'finalizeRestoredInstance'],
])(
    '%s failure aborts before restored push cleanup and later writers',
    async (label, dependency) => {
        const { calls, values } = dependencies({
            [dependency]: async () => {
                calls.push(label);
                throw new Error('RESTORE_STARTUP_GATE_FAILED');
            },
        });
        await expect(initializeRuntime(values)).rejects.toThrow(
            'RESTORE_STARTUP_GATE_FAILED'
        );
        expect(calls).toEqual(
            label === 'restore-journal'
                ? ['database', 'ready', label]
                : ['database', 'ready', 'restore-journal', label]
        );
    }
);

test('enabled runtime adopts the inherited lease after readiness and guards every later writer', async () => {
    const { calls, values } = dependencies();
    const guard = {
        race: jest.fn(async (work) => work()),
        assertHeld: jest.fn(),
    };
    values.assertWriterLease = jest.fn(async ({ readiness }) => {
        calls.push('lease');
        expect(readiness.ownerUserId).toBe(1);
        return guard;
    });

    await initializeRuntime(values);

    expect(calls.indexOf('ready')).toBeLessThan(calls.indexOf('lease'));
    expect(calls.indexOf('lease')).toBeLessThan(calls.indexOf('principal'));
    expect(guard.race).toHaveBeenCalledTimes(14);
    expect(guard.assertHeld).toHaveBeenCalledTimes(1);
});

test('lost inherited lease aborts before all later writers', async () => {
    const loss = Object.assign(new Error('WRITER_LEASE_RELEASED'), {
        code: 'WRITER_LEASE_RELEASED',
    });
    const recoverExternalAttempts = jest.fn();
    const publishReadiness = jest.fn();
    const startReminderScheduler = jest.fn();
    const { values } = dependencies({
        assertWriterLease: async () => ({
            race: async () => {
                throw loss;
            },
            assertHeld: jest.fn(),
        }),
        recoverExternalAttempts,
        publishReadiness,
        startReminderScheduler,
    });

    await expect(initializeRuntime(values)).rejects.toMatchObject({
        code: 'WRITER_LEASE_RELEASED',
    });
    expect(recoverExternalAttempts).not.toHaveBeenCalled();
    expect(publishReadiness).not.toHaveBeenCalled();
    expect(startReminderScheduler).not.toHaveBeenCalled();
});

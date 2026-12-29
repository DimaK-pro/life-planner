'use strict';

const request = require('supertest');
const app = require('../../../app');

const {
    sequelize,
    User,
    Task,
    configureSqliteRuntime,
} = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const {
    EXPECTED_PLANNER_SCHEMA_V1,
    PLANNER_MIGRATIONS,
    readSqliteRuntimeFacts,
    assertLifePlannerReadiness,
    setLifePlannerReadiness,
    getLifePlannerReadiness,
    resetLifePlannerReadinessForTests,
} = require('../../../modules/planner/readiness');
const { initializeRuntime } = require('../../../startup/runtime');

test('completion drift created in baseline mode prevents every Life Planner writer and listener', async () => {
    const originalFlag = process.env.LIFE_PLANNER_ENABLED;
    resetLifePlannerReadinessForTests();
    let doneWithoutTimestamp;
    let openWithTimestamp;

    try {
        process.env.LIFE_PLANNER_ENABLED = 'false';
        const owner = await createTestUser({
            email: 'readiness-owner@example.com',
        });
        doneWithoutTimestamp = await Task.create({
            name: 'Historical inconsistent completion',
            user_id: owner.id,
            status: 2,
            completed_at: null,
            habit_mode: false,
        });
        openWithTimestamp = await Task.create({
            name: 'Historical stale completion timestamp',
            user_id: owner.id,
            status: 0,
            completed_at: new Date('2026-09-01T10:00:00.000Z'),
            habit_mode: false,
        });
        await Task.create({
            name: 'Habit completion history remains legal',
            user_id: owner.id,
            status: 0,
            completed_at: new Date('2026-09-01T10:00:00.000Z'),
            habit_mode: true,
        });
        process.env.LIFE_PLANNER_ENABLED = 'true';

        await sequelize.query(
            'CREATE TABLE IF NOT EXISTS SequelizeMeta (name VARCHAR(255) NOT NULL UNIQUE PRIMARY KEY)'
        );
        await sequelize.query(
            "DELETE FROM SequelizeMeta WHERE name LIKE '20260901%'"
        );
        for (const migration of PLANNER_MIGRATIONS) {
            await sequelize.query(
                'INSERT INTO SequelizeMeta(name) VALUES (:name)',
                { replacements: { name: migration } }
            );
        }
        await configureSqliteRuntime(sequelize);
        await expect(readSqliteRuntimeFacts(sequelize)).resolves.toMatchObject({
            ordinaryTaskCompletionMismatches: 2,
        });

        const principalGate = jest.fn();
        const denialGate = jest.fn();
        const sessionWrite = jest.fn();
        const emailWrite = jest.fn();
        const listen = jest.fn();
        const startIfReady = async () => {
            const readiness = await initializeRuntime({
                lifePlannerEnabled: true,
                configureDatabase: () => configureSqliteRuntime(sequelize),
                assertReady: () =>
                    assertLifePlannerReadiness({
                        sequelize,
                        User,
                        inspectSchema: async () =>
                            structuredClone(EXPECTED_PLANNER_SCHEMA_V1),
                    }),
                assertPrincipalPartitionInstalled: principalGate,
                assertCanonicalDenialsInstalled: denialGate,
                syncSessionStore: sessionWrite,
                initializeEmail: emailWrite,
                initializeTelegram: jest.fn(),
                initializeTaskScheduler: jest.fn(),
                initializeCalDavScheduler: jest.fn(),
                validateAuthConfiguration: jest.fn(),
            });
            setLifePlannerReadiness(readiness);
            return listen();
        };

        await expect(startIfReady()).rejects.toMatchObject({
            code: 'TASK_COMPLETION_INVARIANT_MISMATCH',
        });
        expect(getLifePlannerReadiness()).toBeNull();
        expect(principalGate).not.toHaveBeenCalled();
        expect(denialGate).not.toHaveBeenCalled();
        expect(sessionWrite).not.toHaveBeenCalled();
        expect(emailWrite).not.toHaveBeenCalled();
        expect(listen).not.toHaveBeenCalled();

        await doneWithoutTimestamp.reload();
        await openWithTimestamp.reload();
        expect(doneWithoutTimestamp.status).toBe(2);
        expect(doneWithoutTimestamp.completed_at).toBeNull();
        expect(openWithTimestamp.status).toBe(0);
        expect(openWithTimestamp.completed_at).toEqual(
            new Date('2026-09-01T10:00:00.000Z')
        );
    } finally {
        if (originalFlag === undefined) {
            delete process.env.LIFE_PLANNER_ENABLED;
        } else {
            process.env.LIFE_PLANNER_ENABLED = originalFlag;
        }
        resetLifePlannerReadinessForTests();
    }
});

beforeEach(() => global.resetLifePlannerReadiness());

test.each([
    ['get', '/api/planner/context'],
    ['post', '/api/planner/changes/preview'],
    ['post', '/api/planner/changes/apply'],
])('%s %s is unavailable before readiness', async (method, url) => {
    const response = await request(app)[method](url).send({});
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: 'NOT_READY' });
});

test.each(['/api/v1/planner/context', '/api/planner-extra/context'])(
    'planner router is not mounted at %s',
    async (url) => {
        const response = await request(app).get(url);
        expect(response.status).toBe(404);
    }
);

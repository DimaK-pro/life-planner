const { Sequelize, Transaction } = require('sequelize');

const {
    readTransactionNowMs,
    withImmediateTransaction,
    validatePlannerTestClock,
} = require('../../../../modules/planner/domain/clock');

function createSqlite() {
    return new Sequelize({
        dialect: 'sqlite',
        storage: ':memory:',
        logging: false,
    });
}

describe('planner transaction clock', () => {
    test.each([
        ['test', '', 'LIFE_PLANNER_TEST_NOW_INVALID'],
        [
            'production',
            '2026-09-07T07:00:00.000Z',
            'LIFE_PLANNER_TEST_NOW_FORBIDDEN',
        ],
    ])(
        'startup rejects %s clock configuration before scheduling or listening',
        async (nodeEnv, fixed, code) => {
            const app = require('../../../../app');
            const cron = require('node-cron');
            const originals = {
                NODE_ENV: process.env.NODE_ENV,
                LIFE_PLANNER_TEST_NOW: process.env.LIFE_PLANNER_TEST_NOW,
                WEB_PUSH_ENABLED: process.env.WEB_PUSH_ENABLED,
            };
            process.env.NODE_ENV = nodeEnv;
            process.env.LIFE_PLANNER_TEST_NOW = fixed;
            process.env.WEB_PUSH_ENABLED = 'false';
            const schedule = jest.spyOn(cron, 'schedule');
            const errors = jest
                .spyOn(console, 'error')
                .mockImplementation(() => undefined);
            const listen = jest.fn();
            try {
                await expect(
                    app.startServer({
                        adoptLease: () => null,
                        initializeLifePlanner: async (dependencies) =>
                            dependencies.startReminderScheduler({
                                readiness: { push: { enabled: false } },
                            }),
                        listen,
                    })
                ).rejects.toThrow(code);
                expect(schedule).not.toHaveBeenCalled();
                expect(listen).not.toHaveBeenCalled();
            } finally {
                schedule.mockRestore();
                errors.mockRestore();
                for (const [key, original] of Object.entries(originals)) {
                    if (original === undefined) delete process.env[key];
                    else process.env[key] = original;
                }
            }
        }
    );

    test('an unpinned production read keeps the original SQLite clock SQL', async () => {
        const originalPin = process.env.LIFE_PLANNER_TEST_NOW;
        const originalEnv = process.env.NODE_ENV;
        delete process.env.LIFE_PLANNER_TEST_NOW;
        process.env.NODE_ENV = 'production';
        const sequelize = createSqlite();
        const querySpy = jest.spyOn(sequelize, 'query');
        try {
            expect(validatePlannerTestClock()).toBeNull();
            expect(
                await sequelize.transaction(readTransactionNowMs)
            ).toBeGreaterThan(0);
            const clockQueries = querySpy.mock.calls.filter(
                ([sql]) => typeof sql === 'string' && sql.includes('unixepoch(')
            );
            expect(clockQueries).toHaveLength(1);
            expect(clockQueries[0][0]).toBe(
                "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS transaction_now_ms"
            );
            expect(clockQueries[0][1].replacements).toBeUndefined();
        } finally {
            querySpy.mockRestore();
            await sequelize.close();
            if (originalPin === undefined)
                delete process.env.LIFE_PLANNER_TEST_NOW;
            else process.env.LIFE_PLANNER_TEST_NOW = originalPin;
            if (originalEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = originalEnv;
        }
    });

    test.each([
        '',
        'not-a-date',
        '2026-09-07T07:00:00Z',
        '2026-09-07T10:00:00.000+03:00',
        '2026-02-30T07:00:00.000Z',
        '1970-01-01T00:00:00.000Z',
        '1969-12-31T23:59:59.999Z',
        '+275760-09-13T00:00:00.001Z',
        '+010000-01-01T00:00:00.000Z',
        null,
        1788764400000,
    ])(
        'rejects an empty, malformed or unsupported test-clock pin (%p)',
        (fixed) => {
            expect(() =>
                validatePlannerTestClock({
                    NODE_ENV: 'test',
                    LIFE_PLANNER_TEST_NOW: fixed,
                })
            ).toThrow('LIFE_PLANNER_TEST_NOW_INVALID');
        }
    );

    test.each(['production', 'development', undefined])(
        'forbids a configured test clock outside NODE_ENV=test (%p)',
        (nodeEnv) => {
            expect(() =>
                validatePlannerTestClock({
                    NODE_ENV: nodeEnv,
                    LIFE_PLANNER_TEST_NOW: '2026-09-07T07:00:00.000Z',
                })
            ).toThrow('LIFE_PLANNER_TEST_NOW_FORBIDDEN');
        }
    );

    test('shares a pinned millisecond SQLite clock between preview reads and immediate work', async () => {
        const original = process.env.LIFE_PLANNER_TEST_NOW;
        process.env.LIFE_PLANNER_TEST_NOW = '2026-09-07T07:00:00.001Z';
        const sequelize = createSqlite();
        const querySpy = jest.spyOn(sequelize, 'query');
        try {
            const previewNow =
                await sequelize.transaction(readTransactionNowMs);
            const workNow = await withImmediateTransaction(
                sequelize,
                async ({ transaction, transactionNowMs }) => {
                    expect(transaction.options.type).toBe(
                        Transaction.TYPES.IMMEDIATE
                    );
                    return transactionNowMs;
                }
            );
            expect(previewNow).toBe(
                Date.parse(process.env.LIFE_PLANNER_TEST_NOW)
            );
            expect(workNow).toBe(previewNow);
            const clockQueries = querySpy.mock.calls.filter(
                ([sql]) => typeof sql === 'string' && sql.includes('unixepoch(')
            );
            expect(clockQueries).toHaveLength(2);
            for (const [sql, options] of clockQueries) {
                expect(sql).not.toContain(process.env.LIFE_PLANNER_TEST_NOW);
                expect(options.transaction).toBeDefined();
                expect(options.replacements).toEqual({
                    test_now: process.env.LIFE_PLANNER_TEST_NOW,
                });
            }
        } finally {
            querySpy.mockRestore();
            await sequelize.close();
            if (original === undefined)
                delete process.env.LIFE_PLANNER_TEST_NOW;
            else process.env.LIFE_PLANNER_TEST_NOW = original;
        }
    });

    test('reads one SQLite millisecond clock inside an IMMEDIATE transaction', async () => {
        const sequelize = createSqlite();
        const beforeMs = Date.now();

        try {
            const result = await withImmediateTransaction(
                sequelize,
                async ({ transaction, transactionNowMs }) => ({
                    transaction,
                    transactionNowMs,
                    secondRead: await readTransactionNowMs(transaction),
                })
            );
            const afterMs = Date.now();

            expect(result.transaction.options.type).toBe(
                Transaction.TYPES.IMMEDIATE
            );
            expect(Number.isInteger(result.transactionNowMs)).toBe(true);
            expect(result.transactionNowMs).toBeGreaterThanOrEqual(
                beforeMs - 1000
            );
            expect(result.transactionNowMs).toBeLessThanOrEqual(afterMs + 1000);
            expect(
                Math.abs(result.secondRead - result.transactionNowMs)
            ).toBeLessThan(1000);
        } finally {
            await sequelize.close();
        }
    });

    test('reads the transaction clock exactly once before invoking work', async () => {
        const sequelize = createSqlite();
        const querySpy = jest.spyOn(sequelize, 'query');

        try {
            const result = await withImmediateTransaction(
                sequelize,
                async ({ transactionNowMs }) => transactionNowMs
            );

            expect(result).toBeGreaterThan(0);
            const clockQueries = querySpy.mock.calls.filter(
                ([sql]) =>
                    typeof sql === 'string' &&
                    sql.includes("unixepoch('subsec')")
            );
            expect(clockQueries).toHaveLength(1);
        } finally {
            querySpy.mockRestore();
            await sequelize.close();
        }
    });

    test.each([
        undefined,
        null,
        0,
        -1,
        1.5,
        '1788430604355',
        Number.NaN,
        Number.POSITIVE_INFINITY,
        8640000000000001,
        Number.MAX_SAFE_INTEGER + 1,
    ])('fails closed for an invalid SQLite clock value: %p', async (value) => {
        const transaction = {
            sequelize: {
                query: jest
                    .fn()
                    .mockResolvedValue([
                        [{ transaction_now_ms: value }],
                        undefined,
                    ]),
            },
        };

        await expect(readTransactionNowMs(transaction)).rejects.toThrow(
            'INVALID_TRANSACTION_CLOCK'
        );
    });

    test('commits successful work and rolls back failed work', async () => {
        const sequelize = createSqlite();

        try {
            await sequelize.query(
                'CREATE TABLE clock_probe (name TEXT NOT NULL)'
            );

            await withImmediateTransaction(
                sequelize,
                async ({ transaction }) => {
                    await sequelize.query(
                        "INSERT INTO clock_probe (name) VALUES ('committed')",
                        { transaction }
                    );
                }
            );

            await expect(
                withImmediateTransaction(sequelize, async ({ transaction }) => {
                    await sequelize.query(
                        "INSERT INTO clock_probe (name) VALUES ('rolled-back')",
                        { transaction }
                    );
                    throw new Error('ROLLBACK_SENTINEL');
                })
            ).rejects.toThrow('ROLLBACK_SENTINEL');

            const [rows] = await sequelize.query(
                'SELECT name FROM clock_probe ORDER BY name'
            );
            expect(rows).toEqual([{ name: 'committed' }]);
        } finally {
            await sequelize.close();
        }
    });
});

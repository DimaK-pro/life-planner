'use strict';

const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { QueryTypes, Sequelize } = require('sequelize');
const { configureSqliteRuntime } = require('../../../models');

test('configures and verifies a real file-backed SQLite connection', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'sqlite-runtime-'));
    const databaseFile = path.join(directory, 'runtime.sqlite3');
    const connection = new Sequelize({
        dialect: 'sqlite',
        storage: databaseFile,
        logging: false,
    });

    try {
        const facts = await configureSqliteRuntime(connection);

        expect(facts).toEqual({
            foreignKeys: 1,
            journalMode: 'wal',
            synchronous: 2,
            busyTimeout: 5000,
        });
        expect(Object.isFrozen(facts)).toBe(true);

        const transactionConnections = [];
        const verifyTransactionConnection = async (transaction) => {
            transactionConnections.push(transaction.connection);
            const [foreign] = await connection.query('PRAGMA foreign_keys', {
                type: QueryTypes.SELECT,
                transaction,
            });
            const [synchronous] = await connection.query('PRAGMA synchronous', {
                type: QueryTypes.SELECT,
                transaction,
            });
            const [journal] = await connection.query('PRAGMA journal_mode', {
                type: QueryTypes.SELECT,
                transaction,
            });
            const [busy] = await connection.query('PRAGMA busy_timeout', {
                type: QueryTypes.SELECT,
                transaction,
            });

            expect(foreign.foreign_keys).toBe(1);
            expect(synchronous.synchronous).toBe(2);
            expect(journal.journal_mode).toBe('wal');
            expect(Object.values(busy)[0]).toBe(5000);
        };
        await Promise.all([
            connection.transaction(verifyTransactionConnection),
            connection.transaction(verifyTransactionConnection),
        ]);
        expect(transactionConnections).toHaveLength(2);
        expect(transactionConnections[0]).not.toBe(transactionConnections[1]);
    } finally {
        await connection.close();
        await rm(directory, { recursive: true, force: true });
    }
});

test('fails closed when SQLite reports a different runtime value', async () => {
    const responses = new Map([
        ['PRAGMA foreign_keys', [{ foreign_keys: 1 }]],
        ['PRAGMA journal_mode', [{ journal_mode: 'wal' }]],
        ['PRAGMA synchronous', [{ synchronous: 2 }]],
        ['PRAGMA busy_timeout', [{ timeout: 0 }]],
    ]);
    const target = {
        query: jest.fn(async (sql, options) => {
            const normalized = String(sql).replace(/\s+/g, ' ').trim();
            if (normalized.includes('=')) return [];
            expect(options).toMatchObject({ type: expect.anything() });
            return responses.get(normalized);
        }),
    };

    await expect(configureSqliteRuntime(target)).rejects.toThrow(
        'SQLITE_RUNTIME_MISMATCH'
    );
});

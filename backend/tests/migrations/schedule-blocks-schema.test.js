const migration = require('../../migrations/20260901000002-create-schedule-blocks');
const scopeMigration = require('../../migrations/20260901000001-add-life-planner-scope-columns');
const defineScheduleBlock = require('../../models/schedule_block');
const {
    createMigrationTestDb: createBaseMigrationTestDb,
} = require('../helpers/migrationTestDb');
const Sequelize = require('sequelize');
const { ForeignKeyConstraintError, QueryTypes, UniqueConstraintError } =
    Sequelize;

const openDatabases = new Set();

async function createMigrationTestDb() {
    const db = await createBaseMigrationTestDb();
    const closeDatabase = db.close;
    db.close = async () => {
        if (!openDatabases.delete(db)) return;
        await closeDatabase();
    };
    openDatabases.add(db);
    return db;
}

afterEach(async () => {
    await Promise.all([...openDatabases].map((db) => db.close()));
});

const COLUMN_CONTRACT = [
    ['id', 'INTEGER', 0, null, 1],
    ['uid', 'TEXT', 1, null, 0],
    ['user_id', 'INTEGER', 1, null, 0],
    ['task_id', 'INTEGER', 1, null, 0],
    ['recurrence_instance_key', 'TEXT', 0, 'NULL', 0],
    ['kind', 'TEXT', 1, "'task'", 0],
    ['start_at', 'DATETIME', 1, null, 0],
    ['end_at', 'DATETIME', 1, null, 0],
    ['state', 'TEXT', 1, "'scheduled'", 0],
    ['outcome', 'TEXT', 0, 'NULL', 0],
    ['lock_policy', 'TEXT', 1, "'flexible'", 0],
    ['notification_mode', 'TEXT', 1, "'default'", 0],
    ['reminder_for_start_at', 'DATETIME', 0, 'NULL', 0],
    ['reminder_due_at', 'DATETIME', 0, 'NULL', 0],
    ['reminder_status', 'TEXT', 1, "'not_eligible'", 0],
    ['reminder_attempt_id', 'TEXT', 0, 'NULL', 0],
    ['reminder_attempting_at', 'DATETIME', 0, 'NULL', 0],
    ['reminder_attempted_at', 'DATETIME', 0, 'NULL', 0],
    ['reminder_failure_reason', 'TEXT', 0, 'NULL', 0],
    ['version', 'INTEGER', 1, '1', 0],
    ['created_at', 'DATETIME', 1, 'CURRENT_TIMESTAMP', 0],
    ['updated_at', 'DATETIME', 1, 'CURRENT_TIMESTAMP', 0],
    ['cancelled_at', 'DATETIME', 0, 'NULL', 0],
];

const INDEX_CONTRACT = {
    schedule_blocks_uid_unique: {
        unique: 1,
        partial: 0,
        columns: ['uid'],
        sql: 'CREATE UNIQUE INDEX schedule_blocks_uid_unique ON schedule_blocks(uid)',
    },
    schedule_blocks_user_task_occurrence_unique: {
        unique: 1,
        partial: 1,
        columns: ['user_id', 'task_id', 'recurrence_instance_key'],
        sql: 'CREATE UNIQUE INDEX schedule_blocks_user_task_occurrence_unique ON schedule_blocks(user_id,task_id,recurrence_instance_key) WHERE recurrence_instance_key IS NOT NULL',
    },
    schedule_blocks_user_state_range: {
        unique: 0,
        partial: 0,
        columns: ['user_id', 'state', 'start_at', 'end_at'],
        sql: 'CREATE INDEX schedule_blocks_user_state_range ON schedule_blocks(user_id,state,start_at,end_at)',
    },
    schedule_blocks_task_state_end: {
        unique: 0,
        partial: 0,
        columns: ['task_id', 'state', 'end_at'],
        sql: 'CREATE INDEX schedule_blocks_task_state_end ON schedule_blocks(task_id,state,end_at)',
    },
    schedule_blocks_reminder_claim: {
        unique: 0,
        partial: 1,
        columns: ['reminder_status', 'reminder_due_at', 'start_at'],
        sql: "CREATE INDEX schedule_blocks_reminder_claim ON schedule_blocks(reminder_status,reminder_due_at,start_at) WHERE reminder_status IN ('pending','attempting')",
    },
};

const CHECK_CONTRACT = [
    "CHECK (kind IN ('task','fixed_event','rest'))",
    "CHECK (state IN ('scheduled','cancelled'))",
    "CHECK (outcome IS NULL OR outcome IN ('done','not_done'))",
    "CHECK (lock_policy IN ('flexible','protected','locked'))",
    "CHECK (notification_mode IN ('default','muted'))",
    "CHECK (reminder_status IN ('not_eligible','muted','pending','attempting','sent','failed'))",
    "CHECK (typeof(version)='integer' AND version >= 1)",
    "CONSTRAINT schedule_blocks_interval_positive CHECK (strftime('%s',start_at) IS NOT NULL AND strftime('%s',end_at) IS NOT NULL AND CAST(strftime('%s',end_at) AS INTEGER)-CAST(strftime('%s',start_at) AS INTEGER) BETWEEN 60 AND 86400)",
    "CONSTRAINT schedule_blocks_whole_minutes CHECK (strftime('%f',start_at)='00.000' AND strftime('%f',end_at)='00.000')",
    "CONSTRAINT schedule_blocks_cancel_shape CHECK ((state='scheduled' AND cancelled_at IS NULL) OR (state='cancelled' AND cancelled_at IS NOT NULL AND outcome IS NULL))",
    'CONSTRAINT schedule_blocks_attempt_shape CHECK (reminder_attempted_at IS NULL OR reminder_attempt_id IS NOT NULL)',
];

function normalizeSql(sql) {
    return sql.replace(/\s+/g, ' ').trim();
}

async function captureQueryError(promise) {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error('EXPECTED_SQLITE_CONSTRAINT');
}

function expectSqliteConstraint(error, ErrorClass, parentMessage) {
    // Sequelize's SQLite dialect wraps CHECK failures as UniqueConstraintError;
    // the native code and named constraint below distinguish their real cause.
    expect(error).toBeInstanceOf(ErrorClass);
    expect(error.parent).toBeDefined();
    expect(error.parent.code).toMatch(/^SQLITE_CONSTRAINT/);
    expect(error.parent.message).toMatch(parentMessage);
}

async function expectCanonicalScheduleBlockTable(db) {
    const columns = await db.sequelize.query(
        "PRAGMA table_info('schedule_blocks')",
        { type: QueryTypes.SELECT }
    );
    expect(
        columns.map(({ name, type, notnull, dflt_value, pk }) => [
            name,
            type,
            notnull,
            dflt_value,
            pk,
        ])
    ).toEqual(COLUMN_CONTRACT);

    const foreignKeys = await db.sequelize.query(
        "PRAGMA foreign_key_list('schedule_blocks')",
        { type: QueryTypes.SELECT }
    );
    expect(
        foreignKeys
            .map(({ from, table, to, on_update, on_delete }) => ({
                from,
                table,
                to,
                on_update,
                on_delete,
            }))
            .sort((left, right) => left.from.localeCompare(right.from))
    ).toEqual([
        {
            from: 'task_id',
            table: 'tasks',
            to: 'id',
            on_update: 'CASCADE',
            on_delete: 'RESTRICT',
        },
        {
            from: 'user_id',
            table: 'users',
            to: 'id',
            on_update: 'CASCADE',
            on_delete: 'RESTRICT',
        },
    ]);

    const indexes = await db.sequelize.query(
        "PRAGMA index_list('schedule_blocks')",
        { type: QueryTypes.SELECT }
    );
    const namedIndexes = indexes.filter(
        (index) => !index.name.startsWith('sqlite_autoindex_')
    );
    expect(
        namedIndexes
            .map(({ name, unique, partial }) => ({ name, unique, partial }))
            .sort((left, right) => left.name.localeCompare(right.name))
    ).toEqual(
        Object.entries(INDEX_CONTRACT)
            .map(([name, { unique, partial }]) => ({
                name,
                unique,
                partial,
            }))
            .sort((left, right) => left.name.localeCompare(right.name))
    );

    const [table] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    expect(table.sql.match(/\bCHECK\s*\(/gi)).toHaveLength(11);
    const normalizedTableSql = normalizeSql(table.sql);
    let previousCheckPosition = -1;
    for (const check of CHECK_CONTRACT) {
        const checkPosition = normalizedTableSql.indexOf(check);
        expect(checkPosition).toBeGreaterThan(previousCheckPosition);
        previousCheckPosition = checkPosition;
    }
}

test('creates the complete schedule_blocks contract', async () => {
    const db = await createMigrationTestDb();
    await migration.up(db.queryInterface, Sequelize);
    const columns = await db.sequelize.query(
        "PRAGMA table_info('schedule_blocks')",
        { type: QueryTypes.SELECT }
    );
    expect(
        columns.map(({ name, type, notnull, dflt_value, pk }) => [
            name,
            type,
            notnull,
            dflt_value,
            pk,
        ])
    ).toEqual(COLUMN_CONTRACT);
    const foreignKeys = await db.sequelize.query(
        "PRAGMA foreign_key_list('schedule_blocks')",
        { type: QueryTypes.SELECT }
    );
    expect(
        foreignKeys
            .map(({ from, table, to, on_update, on_delete }) => ({
                from,
                table,
                to,
                on_update,
                on_delete,
            }))
            .sort((left, right) => left.from.localeCompare(right.from))
    ).toEqual([
        {
            from: 'task_id',
            table: 'tasks',
            to: 'id',
            on_update: 'CASCADE',
            on_delete: 'RESTRICT',
        },
        {
            from: 'user_id',
            table: 'users',
            to: 'id',
            on_update: 'CASCADE',
            on_delete: 'RESTRICT',
        },
    ]);
    const indexes = await db.sequelize.query(
        "PRAGMA index_list('schedule_blocks')",
        { type: QueryTypes.SELECT }
    );
    const namedIndexes = indexes.filter(
        (index) => !index.name.startsWith('sqlite_autoindex_')
    );
    expect(
        namedIndexes
            .map(({ name, unique, partial }) => ({ name, unique, partial }))
            .sort((left, right) => left.name.localeCompare(right.name))
    ).toEqual(
        Object.entries(INDEX_CONTRACT)
            .map(([name, { unique, partial }]) => ({
                name,
                unique,
                partial,
            }))
            .sort((left, right) => left.name.localeCompare(right.name))
    );
    for (const [name, contract] of Object.entries(INDEX_CONTRACT)) {
        const indexColumns = await db.sequelize.query(
            `PRAGMA index_info('${name}')`,
            { type: QueryTypes.SELECT }
        );
        expect(indexColumns.map((column) => column.name)).toEqual(
            contract.columns
        );
        const [definition] = await db.sequelize.query(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name",
            { replacements: { name }, type: QueryTypes.SELECT }
        );
        expect(normalizeSql(definition.sql)).toBe(contract.sql);
    }
    const [table] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    expect(table.sql).not.toMatch(/UNIQUE\s*\(\s*uid\s*\)/i);
    expect(table.sql).toMatch(/id INTEGER PRIMARY KEY AUTOINCREMENT/i);
    expect(table.sql.match(/\bCHECK\s*\(/gi)).toHaveLength(11);
    const normalizedTableSql = normalizeSql(table.sql);
    let previousCheckPosition = -1;
    for (const check of CHECK_CONTRACT) {
        const checkPosition = normalizedTableSql.indexOf(check);
        expect(checkPosition).toBeGreaterThan(previousCheckPosition);
        previousCheckPosition = checkPosition;
    }
    await db.close();
});

test('atomically replaces an empty model-synced table with the canonical contract', async () => {
    const db = await createMigrationTestDb();
    const SyncedScheduleBlock = defineScheduleBlock(db.sequelize);
    await SyncedScheduleBlock.sync();

    const [before] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    expect(before.sql).not.toMatch(/\bCHECK\s*\(/i);

    await migration.up(db.queryInterface, Sequelize);
    await expectCanonicalScheduleBlockTable(db);
    await db.close();
});

test('refuses to replace a non-empty preexisting schedule_blocks table', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query("INSERT INTO users(id,uid) VALUES (1,'owner')");
    await db.sequelize.query(
        "INSERT INTO tasks(id,uid,user_id,status,habit_mode,recurrence_type) VALUES (1,'task',1,0,0,'none')"
    );
    const SyncedScheduleBlock = defineScheduleBlock(db.sequelize);
    await SyncedScheduleBlock.sync();
    await SyncedScheduleBlock.create({
        uid: '00000000-0000-4000-8000-000000000599',
        user_id: 1,
        task_id: 1,
        start_at: '2026-09-01T10:00:00.000Z',
        end_at: '2026-09-01T10:30:00.000Z',
    });

    const [before] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    await expect(migration.up(db.queryInterface, Sequelize)).rejects.toThrow(
        'NONEMPTY_PREEXISTING_SCHEDULE_BLOCKS'
    );
    const [[count]] = await db.sequelize.query(
        'SELECT COUNT(*) AS count FROM schedule_blocks'
    );
    const [after] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    expect(Number(count.count)).toBe(1);
    expect(after.sql).toBe(before.sql);
    await db.close();
});

test('the Sequelize model persists through the migrated table contract', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query("INSERT INTO users(id,uid) VALUES (1,'owner')");
    await db.sequelize.query(
        "INSERT INTO tasks(id,uid,user_id,status,habit_mode,recurrence_type) VALUES (1,'task',1,0,0,'none')"
    );
    await migration.up(db.queryInterface, Sequelize);
    const MigratedScheduleBlock = defineScheduleBlock(db.sequelize);

    const created = await MigratedScheduleBlock.create({
        uid: '00000000-0000-4000-8000-000000000598',
        user_id: 1,
        task_id: 1,
        start_at: '2026-09-01T10:00:00.000Z',
        end_at: '2026-09-01T10:30:00.000Z',
    });
    const reloaded = await MigratedScheduleBlock.findByPk(created.id);

    expect(reloaded).not.toBeNull();
    expect(reloaded.toJSON()).toMatchObject({
        uid: '00000000-0000-4000-8000-000000000598',
        kind: 'task',
        state: 'scheduled',
        lock_policy: 'flexible',
        reminder_status: 'not_eligible',
        version: 1,
    });
    await db.close();
});

test('schedule_blocks_uid_unique rejects a duplicate UID', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query("INSERT INTO users(id,uid) VALUES (1,'owner')");
    await db.sequelize.query(
        "INSERT INTO tasks(id,uid,user_id,status,habit_mode,recurrence_type) VALUES (1,'task',1,0,0,'none')"
    );
    await migration.up(db.queryInterface, Sequelize);
    const sql =
        "INSERT INTO schedule_blocks(uid,user_id,task_id,start_at,end_at) VALUES (:uid,1,1,'2026-09-01T10:00:00.000Z','2026-09-01T10:30:00.000Z')";
    await expect(
        db.sequelize.query(sql, {
            replacements: {
                uid: '00000000-0000-4000-8000-000000000501',
            },
        })
    ).resolves.toBeDefined();
    const duplicateError = await captureQueryError(
        db.sequelize.query(sql, {
            replacements: {
                uid: '00000000-0000-4000-8000-000000000501',
            },
        })
    );
    expectSqliteConstraint(
        duplicateError,
        UniqueConstraintError,
        /UNIQUE constraint failed: schedule_blocks\.uid/i
    );
    const [rows] = await db.sequelize.query(
        "SELECT uid FROM schedule_blocks WHERE uid='00000000-0000-4000-8000-000000000501'"
    );
    expect(rows).toHaveLength(1);
    await db.close();
});

async function createScheduleBlockDb() {
    const db = await createMigrationTestDb();
    await db.sequelize.query("INSERT INTO users(id,uid) VALUES (1,'owner')");
    await db.sequelize.query(
        "INSERT INTO tasks(id,uid,user_id,status,habit_mode,recurrence_type) VALUES (1,'task',1,0,0,'none')"
    );
    await migration.up(db.queryInterface, Sequelize);
    return db;
}

function insertBlock(db, values) {
    const row = {
        uid: '00000000-0000-4000-8000-000000000509',
        recurrence: null,
        kind: 'task',
        start: '2026-09-01T10:00:00.000Z',
        end: '2026-09-01T10:30:00.000Z',
        state: 'scheduled',
        outcome: null,
        lockPolicy: 'flexible',
        notificationMode: 'default',
        reminderStatus: 'not_eligible',
        reminderAttemptId: null,
        reminderAttemptedAt: null,
        version: 1,
        cancelledAt: null,
        ...values,
    };
    return db.sequelize.query(
        'INSERT INTO schedule_blocks(uid,user_id,task_id,recurrence_instance_key,kind,start_at,end_at,state,outcome,lock_policy,notification_mode,reminder_status,reminder_attempt_id,reminder_attempted_at,version,cancelled_at) VALUES (:uid,1,1,:recurrence,:kind,:start,:end,:state,:outcome,:lockPolicy,:notificationMode,:reminderStatus,:reminderAttemptId,:reminderAttemptedAt,:version,:cancelledAt)',
        { replacements: row }
    );
}

test.each([
    [
        'zero duration',
        { end: '2026-09-01T10:00:00.000Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_interval_positive/i,
    ],
    [
        '24 hours plus one minute',
        { end: '2026-09-02T10:01:00.000Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_interval_positive/i,
    ],
    [
        'non-minute seconds',
        { start: '2026-09-01T10:00:30.000Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_whole_minutes/i,
    ],
    [
        'fractional start',
        { start: '2026-09-01T10:00:00.500Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_whole_minutes/i,
    ],
    [
        'fractional end',
        { end: '2026-09-01T10:30:00.001Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_whole_minutes/i,
    ],
    [
        'invalid start instant',
        { start: 'not-a-date' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_interval_positive/i,
    ],
    [
        'invalid end instant',
        { end: 'not-a-date' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_interval_positive/i,
    ],
    [
        'invalid kind',
        { kind: 'meeting' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: kind IN/i,
    ],
    [
        'invalid state',
        { state: 'active' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: state IN/i,
    ],
    [
        'invalid outcome',
        { outcome: 'partial' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: outcome IS NULL OR outcome IN/i,
    ],
    [
        'invalid lock policy',
        { lockPolicy: 'soft' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: lock_policy IN/i,
    ],
    [
        'invalid notification mode',
        { notificationMode: 'loud' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: notification_mode IN/i,
    ],
    [
        'invalid reminder status',
        { reminderStatus: 'queued' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: reminder_status IN/i,
    ],
    [
        'invalid version',
        { version: 0 },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: typeof\(version\)='integer' AND version >= 1/i,
    ],
    [
        'fractional version',
        { version: 1.5 },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: typeof\(version\)='integer' AND version >= 1/i,
    ],
    [
        'scheduled with cancellation timestamp',
        { cancelledAt: '2026-09-01T09:00:00.000Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_cancel_shape/i,
    ],
    [
        'cancelled without cancellation timestamp',
        { state: 'cancelled' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_cancel_shape/i,
    ],
    [
        'cancelled with outcome',
        {
            state: 'cancelled',
            outcome: 'done',
            cancelledAt: '2026-09-01T09:00:00.000Z',
        },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_cancel_shape/i,
    ],
    [
        'attempted reminder without attempt id',
        { reminderAttemptedAt: '2026-09-01T09:59:00.000Z' },
        null,
        UniqueConstraintError,
        /CHECK constraint failed: schedule_blocks_attempt_shape/i,
    ],
    [
        'duplicate non-null occurrence',
        {
            uid: '00000000-0000-4000-8000-000000000513',
            recurrence: '2026-09-01',
        },
        {
            uid: '00000000-0000-4000-8000-000000000512',
            recurrence: '2026-09-01',
        },
        UniqueConstraintError,
        /UNIQUE constraint failed: schedule_blocks\.user_id, schedule_blocks\.task_id, schedule_blocks\.recurrence_instance_key/i,
    ],
])('rejects %s', async (_label, invalid, seed, ErrorClass, parentMessage) => {
    expect.hasAssertions();
    const db = await createScheduleBlockDb();
    if (seed) await insertBlock(db, seed);
    const error = await captureQueryError(insertBlock(db, invalid));
    expectSqliteConstraint(error, ErrorClass, parentMessage);
    await db.close();
});

test('permits two NULL recurrence_instance_key values', async () => {
    const db = await createScheduleBlockDb();
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000514',
    });
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000515',
    });
    const [[count]] = await db.sequelize.query(
        'SELECT COUNT(*) AS count FROM schedule_blocks WHERE recurrence_instance_key IS NULL'
    );
    expect(Number(count.count)).toBe(2);
    await db.close();
});

test('permits the exact duration boundaries and valid stored shapes', async () => {
    const db = await createScheduleBlockDb();
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000517',
        end: '2026-09-01T10:01:00.000Z',
    });
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000518',
        end: '2026-09-02T10:00:00.000Z',
    });
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000519',
        state: 'cancelled',
        cancelledAt: '2026-09-01T09:00:00.000Z',
    });
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000520',
        reminderAttemptId: 'attempt-1',
        reminderAttemptedAt: '2026-09-01T09:59:00.000Z',
    });
    const [[count]] = await db.sequelize.query(
        'SELECT COUNT(*) AS count FROM schedule_blocks'
    );
    expect(Number(count.count)).toBe(4);
    await db.close();
});

test('RESTRICT prevents deleting a referenced Task', async () => {
    expect.hasAssertions();
    const db = await createScheduleBlockDb();
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000516',
    });
    const error = await captureQueryError(
        db.sequelize.query('DELETE FROM tasks WHERE id=1')
    );
    expectSqliteConstraint(
        error,
        ForeignKeyConstraintError,
        /FOREIGN KEY constraint failed/i
    );
    await db.close();
});

test('RESTRICT prevents deleting a referenced User', async () => {
    expect.hasAssertions();
    const db = await createScheduleBlockDb();
    await insertBlock(db, {
        uid: '00000000-0000-4000-8000-000000000521',
    });
    const error = await captureQueryError(
        db.sequelize.query('DELETE FROM users WHERE id=1')
    );
    expectSqliteConstraint(
        error,
        ForeignKeyConstraintError,
        /FOREIGN KEY constraint failed/i
    );
    await db.close();
});

test('down removes the table and all owned indexes', async () => {
    const db = await createMigrationTestDb();
    await migration.up(db.queryInterface, Sequelize);
    await migration.down(db.queryInterface);
    const [objects] = await db.sequelize.query(
        "SELECT type,name FROM sqlite_master WHERE name='schedule_blocks' OR name LIKE 'schedule_blocks_%'"
    );
    expect(objects).toEqual([]);
    await db.close();
});

test('up rolls back the table when an index cannot be created', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query(
        'CREATE INDEX schedule_blocks_task_state_end ON tasks(id)'
    );
    await expect(migration.up(db.queryInterface, Sequelize)).rejects.toThrow();
    const [tables] = await db.sequelize.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_blocks'"
    );
    expect(tables).toEqual([]);
    await db.close();
});

test('round-trips after the scope migration without damaging the baseline', async () => {
    const db = await createMigrationTestDb();
    await scopeMigration.up(db.queryInterface, Sequelize);
    await migration.up(db.queryInterface, Sequelize);

    const tablesAfterUp = await db.sequelize.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    expect(tablesAfterUp).toEqual([{ name: 'schedule_blocks' }]);

    await migration.down(db.queryInterface);
    await scopeMigration.down(db.queryInterface);

    const tablesAfterDown = await db.sequelize.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
        { type: QueryTypes.SELECT }
    );
    expect(tablesAfterDown).toEqual([]);

    const addedColumns = {
        tasks: ['planner_revision', 'archived_at', 'estimated_minutes'],
        projects: ['archived_at'],
        goals: ['archived_at', 'strategy_horizon_years'],
        areas: ['archived_at'],
    };
    for (const [table, names] of Object.entries(addedColumns)) {
        const columns = await db.sequelize.query(
            `PRAGMA table_info('${table}')`,
            {
                type: QueryTypes.SELECT,
            }
        );
        const columnNames = columns.map((column) => column.name);
        for (const name of names) {
            expect(columnNames).not.toContain(name);
        }
    }
    const integrity = await db.sequelize.query('PRAGMA integrity_check', {
        type: QueryTypes.SELECT,
    });
    expect(integrity.map((row) => Object.values(row)[0])).toEqual(['ok']);
    await db.close();
});

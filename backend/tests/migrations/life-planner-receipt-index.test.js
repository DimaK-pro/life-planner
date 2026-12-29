'use strict';

const { UniqueConstraintError } = require('sequelize');
const migration = require('../../migrations/20260901000003-create-life-planner-receipt-index');
const {
    createMigrationTestDb: createBaseMigrationTestDb,
} = require('../helpers/migrationTestDb');

const INDEX_NAME = 'life_planner_receipt_actor_resource_uid_unique';
const INDEX_SQL =
    "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid) WHERE resource_type = 'life_planner_receipt'";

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

function normalizeSql(value) {
    const sql = String(value);
    let normalized = '';
    let closingQuote = null;
    let pendingSpace = false;

    for (let index = 0; index < sql.length; index += 1) {
        const character = sql[index];
        if (closingQuote !== null) {
            normalized += character;
            if (character === closingQuote && sql[index + 1] === closingQuote) {
                normalized += sql[index + 1];
                index += 1;
            } else if (character === closingQuote) {
                closingQuote = null;
            }
            continue;
        }

        if (
            character === "'" ||
            character === '"' ||
            character === '`' ||
            character === '['
        ) {
            if (pendingSpace && normalized.length > 0) normalized += ' ';
            pendingSpace = false;
            closingQuote = character === '[' ? ']' : character;
            normalized += character;
            continue;
        }
        if (/\s/.test(character)) {
            pendingSpace = normalized.length > 0;
            continue;
        }
        if (pendingSpace) normalized += ' ';
        pendingSpace = false;
        normalized += character;
    }

    return normalized.trim();
}

async function captureQueryError(promise) {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error('EXPECTED_SQLITE_CONSTRAINT');
}

function expectSqliteUniqueConstraint(error) {
    expect(error).toBeInstanceOf(UniqueConstraintError);
    expect(error.parent).toBeDefined();
    expect(error.parent.code).toMatch(/^SQLITE_CONSTRAINT/);
    expect(error.parent.message).toMatch(
        /UNIQUE constraint failed: actions\.actor_user_id, actions\.resource_type, actions\.resource_uid/i
    );
}

function insertAction(
    db,
    {
        actorUserId = 1,
        resourceType = 'life_planner_receipt',
        resourceUid = '00000000-0000-4000-8000-000000000007',
    } = {}
) {
    return db.sequelize.query(
        "INSERT INTO actions(actor_user_id,verb,resource_type,resource_uid,target_user_id) VALUES (:actorUserId,'life_planner_apply',:resourceType,:resourceUid,1)",
        { replacements: { actorUserId, resourceType, resourceUid } }
    );
}

afterEach(async () => {
    await Promise.all([...openDatabases].map((db) => db.close()));
});

test('creates the exact planner receipt uniqueness boundary', async () => {
    const db = await createMigrationTestDb();

    await migration.up(db.queryInterface);

    const [indexes] = await db.sequelize.query("PRAGMA index_list('actions')");
    expect(indexes.find(({ name }) => name === INDEX_NAME)).toMatchObject({
        unique: 1,
        partial: 1,
    });

    const [columns] = await db.sequelize.query(
        `PRAGMA index_info('${INDEX_NAME}')`
    );
    expect(columns.map(({ name }) => name)).toEqual([
        'actor_user_id',
        'resource_type',
        'resource_uid',
    ]);
    const [extendedColumns] = await db.sequelize.query(
        `PRAGMA index_xinfo('${INDEX_NAME}')`
    );
    expect(
        extendedColumns
            .filter(({ key }) => Number(key) === 1)
            .map(({ name, desc, coll }) => ({
                name,
                desc: Number(desc),
                coll,
            }))
    ).toEqual([
        { name: 'actor_user_id', desc: 0, coll: 'BINARY' },
        { name: 'resource_type', desc: 0, coll: 'BINARY' },
        { name: 'resource_uid', desc: 0, coll: 'BINARY' },
    ]);

    const [[definition]] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name",
        { replacements: { name: INDEX_NAME } }
    );
    expect(normalizeSql(definition.sql)).toBe(INDEX_SQL);

    await insertAction(db);
    const duplicateError = await captureQueryError(insertAction(db));
    expectSqliteUniqueConstraint(duplicateError);
    const [[receiptCount]] = await db.sequelize.query(
        "SELECT COUNT(*) AS count FROM actions WHERE actor_user_id=1 AND resource_type='life_planner_receipt' AND resource_uid='00000000-0000-4000-8000-000000000007'"
    );
    expect(Number(receiptCount.count)).toBe(1);

    await expect(
        insertAction(db, {
            resourceType: 'project',
            resourceUid: '00000000-0000-4000-8000-000000000008',
        })
    ).resolves.toBeDefined();
    await expect(
        insertAction(db, {
            resourceType: 'project',
            resourceUid: '00000000-0000-4000-8000-000000000008',
        })
    ).resolves.toBeDefined();
    await expect(insertAction(db, { actorUserId: 2 })).resolves.toBeDefined();
    await expect(
        insertAction(db, {
            resourceUid: '00000000-0000-4000-8000-000000000009',
        })
    ).resolves.toBeDefined();
});

test('accepts an already exact index without creating a duplicate', async () => {
    const db = await createMigrationTestDb();

    await db.sequelize.query(INDEX_SQL);
    await expect(migration.up(db.queryInterface)).resolves.toBeUndefined();
    await expect(
        migration.assertExactReceiptIndex(db.queryInterface)
    ).resolves.toBeUndefined();

    const [indexes] = await db.sequelize.query("PRAGMA index_list('actions')");
    expect(indexes.filter(({ name }) => name === INDEX_NAME)).toHaveLength(1);
});

test.each([
    [
        'non-unique',
        "CREATE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid) WHERE resource_type = 'life_planner_receipt'",
    ],
    [
        'wrong columns',
        "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_uid) WHERE resource_type = 'life_planner_receipt'",
    ],
    [
        'wrong predicate',
        "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid) WHERE resource_type = 'other'",
    ],
    [
        'non-binary collation',
        "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid COLLATE NOCASE) WHERE resource_type = 'life_planner_receipt'",
    ],
    [
        'descending key',
        "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid DESC) WHERE resource_type = 'life_planner_receipt'",
    ],
])('rejects a pre-existing %s named index', async (_label, sql) => {
    const db = await createMigrationTestDb();
    await db.sequelize.query(sql);

    const error = await captureQueryError(migration.up(db.queryInterface));
    expect(error).toMatchObject({
        message: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
        code: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
    });

    const [[definition]] = await db.sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name",
        { replacements: { name: INDEX_NAME } }
    );
    expect(normalizeSql(definition.sql)).toBe(normalizeSql(sql));
});

test.each([
    ['double quote', 'resource_type = \'life_planner_"receipt"\''],
    ['brackets', "resource_type = 'life_planner_[receipt]'"],
    ['backticks', "resource_type = 'life_planner_`receipt`'"],
    [
        'SQLite double-quoted-string token',
        `resource_type = "'life_planner_receipt'"`,
    ],
])(
    'preserves %s characters inside the predicate literal when validating the catalog',
    async (_label, wrongPredicate) => {
        const db = await createMigrationTestDb();
        const sql = `CREATE UNIQUE INDEX ${INDEX_NAME} ON actions(actor_user_id,resource_type,resource_uid) WHERE ${wrongPredicate}`;
        await db.sequelize.query(sql);

        await insertAction(db);
        await insertAction(db);
        const [[beforeCount]] = await db.sequelize.query(
            'SELECT COUNT(*) AS count FROM actions'
        );
        expect(Number(beforeCount.count)).toBe(2);

        const error = await captureQueryError(migration.up(db.queryInterface));
        expect(error).toMatchObject({
            message: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
            code: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
        });

        const [[definition]] = await db.sequelize.query(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name=:name",
            { replacements: { name: INDEX_NAME } }
        );
        expect(definition.sql).toBe(sql);
        const [[afterCount]] = await db.sequelize.query(
            'SELECT COUNT(*) AS count FROM actions'
        );
        expect(Number(afterCount.count)).toBe(2);
    }
);

test('rejects a case-variant collision with the reserved SQLite index name', async () => {
    const db = await createMigrationTestDb();
    const caseVariantName = INDEX_NAME.toUpperCase();
    const sql = `CREATE UNIQUE INDEX ${caseVariantName} ON actions(actor_user_id,resource_type,resource_uid) WHERE resource_type = 'life_planner_receipt'`;
    await db.sequelize.query(sql);

    const error = await captureQueryError(migration.up(db.queryInterface));
    expect(error).toMatchObject({
        message: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
        code: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
    });

    const [[definition]] = await db.sequelize.query(
        "SELECT name,sql FROM sqlite_master WHERE type='index' AND lower(name)=lower(:name)",
        { replacements: { name: INDEX_NAME } }
    );
    expect(definition).toMatchObject({ name: caseVariantName, sql });
});

test('down refuses to drop a same-named index owned by another table', async () => {
    const db = await createMigrationTestDb();
    const sql = `CREATE UNIQUE INDEX ${INDEX_NAME} ON users(uid)`;
    await db.sequelize.query(sql);

    const error = await captureQueryError(migration.down(db.queryInterface));
    expect(error).toMatchObject({
        message: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
        code: 'MISMATCHED_LIFE_PLANNER_RECEIPT_INDEX',
    });

    const [[definition]] = await db.sequelize.query(
        "SELECT tbl_name,sql FROM sqlite_master WHERE type='index' AND name=:name",
        { replacements: { name: INDEX_NAME } }
    );
    expect(definition).toMatchObject({ tbl_name: 'users', sql });
});

test('down drops only the planner receipt index and supports a clean reapply', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query(
        'CREATE INDEX actions_resource_type_test_index ON actions(resource_type)'
    );
    await migration.up(db.queryInterface);
    await insertAction(db);

    await migration.down(db.queryInterface);

    const [afterDown] = await db.sequelize.query(
        "PRAGMA index_list('actions')"
    );
    expect(afterDown.map(({ name }) => name)).toContain(
        'actions_resource_type_test_index'
    );
    expect(afterDown.map(({ name }) => name)).not.toContain(INDEX_NAME);
    const [[rowCount]] = await db.sequelize.query(
        'SELECT COUNT(*) AS count FROM actions'
    );
    expect(Number(rowCount.count)).toBe(1);

    await migration.up(db.queryInterface);
    await expect(
        migration.assertExactReceiptIndex(db.queryInterface)
    ).resolves.toBeUndefined();
});

test('fails closed without deleting duplicate pre-existing receipts', async () => {
    const db = await createMigrationTestDb();
    await insertAction(db);
    await insertAction(db);

    const error = await captureQueryError(migration.up(db.queryInterface));
    expectSqliteUniqueConstraint(error);

    const [[rowCount]] = await db.sequelize.query(
        'SELECT COUNT(*) AS count FROM actions'
    );
    expect(Number(rowCount.count)).toBe(2);
    const [indexes] = await db.sequelize.query("PRAGMA index_list('actions')");
    expect(indexes.map(({ name }) => name)).not.toContain(INDEX_NAME);
});

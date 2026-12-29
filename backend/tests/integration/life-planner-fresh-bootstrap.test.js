const { spawnSync } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { QueryTypes, Sequelize } = require('sequelize');

const BACKEND_ROOT = path.resolve(__dirname, '../..');
const DB_INIT_PATH = path.join(BACKEND_ROOT, 'scripts', 'db-init.js');
const SEQUELIZE_CLI_PATH = require.resolve('sequelize-cli/lib/sequelize');

const REQUIRED_MIGRATIONS = [
    '20260901000001-add-life-planner-scope-columns.js',
    '20260901000002-create-schedule-blocks.js',
    '20260901000003-create-life-planner-receipt-index.js',
];

const RECEIPT_INDEX_NAME = 'life_planner_receipt_actor_resource_uid_unique';
const RECEIPT_INDEX_SQL =
    "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid) WHERE resource_type = 'life_planner_receipt'";

const SCHEDULE_BLOCK_INDEXES = [
    'schedule_blocks_reminder_claim',
    'schedule_blocks_task_state_end',
    'schedule_blocks_uid_unique',
    'schedule_blocks_user_state_range',
    'schedule_blocks_user_task_occurrence_unique',
];

const openConnections = new Set();
const temporaryDirectories = new Set();

function runNode(label, args, env) {
    const result = spawnSync(process.execPath, args, {
        cwd: BACKEND_ROOT,
        env,
        encoding: 'utf8',
        timeout: 60000,
    });

    if (result.error || result.status !== 0) {
        throw new Error(
            [
                `${label} failed`,
                result.error?.stack,
                `exit status: ${result.status}`,
                result.stdout,
                result.stderr,
            ]
                .filter(Boolean)
                .join('\n')
        );
    }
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

async function closeConnection(connection) {
    if (!openConnections.delete(connection)) return;
    await connection.close();
}

function openInspectionConnection(databaseFile) {
    const connection = new Sequelize({
        dialect: 'sqlite',
        storage: databaseFile,
        logging: false,
    });
    openConnections.add(connection);
    return connection;
}

async function removeTemporaryDirectory(directory) {
    if (!temporaryDirectories.delete(directory)) return;
    await rm(directory, { recursive: true, force: true });
}

afterEach(async () => {
    for (const connection of [...openConnections]) {
        await closeConnection(connection);
    }
    for (const directory of [...temporaryDirectories]) {
        await removeTemporaryDirectory(directory);
    }
});

test('fresh db-init followed by all migrations creates the canonical planner schema', async () => {
    const temporaryDirectory = await mkdtemp(
        path.join(os.tmpdir(), 'life-planner-bootstrap-')
    );
    temporaryDirectories.add(temporaryDirectory);
    const databaseFile = path.join(temporaryDirectory, 'fresh.sqlite3');
    const childEnvironment = {
        ...process.env,
        NODE_ENV: 'test',
        LIFE_PLANNER_ENABLED: 'true',
        DB_FILE: databaseFile,
    };

    let inspectionConnection;
    try {
        runNode('database initialization', [DB_INIT_PATH], childEnvironment);
        runNode(
            'database migrations',
            [
                SEQUELIZE_CLI_PATH,
                'db:migrate',
                '--config',
                'config/database.js',
            ],
            childEnvironment
        );

        inspectionConnection = openInspectionConnection(databaseFile);

        const appliedMigrations = await inspectionConnection.query(
            'SELECT name FROM SequelizeMeta',
            { type: QueryTypes.SELECT }
        );
        expect(appliedMigrations.map(({ name }) => name)).toEqual(
            expect.arrayContaining(REQUIRED_MIGRATIONS)
        );

        const columns = await inspectionConnection.query(
            "PRAGMA table_info('schedule_blocks')",
            { type: QueryTypes.SELECT }
        );
        expect(columns).toHaveLength(23);
        expect(columns.find(({ name }) => name === 'uid')).toMatchObject({
            name: 'uid',
            type: 'TEXT',
        });

        const [tableDefinition] = await inspectionConnection.query(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
            { type: QueryTypes.SELECT }
        );
        expect(tableDefinition.sql.match(/\bCHECK\s*\(/gi)).toHaveLength(11);

        const indexes = await inspectionConnection.query(
            "PRAGMA index_list('schedule_blocks')",
            { type: QueryTypes.SELECT }
        );
        expect(
            indexes
                .filter(({ name }) => !name.startsWith('sqlite_autoindex_'))
                .map(({ name }) => name)
                .sort()
        ).toEqual(SCHEDULE_BLOCK_INDEXES);

        const actionIndexes = await inspectionConnection.query(
            "PRAGMA index_list('actions')",
            { type: QueryTypes.SELECT }
        );
        expect(
            actionIndexes.find(({ name }) => name === RECEIPT_INDEX_NAME)
        ).toMatchObject({ unique: 1, partial: 1 });

        const receiptIndexColumns = await inspectionConnection.query(
            `PRAGMA index_info('${RECEIPT_INDEX_NAME}')`,
            { type: QueryTypes.SELECT }
        );
        expect(receiptIndexColumns.map(({ name }) => name)).toEqual([
            'actor_user_id',
            'resource_type',
            'resource_uid',
        ]);

        const [receiptIndexDefinition] = await inspectionConnection.query(
            "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='actions' AND name=:name",
            {
                replacements: { name: RECEIPT_INDEX_NAME },
                type: QueryTypes.SELECT,
            }
        );
        expect(normalizeSql(receiptIndexDefinition.sql)).toBe(
            RECEIPT_INDEX_SQL
        );

        const foreignKeys = await inspectionConnection.query(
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

        const integrity = await inspectionConnection.query(
            'PRAGMA integrity_check',
            { type: QueryTypes.SELECT }
        );
        expect(integrity).toHaveLength(1);
        expect(Object.values(integrity[0])).toEqual(['ok']);

        const foreignKeyViolations = await inspectionConnection.query(
            'PRAGMA foreign_key_check',
            { type: QueryTypes.SELECT }
        );
        expect(foreignKeyViolations).toEqual([]);
    } finally {
        try {
            if (inspectionConnection) {
                await closeConnection(inspectionConnection);
            }
        } finally {
            await removeTemporaryDirectory(temporaryDirectory);
        }
    }
}, 120000);

test('the receipt migration rolls back and reapplies without touching Action data or indexes', async () => {
    const temporaryDirectory = await mkdtemp(
        path.join(os.tmpdir(), 'life-planner-receipt-rollback-')
    );
    temporaryDirectories.add(temporaryDirectory);
    const databaseFile = path.join(temporaryDirectory, 'rollback.sqlite3');
    const childEnvironment = {
        ...process.env,
        NODE_ENV: 'test',
        LIFE_PLANNER_ENABLED: 'true',
        DB_FILE: databaseFile,
    };

    let inspectionConnection;
    try {
        runNode('database initialization', [DB_INIT_PATH], childEnvironment);
        runNode(
            'database migrations',
            [
                SEQUELIZE_CLI_PATH,
                'db:migrate',
                '--config',
                'config/database.js',
            ],
            childEnvironment
        );

        inspectionConnection = openInspectionConnection(databaseFile);
        await inspectionConnection.query(
            'CREATE INDEX actions_resource_type_bootstrap_test ON actions(resource_type)'
        );
        await inspectionConnection.query(
            "INSERT INTO users(uid,email,created_at,updated_at) VALUES ('receipt-rollback-owner','receipt-rollback@test.invalid',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
        );
        await inspectionConnection.query(
            "INSERT INTO actions(actor_user_id,verb,resource_type,resource_uid,target_user_id,created_at,updated_at) VALUES (1,'life_planner_apply','life_planner_receipt','00000000-0000-4000-8000-000000000010',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
        );
        await closeConnection(inspectionConnection);
        inspectionConnection = null;

        runNode(
            'receipt migration rollback',
            [
                SEQUELIZE_CLI_PATH,
                'db:migrate:undo',
                '--name',
                '20260901000003-create-life-planner-receipt-index.js',
                '--config',
                'config/database.js',
            ],
            childEnvironment
        );

        inspectionConnection = openInspectionConnection(databaseFile);
        const afterRollbackMigrations = await inspectionConnection.query(
            'SELECT name FROM SequelizeMeta',
            { type: QueryTypes.SELECT }
        );
        expect(afterRollbackMigrations.map(({ name }) => name)).not.toContain(
            '20260901000003-create-life-planner-receipt-index.js'
        );
        const afterRollbackIndexes = await inspectionConnection.query(
            "PRAGMA index_list('actions')",
            { type: QueryTypes.SELECT }
        );
        expect(afterRollbackIndexes.map(({ name }) => name)).toContain(
            'actions_resource_type_bootstrap_test'
        );
        expect(afterRollbackIndexes.map(({ name }) => name)).not.toContain(
            RECEIPT_INDEX_NAME
        );
        const [preservedRow] = await inspectionConnection.query(
            "SELECT resource_uid FROM actions WHERE resource_uid='00000000-0000-4000-8000-000000000010'",
            { type: QueryTypes.SELECT }
        );
        expect(preservedRow).toMatchObject({
            resource_uid: '00000000-0000-4000-8000-000000000010',
        });
        await closeConnection(inspectionConnection);
        inspectionConnection = null;

        runNode(
            'receipt migration reapply',
            [
                SEQUELIZE_CLI_PATH,
                'db:migrate',
                '--config',
                'config/database.js',
            ],
            childEnvironment
        );

        inspectionConnection = openInspectionConnection(databaseFile);
        const afterReapplyMigrations = await inspectionConnection.query(
            'SELECT name FROM SequelizeMeta',
            { type: QueryTypes.SELECT }
        );
        expect(afterReapplyMigrations.map(({ name }) => name)).toContain(
            '20260901000003-create-life-planner-receipt-index.js'
        );
        const afterReapplyIndexes = await inspectionConnection.query(
            "PRAGMA index_list('actions')",
            { type: QueryTypes.SELECT }
        );
        expect(
            afterReapplyIndexes.find(({ name }) => name === RECEIPT_INDEX_NAME)
        ).toMatchObject({ unique: 1, partial: 1 });
        expect(afterReapplyIndexes.map(({ name }) => name)).toContain(
            'actions_resource_type_bootstrap_test'
        );
        const [reappliedPreservedRow] = await inspectionConnection.query(
            "SELECT resource_uid FROM actions WHERE resource_uid='00000000-0000-4000-8000-000000000010'",
            { type: QueryTypes.SELECT }
        );
        expect(reappliedPreservedRow).toMatchObject({
            resource_uid: '00000000-0000-4000-8000-000000000010',
        });
        const integrity = await inspectionConnection.query(
            'PRAGMA integrity_check',
            { type: QueryTypes.SELECT }
        );
        expect(Object.values(integrity[0])).toEqual(['ok']);
    } finally {
        try {
            if (inspectionConnection) {
                await closeConnection(inspectionConnection);
            }
        } finally {
            await removeTemporaryDirectory(temporaryDirectory);
        }
    }
}, 120000);

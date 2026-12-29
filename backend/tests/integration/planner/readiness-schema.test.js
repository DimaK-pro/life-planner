'use strict';

const Sequelize = require('sequelize');
const scopeMigration = require('../../../migrations/20260901000001-add-life-planner-scope-columns');
const blocksMigration = require('../../../migrations/20260901000002-create-schedule-blocks');
const receiptMigration = require('../../../migrations/20260901000003-create-life-planner-receipt-index');
const pushMigration = require('../../../migrations/20260901000004-create-web-push-subscriptions');
const { createMigrationTestDb } = require('../../helpers/migrationTestDb');
const {
    EXPECTED_PLANNER_SCHEMA_V1,
    inspectPlannerSchema,
    assertPlannerSchemaSnapshot,
    probeSqliteWriteRollback,
} = require('../../../modules/planner/readiness');

async function createMigratedPlannerDb() {
    const db = await createMigrationTestDb();
    await scopeMigration.up(db.queryInterface, Sequelize);
    await blocksMigration.up(db.queryInterface, Sequelize);
    await receiptMigration.up(db.queryInterface, Sequelize);
    await pushMigration.up(db.queryInterface, Sequelize);
    return db;
}

async function expectRealCatalogMismatch(
    mutateCatalog,
    inspectSnapshot = () => {}
) {
    const db = await createMigratedPlannerDb();
    try {
        await mutateCatalog(db.sequelize);
        const snapshot = await inspectPlannerSchema(db.sequelize);
        inspectSnapshot(snapshot);
        expect(() => assertPlannerSchemaSnapshot(snapshot)).toThrow(
            'PLANNER_SCHEMA_MISMATCH'
        );
    } finally {
        await db.close();
    }
}

async function recreateScheduleBlocks(sequelize, transformCreateSql) {
    const [[tableRow]] = await sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'"
    );
    const [indexRows] = await sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='schedule_blocks' AND name LIKE 'schedule_blocks_%' ORDER BY name"
    );
    const replacementSql = transformCreateSql(tableRow.sql).replace(
        /^CREATE TABLE\s+schedule_blocks\b/i,
        'CREATE TABLE schedule_blocks_replacement'
    );
    if (replacementSql === tableRow.sql) {
        throw new Error('CATALOG_TRANSFORM_DID_NOT_CHANGE_SQL');
    }
    await sequelize.query('PRAGMA foreign_keys=OFF');
    try {
        await sequelize.query(replacementSql);
        await sequelize.query('DROP TABLE schedule_blocks');
        await sequelize.query(
            'ALTER TABLE schedule_blocks_replacement RENAME TO schedule_blocks'
        );
        for (const row of indexRows) await sequelize.query(row.sql);
    } finally {
        await sequelize.query('PRAGMA foreign_keys=ON');
    }
}

async function recreateLegacyTable(sequelize, table, transformCreateSql) {
    const [[tableRow]] = await sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=:table",
        { replacements: { table } }
    );
    const [indexRows] = await sequelize.query(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=:table AND sql IS NOT NULL ORDER BY name",
        { replacements: { table } }
    );
    const replacementTable = `${table}_replacement`;
    const replacementSql = transformCreateSql(tableRow.sql).replace(
        new RegExp(`^CREATE TABLE\\s+${table}\\b`, 'i'),
        `CREATE TABLE ${replacementTable}`
    );
    if (replacementSql === tableRow.sql) {
        throw new Error('CATALOG_TRANSFORM_DID_NOT_CHANGE_SQL');
    }
    await sequelize.query('PRAGMA foreign_keys=OFF');
    try {
        await sequelize.query(replacementSql);
        await sequelize.query(`DROP TABLE ${table}`);
        await sequelize.query(
            `ALTER TABLE ${replacementTable} RENAME TO ${table}`
        );
        for (const row of indexRows) await sequelize.query(row.sql);
    } finally {
        await sequelize.query('PRAGMA foreign_keys=ON');
    }
}

test('the migrated SQLite catalog exactly matches the readiness manifest', async () => {
    const db = await createMigratedPlannerDb();
    try {
        const querySpy = jest.spyOn(db.sequelize, 'query');

        const snapshot = await inspectPlannerSchema(db.sequelize);

        expect(snapshot).toEqual(EXPECTED_PLANNER_SCHEMA_V1);
        expect(() => assertPlannerSchemaSnapshot(snapshot)).not.toThrow();
        expect(snapshot.integrity).toEqual(['ok']);
        const integrityCalls = querySpy.mock.calls.filter(
            ([sql]) =>
                String(sql).trim().toLowerCase() === 'pragma integrity_check'
        );
        expect(integrityCalls).toHaveLength(1);
        querySpy.mockRestore();
    } finally {
        await db.close();
    }
});

test('the real write probe rolls back both its row and schema state', async () => {
    const db = await createMigratedPlannerDb();
    try {
        await expect(probeSqliteWriteRollback(db.sequelize)).resolves.toEqual(
            undefined
        );
        const [tables] = await db.sequelize.query(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='life_planner_readiness_probe'"
        );
        expect(tables).toEqual([]);
    } finally {
        await db.close();
    }
});

test('real catalog inspection rejects an extra ScheduleBlock column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            sequelize.query(
                'ALTER TABLE schedule_blocks ADD COLUMN unexpected_planner_column TEXT NULL'
            ),
        (snapshot) =>
            expect(snapshot.tables.schedule_blocks.column_order).toContain(
                'unexpected_planner_column'
            )
    );
});

test('real catalog inspection sees and rejects an extra generated column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            sequelize.query(
                'ALTER TABLE schedule_blocks ADD COLUMN hidden_extra INTEGER GENERATED ALWAYS AS (version + 1) VIRTUAL'
            ),
        (snapshot) => {
            expect(snapshot.tables.schedule_blocks.column_order).toContain(
                'hidden_extra'
            );
            expect(
                snapshot.tables.schedule_blocks.columns.hidden_extra
            ).toMatchObject({ hidden: 2 });
        }
    );
});

test('real catalog inspection preserves and rejects reordered ScheduleBlock columns', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace(
                    /uid TEXT NOT NULL,\s*(user_id INTEGER NOT NULL REFERENCES users\(id\) ON UPDATE CASCADE ON DELETE RESTRICT),/i,
                    '$1, uid TEXT NOT NULL,'
                )
            ),
        (snapshot) =>
            expect(
                snapshot.tables.schedule_blocks.column_order.slice(1, 3)
            ).toEqual(['user_id', 'uid'])
    );
});

test('real catalog inspection enumerates and rejects an extra planner-owned index', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            sequelize.query(
                'CREATE INDEX schedule_blocks_unexpected ON schedule_blocks(user_id,uid)'
            ),
        (snapshot) =>
            expect(snapshot.indexes.schedule_blocks_unexpected).toEqual({
                unique: 0,
                partial: 0,
                columns: ['user_id', 'uid'],
                key_shape: [
                    { name: 'user_id', coll: 'BINARY', desc: 0 },
                    { name: 'uid', coll: 'BINARY', desc: 0 },
                ],
                predicate: null,
            })
    );
});

test('real catalog inspection rejects an uppercase planner-owned Action index', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            sequelize.query(
                'CREATE INDEX LIFE_PLANNER_UNEXPECTED ON actions(actor_user_id)'
            ),
        (snapshot) =>
            expect(snapshot.indexes.LIFE_PLANNER_UNEXPECTED).toBeDefined()
    );
});

test('real catalog inspection rejects a ScheduleBlock table UNIQUE autoindex', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace(
                    /\)\s*$/,
                    ', CONSTRAINT schedule_blocks_unexpected_unique UNIQUE (user_id,uid))'
                )
            ),
        (snapshot) =>
            expect(
                Object.keys(snapshot.indexes).some((name) =>
                    name.startsWith('sqlite_autoindex_schedule_blocks_')
                )
            ).toBe(true)
    );
});

test('real catalog inspection rejects loss of AUTOINCREMENT', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace('PRIMARY KEY AUTOINCREMENT', 'PRIMARY KEY')
            ),
        (snapshot) =>
            expect(snapshot.tables.schedule_blocks.autoincrement).toBe(false)
    );
});

test('real catalog inspection rejects an explicit column collation', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace(
                    'kind TEXT NOT NULL',
                    'kind TEXT COLLATE NOCASE NOT NULL'
                )
            ),
        (snapshot) =>
            expect(snapshot.tables.schedule_blocks.explicit_collation).toBe(
                true
            )
    );
});

test('real catalog inspection rejects an inline conflict clause on a planner-added legacy column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateLegacyTable(sequelize, 'tasks', (sql) =>
                sql.replace(
                    /(`?planner_revision`? INTEGER NOT NULL) DEFAULT 1/i,
                    '$1 ON CONFLICT REPLACE DEFAULT 1'
                )
            ),
        (snapshot) =>
            expect(
                snapshot.tables.tasks.planner_column_definitions
                    .planner_revision
            ).toContain('ON CONFLICT REPLACE')
    );
});

test('real catalog inspection rejects a table UNIQUE over a planner-added legacy column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateLegacyTable(sequelize, 'tasks', (sql) =>
                sql.replace(/\)\s*$/, ', UNIQUE(planner_revision))')
            ),
        (snapshot) => {
            expect(snapshot.tables.tasks.planner_indexes).toHaveLength(1);
            expect(snapshot.tables.tasks.planner_indexes[0]).toMatchObject({
                unique: 1,
                columns: ['planner_revision'],
            });
        }
    );
});

test.each([
    ['CHECK', ', CHECK(planner_revision >= 1))', 'planner_checks'],
    [
        'foreign key',
        ', FOREIGN KEY(estimated_minutes) REFERENCES areas(id))',
        'planner_foreign_keys',
    ],
])(
    'real catalog inspection rejects a table-level %s on planner-added legacy columns',
    async (_label, suffix, collection) => {
        await expectRealCatalogMismatch(
            (sequelize) =>
                recreateLegacyTable(sequelize, 'tasks', (sql) =>
                    sql.replace(/\)\s*$/, suffix)
                ),
            (snapshot) =>
                expect(snapshot.tables.tasks[collection]).toHaveLength(1)
        );
    }
);

test('real catalog inspection rejects an expression index over a planner-added legacy column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            sequelize.query(
                'CREATE INDEX planner_expression_unexpected ON tasks((planner_revision + 1))'
            ),
        (snapshot) =>
            expect(snapshot.tables.tasks.planner_indexes[0]).toMatchObject({
                name: 'planner_expression_unexpected',
                columns: [null],
            })
    );
});

test('real catalog inspection rejects an extra generated column depending on a planner-added legacy column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateLegacyTable(sequelize, 'tasks', (sql) =>
                sql.replace(
                    /\)\s*$/,
                    ', evil INTEGER GENERATED ALWAYS AS (planner_revision) STORED UNIQUE)'
                )
            ),
        (snapshot) =>
            expect(
                snapshot.tables.tasks.planner_dependent_definitions
            ).toContain(
                'evil INTEGER GENERATED ALWAYS AS (planner_revision) STORED UNIQUE'
            )
    );
});

test('real catalog inspection permits an unrelated legacy index whose name matches a planner field', async () => {
    const db = await createMigratedPlannerDb();
    try {
        await db.sequelize.query(
            'CREATE INDEX planner_revision ON tasks(user_id)'
        );

        const snapshot = await inspectPlannerSchema(db.sequelize);

        expect(snapshot).toEqual(EXPECTED_PLANNER_SCHEMA_V1);
        expect(() => assertPlannerSchemaSnapshot(snapshot)).not.toThrow();
    } finally {
        await db.close();
    }
});

test('real catalog inspection rejects an explicit constraint conflict clause', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace(
                    "kind TEXT NOT NULL DEFAULT 'task'",
                    "kind TEXT NOT NULL ON CONFLICT REPLACE DEFAULT 'task'"
                )
            ),
        (snapshot) =>
            expect(snapshot.tables.schedule_blocks.explicit_on_conflict).toBe(
                true
            )
    );
});

test.each([
    [
        'DEFERRABLE timing',
        'REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED',
        'explicit_deferrable',
    ],
    [
        'MATCH mode',
        'REFERENCES tasks(id) MATCH FULL ON UPDATE CASCADE ON DELETE RESTRICT',
        'explicit_match',
    ],
])(
    'real catalog inspection rejects an explicit foreign-key %s modifier',
    async (_label, replacement, marker) => {
        await expectRealCatalogMismatch(
            (sequelize) =>
                recreateScheduleBlocks(sequelize, (sql) =>
                    sql.replace(
                        'REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT',
                        replacement
                    )
                ),
            (snapshot) =>
                expect(snapshot.tables.schedule_blocks[marker]).toBe(true)
        );
    }
);

test.each([
    [
        'quoted identifier',
        (sql) =>
            sql.replace(
                'CONSTRAINT schedule_blocks_interval_positive CHECK',
                'CONSTRAINT "fake ON CONFLICT DEFERRABLE INITIALLY MATCH" CHECK'
            ),
    ],
    [
        'comment',
        (sql) =>
            sql.replace(
                'kind TEXT NOT NULL',
                'kind /* fake ON CONFLICT DEFERRABLE INITIALLY MATCH */ TEXT NOT NULL'
            ),
    ],
])('ignores ON CONFLICT text inside a %s', async (_label, transformSql) => {
    const db = await createMigratedPlannerDb();
    try {
        await recreateScheduleBlocks(db.sequelize, transformSql);

        const [[catalog]] = await db.sequelize.query(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'"
        );
        expect(catalog.sql).toContain('ON CONFLICT');

        const snapshot = await inspectPlannerSchema(db.sequelize);
        expect(snapshot).toEqual(EXPECTED_PLANNER_SCHEMA_V1);
        expect(() => assertPlannerSchemaSnapshot(snapshot)).not.toThrow();
    } finally {
        await db.close();
    }
});

test('real catalog inspection safely rejects an index named __proto__', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            sequelize.query(
                'CREATE INDEX "__proto__" ON schedule_blocks(user_id)'
            ),
        (snapshot) =>
            expect(Object.hasOwn(snapshot.indexes, '__proto__')).toBe(true)
    );
});

test('quoted CHECK text cannot replace a real CHECK constraint', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql
                    .replace(
                        "kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('task','fixed_event','rest'))",
                        "kind TEXT NOT NULL DEFAULT 'task'"
                    )
                    .replace(
                        "state TEXT NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled','cancelled'))",
                        "state TEXT NOT NULL DEFAULT 'scheduled' CONSTRAINT \"CHECK (kind IN ('task','fixed_event','rest'))\" CHECK (state IN ('scheduled','cancelled'))"
                    )
            ),
        (snapshot) =>
            expect(snapshot.tables.schedule_blocks.checks).not.toContain(
                "kind IN ('task','fixed_event','rest')"
            )
    );
});

test('real catalog inspection rejects duplicate foreign keys for one column', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace(
                    /\)\s*$/,
                    ', CONSTRAINT schedule_blocks_duplicate_task_fk FOREIGN KEY(task_id) REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT)'
                )
            ),
        (snapshot) =>
            expect(
                snapshot.foreign_keys.schedule_blocks.__duplicates
            ).toHaveLength(1)
    );
});

test.each([
    'resource_type = \'life_planner_"receipt"\'',
    "resource_type = 'life_planner_[receipt]'",
    "resource_type = 'life_planner_`receipt`'",
    `resource_type = "'life_planner_receipt'"`,
])(
    'real catalog inspection preserves and rejects predicate %s',
    async (wrongPredicate) => {
        await expectRealCatalogMismatch(
            async (sequelize) => {
                await sequelize.query(
                    'DROP INDEX life_planner_receipt_actor_resource_uid_unique'
                );
                await sequelize.query(
                    `CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid) WHERE ${wrongPredicate}`
                );
            },
            (snapshot) =>
                expect(
                    snapshot.indexes
                        .life_planner_receipt_actor_resource_uid_unique
                        .predicate
                ).toBe(wrongPredicate)
        );
    }
);

test.each([
    [
        'non-binary collation',
        'actor_user_id,resource_type COLLATE NOCASE,resource_uid',
        1,
        { name: 'resource_type', coll: 'NOCASE', desc: 0 },
    ],
    [
        'descending key',
        'actor_user_id,resource_type,resource_uid DESC',
        2,
        { name: 'resource_uid', coll: 'BINARY', desc: 1 },
    ],
])(
    'real catalog inspection preserves and rejects %s',
    async (_label, columns, keyIndex, expectedKey) => {
        await expectRealCatalogMismatch(
            async (sequelize) => {
                await sequelize.query(
                    'DROP INDEX life_planner_receipt_actor_resource_uid_unique'
                );
                await sequelize.query(
                    `CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(${columns}) WHERE resource_type = 'life_planner_receipt'`
                );
            },
            (snapshot) =>
                expect(
                    snapshot.indexes
                        .life_planner_receipt_actor_resource_uid_unique
                        .key_shape[keyIndex]
                ).toEqual(expectedKey)
        );
    }
);

test('a trailing WHERE comment cannot disguise a non-partial receipt index', async () => {
    await expectRealCatalogMismatch(
        async (sequelize) => {
            await sequelize.query(
                'DROP INDEX life_planner_receipt_actor_resource_uid_unique'
            );
            await sequelize.query(
                "CREATE UNIQUE INDEX life_planner_receipt_actor_resource_uid_unique ON actions(actor_user_id,resource_type,resource_uid) -- WHERE resource_type = 'life_planner_receipt'"
            );
        },
        (snapshot) =>
            expect(
                snapshot.indexes.life_planner_receipt_actor_resource_uid_unique
            ).toMatchObject({ partial: 0, predicate: null })
    );
});

test('real catalog inspection extracts and rejects an extra CHECK', async () => {
    await expectRealCatalogMismatch(
        (sequelize) =>
            recreateScheduleBlocks(sequelize, (sql) =>
                sql.replace(
                    /\)\s*$/,
                    ', CONSTRAINT schedule_blocks_unexpected_check CHECK (version < 1000000))'
                )
            ),
        (snapshot) =>
            expect(snapshot.tables.schedule_blocks.checks).toContain(
                'version < 1000000'
            )
    );
});

test.each([
    ['block comment', '/* hidden */'],
    ['line comment', '-- hidden\n'],
])(
    'real catalog inspection extracts CHECK separated by a %s',
    async (_label, comment) => {
        await expectRealCatalogMismatch(
            (sequelize) =>
                recreateScheduleBlocks(sequelize, (sql) =>
                    sql.replace(
                        /\)\s*$/,
                        `, CONSTRAINT schedule_blocks_hidden_check CHECK ${comment} (version < 1000000))`
                    )
                ),
            (snapshot) =>
                expect(snapshot.tables.schedule_blocks.checks).toContain(
                    'version < 1000000'
                )
        );
    }
);

test('unterminated block comments in catalog SQL fail closed', async () => {
    const db = await createMigratedPlannerDb();
    const originalQuery = db.sequelize.query.bind(db.sequelize);
    try {
        const [[tableRow]] = await originalQuery(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='schedule_blocks'"
        );
        const malformedSql = `${tableRow.sql} /* unterminated`;
        jest.spyOn(db.sequelize, 'query').mockImplementation(
            (sql, options = {}) => {
                if (
                    String(sql).includes(
                        "SELECT sql FROM sqlite_master WHERE type='table'"
                    ) &&
                    options.replacements?.table === 'schedule_blocks'
                ) {
                    return Promise.resolve([{ sql: malformedSql }]);
                }
                return originalQuery(sql, options);
            }
        );

        await expect(inspectPlannerSchema(db.sequelize)).rejects.toMatchObject({
            code: 'PLANNER_SCHEMA_UNPARSABLE',
        });
    } finally {
        await db.close();
    }
});

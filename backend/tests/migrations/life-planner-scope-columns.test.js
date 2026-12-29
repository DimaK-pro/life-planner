const migration = require('../../migrations/20260901000001-add-life-planner-scope-columns');
const { createMigrationTestDb } = require('../helpers/migrationTestDb');

test('adds exact columns, normalizes ordinary lifecycle shape, and preserves PLANNED=6 and Habits', async () => {
    const db = await createMigrationTestDb();
    await db.sequelize.query("INSERT INTO users(id,uid) VALUES (1,'owner')");
    await db.sequelize.query(
        "INSERT INTO tasks(id,uid,user_id,status,habit_mode,recurrence_type,completed_at) VALUES (1,'ordinary-archived',1,3,0,'none',NULL),(2,'ordinary-active',1,0,0,'none',NULL),(3,'ordinary-planned',1,6,0,'none',NULL),(4,'habit-archived',1,3,1,'weekly','2026-08-29T09:00:00.000Z'),(5,'habit-planned',1,6,1,'monthly','2026-08-30T09:00:00.000Z'),(6,'ordinary-done-missing-time',1,2,0,'none',NULL),(7,'ordinary-waiting-stale-time',1,4,0,'none','2026-08-28T09:00:00.000Z')"
    );
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    await migration.up(db.queryInterface, require('sequelize'));
    const [taskColumns] = await db.sequelize.query(
        "PRAGMA table_info('tasks')"
    );
    const byName = Object.fromEntries(
        taskColumns.map((column) => [column.name, column])
    );
    expect(byName.planner_revision).toMatchObject({
        notnull: 1,
        dflt_value: '1',
    });
    expect(byName.archived_at.notnull).toBe(0);
    expect(byName.estimated_minutes.notnull).toBe(0);
    const [rows] = await db.sequelize.query(
        'SELECT uid,status,habit_mode,recurrence_type,completed_at,archived_at FROM tasks ORDER BY id'
    );
    expect(rows[0]).toMatchObject({ uid: 'ordinary-archived', status: 0 });
    expect(rows[0].archived_at).not.toBeNull();
    expect(rows[1]).toMatchObject({
        uid: 'ordinary-active',
        status: 0,
        archived_at: null,
    });
    expect(rows[2]).toMatchObject({
        uid: 'ordinary-planned',
        status: 6,
        habit_mode: 0,
        archived_at: null,
    });
    expect(rows[3]).toMatchObject({
        uid: 'habit-archived',
        status: 3,
        habit_mode: 1,
        recurrence_type: 'weekly',
        completed_at: '2026-08-29T09:00:00.000Z',
        archived_at: null,
    });
    expect(rows[4]).toMatchObject({
        uid: 'habit-planned',
        status: 6,
        habit_mode: 1,
        recurrence_type: 'monthly',
        completed_at: '2026-08-30T09:00:00.000Z',
        archived_at: null,
    });
    expect(rows[5]).toMatchObject({
        uid: 'ordinary-done-missing-time',
        status: 2,
        habit_mode: 0,
    });
    expect(rows[5].completed_at).not.toBeNull();
    expect(rows[6]).toMatchObject({
        uid: 'ordinary-waiting-stale-time',
        status: 4,
        habit_mode: 0,
        completed_at: null,
    });
    expect(JSON.parse(log.mock.calls.at(-1)[0])).toMatchObject({
        migration: '20260901000001-add-life-planner-scope-columns',
        ordinary_legacy_archived_before: 1,
        ordinary_migrated: 1,
        ordinary_planned_preserved: 1,
        ordinary_done_completed_at_backfilled: 1,
        ordinary_nondone_completed_at_cleared: 1,
        habits_rewritten: 0,
    });
    log.mockRestore();
    await db.close();
});

test('continues safely when model sync already created planner columns', async () => {
    const db = await createMigrationTestDb();

    try {
        await db.sequelize.query(
            "INSERT INTO users(id,uid) VALUES (1,'owner')"
        );
        await db.sequelize.query(
            "INSERT INTO tasks(id,uid,user_id,status,habit_mode,recurrence_type,completed_at) VALUES (1,'ordinary-archived',1,3,0,'none',NULL)"
        );
        for (const sql of [
            "ALTER TABLE tasks ADD COLUMN planner_revision INTEGER NOT NULL DEFAULT '1'",
            'ALTER TABLE tasks ADD COLUMN archived_at DATETIME NULL DEFAULT NULL',
            'ALTER TABLE tasks ADD COLUMN estimated_minutes INTEGER NULL DEFAULT NULL',
            'ALTER TABLE projects ADD COLUMN archived_at DATETIME NULL DEFAULT NULL',
            'ALTER TABLE goals ADD COLUMN archived_at DATETIME NULL DEFAULT NULL',
            'ALTER TABLE goals ADD COLUMN strategy_horizon_years INTEGER NULL DEFAULT NULL',
            'ALTER TABLE areas ADD COLUMN archived_at DATETIME NULL DEFAULT NULL',
        ]) {
            await db.sequelize.query(sql);
        }

        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        try {
            await expect(
                migration.up(db.queryInterface, require('sequelize'))
            ).resolves.toBeUndefined();
        } finally {
            log.mockRestore();
        }

        const [[task]] = await db.sequelize.query(
            "SELECT status,archived_at FROM tasks WHERE uid='ordinary-archived'"
        );
        expect(task.status).toBe(0);
        expect(task.archived_at).not.toBeNull();

        for (const [table, expected] of Object.entries({
            tasks: ['planner_revision', 'archived_at', 'estimated_minutes'],
            projects: ['archived_at'],
            goals: ['archived_at', 'strategy_horizon_years'],
            areas: ['archived_at'],
        })) {
            const [columns] = await db.sequelize.query(
                `PRAGMA table_info('${table}')`
            );
            for (const name of expected) {
                expect(
                    columns.filter((column) => column.name === name)
                ).toHaveLength(1);
            }
        }
        const [taskColumns] = await db.sequelize.query(
            "PRAGMA table_info('tasks')"
        );
        expect(
            taskColumns.find((column) => column.name === 'planner_revision')
                .dflt_value
        ).toBe('1');
    } finally {
        await db.close();
    }
});

module.exports = {
    async up(queryInterface, Sequelize) {
        const { sequelize } = queryInterface;
        const summary = await sequelize.transaction(async (transaction) => {
            const existingColumns = {};
            for (const table of ['tasks', 'projects', 'goals', 'areas']) {
                existingColumns[table] = await queryInterface.describeTable(
                    table,
                    { transaction }
                );
            }

            const addColumnIfMissing = async (table, column, definition) => {
                if (existingColumns[table][column]) return;
                await queryInterface.addColumn(table, column, definition, {
                    transaction,
                });
                existingColumns[table][column] = definition;
            };

            await addColumnIfMissing('tasks', 'planner_revision', {
                type: Sequelize.INTEGER,
                allowNull: false,
                defaultValue: 1,
            });
            await addColumnIfMissing('tasks', 'archived_at', {
                type: Sequelize.DATE,
                allowNull: true,
            });
            await addColumnIfMissing('tasks', 'estimated_minutes', {
                type: Sequelize.INTEGER,
                allowNull: true,
            });
            if (existingColumns.tasks.planner_revision) {
                const [[plannerRevision]] = await sequelize.query(
                    "SELECT dflt_value FROM pragma_table_info('tasks') WHERE name='planner_revision'",
                    { transaction }
                );
                if (plannerRevision.dflt_value !== '1') {
                    await queryInterface.changeColumn(
                        'tasks',
                        'planner_revision',
                        {
                            type: Sequelize.INTEGER,
                            allowNull: false,
                            defaultValue: Sequelize.literal('1'),
                        },
                        { transaction }
                    );
                }
            }
            await addColumnIfMissing('projects', 'archived_at', {
                type: Sequelize.DATE,
                allowNull: true,
            });
            await addColumnIfMissing('goals', 'archived_at', {
                type: Sequelize.DATE,
                allowNull: true,
            });
            await addColumnIfMissing('goals', 'strategy_horizon_years', {
                type: Sequelize.INTEGER,
                allowNull: true,
            });
            await addColumnIfMissing('areas', 'archived_at', {
                type: Sequelize.DATE,
                allowNull: true,
            });

            const [clockRows] = await sequelize.query(
                "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS migration_time",
                { transaction }
            );
            const migrationTime = clockRows[0].migration_time;
            const [[before]] = await sequelize.query(
                'SELECT SUM(CASE WHEN habit_mode=0 AND status=3 THEN 1 ELSE 0 END) AS ordinary_legacy_archived_before, SUM(CASE WHEN habit_mode=0 AND status=6 THEN 1 ELSE 0 END) AS ordinary_planned_preserved, SUM(CASE WHEN habit_mode=0 AND status=2 AND completed_at IS NULL THEN 1 ELSE 0 END) AS ordinary_done_completed_at_missing, SUM(CASE WHEN habit_mode=0 AND status<>2 AND completed_at IS NOT NULL THEN 1 ELSE 0 END) AS ordinary_nondone_completed_at_stale, SUM(CASE WHEN habit_mode=1 THEN 1 ELSE 0 END) AS habits_before FROM tasks',
                { transaction }
            );
            const [, metadata] = await sequelize.query(
                'UPDATE tasks SET status=0, archived_at=:migrationTime WHERE habit_mode=0 AND status=3',
                { replacements: { migrationTime }, transaction }
            );
            await sequelize.query(
                'UPDATE tasks SET completed_at=:migrationTime WHERE habit_mode=0 AND status=2 AND completed_at IS NULL',
                { replacements: { migrationTime }, transaction }
            );
            await sequelize.query(
                'UPDATE tasks SET completed_at=NULL WHERE habit_mode=0 AND status<>2 AND completed_at IS NOT NULL',
                { transaction }
            );
            const [[after]] = await sequelize.query(
                'SELECT SUM(CASE WHEN habit_mode=1 AND archived_at IS NOT NULL THEN 1 ELSE 0 END) AS habits_rewritten FROM tasks',
                { transaction }
            );

            return {
                migration: '20260901000001-add-life-planner-scope-columns',
                ordinary_legacy_archived_before: Number(
                    before.ordinary_legacy_archived_before || 0
                ),
                ordinary_migrated: Number(
                    metadata?.changes ??
                        before.ordinary_legacy_archived_before ??
                        0
                ),
                ordinary_planned_preserved: Number(
                    before.ordinary_planned_preserved || 0
                ),
                ordinary_done_completed_at_backfilled: Number(
                    before.ordinary_done_completed_at_missing || 0
                ),
                ordinary_nondone_completed_at_cleared: Number(
                    before.ordinary_nondone_completed_at_stale || 0
                ),
                habits_before: Number(before.habits_before || 0),
                habits_rewritten: Number(after.habits_rewritten || 0),
                migration_time: migrationTime,
            };
        });

        console.log(JSON.stringify(summary));
    },

    async down(queryInterface) {
        await queryInterface.sequelize.transaction(async (transaction) => {
            const options = { transaction };
            await queryInterface.removeColumn('areas', 'archived_at', options);
            await queryInterface.removeColumn(
                'goals',
                'strategy_horizon_years',
                options
            );
            await queryInterface.removeColumn('goals', 'archived_at', options);
            await queryInterface.removeColumn(
                'projects',
                'archived_at',
                options
            );
            await queryInterface.removeColumn(
                'tasks',
                'estimated_minutes',
                options
            );
            await queryInterface.removeColumn('tasks', 'archived_at', options);
            await queryInterface.removeColumn(
                'tasks',
                'planner_revision',
                options
            );
        });
    },
};

'use strict';

const CREATE_SCHEDULE_BLOCKS_SQL = `
CREATE TABLE schedule_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    recurrence_instance_key TEXT NULL DEFAULT NULL,
    kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('task','fixed_event','rest')),
    start_at DATETIME NOT NULL,
    end_at DATETIME NOT NULL,
    state TEXT NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled','cancelled')),
    outcome TEXT NULL DEFAULT NULL CHECK (outcome IS NULL OR outcome IN ('done','not_done')),
    lock_policy TEXT NOT NULL DEFAULT 'flexible' CHECK (lock_policy IN ('flexible','protected','locked')),
    notification_mode TEXT NOT NULL DEFAULT 'default' CHECK (notification_mode IN ('default','muted')),
    reminder_for_start_at DATETIME NULL DEFAULT NULL,
    reminder_due_at DATETIME NULL DEFAULT NULL,
    reminder_status TEXT NOT NULL DEFAULT 'not_eligible' CHECK (reminder_status IN ('not_eligible','muted','pending','attempting','sent','failed')),
    reminder_attempt_id TEXT NULL DEFAULT NULL,
    reminder_attempting_at DATETIME NULL DEFAULT NULL,
    reminder_attempted_at DATETIME NULL DEFAULT NULL,
    reminder_failure_reason TEXT NULL DEFAULT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(version)='integer' AND version >= 1),
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    cancelled_at DATETIME NULL DEFAULT NULL,
    CONSTRAINT schedule_blocks_interval_positive CHECK (strftime('%s',start_at) IS NOT NULL AND strftime('%s',end_at) IS NOT NULL AND CAST(strftime('%s',end_at) AS INTEGER)-CAST(strftime('%s',start_at) AS INTEGER) BETWEEN 60 AND 86400),
    CONSTRAINT schedule_blocks_whole_minutes CHECK (strftime('%f',start_at)='00.000' AND strftime('%f',end_at)='00.000'),
    CONSTRAINT schedule_blocks_cancel_shape CHECK ((state='scheduled' AND cancelled_at IS NULL) OR (state='cancelled' AND cancelled_at IS NOT NULL AND outcome IS NULL)),
    CONSTRAINT schedule_blocks_attempt_shape CHECK (reminder_attempted_at IS NULL OR reminder_attempt_id IS NOT NULL)
)
`;

const CREATE_INDEX_SQL = Object.freeze([
    'CREATE UNIQUE INDEX schedule_blocks_uid_unique ON schedule_blocks(uid)',
    'CREATE UNIQUE INDEX schedule_blocks_user_task_occurrence_unique ON schedule_blocks(user_id,task_id,recurrence_instance_key) WHERE recurrence_instance_key IS NOT NULL',
    'CREATE INDEX schedule_blocks_user_state_range ON schedule_blocks(user_id,state,start_at,end_at)',
    'CREATE INDEX schedule_blocks_task_state_end ON schedule_blocks(task_id,state,end_at)',
    "CREATE INDEX schedule_blocks_reminder_claim ON schedule_blocks(reminder_status,reminder_due_at,start_at) WHERE reminder_status IN ('pending','attempting')",
]);

module.exports = {
    async up(queryInterface) {
        const { sequelize } = queryInterface;
        await sequelize.transaction(async (transaction) => {
            const [existingTables] = await sequelize.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_blocks'",
                { transaction }
            );
            if (existingTables.length > 0) {
                const [[rowCount]] = await sequelize.query(
                    'SELECT COUNT(*) AS count FROM schedule_blocks',
                    { transaction }
                );
                if (Number(rowCount.count) > 0) {
                    throw new Error('NONEMPTY_PREEXISTING_SCHEDULE_BLOCKS');
                }
                await sequelize.query('DROP TABLE schedule_blocks', {
                    transaction,
                });
            }

            await sequelize.query(CREATE_SCHEDULE_BLOCKS_SQL, { transaction });
            for (const sql of CREATE_INDEX_SQL) {
                await sequelize.query(sql, { transaction });
            }
        });
    },

    async down(queryInterface) {
        await queryInterface.sequelize.query('DROP TABLE schedule_blocks');
    },
};

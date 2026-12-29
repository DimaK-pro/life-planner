// This file is run once per each Jest worker,
// so changing the DB in the beginning of this file
// works.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testRuntimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tududi-jest-'));
process.env.DB_FILE = path.join(testRuntimeDir, 'test.sqlite3');
process.env.TUDUDI_UPLOAD_PATH = path.join(testRuntimeDir, 'uploads');
const { sequelize } = require('../../models');

beforeAll(async () => {
    // Ensure test database is clean and created with proper schema
    await sequelize.sync({ force: true });

    // Disable foreign key constraints for tests to avoid issues with test data creation
    // Note: In SQLite, foreign keys are disabled by default, but we explicitly disable them here
    await sequelize.query('PRAGMA foreign_keys = OFF');
}, 30000);

beforeEach(async () => {
    // Clean all tables except Sessions to avoid conflicts
    try {
        // Use raw SQL for faster cleanup
        const tableNames = [
            'users',
            'areas',
            'goals',
            'projects',
            'schedule_blocks',
            'tasks',
            'tags',
            'notes',
            'inbox_items',
            'task_events',
            'actions',
            'tasks_tags',
            'notes_tags',
            'projects_tags',
            'caldav_calendars',
            'caldav_sync_state',
            'caldav_occurrence_overrides',
            'caldav_remote_calendars',
        ];

        await sequelize.query('PRAGMA foreign_keys = OFF');
        for (const tableName of tableNames) {
            await sequelize.query(`DELETE FROM ${tableName}`);
        }
        await sequelize.query('PRAGMA foreign_keys = ON');
    } catch (error) {
        // Ignore errors during cleanup
    }
});

afterEach(async () => {
    // Clean up sessions after each test
    try {
        const Session = sequelize.models.Session;
        if (Session) {
            await Session.destroy({ truncate: true });
        }
    } catch (error) {
        // Ignore errors during session cleanup
    }
});

afterAll(async () => {
    try {
        await sequelize.close();
    } catch (error) {
        // Database may already be closed
    }

    await fs.promises.rm(testRuntimeDir, {
        recursive: true,
        force: true,
    });
}, 30000);

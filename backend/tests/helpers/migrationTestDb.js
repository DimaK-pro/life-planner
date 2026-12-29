const { Sequelize } = require('sequelize');

async function createMigrationTestDb() {
    const sequelize = new Sequelize('sqlite::memory:', { logging: false });
    await sequelize.query('PRAGMA foreign_keys = ON');
    await sequelize.query(
        'CREATE TABLE users (id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE)'
    );
    await sequelize.query(
        'CREATE TABLE areas (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL)'
    );
    await sequelize.query(
        'CREATE TABLE goals (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, horizon TEXT NULL)'
    );
    await sequelize.query(
        'CREATE TABLE projects (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL)'
    );
    await sequelize.query(
        "CREATE TABLE tasks (id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, status INTEGER NOT NULL DEFAULT 0, habit_mode INTEGER NOT NULL DEFAULT 0, recurrence_type TEXT NOT NULL DEFAULT 'none', completed_at DATETIME NULL)"
    );
    await sequelize.query(
        'CREATE TABLE actions (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_user_id INTEGER NOT NULL, verb TEXT NOT NULL, resource_type TEXT NOT NULL, resource_uid TEXT NOT NULL, target_user_id INTEGER NOT NULL, metadata TEXT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    );
    await sequelize.query(
        'CREATE TABLE SequelizeMeta (name VARCHAR(255) NOT NULL UNIQUE PRIMARY KEY)'
    );
    return {
        sequelize,
        queryInterface: sequelize.getQueryInterface(),
        close: () => sequelize.close(),
    };
}

module.exports = { createMigrationTestDb };

'use strict';

const path = require('node:path');
const { getConfig } = require('../../config/config');
const { sequelize } = require('../../models');
const {
    resetLifePlannerReadinessForTests,
    setLifePlannerReadiness,
} = require('../../modules/planner/readiness');

if (getConfig().lifePlannerEnabled !== true) {
    throw new Error('LIFE_PLANNER_CONFIG_IMPORTED_BEFORE_TRUE_MODE');
}

const PRESERVE_MOCK_IMPLEMENTATIONS = new Set([
    path.resolve(__dirname, '../unit/modules/planner/readiness.test.js'),
    path.resolve(
        __dirname,
        '../integration/planner/push-runtime-router.test.js'
    ),
]);

beforeEach(async () => {
    const testPath = expect.getState().testPath;
    if (
        typeof testPath === 'string' &&
        PRESERVE_MOCK_IMPLEMENTATIONS.has(path.resolve(testPath))
    ) {
        jest.clearAllMocks();
    } else {
        jest.resetAllMocks();
    }
    resetLifePlannerReadinessForTests();
    await sequelize.query('PRAGMA foreign_keys = OFF');
    for (const tableName of ['schedule_blocks', 'actions']) {
        await sequelize.query(`DELETE FROM ${tableName}`);
    }
    await sequelize.query('PRAGMA foreign_keys = ON');
});

afterEach(() => resetLifePlannerReadinessForTests());

global.seedLifePlannerReadinessForOwner = (owner) => {
    if (
        !owner ||
        !Number.isInteger(owner.id) ||
        owner.id < 1 ||
        typeof owner.uid !== 'string' ||
        owner.uid.length === 0
    ) {
        throw new Error('ACTUAL_OWNER_FIXTURE_REQUIRED');
    }
    const snapshot = Object.freeze({
        ownerUserId: owner.id,
        ownerUid: owner.uid,
        sqliteVersion: '3.42.0',
    });
    setLifePlannerReadiness(snapshot);
    return snapshot;
};

global.resetLifePlannerReadiness = resetLifePlannerReadinessForTests;

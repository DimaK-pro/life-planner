'use strict';

const base = require('./jest.config');

module.exports = {
    ...base,
    resetMocks: false,
    testPathIgnorePatterns: [],
    testMatch: [
        '<rootDir>/tests/migrations/{life-planner-scope-columns,schedule-blocks-schema,life-planner-receipt-index,web-push-subscriptions-schema}.test.js',
        '<rootDir>/tests/unit/models/{life-planner-scope-fields,schedule_block,web_push_subscription}.test.js',
        '<rootDir>/tests/unit/modules/planner/**/*.test.js',
        '<rootDir>/tests/unit/modules/mcp/{lifePlannerMiddleware,lifePlannerToolRegistry,lifePlannerTransport}.test.js',
        '<rootDir>/tests/unit/middleware/{lifePlannerPrincipal,uploads-access-planner}.test.js',
        '<rootDir>/tests/unit/modules/people/planner-task-count.test.js',
        '<rootDir>/tests/unit/startup/{runtime,push-readiness,push-config-capture,writer-lease,restored-push-revocation,restored-instance-finalization,restore-journal}.test.js',
        '<rootDir>/tests/integration/planner/**/*.test.js',
        '<rootDir>/tests/operations/{backup-path-safety,backup-restore,e2e-runner,full-recovery,release-manifest,release-resume,startup-writer-lease}.test.js',
    ],
    setupFiles: ['<rootDir>/tests/helpers/setup-life-planner-env.js'],
    setupFilesAfterEnv: [
        '<rootDir>/tests/helpers/setup.js',
        '<rootDir>/tests/helpers/setup-life-planner.js',
    ],
};

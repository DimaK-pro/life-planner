'use strict';
const path = require('node:path');
const {
    LIFE_PLANNER_TEST_PATTERNS,
} = require('../../../helpers/lifePlannerTestManifest');
const base = require('../../../../jest.config');
const dedicated = require('../../../../jest.life-planner.config');
const newTests = [
    'tests/migrations/web-push-subscriptions-schema.test.js',
    'tests/unit/models/web_push_subscription.test.js',
    'tests/unit/startup/push-readiness.test.js',
    'tests/unit/startup/push-config-capture.test.js',
    'tests/unit/startup/writer-lease.test.js',
    'tests/unit/startup/restored-push-revocation.test.js',
    'tests/unit/startup/restored-instance-finalization.test.js',
    'tests/unit/startup/restore-journal.test.js',
    'tests/unit/modules/planner/test-manifest.test.js',
    'tests/unit/modules/planner/push/crypto.test.js',
    'tests/unit/modules/planner/push/endpointPolicy.test.js',
    'tests/unit/modules/planner/push/provider.test.js',
    'tests/unit/modules/planner/push/pushTestService.test.js',
    'tests/unit/modules/planner/reminders/scheduler.test.js',
    'tests/integration/planner/action-receipt-recovery.test.js',
    'tests/integration/planner/push-routes.test.js',
    'tests/integration/planner/push-runtime-router.test.js',
    'tests/integration/planner/reminder-worker.test.js',
    'tests/operations/backup-path-safety.test.js',
    'tests/operations/backup-restore.test.js',
    'tests/operations/e2e-runner.test.js',
    'tests/operations/full-recovery.test.js',
    'tests/operations/release-manifest.test.js',
    'tests/operations/release-resume.test.js',
    'tests/operations/startup-writer-lease.test.js',
];
const normalized = (value) => `/${value.replaceAll('\\\\', '/')}`;
test('default and dedicated manifests remain disjoint and enumerate every Experience suite', () => {
    for (const relative of newTests) {
        const absolute = normalized(path.join(process.cwd(), relative));
        expect(
            LIFE_PLANNER_TEST_PATTERNS.some((pattern) =>
                new RegExp(pattern).test(absolute)
            )
        ).toBe(true);
    }
    expect(base.testPathIgnorePatterns).toEqual(LIFE_PLANNER_TEST_PATTERNS);
    expect(dedicated.testPathIgnorePatterns).toEqual([]);
    expect(dedicated.testMatch).toEqual([
        '<rootDir>/tests/migrations/{life-planner-scope-columns,schedule-blocks-schema,life-planner-receipt-index,web-push-subscriptions-schema}.test.js',
        '<rootDir>/tests/unit/models/{life-planner-scope-fields,schedule_block,web_push_subscription}.test.js',
        '<rootDir>/tests/unit/modules/planner/**/*.test.js',
        '<rootDir>/tests/unit/modules/mcp/{lifePlannerMiddleware,lifePlannerToolRegistry,lifePlannerTransport}.test.js',
        '<rootDir>/tests/unit/middleware/{lifePlannerPrincipal,uploads-access-planner}.test.js',
        '<rootDir>/tests/unit/modules/people/planner-task-count.test.js',
        '<rootDir>/tests/unit/startup/{runtime,push-readiness,push-config-capture,writer-lease,restored-push-revocation,restored-instance-finalization,restore-journal}.test.js',
        '<rootDir>/tests/integration/planner/**/*.test.js',
        '<rootDir>/tests/operations/{backup-path-safety,backup-restore,e2e-runner,full-recovery,release-manifest,release-resume,startup-writer-lease}.test.js',
    ]);
});

'use strict';

const LIFE_PLANNER_TEST_PATTERNS = Object.freeze([
    '/tests/migrations/life-planner-scope-columns.test.js$',
    '/tests/migrations/schedule-blocks-schema.test.js$',
    '/tests/migrations/life-planner-receipt-index.test.js$',
    '/tests/migrations/web-push-subscriptions-schema.test.js$',
    '/tests/unit/models/life-planner-scope-fields.test.js$',
    '/tests/unit/models/schedule_block.test.js$',
    '/tests/unit/models/web_push_subscription.test.js$',
    '/tests/unit/modules/planner/',
    '/tests/unit/modules/mcp/lifePlanner(?:Middleware|ToolRegistry|Transport)\\.test\\.js$',
    '/tests/unit/middleware/lifePlannerPrincipal.test.js$',
    '/tests/unit/middleware/uploads-access-planner.test.js$',
    '/tests/unit/modules/people/planner-task-count.test.js$',
    '/tests/unit/startup/runtime.test.js$',
    '/tests/unit/startup/push-readiness.test.js$',
    '/tests/unit/startup/push-config-capture.test.js$',
    '/tests/unit/startup/writer-lease.test.js$',
    '/tests/unit/startup/restored-push-revocation.test.js$',
    '/tests/unit/startup/restored-instance-finalization.test.js$',
    '/tests/unit/startup/restore-journal.test.js$',
    '/tests/operations/(backup-path-safety|backup-restore|e2e-runner|full-recovery|release-manifest|release-resume|startup-writer-lease).test.js$',
    '/tests/integration/planner/',
]);

module.exports = { LIFE_PLANNER_TEST_PATTERNS };

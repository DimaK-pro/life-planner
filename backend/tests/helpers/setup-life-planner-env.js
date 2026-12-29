'use strict';

if (process.env.LIFE_PLANNER_ENABLED !== 'true') {
    throw new Error('LIFE_PLANNER_TEST_PROCESS_REQUIRES_TRUE_MODE');
}

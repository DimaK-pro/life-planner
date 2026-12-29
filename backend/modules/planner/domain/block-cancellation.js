'use strict';

const { APPLY_TRANSACTION_TIME_V1 } = require('./effect-timestamps');

const CANCELLED_BLOCK_AFTER_V1 = Object.freeze({
    state: 'cancelled',
    outcome: null,
    cancelled_at: APPLY_TRANSACTION_TIME_V1,
    reminder_for_start_at: null,
    reminder_due_at: null,
    reminder_status: 'not_eligible',
    reminder_attempt_id: null,
    reminder_attempting_at: null,
    reminder_attempted_at: null,
    reminder_failure_reason: null,
});

function buildCancelledBlockAfter() {
    return CANCELLED_BLOCK_AFTER_V1;
}

module.exports = { CANCELLED_BLOCK_AFTER_V1, buildCancelledBlockAfter };

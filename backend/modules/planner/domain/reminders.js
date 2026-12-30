'use strict';

const { MAX_NOTIFICATION_LEAD_MINUTES } = require('./notificationLead');
const DEFAULT_LEAD_MINUTES = 10;
const MAX_DATE_MS = 8640000000000000;

function validLead(minutes) {
    return (
        Number.isSafeInteger(minutes) &&
        minutes > 0 &&
        minutes <= MAX_NOTIFICATION_LEAD_MINUTES
    );
}

// Keep one source of truth for the worker and subsequent calendar moves.
function storedLeadMinutes(block) {
    if (block?.reminder_for_start_at == null || block.reminder_due_at == null)
        return null;
    const minutes =
        (new Date(block.reminder_for_start_at).getTime() -
            new Date(block.reminder_due_at).getTime()) /
        60000;
    return validLead(minutes) ? minutes : null;
}

function operationLeadMinutes(operation, before) {
    return (
        operation.notification_lead_minutes ??
        storedLeadMinutes(before) ??
        DEFAULT_LEAD_MINUTES
    );
}

function isValidEpochMs(value) {
    return Number.isSafeInteger(value) && Math.abs(value) <= MAX_DATE_MS;
}

function decideBlockReminder({
    startAtMs,
    transactionNowMs,
    notificationMode,
    leadMinutes = DEFAULT_LEAD_MINUTES,
}) {
    if (!isValidEpochMs(startAtMs) || !isValidEpochMs(transactionNowMs)) {
        throw new TypeError('INVALID_REMINDER_CLOCK');
    }
    if (!['default', 'muted'].includes(notificationMode)) {
        throw new TypeError('INVALID_NOTIFICATION_MODE');
    }
    if (notificationMode === 'muted') {
        return {
            reminderStatus: 'muted',
            reminderForStartAtMs: startAtMs,
            reminderDueAtMs: null,
        };
    }
    if (!validLead(leadMinutes))
        throw new TypeError('INVALID_NOTIFICATION_LEAD');
    const dueAt = startAtMs - leadMinutes * 60000;
    if (dueAt >= transactionNowMs) {
        return {
            reminderStatus: 'pending',
            reminderForStartAtMs: startAtMs,
            reminderDueAtMs: dueAt,
        };
    }
    return {
        reminderStatus: 'not_eligible',
        reminderForStartAtMs: startAtMs,
        reminderDueAtMs: null,
    };
}

module.exports = {
    decideBlockReminder,
    storedLeadMinutes,
    operationLeadMinutes,
};

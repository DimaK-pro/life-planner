'use strict';

const MAX_DATE_MS = 8640000000000000;

function isValidEpochMs(value) {
    return Number.isSafeInteger(value) && Math.abs(value) <= MAX_DATE_MS;
}

function decideBlockReminder({
    startAtMs,
    transactionNowMs,
    notificationMode,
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
    if (startAtMs - transactionNowMs >= 600000) {
        return {
            reminderStatus: 'pending',
            reminderForStartAtMs: startAtMs,
            reminderDueAtMs: startAtMs - 600000,
        };
    }
    return {
        reminderStatus: 'not_eligible',
        reminderForStartAtMs: startAtMs,
        reminderDueAtMs: null,
    };
}

module.exports = { decideBlockReminder };

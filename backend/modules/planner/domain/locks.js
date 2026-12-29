'use strict';

const { PlannerError } = require('./errors');

const SCHEDULING_BLOCK_OPERATIONS = Object.freeze([
    'block_move',
    'block_resize',
    'block_cancel',
    'block_restore',
]);
const FACTUAL_BLOCK_OPERATIONS = Object.freeze([
    'block_outcome',
    'block_notification',
]);
const POLICIES = Object.freeze(['flexible', 'protected', 'locked']);
const MAX_DATE_MS = 8640000000000000;

function isValidEpochMs(value) {
    return Number.isSafeInteger(value) && Math.abs(value) <= MAX_DATE_MS;
}

function denyLocked() {
    throw new PlannerError(403, 'LOCKED_BY_POLICY');
}

function denyConflict(code) {
    throw new PlannerError(409, code);
}

function assertBlockMutationAllowed({
    actorKind,
    lockPolicy,
    operation,
    nextLockPolicy = null,
    manualUnlockConfirmed = false,
    startAtMs = null,
    transactionNowMs = null,
}) {
    if (
        !['ui', 'hermes'].includes(actorKind) ||
        !POLICIES.includes(lockPolicy)
    ) {
        throw new PlannerError(422, 'INVALID_LOCK_DECISION');
    }

    if (FACTUAL_BLOCK_OPERATIONS.includes(operation)) {
        if (operation === 'block_outcome') {
            if (
                !isValidEpochMs(startAtMs) ||
                !isValidEpochMs(transactionNowMs)
            ) {
                throw new PlannerError(422, 'INVALID_OUTCOME_CLOCK');
            }
            if (transactionNowMs < startAtMs) {
                denyConflict('OUTCOME_BEFORE_START');
            }
        }
        return;
    }

    if (operation === 'block_create') {
        if (actorKind === 'hermes' && lockPolicy === 'locked') {
            denyLocked();
        }
        return;
    }

    if (operation === 'block_lock_change') {
        if (actorKind === 'hermes') denyLocked();
        if (!POLICIES.includes(nextLockPolicy)) {
            throw new PlannerError(422, 'INVALID_LOCK_POLICY');
        }
        if (nextLockPolicy === lockPolicy) return;
        if (lockPolicy === 'locked' && manualUnlockConfirmed !== true) {
            denyConflict('MANUAL_UNLOCK_CONFIRMATION_REQUIRED');
        }
        return;
    }

    if (!SCHEDULING_BLOCK_OPERATIONS.includes(operation)) {
        throw new PlannerError(422, 'UNKNOWN_BLOCK_OPERATION');
    }
    if (lockPolicy === 'locked') denyLocked();
}

module.exports = {
    SCHEDULING_BLOCK_OPERATIONS,
    FACTUAL_BLOCK_OPERATIONS,
    assertBlockMutationAllowed,
};

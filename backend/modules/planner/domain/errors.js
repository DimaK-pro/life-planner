'use strict';

const { canonicalize } = require('./canonical-json');

const UNSAFE_DETAIL_KEY = /token|secret|password/i;

function assertSafeDetailKeys(value) {
    if (value === null || typeof value !== 'object') return;

    if (Array.isArray(value)) {
        for (const child of value) assertSafeDetailKeys(child);
        return;
    }

    for (const [key, child] of Object.entries(value)) {
        if (UNSAFE_DETAIL_KEY.test(key)) {
            throw new Error('UNSAFE_ERROR_DETAILS');
        }
        assertSafeDetailKeys(child);
    }
}

function deepFreeze(value) {
    if (value === null || typeof value !== 'object') return value;
    for (const child of Object.values(value)) deepFreeze(child);
    return Object.freeze(value);
}

function cloneSafeDetails(details) {
    const clone = JSON.parse(canonicalize(details));
    assertSafeDetailKeys(clone);
    return deepFreeze(clone);
}

class PlannerError extends Error {
    constructor(status, code, details = null) {
        if (
            !Number.isInteger(status) ||
            typeof code !== 'string' ||
            code.length === 0
        ) {
            throw new TypeError('INVALID_PLANNER_ERROR');
        }

        const safeDetails = details === null ? null : cloneSafeDetails(details);
        super(code);
        this.name = 'PlannerError';
        this.status = status;
        this.code = code;
        this.details = safeDetails;
        Object.freeze(this);
    }
}

module.exports = { PlannerError };

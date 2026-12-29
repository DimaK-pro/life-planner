'use strict';

const { PlannerError } = require('./errors');

const SHA256_HEX = /^[0-9a-f]{64}$/;
const HASH_FIELD_NULLABILITY = Object.freeze({
    context_etag: true,
    scope_etag: false,
    settings_etag: false,
    preview_hash: false,
    impact_hash: true,
});

function assertSha256Hex(value, field) {
    if (typeof value !== 'string' || !SHA256_HEX.test(value)) {
        throw new PlannerError(422, 'INVALID_SHA256', { field });
    }
    return value;
}

function assertNullableSha256Hex(value, field) {
    if (value === null) return null;
    return assertSha256Hex(value, field);
}

function validateHashField(value, field) {
    if (
        typeof field !== 'string' ||
        !Object.hasOwn(HASH_FIELD_NULLABILITY, field)
    ) {
        throw new TypeError('UNKNOWN_HASH_FIELD');
    }
    return HASH_FIELD_NULLABILITY[field]
        ? assertNullableSha256Hex(value, field)
        : assertSha256Hex(value, field);
}

module.exports = {
    SHA256_HEX,
    HASH_FIELD_NULLABILITY,
    assertSha256Hex,
    assertNullableSha256Hex,
    validateHashField,
};

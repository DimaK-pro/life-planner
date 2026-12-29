'use strict';

const { canonicalize, sha256Jcs } = require('./canonical-json');
const { assertSha256Hex, assertNullableSha256Hex } = require('./hash-fields');

const APPLY_RECEIPT_KEYS = Object.freeze([
    'contract_version',
    'request_id',
    'actor_kind',
    'principal_record_id',
    'context_from',
    'context_to',
    'context_etag',
    'preview_hash',
    'impact_hash',
    'normalized_operations',
    'preconditions',
    'protected_choices',
]);

const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ACTOR_KINDS = new Set(['ui', 'hermes']);

function fail(code) {
    throw new Error(code);
}

function freezeTree(value) {
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}

function isStrictLocalDate(value) {
    if (value === null) return true;
    if (typeof value !== 'string') return false;

    const match = LOCAL_DATE.exec(value);
    if (!match) return false;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [
        31,
        leap ? 29 : 28,
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];

    return (
        month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1]
    );
}

function assertExactFields(snapshot) {
    const keys = Object.keys(snapshot);
    if (
        keys.length !== APPLY_RECEIPT_KEYS.length ||
        APPLY_RECEIPT_KEYS.some((key) => !Object.hasOwn(snapshot, key))
    ) {
        fail('UNKNOWN_APPLY_RECEIPT_SEAL_FIELD');
    }
}

function assertOuterSemantics(snapshot) {
    if (snapshot.contract_version !== 1) {
        fail('INVALID_APPLY_RECEIPT_CONTRACT_VERSION');
    }
    if (
        typeof snapshot.request_id !== 'string' ||
        !UUID_V4.test(snapshot.request_id)
    ) {
        fail('INVALID_APPLY_RECEIPT_REQUEST_ID');
    }
    if (!ACTOR_KINDS.has(snapshot.actor_kind)) {
        fail('INVALID_APPLY_RECEIPT_ACTOR_KIND');
    }
    if (
        typeof snapshot.principal_record_id !== 'string' ||
        snapshot.principal_record_id.length === 0
    ) {
        fail('INVALID_APPLY_RECEIPT_PRINCIPAL_RECORD_ID');
    }
    if (
        !isStrictLocalDate(snapshot.context_from) ||
        !isStrictLocalDate(snapshot.context_to)
    ) {
        fail('INVALID_APPLY_RECEIPT_CONTEXT_DATE');
    }
    if (!Array.isArray(snapshot.normalized_operations)) {
        fail('INVALID_APPLY_RECEIPT_OPERATIONS');
    }
    if (!Array.isArray(snapshot.preconditions)) {
        fail('INVALID_APPLY_RECEIPT_PRECONDITIONS');
    }
    if (
        snapshot.protected_choices === null ||
        typeof snapshot.protected_choices !== 'object' ||
        Array.isArray(snapshot.protected_choices)
    ) {
        fail('INVALID_APPLY_RECEIPT_PROTECTED_CHOICES');
    }
}

function buildApplyReceiptSeal(input) {
    if (input === null || typeof input !== 'object') {
        fail('INVALID_APPLY_RECEIPT_SEAL');
    }

    const snapshot = JSON.parse(canonicalize(input));
    if (Array.isArray(snapshot)) fail('INVALID_APPLY_RECEIPT_SEAL');

    assertExactFields(snapshot);
    assertOuterSemantics(snapshot);
    assertNullableSha256Hex(snapshot.context_etag, 'context_etag');
    assertSha256Hex(snapshot.preview_hash, 'preview_hash');
    assertNullableSha256Hex(snapshot.impact_hash, 'impact_hash');

    const ordered = Object.fromEntries(
        APPLY_RECEIPT_KEYS.map((key) => [key, snapshot[key]])
    );
    return freezeTree(ordered);
}

function computeApplyRequestHash(receiptSeal) {
    return sha256Jcs(buildApplyReceiptSeal(receiptSeal));
}

module.exports = {
    APPLY_RECEIPT_KEYS,
    buildApplyReceiptSeal,
    computeApplyRequestHash,
};

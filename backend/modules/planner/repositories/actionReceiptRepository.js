'use strict';

const { timingSafeEqual } = require('node:crypto');
const { Action } = require('../../../models');
const { canonicalize } = require('../domain/canonical-json');
const { assertSha256Hex } = require('../domain/hash-fields');
const { PlannerError } = require('../domain/errors');
const { assertServiceActor } = require('../domain/actor');
const {
    buildApplyReceiptSeal,
    computeApplyRequestHash,
} = require('../domain/apply-receipt-seal');

const RECEIPT_METADATA_VERSION = 1;
const MAX_RECEIPT_METADATA_BYTES = 262144;
const MAX_DATE_MS = 8640000000000000;
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RECEIPT_RESOURCE_TYPE = 'life_planner_receipt';
const METADATA_KEYS = Object.freeze([
    'receipt_version',
    'request_hash',
    'receipt_seal',
    'terminal_response',
    'terminal_effects',
]);
const SECRET_KEY = /token|secret|password/i;

function corrupt() {
    throw new PlannerError(500, 'CORRUPT_RECEIPT');
}

function invalidInput() {
    throw new PlannerError(500, 'INVALID_RECEIPT_INPUT');
}

function freezeTree(value) {
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}

function canonicalSnapshot(value, onFailure) {
    try {
        return JSON.parse(canonicalize(value));
    } catch (_error) {
        return onFailure();
    }
}

function rejectSecrets(value) {
    if (value === null || typeof value !== 'object') return;

    if (Array.isArray(value)) {
        for (const child of value) rejectSecrets(child);
        return;
    }

    for (const [key, child] of Object.entries(value)) {
        if (SECRET_KEY.test(key)) {
            throw new PlannerError(500, 'RECEIPT_SECRET_KEY');
        }
        rejectSecrets(child);
    }
}

function hasExactKeys(value, keys) {
    const actual = Object.keys(value);
    return (
        actual.length === keys.length &&
        keys.every((key) => Object.hasOwn(value, key))
    );
}

function assertTransaction(transaction) {
    if (
        transaction === null ||
        (typeof transaction !== 'object' && typeof transaction !== 'function')
    ) {
        invalidInput();
    }
}

function assertOwnerId(value) {
    if (!Number.isSafeInteger(value) || value <= 0) invalidInput();
}

function assertRequestId(value) {
    if (typeof value !== 'string' || !UUID_V4.test(value)) invalidInput();
}

function assertClock(value) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_DATE_MS) {
        invalidInput();
    }
}

async function findReceipt({ actorUserId, requestId, transaction }) {
    assertOwnerId(actorUserId);
    assertRequestId(requestId);
    assertTransaction(transaction);

    return Action.findOne({
        where: {
            actor_user_id: actorUserId,
            resource_type: RECEIPT_RESOURCE_TYPE,
            resource_uid: requestId,
        },
        transaction,
    });
}

function readReceiptMetadata(receipt) {
    let raw;
    try {
        raw = receipt?.metadata;
        if (typeof raw === 'string') raw = JSON.parse(raw);
    } catch (_error) {
        corrupt();
    }

    const value = canonicalSnapshot(raw, corrupt);
    if (
        value === null ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !hasExactKeys(value, METADATA_KEYS) ||
        value.receipt_version !== RECEIPT_METADATA_VERSION ||
        !Array.isArray(value.terminal_effects)
    ) {
        corrupt();
    }

    rejectSecrets(value);

    try {
        if (
            Buffer.byteLength(canonicalize(value), 'utf8') >
            MAX_RECEIPT_METADATA_BYTES
        ) {
            corrupt();
        }

        assertSha256Hex(value.request_hash, 'request_hash');
        const sealed = buildApplyReceiptSeal(value.receipt_seal);
        if (value.request_hash !== computeApplyRequestHash(sealed)) corrupt();

        const resourceUid = receipt?.resource_uid;
        if (resourceUid != null && resourceUid !== sealed.request_id) corrupt();

        value.receipt_seal = sealed;
    } catch (error) {
        if (
            error instanceof PlannerError &&
            ['CORRUPT_RECEIPT', 'RECEIPT_SECRET_KEY'].includes(error.code)
        ) {
            throw error;
        }
        corrupt();
    }

    return freezeTree(value);
}

function buildIncomingReplaySeal({ receipt, normalized, actor }) {
    const stored = readReceiptMetadata(receipt).receipt_seal;
    const incoming = canonicalSnapshot(normalized, invalidInput);

    let principal;
    try {
        principal = assertServiceActor(actor);
    } catch (_error) {
        invalidInput();
    }

    try {
        return buildApplyReceiptSeal({
            contract_version: incoming.contract_version,
            request_id: incoming.request_id,
            actor_kind: principal.kind,
            principal_record_id:
                principal.kind === 'ui'
                    ? principal.ownerUid
                    : String(principal.apiTokenId),
            context_from: incoming.context_from ?? null,
            context_to: incoming.context_to ?? null,
            context_etag: incoming.context_etag ?? null,
            preview_hash: incoming.preview_hash,
            impact_hash: incoming.impact_hash ?? null,
            normalized_operations: incoming.operations,
            preconditions: stored.preconditions,
            protected_choices: incoming.protected_choices ?? {},
        });
    } catch (_error) {
        invalidInput();
    }
}

function assertReplayOrConflict({ receipt, incomingReceiptSeal }) {
    const metadata = readReceiptMetadata(receipt);

    let incomingHash;
    try {
        incomingHash = computeApplyRequestHash(incomingReceiptSeal);
    } catch (_error) {
        invalidInput();
    }

    const storedHashBytes = Buffer.from(metadata.request_hash, 'hex');
    const incomingHashBytes = Buffer.from(incomingHash, 'hex');
    if (
        storedHashBytes.length !== 32 ||
        incomingHashBytes.length !== 32 ||
        !timingSafeEqual(storedHashBytes, incomingHashBytes)
    ) {
        throw new PlannerError(409, 'IDEMPOTENCY_CONFLICT');
    }

    return freezeTree({
        response: metadata.terminal_response,
        effects: metadata.terminal_effects,
    });
}

async function createReceipt({
    actorUserId,
    targetUserId,
    requestId,
    receiptSeal,
    terminalResponse,
    terminalEffects,
    transactionNowMs,
    transaction,
}) {
    assertOwnerId(actorUserId);
    assertOwnerId(targetUserId);
    if (actorUserId !== targetUserId) invalidInput();
    assertRequestId(requestId);
    assertClock(transactionNowMs);
    assertTransaction(transaction);

    let effectsAreArray;
    try {
        effectsAreArray = Array.isArray(terminalEffects);
    } catch (_error) {
        invalidInput();
    }
    if (!effectsAreArray) invalidInput();

    let sealed;
    try {
        sealed = buildApplyReceiptSeal(receiptSeal);
    } catch (_error) {
        invalidInput();
    }
    if (requestId !== sealed.request_id) invalidInput();

    const response = canonicalSnapshot(terminalResponse, invalidInput);
    const effects = canonicalSnapshot(terminalEffects, invalidInput);
    const metadata = {
        receipt_version: RECEIPT_METADATA_VERSION,
        request_hash: computeApplyRequestHash(sealed),
        receipt_seal: sealed,
        terminal_response: response,
        terminal_effects: effects,
    };

    rejectSecrets(metadata);
    if (
        Buffer.byteLength(canonicalize(metadata), 'utf8') >
        MAX_RECEIPT_METADATA_BYTES
    ) {
        throw new PlannerError(413, 'RECEIPT_TOO_LARGE');
    }

    freezeTree(metadata);
    const instant = new Date(transactionNowMs).toISOString();
    return Action.create(
        {
            actor_user_id: actorUserId,
            target_user_id: targetUserId,
            verb: 'life_planner_apply',
            resource_type: RECEIPT_RESOURCE_TYPE,
            resource_uid: requestId,
            access_level: null,
            metadata,
            created_at: instant,
            updated_at: instant,
        },
        { transaction, silent: true }
    );
}

module.exports = {
    RECEIPT_METADATA_VERSION,
    MAX_RECEIPT_METADATA_BYTES,
    findReceipt,
    readReceiptMetadata,
    buildIncomingReplaySeal,
    assertReplayOrConflict,
    createReceipt,
};

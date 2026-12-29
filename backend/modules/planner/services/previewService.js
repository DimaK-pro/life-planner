'use strict';

const { types } = require('node:util');
const { Op, Transaction } = require('sequelize');
const { sequelize, Task, ScheduleBlock } = require('../../../models');
const { canonicalize, sha256Jcs } = require('../domain/canonical-json');
const {
    assertSha256Hex,
    assertNullableSha256Hex,
} = require('../domain/hash-fields');
const {
    assertSymbolicEffectTimestamps,
} = require('../domain/effect-timestamps');
const { PlannerError } = require('../domain/errors');
const { previewCoalescedSettings } = require('./settingsService');
const { previewAgreementOperation } = require('./agreementService');
const {
    previewScopeMutation,
    previewScopeLifecycle,
} = require('./scopeService');
const { previewRecurrenceChange } = require('./recurrenceService');

const PREVIEW_SEAL_KEYS = Object.freeze([
    'contract_version',
    'owner_uid',
    'context_from',
    'context_to',
    'context_etag',
    'normalized_operations',
    'preconditions',
    'normalized_effects',
    'impact_hash',
    'protected_options',
]);
const SCOPE_TARGET_TYPES = new Set(['project', 'goal', 'area']);
const ABSENT_TARGET_TYPES = new Set([
    'task',
    'schedule_block',
    'project',
    'goal',
    'area',
    'note',
]);
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_DATE_MS = 8640000000000000;
const FUTURE_BOUNDARY_RULE = Object.freeze({
    clock_source: 'sqlite_transaction_now_ms',
    predicate: 'start_at_gt',
});
const FUTURE_IMPACT_INPUT_KEYS = Object.freeze([
    'scheduledCandidates',
    'transactionNowMs',
]);
const FUTURE_CANDIDATE_KEYS = Object.freeze([
    'uid',
    'task_uid',
    'version',
    'lock_policy',
    'start_at',
    'end_at',
]);

function invalidSeal(code = 'INVALID_PREVIEW_SEAL') {
    throw new PlannerError(422, code);
}

function assertPlainRecord(value, code) {
    if (
        value === null ||
        typeof value !== 'object' ||
        types.isProxy(value) ||
        Array.isArray(value)
    ) {
        invalidSeal(code);
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        invalidSeal(code);
    }
}

function readExactRecord(value, keys, code) {
    assertPlainRecord(value, code);
    const ownKeys = Reflect.ownKeys(value);
    if (
        ownKeys.length !== keys.length ||
        ownKeys.some((key) => typeof key !== 'string') ||
        keys.some((key) => !ownKeys.includes(key))
    ) {
        invalidSeal(code);
    }

    const output = {};
    for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            invalidSeal(code);
        }
        output[key] = descriptor.value;
    }
    return output;
}

function canonicalSnapshot(value, code) {
    try {
        return JSON.parse(canonicalize(value));
    } catch (_error) {
        invalidSeal(code);
    }
}

function freezeTree(value) {
    if (
        value !== null &&
        typeof value === 'object' &&
        !Object.isFrozen(value)
    ) {
        for (const child of Object.values(value)) freezeTree(child);
        Object.freeze(value);
    }
    return value;
}

function hasExactKeys(value, keys) {
    const actual = Object.keys(value);
    return (
        actual.length === keys.length &&
        keys.every((key) => Object.hasOwn(value, key))
    );
}

function validUid(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length > 255) {
        return false;
    }
    for (let index = 0; index < value.length; index += 1) {
        const unit = value.charCodeAt(index);
        if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = value.charCodeAt(index + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
            index += 1;
        } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            return false;
        }
    }
    return true;
}

function validCas(value) {
    return (
        Number.isSafeInteger(value) &&
        value > 0 &&
        value < Number.MAX_SAFE_INTEGER
    );
}

function validatePrecondition(item) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        invalidSeal('INVALID_PRECONDITION');
    }

    if (
        item.kind === 'row' &&
        item.target_type === 'task' &&
        hasExactKeys(item, [
            'kind',
            'target_type',
            'uid',
            'expected_revision',
        ]) &&
        validUid(item.uid) &&
        validCas(item.expected_revision)
    ) {
        return;
    }
    if (
        item.kind === 'row' &&
        item.target_type === 'schedule_block' &&
        hasExactKeys(item, [
            'kind',
            'target_type',
            'uid',
            'expected_version',
        ]) &&
        validUid(item.uid) &&
        validCas(item.expected_version)
    ) {
        return;
    }
    if (
        item.kind === 'row' &&
        SCOPE_TARGET_TYPES.has(item.target_type) &&
        hasExactKeys(item, ['kind', 'target_type', 'uid', 'expected_etag']) &&
        validUid(item.uid)
    ) {
        assertSha256Hex(item.expected_etag, 'scope_etag');
        return;
    }
    if (
        item.kind === 'row' &&
        ABSENT_TARGET_TYPES.has(item.target_type) &&
        hasExactKeys(item, ['kind', 'target_type', 'uid', 'expected_absent']) &&
        validUid(item.uid) &&
        item.expected_absent === true
    ) {
        return;
    }
    if (
        item.kind === 'settings' &&
        hasExactKeys(item, ['kind', 'owner_uid', 'expected_settings_etag']) &&
        validUid(item.owner_uid)
    ) {
        assertSha256Hex(item.expected_settings_etag, 'settings_etag');
        return;
    }
    if (
        item.kind === 'note' &&
        hasExactKeys(item, ['kind', 'uid', 'expected_note_etag']) &&
        validUid(item.uid)
    ) {
        assertSha256Hex(item.expected_note_etag, 'note_etag');
        return;
    }

    invalidSeal('INVALID_PRECONDITION');
}

function preconditionKey(item) {
    return [item.kind, item.target_type ?? '', item.uid ?? item.owner_uid].join(
        '\u0000'
    );
}

function validateProtectedOptions(options) {
    for (const [uid, option] of Object.entries(options)) {
        if (
            !UUID_V4.test(uid) ||
            option === null ||
            typeof option !== 'object' ||
            Array.isArray(option) ||
            !hasExactKeys(option, ['expected_version', 'choices']) ||
            !validCas(option.expected_version) ||
            !Array.isArray(option.choices) ||
            option.choices.length !== 2 ||
            option.choices[0] !== 'keep' ||
            option.choices[1] !== 'cancel'
        ) {
            invalidSeal('INVALID_PROTECTED_OPTIONS');
        }
    }
}

function localDateDay(value) {
    const match = typeof value === 'string' ? LOCAL_DATE.exec(value) : null;
    if (!match || Number(match[1]) < 1) {
        invalidSeal('INVALID_CONTEXT_RANGE');
    }
    const milliseconds = Date.parse(`${value}T00:00:00.000Z`);
    if (
        !Number.isFinite(milliseconds) ||
        new Date(milliseconds).toISOString().slice(0, 10) !== value
    ) {
        invalidSeal('INVALID_CONTEXT_RANGE');
    }
    return Math.floor(milliseconds / 86400000);
}

function validateContextTriple(seal) {
    const allNull =
        seal.context_from === null &&
        seal.context_to === null &&
        seal.context_etag === null;
    const allPresent =
        seal.context_from !== null &&
        seal.context_to !== null &&
        seal.context_etag !== null;
    if (!allNull && !allPresent) invalidSeal('INVALID_CONTEXT_RANGE');
    if (allNull) return;

    const first = localDateDay(seal.context_from);
    const last = localDateDay(seal.context_to);
    const days = last - first + 1;
    if (days < 1 || days > 366) invalidSeal('INVALID_CONTEXT_RANGE');
}

function buildPreviewSeal(input) {
    const values = readExactRecord(
        input,
        PREVIEW_SEAL_KEYS,
        'UNKNOWN_PREVIEW_SEAL_FIELD'
    );
    const seal = {};
    for (const key of PREVIEW_SEAL_KEYS) {
        seal[key] = canonicalSnapshot(values[key], 'INVALID_PREVIEW_SEAL');
    }

    if (
        seal.contract_version !== 1 ||
        !validUid(seal.owner_uid) ||
        !Array.isArray(seal.normalized_operations) ||
        !Array.isArray(seal.preconditions) ||
        !Array.isArray(seal.normalized_effects) ||
        seal.protected_options === null ||
        typeof seal.protected_options !== 'object' ||
        Array.isArray(seal.protected_options)
    ) {
        invalidSeal();
    }
    assertNullableSha256Hex(seal.context_etag, 'context_etag');
    assertNullableSha256Hex(seal.impact_hash, 'impact_hash');
    validateContextTriple(seal);
    validateProtectedOptions(seal.protected_options);

    seal.preconditions.forEach(validatePrecondition);
    const keys = seal.preconditions.map(preconditionKey);
    if (
        new Set(keys).size !== keys.length ||
        keys.some(
            (key, index) => index > 0 && compareText(keys[index - 1], key) > 0
        )
    ) {
        invalidSeal('INCOMPLETE_PRECONDITIONS');
    }

    try {
        assertSymbolicEffectTimestamps(seal.normalized_effects);
    } catch (error) {
        invalidSeal(error.message);
    }
    return freezeTree(seal);
}

function computePreviewHash(previewSeal) {
    return sha256Jcs(previewSeal);
}

function invalidImpact() {
    throw new PlannerError(422, 'INVALID_FUTURE_IMPACT_INPUT');
}

function readDenseArray(value) {
    if (
        types.isProxy(value) ||
        !Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Array.prototype
    ) {
        invalidImpact();
    }
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || !keys.includes('length')) {
        invalidImpact();
    }
    const keySet = new Set(keys);
    const output = [];
    for (let index = 0; index < value.length; index += 1) {
        const key = String(index);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (
            !keySet.has(key) ||
            !descriptor ||
            !descriptor.enumerable ||
            !Object.hasOwn(descriptor, 'value')
        ) {
            invalidImpact();
        }
        output.push(descriptor.value);
    }
    return output;
}

function toUtcIso(value) {
    let milliseconds;
    if (
        value !== null &&
        typeof value === 'object' &&
        !types.isProxy(value) &&
        Object.getPrototypeOf(value) === Date.prototype
    ) {
        milliseconds = Date.prototype.getTime.call(value);
    } else if (typeof value === 'string' && UTC_INSTANT.test(value)) {
        milliseconds = Date.parse(value);
    } else {
        invalidImpact();
    }

    if (
        !Number.isFinite(milliseconds) ||
        Math.abs(milliseconds) > MAX_DATE_MS
    ) {
        invalidImpact();
    }
    const normalized = new Date(milliseconds).toISOString();
    if (typeof value === 'string' && normalized !== value) invalidImpact();
    return normalized;
}

function buildFutureImpactSeal(input) {
    const values = readExactRecord(
        input,
        FUTURE_IMPACT_INPUT_KEYS,
        'INVALID_FUTURE_IMPACT_INPUT'
    );
    if (
        !Number.isSafeInteger(values.transactionNowMs) ||
        values.transactionNowMs <= 0 ||
        values.transactionNowMs > MAX_DATE_MS
    ) {
        invalidImpact();
    }

    const candidates = readDenseArray(values.scheduledCandidates);
    const seen = new Set();
    const classified = candidates.map((candidate) => {
        const row = readExactRecord(
            candidate,
            FUTURE_CANDIDATE_KEYS,
            'INVALID_FUTURE_IMPACT_INPUT'
        );
        if (
            !UUID_V4.test(row.uid ?? '') ||
            !validUid(row.task_uid) ||
            !validCas(row.version) ||
            !['flexible', 'protected', 'locked'].includes(row.lock_policy) ||
            seen.has(row.uid)
        ) {
            invalidImpact();
        }
        seen.add(row.uid);

        const start_at = toUtcIso(row.start_at);
        const end_at = toUtcIso(row.end_at);
        if (Date.parse(start_at) >= Date.parse(end_at)) invalidImpact();
        return {
            uid: row.uid,
            task_uid: row.task_uid,
            expected_version: Number(row.version),
            lock_policy: row.lock_policy,
            start_at,
            end_at,
            side:
                Date.parse(start_at) > values.transactionNowMs
                    ? 'future'
                    : 'nonfuture',
        };
    });
    classified.sort(
        (left, right) =>
            compareText(left.start_at, right.start_at) ||
            compareText(left.uid, right.uid)
    );

    const future_boundary = {
        clock_source: FUTURE_BOUNDARY_RULE.clock_source,
        predicate: FUTURE_BOUNDARY_RULE.predicate,
        cut: classified.map(
            ({ uid, task_uid, expected_version, start_at, side }) => ({
                uid,
                task_uid,
                expected_version,
                start_at,
                side,
            })
        ),
    };
    const impacts = classified
        .filter((row) => row.side === 'future')
        .map((row) => ({
            target_type: 'schedule_block',
            uid: row.uid,
            expected_revision: null,
            expected_version: row.expected_version,
            lock_policy: row.lock_policy,
            start_at: row.start_at,
            end_at: row.end_at,
        }))
        .sort((left, right) => compareText(left.uid, right.uid));

    return freezeTree({ future_boundary, impacts });
}

function computeImpactHash(impactSeal) {
    return sha256Jcs(impactSeal);
}

function assertActiveTransaction(transaction) {
    if (
        types.isProxy(transaction) ||
        !(transaction instanceof Transaction) ||
        transaction.sequelize !== sequelize ||
        transaction.finished != null ||
        !transaction.connection
    ) {
        invalidImpact();
    }
}

function normalizedOperationSnapshot(value) {
    const operations = canonicalSnapshot(value, 'INVALID_FUTURE_IMPACT_INPUT');
    if (!Array.isArray(operations)) invalidImpact();
    for (const operation of operations) {
        if (
            operation === null ||
            typeof operation !== 'object' ||
            Array.isArray(operation) ||
            typeof operation.type !== 'string'
        ) {
            invalidImpact();
        }
    }
    return operations;
}

function operationTargetsFutureImpact(operation) {
    return (
        (operation.type === 'task_lifecycle' &&
            (operation.action === 'archive' ||
                (operation.action === 'set_state' &&
                    ['done', 'cancelled'].includes(operation.state)))) ||
        (operation.type === 'recurrence_change' && operation.action === 'stop')
    );
}

async function resolveFutureImpactTasks(input) {
    const values = readExactRecord(
        input,
        ['normalizedOperations', 'ownerUserId', 'transaction'],
        'INVALID_FUTURE_IMPACT_INPUT'
    );
    if (!Number.isSafeInteger(values.ownerUserId) || values.ownerUserId < 1) {
        invalidImpact();
    }
    assertActiveTransaction(values.transaction);
    const normalizedOperations = normalizedOperationSnapshot(
        values.normalizedOperations
    );
    const taskUids = [
        ...new Set(
            normalizedOperations
                .filter(operationTargetsFutureImpact)
                .map((operation) => {
                    const uid =
                        operation.type === 'recurrence_change'
                            ? operation.task_uid
                            : operation.uid;
                    if (!validUid(uid)) invalidImpact();
                    return uid;
                })
        ),
    ].sort(compareText);
    if (taskUids.length === 0) return Object.freeze([]);

    const rows = await Task.findAll({
        attributes: ['id', 'uid'],
        where: {
            user_id: values.ownerUserId,
            uid: { [Op.in]: taskUids },
            habit_mode: false,
        },
        transaction: values.transaction,
    });
    const byUid = new Map(rows.map((row) => [row.uid, row]));
    if (taskUids.some((uid) => !byUid.has(uid))) {
        throw new PlannerError(404, 'TASK_NOT_FOUND');
    }
    return Object.freeze(taskUids.map((uid) => byUid.get(uid)));
}

async function readFutureImpactSeal(input) {
    const values = readExactRecord(
        input,
        [
            'normalizedOperations',
            'ownerUserId',
            'transaction',
            'transactionNowMs',
        ],
        'INVALID_FUTURE_IMPACT_INPUT'
    );
    if (
        !Number.isSafeInteger(values.ownerUserId) ||
        values.ownerUserId < 1 ||
        !Number.isSafeInteger(values.transactionNowMs) ||
        values.transactionNowMs <= 0 ||
        values.transactionNowMs > MAX_DATE_MS
    ) {
        invalidImpact();
    }
    assertActiveTransaction(values.transaction);

    const futureImpactTasks = await resolveFutureImpactTasks({
        normalizedOperations: values.normalizedOperations,
        ownerUserId: values.ownerUserId,
        transaction: values.transaction,
    });
    const affectedTaskIds = [
        ...new Set(futureImpactTasks.map((task) => task.id)),
    ];
    if (affectedTaskIds.length === 0) {
        return Object.freeze({ impactSeal: null, impactHash: null });
    }

    const taskUidById = new Map(
        futureImpactTasks.map((task) => [task.id, task.uid])
    );
    const scheduledRows = await ScheduleBlock.findAll({
        attributes: [
            'uid',
            'task_id',
            'version',
            'lock_policy',
            'start_at',
            'end_at',
        ],
        where: {
            user_id: values.ownerUserId,
            task_id: { [Op.in]: affectedTaskIds },
            state: 'scheduled',
        },
        transaction: values.transaction,
    });
    const scheduledCandidates = [];
    for (const row of scheduledRows) {
        scheduledCandidates.push({
            uid: row.uid,
            task_uid: taskUidById.get(row.task_id),
            version: row.version,
            lock_policy: row.lock_policy,
            start_at: row.start_at,
            end_at: row.end_at,
        });
    }
    const impactSeal = buildFutureImpactSeal({
        scheduledCandidates,
        transactionNowMs: values.transactionNowMs,
    });
    return Object.freeze({
        impactSeal,
        impactHash: computeImpactHash(impactSeal),
    });
}

const SETTINGS_TYPES = new Set(['day_constraints', 'planning_settings']);
const AGREEMENT_TYPES = new Set(['agreement_ensure', 'agreement_update']);

async function previewSettingsAndAgreementEffects({
    actor,
    operations,
    transaction,
    settingsPreimage = null,
    normalizedSettingsOperations = null,
    settingsRefs = null,
}) {
    const settingsOperations = operations.filter(({ type }) =>
        SETTINGS_TYPES.has(type)
    );
    const agreementOperations = operations.filter(({ type }) =>
        AGREEMENT_TYPES.has(type)
    );
    if (agreementOperations.length > 1)
        throw new PlannerError(422, 'AGREEMENT_CONFLICT');
    const agreementOperation = agreementOperations[0] ?? null;
    const agreementEffect = agreementOperation
        ? await previewAgreementOperation({
              actor,
              operation: agreementOperation,
              transaction,
              settingsPreimage,
          })
        : null;
    const settingsEffect = await previewCoalescedSettings({
        actor,
        operations: settingsOperations,
        agreementEnsure:
            agreementOperation?.type === 'agreement_ensure' &&
            agreementEffect?.expected_absent === true
                ? agreementOperation
                : null,
        transaction,
        preimage: settingsPreimage,
        normalizedOperations: normalizedSettingsOperations,
        refs: settingsRefs,
    });
    return [settingsEffect, agreementEffect].filter(Boolean);
}

async function previewScopeOperation({
    actor,
    operation,
    state,
    transaction,
    transactionNowMs,
}) {
    if (operation.type === 'scope_create' || operation.type === 'scope_update')
        return previewScopeMutation({ actor, operation, state, transaction });
    if (operation.type === 'scope_lifecycle') {
        return previewScopeLifecycle({
            actor,
            operation,
            state,
            transaction,
            transactionNowMs,
        });
    }
    throw new PlannerError(422, 'UNKNOWN_OPERATION');
}

async function previewRecurrenceEffects({
    actor,
    operations,
    transaction,
    transactionNowMs,
}) {
    const effects = [];
    for (const operation of operations.filter(
        ({ type }) => type === 'recurrence_change'
    )) {
        const effect = await previewRecurrenceChange({
            actor,
            operation,
            transaction,
            transactionNowMs,
        });
        if (effect) effects.push(effect);
    }
    return effects;
}

module.exports = {
    PREVIEW_SEAL_KEYS,
    buildPreviewSeal,
    computePreviewHash,
    buildFutureImpactSeal,
    computeImpactHash,
    readFutureImpactSeal,
    resolveFutureImpactTasks,
    previewSettingsAndAgreementEffects,
    previewScopeOperation,
    previewRecurrenceEffects,
};

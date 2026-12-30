'use strict';

const { types } = require('node:util');
const { Transaction } = require('sequelize');
const {
    sequelize,
    Task,
    ScheduleBlock,
    Project,
    Goal,
    Area,
    User,
} = require('../../../models');
const { assertServiceActor } = require('../domain/actor');
const canonicalJson = require('../domain/canonical-json');
const { canonicalize } = canonicalJson;
const { sha256Jcs } = canonicalJson;
const { PlannerError } = require('../domain/errors');
const {
    storedLeadMinutes,
    operationLeadMinutes,
} = require('../domain/reminders');
const { computeScopeEtag } = require('../domain/scopes');
// Task 12 verifies the final scheduling import seam byte-for-byte.
// prettier-ignore
const { assertTaskSchedulingEligible } =
    require('../domain/schedulingEligibility');
const {
    materializeApplyTimestamps,
    isApplyTransactionTimeV1,
} = require('../domain/effect-timestamps');
const {
    normalizePlannerEnvelope,
    normalizePlannerApplyEnvelopeForReceiptLookup,
} = require('../contracts/schemas');
const {
    readTransactionNowMs,
    withImmediateTransaction,
} = require('../domain/clock');
const { buildApplyReceiptSeal } = require('../domain/apply-receipt-seal');
const {
    findReceipt,
    buildIncomingReplaySeal,
    assertReplayOrConflict,
    createReceipt,
} = require('../repositories/actionReceiptRepository');
const { getPlannerContext } = require('./contextService');
// Task 12 verifies the block composition import byte-for-byte.
// prettier-ignore
const { progressiveTaskSchedulingFacts, previewBlockOperation,
    applyBlockEffect } = require('./blockOperationService');
const {
    normalizePlannerTagNames,
    previewTaskOperation,
    selectProtectedEffects,
    applyTaskEffects,
} = require('./taskOperationService');
const {
    buildPreviewSeal,
    computePreviewHash,
    readFutureImpactSeal,
} = require('./previewService');
// Task 12 verifies the late contract import composition byte-for-byte.
// prettier-ignore
const { isContractOperation,
    isContractEffect,
    assertContractTerminalEffect,
    previewContractEffects,
    finalizeContractEffects,
    finalizeLifecycleWarnings,
    previewContractOperation,
    assertOperationReferencesAvailable,
    advanceProgressivePlannerState,
    collectContractPreconditions,
    validateContractProtectedChoices,
    applyContractEffect,
} = require('./contractsExtension');

const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_DATE_MS = 8640000000000000;
const APPLY_RESPONSE_KEYS = Object.freeze([
    'contract_version',
    'request_id',
    'effects',
    'context_etag',
]);
const TASK_SNAPSHOT_KEYS = Object.freeze([
    'name',
    'note',
    'priority',
    'due_date',
    'defer_until',
    'estimated_minutes',
    'status',
    'completed_at',
    'archived_at',
    'parent_task_uid',
    'project_uid',
    'goal_uid',
    'area_uid',
    'tag_names',
    'planner_revision',
]);
const TASK_MUTATION_FIELDS = new Set([
    'name',
    'note',
    'priority',
    'due_date',
    'defer_until',
    'estimated_minutes',
    'parent_task_uid',
    'project_uid',
    'goal_uid',
    'area_uid',
    'tag_names',
]);
const TASK_CREATE_DEFAULTS = Object.freeze({
    note: null,
    priority: 0,
    due_date: null,
    defer_until: null,
    estimated_minutes: null,
    parent_task_uid: null,
    project_uid: null,
    goal_uid: null,
    area_uid: null,
    tag_names: Object.freeze([]),
});
const DIRECT_BLOCK_EFFECT_KEYS = Object.freeze([
    'type',
    'target_type',
    'uid',
    'expected_version',
    'before',
    'after',
]);
const GUARANTEED_EFFECT_OPERATION_TYPES = Object.freeze([
    'task_create',
    'block_create',
    'block_cancel',
    'block_restore',
]);
const EMPTY_SETTINGS = Object.freeze({
    agreements_note_uid: null,
    weekly_availability: Object.freeze({}),
    default_max_load_minutes: 0,
    area_balance_targets: Object.freeze({}),
    goal_cadences: Object.freeze({}),
    weekly_rhythm: Object.freeze([]),
    active_mode: null,
    today_override: null,
});
const REMINDER_KEYS = Object.freeze([
    'reminder_for_start_at',
    'reminder_due_at',
    'reminder_status',
    'reminder_attempt_id',
    'reminder_attempting_at',
    'reminder_attempted_at',
    'reminder_failure_reason',
]);
const BLOCK_AFTER_KEYS = Object.freeze({
    block_create: Object.freeze([
        'task_uid',
        'recurrence_instance_key',
        'kind',
        'start_at',
        'end_at',
        'state',
        'outcome',
        'lock_policy',
        'notification_mode',
        ...REMINDER_KEYS,
        'cancelled_at',
    ]),
    block_move: Object.freeze(['start_at', 'end_at', ...REMINDER_KEYS]),
    block_resize: Object.freeze(['start_at', 'end_at', ...REMINDER_KEYS]),
    block_cancel: Object.freeze([
        'state',
        'outcome',
        'cancelled_at',
        ...REMINDER_KEYS,
    ]),
    block_restore: Object.freeze([
        'state',
        'cancelled_at',
        'outcome',
        ...REMINDER_KEYS,
    ]),
    block_outcome: Object.freeze(['outcome']),
    block_notification: Object.freeze(['notification_mode', ...REMINDER_KEYS]),
    block_lock_change: Object.freeze(['lock_policy']),
});
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function operationGuaranteesEffect(operation) {
    return (
        GUARANTEED_EFFECT_OPERATION_TYPES.includes(operation.type) ||
        (operation.type === 'task_lifecycle' && operation.action === 'archive')
    );
}

function normalizeSettingsAggregate(user) {
    const stored = user?.ui_settings?.life_planner;
    const source =
        stored && Object.getPrototypeOf(stored) === Object.prototype
            ? stored
            : {};
    return JSON.parse(
        canonicalize(
            Object.fromEntries(
                Object.keys(EMPTY_SETTINGS).map((key) => [
                    key,
                    Object.hasOwn(source, key)
                        ? source[key]
                        : EMPTY_SETTINGS[key],
                ])
            )
        )
    );
}

function deepFreeze(value) {
    if (
        value !== null &&
        typeof value === 'object' &&
        !Object.isFrozen(value)
    ) {
        for (const child of Object.values(value)) deepFreeze(child);
        Object.freeze(value);
    }
    return value;
}

function canonicalSnapshot(value, status, code) {
    try {
        return JSON.parse(canonicalize(value));
    } catch (_error) {
        throw new PlannerError(status, code);
    }
}

function hasExactKeys(value, expected) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const keys = Object.keys(value);
    return (
        keys.length === expected.length &&
        expected.every((key) => Object.hasOwn(value, key))
    );
}

function assertActiveTransaction(transaction, code) {
    if (
        types.isProxy(transaction) ||
        !(transaction instanceof Transaction) ||
        transaction.sequelize !== sequelize ||
        transaction.finished != null ||
        transaction.connection == null
    ) {
        throw new PlannerError(422, code);
    }
}

function snapshotEnvelope(envelope) {
    const snapshot = canonicalSnapshot(envelope, 422, 'INVALID_ENVELOPE');
    if (
        snapshot === null ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot)
    ) {
        throw new PlannerError(422, 'INVALID_ENVELOPE');
    }
    return snapshot;
}

function preconditionKey(item) {
    return [item.kind, item.target_type ?? '', item.uid ?? item.owner_uid].join(
        '\u0000'
    );
}

function addPrecondition(map, item) {
    const key = preconditionKey(item);
    if (map.has(key) && canonicalize(map.get(key)) !== canonicalize(item)) {
        throw new PlannerError(409, 'INCOMPLETE_PRECONDITIONS');
    }
    map.set(key, deepFreeze(item));
}

function canonicalInstant(value) {
    if (value == null) return null;
    const milliseconds =
        value instanceof Date
            ? Date.prototype.getTime.call(value)
            : Date.parse(value);
    if (
        !Number.isFinite(milliseconds) ||
        Math.abs(milliseconds) > MAX_DATE_MS
    ) {
        throw new PlannerError(500, 'INVALID_PERSISTED_PLANNER_ROW');
    }
    return new Date(milliseconds).toISOString();
}

function scopePreconditionFromRow(row, targetType, ownerUid) {
    return {
        kind: 'row',
        target_type: targetType,
        uid: row.uid,
        expected_etag: computeScopeEtag({
            ownerUid,
            scopeType: targetType,
            row,
        }),
    };
}

function taskPreconditionFromRow(row) {
    return {
        kind: 'row',
        target_type: 'task',
        uid: row.uid,
        expected_revision: Number(row.planner_revision),
    };
}

async function findOwnedScopeByUid({
    targetType,
    uid,
    ownerUserId,
    transaction,
}) {
    const Model = { project: Project, goal: Goal, area: Area }[targetType];
    const row = await Model.findOne({
        where: { uid, user_id: ownerUserId },
        transaction,
    });
    if (!row) throw new PlannerError(422, 'INVALID_LINEAGE');
    if (targetType === 'project' && row.is_template === true) {
        throw new PlannerError(422, 'TEMPLATE_NOT_PLANNABLE');
    }
    return row;
}

// Task 12 slices this primary CAS function byte-for-byte.
// prettier-ignore
async function collectPreconditions({ normalizedOperations, effects, actor,
    contractState, transaction }) {
    const map = new Map();
    const settingsOwner = contractState.ownerUser;
    if (
        !settingsOwner ||
        settingsOwner.id !== actor.userId ||
        settingsOwner.uid !== actor.ownerUid ||
        settingsOwner.timezone !== actor.ownerTimeZone
    ) {
        throw new PlannerError(409, 'PREVIEW_CHANGED');
    }
    addPrecondition(map, {
        kind: 'settings',
        owner_uid: actor.ownerUid,
        expected_settings_etag: sha256Jcs({
            owner_uid: actor.ownerUid,
            timezone: settingsOwner.timezone,
            life_planner: normalizeSettingsAggregate(settingsOwner),
        }),
    });
    const createdTaskUids = new Set(
        normalizedOperations
            .filter(({ type }) => type === 'task_create')
            .map(({ uid }) => uid)
    );
    const targetedTaskUids = new Set();
    for (const operation of normalizedOperations) {
        const targetUid = operation.type === 'recurrence_change'
            ? operation.task_uid : ['task_update','task_lifecycle']
                .includes(operation.type) ? operation.uid : null;
        if (targetUid && !createdTaskUids.has(targetUid)) {
            if (!targetedTaskUids.has(targetUid)) addPrecondition(map, {
                kind: 'row', target_type: 'task', uid: targetUid,
                expected_revision: operation.expected_revision });
            targetedTaskUids.add(targetUid);
        }
        if (!isContractOperation(operation)) {
            if (operation.type === 'task_create')
                addPrecondition(map, {
                    kind: 'row',
                    target_type: 'task',
                    uid: operation.uid,
                    expected_absent: true,
                });
            else if (operation.type === 'block_create')
                addPrecondition(map, {
                    kind: 'row',
                    target_type: 'schedule_block',
                    uid: operation.uid,
                    expected_absent: true,
                });
            else if (!operation.type.startsWith('task_'))
                addPrecondition(map, {
                    kind: 'row',
                    target_type: 'schedule_block',
                    uid: operation.uid,
                    expected_version: operation.expected_version,
                });
        }
        for (const field of ['parent_task_uid', 'task_uid']) {
            if (!operation[field] || createdTaskUids.has(operation[field]))
                continue;
            const row = await Task.findOne({
                where: {
                    uid: operation[field],
                    user_id: actor.userId,
                    habit_mode: false,
                },
                transaction,
            });
            if (!row) throw new PlannerError(404, 'TASK_NOT_FOUND');
            addPrecondition(map, {
                kind: 'row',
                target_type: 'task',
                uid: row.uid,
                expected_revision: Number(row.planner_revision),
            });
        }
    }
    for (const item of await collectContractPreconditions({
        actor,
        operations: normalizedOperations,
        effects,
        state: contractState,
        transaction,
    }))
        addPrecondition(map, item);
    for (const effect of effects)
        if (
            effect.target_type === 'schedule_block' &&
            effect.expected_version !== null
        )
            addPrecondition(map, {
                kind: 'row',
                target_type: 'schedule_block',
                uid: effect.uid,
                expected_version: effect.expected_version,
            });

    const lineageSeeds = new Set();
    for (const operation of normalizedOperations) {
        for (const field of ['uid', 'task_uid', 'parent_task_uid']) {
            if (
                typeof operation[field] === 'string' &&
                (field !== 'uid' || operation.type.startsWith('task_'))
            ) {
                lineageSeeds.add(operation[field]);
            }
        }
    }
    for (const effect of effects) {
        if (effect.target_type === 'task') lineageSeeds.add(effect.uid);
        for (const snapshot of [effect.before, effect.after]) {
            if (typeof snapshot?.task_uid === 'string')
                lineageSeeds.add(snapshot.task_uid);
            if (typeof snapshot?.parent_task_uid === 'string')
                lineageSeeds.add(snapshot.parent_task_uid);
        }
    }
    const ancestry = contractState.taskAncestry;
    const scopeUids = { project: new Set(), goal: new Set(), area: new Set() };
    for (const seedUid of [...lineageSeeds].sort(compareText)) {
        if (createdTaskUids.has(seedUid)) continue;
        const chain = [];
        const seen = new Set();
        let cursor = contractState.tasks.get(seedUid) ?? ancestry.get(seedUid);
        while (cursor) {
            if (seen.has(cursor.uid))
                throw new PlannerError(422, 'INVALID_LINEAGE');
            seen.add(cursor.uid);
            chain.push(cursor);
            const persisted = await Task.findOne({
                where: { uid: cursor.uid, user_id: actor.userId },
                transaction,
            });
            if (!persisted) throw new PlannerError(422, 'INVALID_LINEAGE');
            addPrecondition(map, taskPreconditionFromRow(persisted));
            cursor =
                cursor.parent_task_uid == null
                    ? null
                    : ancestry.get(cursor.parent_task_uid);
        }
        if (chain.length === 0) continue;
        const nearest = (field) =>
            chain.find((row) => row[field] != null)?.[field] ?? null;
        const projectUid = nearest('project_uid');
        const project =
            projectUid == null
                ? null
                : contractState.scopes.project.get(projectUid);
        const goalUid = nearest('goal_uid') ?? project?.goal_uid ?? null;
        const goal =
            goalUid == null ? null : contractState.scopes.goal.get(goalUid);
        const areaUid =
            nearest('area_uid') ?? project?.area_uid ?? goal?.area_uid ?? null;
        if (projectUid) scopeUids.project.add(projectUid);
        if (goalUid) scopeUids.goal.add(goalUid);
        if (areaUid) scopeUids.area.add(areaUid);
    }
    for (const targetType of ['project', 'goal', 'area']) {
        for (const uid of [...scopeUids[targetType]].sort(compareText)) {
            const key = preconditionKey({
                kind: 'row',
                target_type: targetType,
                uid,
            });
            if (map.has(key)) continue;
            const row = contractState.scopes[targetType].get(uid);
            if (!row || row.expected_absent === true) continue;
            addPrecondition(
                map,
                scopePreconditionFromRow(row, targetType, actor.ownerUid)
            );
        }
    }
    return Object.freeze(
        [...map.values()].sort((left, right) =>
            compareText(preconditionKey(left), preconditionKey(right))
        )
    );
}

const SCOPE_EFFECT_KEYS = Object.freeze([
    'type',
    'target_type',
    'uid',
    'expected_revision',
    'expected_version',
    'before',
    'after',
]);
const ARCHIVE_SNAPSHOT_KEYS = Object.freeze(['archived_at']);

function validOverlayArchivedAt(value, { symbolic = false } = {}) {
    return (
        value === null ||
        isCanonicalInstant(value, { nullable: false }) ||
        (symbolic && isApplyTransactionTimeV1(value))
    );
}

function validateScopeEffect(effect) {
    if (
        !['project', 'goal', 'area'].includes(effect.target_type) ||
        effect.type !== `${effect.target_type}_lifecycle` ||
        !hasExactKeys(effect, SCOPE_EFFECT_KEYS) ||
        typeof effect.uid !== 'string' ||
        effect.uid.length < 1 ||
        effect.uid.length > 255 ||
        effect.expected_revision !== null ||
        effect.expected_version !== null ||
        !hasExactKeys(effect.before, ARCHIVE_SNAPSHOT_KEYS) ||
        !hasExactKeys(effect.after, ARCHIVE_SNAPSHOT_KEYS) ||
        !validOverlayArchivedAt(effect.before.archived_at) ||
        !validOverlayArchivedAt(effect.after.archived_at, { symbolic: true }) ||
        canonicalEqual(effect.before, effect.after)
    ) {
        throw new PlannerError(422, 'INVALID_FINAL_SCHEDULE');
    }
}

function finalBlockSnapshot(row, taskUid) {
    return {
        task_uid: taskUid,
        kind: row.kind,
        start_at: canonicalInstant(row.start_at),
        end_at: canonicalInstant(row.end_at),
        state: row.state,
        outcome: row.outcome ?? null,
        lock_policy: row.lock_policy,
        notification_mode: row.notification_mode,
        reminder_for_start_at: canonicalInstant(row.reminder_for_start_at),
        reminder_due_at: canonicalInstant(row.reminder_due_at),
        reminder_status: row.reminder_status,
        reminder_attempt_id: row.reminder_attempt_id ?? null,
        reminder_attempting_at: canonicalInstant(row.reminder_attempting_at),
        reminder_attempted_at: canonicalInstant(row.reminder_attempted_at),
        reminder_failure_reason: row.reminder_failure_reason ?? null,
        cancelled_at: canonicalInstant(row.cancelled_at),
    };
}

function validDirectBlockEffectForFinalSchedule(effect) {
    const expectedAfterKeys = BLOCK_AFTER_KEYS[effect.type];
    if (
        !hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS) ||
        !expectedAfterKeys ||
        !hasExactKeys(effect.after, expectedAfterKeys)
    ) {
        return false;
    }
    const after = effect.after;
    if (effect.type !== 'block_create') {
        const scheduledOnly = [
            'block_move',
            'block_resize',
            'block_cancel',
            'block_outcome',
        ];
        if (
            (scheduledOnly.includes(effect.type) &&
                effect.before.state !== 'scheduled') ||
            (effect.type === 'block_restore' &&
                effect.before.state !== 'cancelled') ||
            ([
                'block_move',
                'block_resize',
                'block_cancel',
                'block_restore',
            ].includes(effect.type) &&
                effect.before.lock_policy === 'locked') ||
            Object.keys(after).every((key) =>
                canonicalEqual(after[key], effect.before[key])
            )
        ) {
            return false;
        }
    }
    if (effect.type === 'block_create') {
        return (
            typeof after.task_uid === 'string' &&
            after.task_uid.length > 0 &&
            after.task_uid.length <= 255 &&
            (after.recurrence_instance_key === null ||
                (typeof after.recurrence_instance_key === 'string' &&
                    after.recurrence_instance_key.length > 0)) &&
            ['task', 'fixed_event', 'rest'].includes(after.kind) &&
            isCanonicalInstant(after.start_at, { nullable: false }) &&
            isCanonicalInstant(after.end_at, { nullable: false }) &&
            Date.parse(after.start_at) < Date.parse(after.end_at) &&
            after.state === 'scheduled' &&
            after.outcome === null &&
            ['flexible', 'protected', 'locked'].includes(after.lock_policy) &&
            ['default', 'muted'].includes(after.notification_mode) &&
            validReminderAfter(after, after) &&
            after.cancelled_at === null
        );
    }
    if (effect.type === 'block_move' || effect.type === 'block_resize') {
        return (
            isCanonicalInstant(after.start_at, { nullable: false }) &&
            isCanonicalInstant(after.end_at, { nullable: false }) &&
            Date.parse(after.start_at) < Date.parse(after.end_at) &&
            validReminderAfter(after, { ...effect.before, ...after })
        );
    }
    if (effect.type === 'block_cancel') {
        return (
            after.state === 'cancelled' &&
            after.outcome === null &&
            (isCanonicalInstant(after.cancelled_at, { nullable: false }) ||
                isApplyTransactionTimeV1(after.cancelled_at)) &&
            validReminderAfter(after, { ...effect.before, ...after })
        );
    }
    if (effect.type === 'block_restore') {
        return (
            after.state === 'scheduled' &&
            after.cancelled_at === null &&
            after.outcome === null &&
            validReminderAfter(after, { ...effect.before, ...after })
        );
    }
    if (effect.type === 'block_outcome') {
        return (
            after.outcome === null ||
            ['done', 'not_done'].includes(after.outcome)
        );
    }
    if (effect.type === 'block_notification') {
        return (
            ['default', 'muted'].includes(after.notification_mode) &&
            validReminderAfter(after, { ...effect.before, ...after })
        );
    }
    return (
        effect.type === 'block_lock_change' &&
        ['flexible', 'protected', 'locked'].includes(after.lock_policy)
    );
}

async function assertFinalSchedule({
    ownerUserId,
    effects,
    contractState = null,
    transaction,
}) {
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId < 1) {
        throw new PlannerError(422, 'INVALID_OWNER_USER_ID');
    }
    assertActiveTransaction(transaction, 'INVALID_FINAL_SCHEDULE');
    const safeEffects = canonicalSnapshot(
        effects,
        422,
        'INVALID_FINAL_SCHEDULE'
    );
    if (!Array.isArray(safeEffects)) {
        throw new PlannerError(422, 'INVALID_FINAL_SCHEDULE');
    }

    const seenTargets = new Set();
    for (const effect of safeEffects) {
        if (
            effect === null ||
            typeof effect !== 'object' ||
            Array.isArray(effect) ||
            typeof effect.target_type !== 'string' ||
            typeof effect.uid !== 'string'
        ) {
            throw new PlannerError(422, 'INVALID_FINAL_SCHEDULE');
        }
        const targetKey = `${effect.target_type}\u0000${effect.uid}`;
        if (seenTargets.has(targetKey)) {
            if (effect.target_type === 'schedule_block') {
                throw new PlannerError(409, 'CONFLICTING_BLOCK_EFFECT', {
                    uid: effect.uid,
                });
            }
            if (effect.target_type !== 'task')
                throw new PlannerError(422, 'INVALID_FINAL_SCHEDULE');
        }
        seenTargets.add(targetKey);
    }

    const scopeEffects = safeEffects.filter(
        (effect) =>
            ['project', 'goal', 'area'].includes(effect.target_type) &&
            !isContractEffect(effect)
    );
    scopeEffects.forEach(validateScopeEffect);
    const publicEffects = safeEffects.filter(
        (effect) =>
            !['project', 'goal', 'area'].includes(effect.target_type) &&
            !isContractEffect(effect)
    );
    const protectedOptions = {};
    const protectedChoices = {};
    for (const effect of publicEffects) {
        if (
            effect.target_type === 'schedule_block' &&
            effect.type === 'block_cancel' &&
            Object.hasOwn(effect, 'condition') &&
            effect.condition !== null
        ) {
            protectedOptions[effect.uid] = {
                expected_version: effect.expected_version,
                choices: ['keep', 'cancel'],
            };
            protectedChoices[effect.uid] = 'cancel';
        }
    }
    try {
        selectProtectedEffects({
            effects: publicEffects,
            protectedOptions,
            protectedChoices,
        });
    } catch (_error) {
        throw new PlannerError(422, 'INVALID_FINAL_SCHEDULE');
    }
    for (const effect of publicEffects) {
        if (
            hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS) &&
            !validDirectBlockEffectForFinalSchedule(effect)
        ) {
            throw new PlannerError(422, 'INVALID_FINAL_SCHEDULE');
        }
    }

    const [blockRows, taskRows, projectRows, goalRows, areaRows] =
        await Promise.all([
            ScheduleBlock.findAll({
                where: { user_id: ownerUserId },
                transaction,
            }),
            Task.findAll({
                attributes: [
                    'id',
                    'uid',
                    'user_id',
                    'habit_mode',
                    'status',
                    'archived_at',
                    'planner_revision',
                    'parent_task_id',
                    'project_id',
                    'goal_id',
                    'area_id',
                    'recurrence_type',
                    'due_date',
                    'completion_based',
                ],
                where: { user_id: ownerUserId },
                transaction,
            }),
            Project.findAll({
                attributes: [
                    'id',
                    'uid',
                    'user_id',
                    'is_template',
                    'archived_at',
                    'goal_id',
                    'area_id',
                ],
                where: { user_id: ownerUserId },
                transaction,
            }),
            Goal.findAll({
                attributes: ['id', 'uid', 'user_id', 'archived_at', 'area_id'],
                where: { user_id: ownerUserId },
                transaction,
            }),
            Area.findAll({
                attributes: ['id', 'uid', 'user_id', 'archived_at'],
                where: { user_id: ownerUserId },
                transaction,
            }),
        ]);
    const plain = (row) => row.get({ plain: true });
    const taskUidById = new Map(taskRows.map((row) => [row.id, row.uid]));
    if (
        taskRows.some(
            (row) =>
                row.parent_task_id != null &&
                !taskUidById.has(row.parent_task_id)
        )
    ) {
        throw new PlannerError(422, 'INVALID_LINEAGE');
    }
    const projectUidById = new Map(projectRows.map((row) => [row.id, row.uid]));
    const goalUidById = new Map(goalRows.map((row) => [row.id, row.uid]));
    const areaUidById = new Map(areaRows.map((row) => [row.id, row.uid]));
    const taskAncestry = new Map(
        taskRows.map((row) => [
            row.uid,
            {
                ...plain(row),
                parent_task_uid: taskUidById.get(row.parent_task_id) ?? null,
                project_uid: projectUidById.get(row.project_id) ?? null,
                goal_uid: goalUidById.get(row.goal_id) ?? null,
                area_uid: areaUidById.get(row.area_id) ?? null,
            },
        ])
    );
    const byUid = {
        task: new Map(
            [...taskAncestry].filter(([, row]) => row.habit_mode !== true)
        ),
        project: new Map(projectRows.map((row) => [row.uid, plain(row)])),
        goal: new Map(goalRows.map((row) => [row.uid, plain(row)])),
        area: new Map(areaRows.map((row) => [row.uid, plain(row)])),
    };
    for (const goal of byUid.goal.values())
        goal.area_uid = areaUidById.get(goal.area_id) ?? null;
    for (const project of byUid.project.values()) {
        project.goal_uid = goalUidById.get(project.goal_id) ?? null;
        project.area_uid = areaUidById.get(project.area_id) ?? null;
    }
    let syntheticId = -1;

    function relationId(targetType, relationUid) {
        if (relationUid === null) return null;
        const related =
            targetType === 'task'
                ? (byUid.task.get(relationUid) ?? taskAncestry.get(relationUid))
                : byUid[targetType].get(relationUid);
        if (!related) throw new PlannerError(422, 'INVALID_LINEAGE');
        return related.id;
    }

    const effectKey = (effect) =>
        [effect.target_type, effect.uid, effect.type].join('\u0000');
    const entityEffects = safeEffects
        .filter((candidate) => Object.hasOwn(byUid, candidate.target_type))
        .sort(
            (left, right) =>
                (contractState?.effectOrder?.get(effectKey(left)) ??
                    Number.MAX_SAFE_INTEGER) -
                    (contractState?.effectOrder?.get(effectKey(right)) ??
                        Number.MAX_SAFE_INTEGER) ||
                compareText(left.target_type, right.target_type) ||
                compareText(left.uid, right.uid) ||
                compareText(left.type, right.type)
        );
    for (const effect of entityEffects) {
        if (effect.target_type === 'task') {
            const current = byUid.task.get(effect.uid) ?? null;
            if (effect.expected_revision === null) {
                if (current !== null) {
                    throw new PlannerError(409, 'PRECONDITION_CHANGED');
                }
            } else if (
                current === null ||
                Number(current.planner_revision) !== effect.expected_revision
            ) {
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            }
            const after = effect.after ?? {};
            const finalTask = {
                ...(current ?? {}),
                ...after,
                id: current?.id ?? syntheticId--,
                uid: effect.uid,
                user_id: ownerUserId,
                habit_mode: false,
                planner_revision:
                    after.planner_revision ??
                    (effect.expected_revision === null
                        ? 1
                        : effect.expected_revision + 1),
            };
            for (const [publicField, privateField, targetType] of [
                ['parent_task_uid', 'parent_task_id', 'task'],
                ['project_uid', 'project_id', 'project'],
                ['goal_uid', 'goal_id', 'goal'],
                ['area_uid', 'area_id', 'area'],
            ])
                if (Object.hasOwn(after, publicField)) {
                    finalTask[privateField] = relationId(
                        targetType,
                        after[publicField]
                    );
                }
            byUid.task.set(effect.uid, finalTask);
            taskAncestry.set(effect.uid, finalTask);
        } else if (['project', 'goal', 'area'].includes(effect.target_type)) {
            const current = byUid[effect.target_type].get(effect.uid) ?? null;
            if (effect.type === 'scope_create') {
                if (current !== null)
                    throw new PlannerError(409, 'PRECONDITION_CHANGED');
                byUid[effect.target_type].set(effect.uid, {
                    id: syntheticId--,
                    uid: effect.uid,
                    user_id: ownerUserId,
                    is_template: false,
                    ...effect.after,
                });
            } else {
                if (
                    current === null ||
                    canonicalInstant(current.archived_at) !==
                        effect.before.archived_at
                ) {
                    throw new PlannerError(409, 'PRECONDITION_CHANGED');
                }
                byUid[effect.target_type].set(effect.uid, {
                    ...current,
                    ...effect.after,
                });
            }
            const scope = byUid[effect.target_type].get(effect.uid);
            if (
                effect.target_type !== 'area' &&
                Object.hasOwn(effect.after, 'area_uid')
            ) {
                scope.area_id = relationId('area', effect.after.area_uid);
            }
            if (
                effect.target_type === 'project' &&
                Object.hasOwn(effect.after, 'goal_uid')
            ) {
                scope.goal_id = relationId('goal', effect.after.goal_uid);
            }
        }
    }

    const finalTaskUidById = new Map(
        [...taskAncestry.values()].map((row) => [row.id, row.uid])
    );
    const blockOverlay = new Map(
        blockRows.map((row) => [
            row.uid,
            {
                uid: row.uid,
                task_uid: finalTaskUidById.get(row.task_id) ?? null,
                version: Number(row.version),
                state: row.state,
                start_at: canonicalInstant(row.start_at),
                end_at: canonicalInstant(row.end_at),
            },
        ])
    );
    const blockRowsByUid = new Map(blockRows.map((row) => [row.uid, row]));
    const schedulingEffects = new Set();
    for (const effect of safeEffects) {
        if (
            effect.target_type !== 'schedule_block' ||
            isContractEffect(effect)
        ) {
            continue;
        }
        const current = blockOverlay.get(effect.uid) ?? null;
        if (effect.expected_version === null) {
            if (current !== null) {
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            }
            blockOverlay.set(effect.uid, {
                uid: effect.uid,
                version: 1,
                ...effect.after,
            });
        } else {
            if (
                current === null ||
                current.version !== effect.expected_version
            ) {
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            }
            const persisted = blockRowsByUid.get(effect.uid);
            if (
                !canonicalEqual(
                    finalBlockSnapshot(persisted, current.task_uid),
                    effect.before
                )
            ) {
                throw new PlannerError(409, 'PRECONDITION_CHANGED');
            }
            blockOverlay.set(effect.uid, {
                ...current,
                ...effect.after,
                version: effect.expected_version + 1,
            });
        }
        if (
            [
                'block_create',
                'block_move',
                'block_resize',
                'block_restore',
            ].includes(effect.type)
        ) {
            schedulingEffects.add(effect.uid);
        }
    }

    for (const blockUid of schedulingEffects) {
        const block = blockOverlay.get(blockUid);
        if (block?.state !== 'scheduled') continue;
        const finalState = {
            tasks: byUid.task,
            taskAncestry,
            scopes: {
                project: byUid.project,
                goal: byUid.goal,
                area: byUid.area,
            },
        };
        const task = byUid.task.get(block.task_uid);
        if (!task) {
            throw new PlannerError(409, 'TASK_NOT_SCHEDULABLE', {
                task_uid: block?.task_uid ?? null,
                block_uid: blockUid,
            });
        }
        try {
            assertTaskSchedulingEligible(
                progressiveTaskSchedulingFacts({
                    task,
                    state: finalState,
                    ownerUserId,
                })
            );
        } catch (error) {
            if (error instanceof PlannerError)
                throw new PlannerError(409, 'TASK_NOT_SCHEDULABLE', {
                    ...error.details,
                    task_uid: block.task_uid,
                    block_uid: blockUid,
                });
            throw error;
        }
    }

    const scheduled = [...blockOverlay.values()]
        .filter((row) => row.state === 'scheduled')
        .map((row) => {
            const startMs = Date.parse(row.start_at);
            const endMs = Date.parse(row.end_at);
            if (
                !Number.isFinite(startMs) ||
                !Number.isFinite(endMs) ||
                startMs >= endMs
            ) {
                throw new PlannerError(409, 'INVALID_FINAL_SCHEDULE');
            }
            return { uid: row.uid, startMs, endMs };
        })
        .sort(
            (left, right) =>
                left.startMs - right.startMs ||
                left.endMs - right.endMs ||
                compareText(left.uid, right.uid)
        );
    let furthest = null;
    for (const row of scheduled) {
        if (furthest !== null && row.startMs < furthest.endMs) {
            throw new PlannerError(409, 'OVERLAP', {
                first_uid: furthest.uid,
                second_uid: row.uid,
            });
        }
        if (furthest === null || row.endMs > furthest.endMs) furthest = row;
    }
    return deepFreeze(
        scheduled.map((row) => ({
            uid: row.uid,
            start_at: new Date(row.startMs).toISOString(),
            end_at: new Date(row.endMs).toISOString(),
        }))
    );
}

function sortEffects(effects) {
    effects.sort(
        (left, right) =>
            compareText(left.target_type, right.target_type) ||
            compareText(left.uid, right.uid) ||
            compareText(left.type, right.type)
    );
    return effects;
}

async function buildCurrentPreview({
    actor,
    normalized,
    transaction,
    transactionNowMs,
}) {
    const effects = [];
    const protectedOptions = {};
    const contracts = await previewContractEffects({
        actor,
        operations: normalized.operations,
        transaction,
        transactionNowMs,
    });
    for (let index = 0; index < normalized.operations.length; index += 1) {
        const operation = normalized.operations[index];
        contracts.state.operationIndex = index;
        assertOperationReferencesAvailable({
            state: contracts.state,
            operation,
        });
        let result;
        if (isContractOperation(operation)) {
            result = await previewContractOperation({
                actor,
                operation,
                state: contracts.state,
                transaction,
                transactionNowMs,
            });
        } else if (operation.type.startsWith('task_')) {
            result = await previewTaskOperation({
                operation,
                actor,
                state: contracts.state,
                transaction,
                transactionNowMs,
            });
        } else {
            result = {
                effects: await previewBlockOperation({
                    operation,
                    actor,
                    state: contracts.state,
                    transaction,
                    transactionNowMs,
                    ownerTimeZone: actor.ownerTimeZone,
                    deferOverlapValidation: true,
                }),
                protectedOptions: {},
            };
        }
        effects.push(...result.effects);
        for (const [uid, option] of Object.entries(result.protectedOptions)) {
            if (Object.hasOwn(protectedOptions, uid)) {
                throw new PlannerError(409, 'DUPLICATE_PROTECTED_OPTION');
            }
            protectedOptions[uid] = option;
        }
        advanceProgressivePlannerState({
            state: contracts.state,
            actor,
            operation,
            effects: result.effects,
        });
    }
    effects.splice(
        0,
        effects.length,
        ...(await finalizeLifecycleWarnings({
            actor,
            effects,
            state: contracts.state,
            transaction,
        }))
    );
    effects.push(
        ...(await finalizeContractEffects({
            actor,
            operations: normalized.operations,
            state: contracts.state,
            transaction,
        }))
    );
    sortEffects(effects);

    const directBlockOperationUids = new Set(
        normalized.operations
            .filter((operation) => operation.type.startsWith('block_'))
            .map((operation) => operation.uid)
    );
    const seenBlockEffects = new Set();
    for (const effect of effects) {
        if (effect.target_type !== 'schedule_block') continue;
        if (
            !hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS) &&
            directBlockOperationUids.has(effect.uid)
        ) {
            throw new PlannerError(409, 'CONFLICTING_BLOCK_EFFECT', {
                uid: effect.uid,
            });
        }
        if (seenBlockEffects.has(effect.uid)) {
            throw new PlannerError(409, 'CONFLICTING_BLOCK_EFFECT', {
                uid: effect.uid,
            });
        }
        seenBlockEffects.add(effect.uid);
    }

    await assertFinalSchedule({
        ownerUserId: actor.userId,
        effects,
        contractState: contracts.state,
        transaction,
    });
    const preconditions = await collectPreconditions({
        normalizedOperations: normalized.operations,
        effects,
        actor,
        contractState: contracts.state,
        transaction,
    });

    if (normalized.context_etag !== null) {
        const context = await getPlannerContext({
            actor,
            from: normalized.context_from,
            to: normalized.context_to,
            query: null,
            includeArchived: false,
            transaction,
            userPreimage: contracts.state.ownerUser,
        });
        if (context.context_etag !== normalized.context_etag) {
            throw new PlannerError(409, 'PREVIEW_CHANGED');
        }
    }
    const { impactHash } = await readFutureImpactSeal({
        normalizedOperations: normalized.operations,
        ownerUserId: actor.userId,
        transaction,
        transactionNowMs,
    });
    const immutableEffects = deepFreeze(effects);
    const immutableOptions = deepFreeze(protectedOptions);
    const seal = buildPreviewSeal({
        contract_version: 1,
        owner_uid: actor.ownerUid,
        context_from: normalized.context_from,
        context_to: normalized.context_to,
        context_etag: normalized.context_etag,
        normalized_operations: normalized.operations,
        preconditions,
        normalized_effects: immutableEffects,
        impact_hash: impactHash,
        protected_options: immutableOptions,
    });
    return Object.freeze({
        seal,
        effects: immutableEffects,
        preconditions,
        protectedOptions: immutableOptions,
        contractState: contracts.state,
        previewHash: computePreviewHash(seal),
        impactHash,
    });
}

async function previewPlannerChanges({ actor, envelope }) {
    const principal = assertServiceActor(actor);
    const parsed = normalizePlannerEnvelope(snapshotEnvelope(envelope), {
        mode: 'preview',
        actorKind: principal.kind,
        headerRequestId: null,
        ownerTimeZone: principal.ownerTimeZone,
    });
    const normalized = { ...parsed };
    delete normalized.request_id;

    return sequelize.transaction(async (transaction) => {
        const transactionNowMs = await readTransactionNowMs(transaction);
        const current = await buildCurrentPreview({
            actor: principal,
            normalized,
            transaction,
            transactionNowMs,
        });
        return deepFreeze({
            contract_version: 1,
            summary: {
                operation_count: normalized.operations.length,
                effect_count: current.effects.length,
            },
            normalized_effects: current.effects,
            preview_hash: current.previewHash,
            impact_hash: current.impactHash,
            protected_options: current.protectedOptions,
        });
    });
}

function invalidApplyReceipt() {
    throw new PlannerError(500, 'INVALID_APPLY_RECEIPT');
}

function containsSymbolicTime(value) {
    if (isApplyTransactionTimeV1(value)) return true;
    if (value === null || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(containsSymbolicTime);
    return Object.values(value).some(containsSymbolicTime);
}

function isCanonicalInstant(value, { nullable = true } = {}) {
    if (value === null) return nullable;
    if (typeof value !== 'string') return false;
    const milliseconds = Date.parse(value);
    return (
        Number.isFinite(milliseconds) &&
        new Date(milliseconds).toISOString() === value
    );
}

function canonicalEqual(left, right) {
    return canonicalize(left) === canonicalize(right);
}

function changedTaskFields(before, after) {
    return TASK_SNAPSHOT_KEYS.filter(
        (field) => field !== 'planner_revision'
    ).filter((field) => !canonicalEqual(before[field], after[field]));
}

function validNormalizedTaskFields(snapshot, fields) {
    if (fields.includes('name')) {
        if (
            typeof snapshot.name !== 'string' ||
            snapshot.name.normalize('NFC').trim() !== snapshot.name ||
            [...snapshot.name].length < 1 ||
            [...snapshot.name].length > 150
        ) {
            return false;
        }
    }
    if (fields.includes('note')) {
        if (
            !(
                snapshot.note === null ||
                (typeof snapshot.note === 'string' &&
                    snapshot.note.normalize('NFC') === snapshot.note &&
                    [...snapshot.note].length <= 20000)
            )
        ) {
            return false;
        }
    }
    if (fields.includes('tag_names')) {
        try {
            if (
                !canonicalEqual(
                    normalizePlannerTagNames(snapshot.tag_names),
                    snapshot.tag_names
                )
            ) {
                return false;
            }
        } catch (_error) {
            return false;
        }
    }
    return true;
}

function validateTaskTerminalSemantics(effect) {
    if (
        !hasExactKeys(effect.before, TASK_SNAPSHOT_KEYS) &&
        effect.before !== null
    ) {
        invalidApplyReceipt();
    }
    if (!hasExactKeys(effect.after, TASK_SNAPSHOT_KEYS)) {
        invalidApplyReceipt();
    }
    const statuses = [
        Task.STATUS.NOT_STARTED,
        Task.STATUS.IN_PROGRESS,
        Task.STATUS.DONE,
        Task.STATUS.WAITING,
        Task.STATUS.CANCELLED,
        Task.STATUS.PLANNED,
    ];
    if (
        !statuses.includes(effect.after.status) ||
        (effect.before !== null && !statuses.includes(effect.before.status)) ||
        !Number.isSafeInteger(effect.after.planner_revision) ||
        effect.after.planner_revision !==
            (effect.expected_revision === null
                ? 1
                : effect.expected_revision + 1) ||
        (effect.before !== null &&
            effect.before.planner_revision !== effect.expected_revision)
    ) {
        invalidApplyReceipt();
    }

    if (effect.type === 'task_create') {
        if (
            effect.before !== null ||
            effect.after.status !== Task.STATUS.NOT_STARTED ||
            effect.after.completed_at !== null ||
            effect.after.archived_at !== null ||
            !validNormalizedTaskFields(effect.after, [
                'name',
                'note',
                'tag_names',
            ])
        ) {
            invalidApplyReceipt();
        }
        return;
    }

    const changed = changedTaskFields(effect.before, effect.after);
    if (changed.length === 0) invalidApplyReceipt();
    if (effect.type === 'task_update') {
        if (
            effect.before.archived_at !== null ||
            effect.after.archived_at !== null ||
            changed.some((field) => !TASK_MUTATION_FIELDS.has(field)) ||
            !validNormalizedTaskFields(effect.after, changed)
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    if (effect.type !== 'task_lifecycle') invalidApplyReceipt();
    if (
        changed.some(
            (field) =>
                !['status', 'completed_at', 'archived_at'].includes(field)
        )
    ) {
        invalidApplyReceipt();
    }

    const archived =
        effect.before.archived_at === null &&
        isCanonicalInstant(effect.after.archived_at, { nullable: false }) &&
        changed.length === 1 &&
        changed[0] === 'archived_at';
    const reactivated =
        isCanonicalInstant(effect.before.archived_at, { nullable: false }) &&
        effect.after.archived_at === null &&
        changed.length === 1 &&
        changed[0] === 'archived_at';
    if (archived || reactivated) return;

    if (
        effect.before.archived_at !== null ||
        effect.after.archived_at !== null ||
        !changed.includes('status') ||
        changed.some((field) => !['status', 'completed_at'].includes(field)) ||
        ![
            Task.STATUS.NOT_STARTED,
            Task.STATUS.WAITING,
            Task.STATUS.DONE,
            Task.STATUS.CANCELLED,
        ].includes(effect.after.status) ||
        (effect.after.status === Task.STATUS.DONE
            ? !isCanonicalInstant(effect.after.completed_at, {
                  nullable: false,
              })
            : effect.after.completed_at !== null)
    ) {
        invalidApplyReceipt();
    }
}

function validReminderAfter(after, finalBlock) {
    if (
        after.reminder_attempt_id !== null ||
        after.reminder_attempting_at !== null ||
        after.reminder_attempted_at !== null ||
        after.reminder_failure_reason !== null
    ) {
        return false;
    }
    if (finalBlock.state === 'cancelled') {
        return (
            after.reminder_for_start_at === null &&
            after.reminder_due_at === null &&
            after.reminder_status === 'not_eligible'
        );
    }
    if (after.reminder_for_start_at !== finalBlock.start_at) return false;
    if (finalBlock.notification_mode === 'muted') {
        return (
            after.reminder_status === 'muted' && after.reminder_due_at === null
        );
    }
    if (finalBlock.notification_mode !== 'default') return false;
    if (after.reminder_status === 'not_eligible') {
        return after.reminder_due_at === null;
    }
    return (
        after.reminder_status === 'pending' &&
        isCanonicalInstant(after.reminder_due_at, { nullable: false }) &&
        storedLeadMinutes(after) !== null
    );
}

function validBlockInterval(startAt, endAt) {
    if (
        !isCanonicalInstant(startAt, { nullable: false }) ||
        !isCanonicalInstant(endAt, { nullable: false })
    ) {
        return false;
    }
    const startMs = Date.parse(startAt);
    const endMs = Date.parse(endAt);
    const durationMinutes = (endMs - startMs) / 60000;
    return (
        startMs % 60000 === 0 &&
        endMs % 60000 === 0 &&
        Number.isInteger(durationMinutes) &&
        durationMinutes >= 1 &&
        durationMinutes <= 1440
    );
}

function validPersistedBlockBefore(before) {
    if (!validBlockInterval(before?.start_at, before?.end_at)) return false;
    if (
        before.reminder_attempted_at !== null &&
        before.reminder_attempt_id === null
    ) {
        return false;
    }
    if (before.state === 'scheduled') return before.cancelled_at === null;
    return (
        before.state === 'cancelled' &&
        isCanonicalInstant(before.cancelled_at, { nullable: false }) &&
        before.outcome === null &&
        before.reminder_for_start_at === null &&
        before.reminder_due_at === null &&
        before.reminder_status === 'not_eligible' &&
        before.reminder_attempt_id === null &&
        before.reminder_attempting_at === null &&
        before.reminder_attempted_at === null &&
        before.reminder_failure_reason === null
    );
}

function validLifecycleBlockBefore(before) {
    return (
        hasExactKeys(before, [
            'uid',
            'task_uid',
            'version',
            'lock_policy',
            'state',
            'start_at',
            'end_at',
        ]) &&
        UUID_V4.test(before.uid ?? '') &&
        typeof before.task_uid === 'string' &&
        before.task_uid.length > 0 &&
        Number.isSafeInteger(before.version) &&
        before.version > 0 &&
        ['flexible', 'protected', 'locked'].includes(before.lock_policy) &&
        before.state === 'scheduled' &&
        validBlockInterval(before.start_at, before.end_at)
    );
}

function validateDirectBlockTerminalSemantics(effect) {
    const expectedAfterKeys = BLOCK_AFTER_KEYS[effect.type];
    if (
        !hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS) ||
        !expectedAfterKeys ||
        !hasExactKeys(effect.after, expectedAfterKeys)
    ) {
        invalidApplyReceipt();
    }
    const after = effect.after;
    if (effect.type !== 'block_create') {
        const scheduledOnly = [
            'block_move',
            'block_resize',
            'block_cancel',
            'block_outcome',
        ];
        if (
            (scheduledOnly.includes(effect.type) &&
                effect.before.state !== 'scheduled') ||
            (effect.type === 'block_restore' &&
                effect.before.state !== 'cancelled') ||
            ([
                'block_move',
                'block_resize',
                'block_cancel',
                'block_restore',
            ].includes(effect.type) &&
                effect.before.lock_policy === 'locked') ||
            Object.keys(after).every((key) =>
                canonicalEqual(after[key], effect.before[key])
            )
        ) {
            invalidApplyReceipt();
        }
    }
    if (
        ['block_create', 'block_move', 'block_resize'].includes(effect.type) &&
        !validBlockInterval(after.start_at, after.end_at)
    ) {
        invalidApplyReceipt();
    }
    if (
        effect.type === 'block_restore' &&
        !validBlockInterval(effect.before.start_at, effect.before.end_at)
    ) {
        invalidApplyReceipt();
    }
    if (
        [
            'block_create',
            'block_move',
            'block_resize',
            'block_restore',
            'block_notification',
        ].includes(effect.type)
    ) {
        const finalBlock = { ...(effect.before ?? {}), ...after };
        if (!validReminderAfter(after, finalBlock)) {
            invalidApplyReceipt();
        }
    }
    if (effect.type === 'block_create') {
        if (
            typeof after.task_uid !== 'string' ||
            after.task_uid.length === 0 ||
            after.task_uid.length > 255 ||
            (after.recurrence_instance_key !== null &&
                (typeof after.recurrence_instance_key !== 'string' ||
                    after.recurrence_instance_key.length === 0)) ||
            !['task', 'fixed_event', 'rest'].includes(after.kind) ||
            !validBlockInterval(after.start_at, after.end_at) ||
            after.state !== 'scheduled' ||
            after.outcome !== null ||
            !['flexible', 'protected', 'locked'].includes(after.lock_policy) ||
            !['default', 'muted'].includes(after.notification_mode) ||
            after.cancelled_at !== null
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    if (effect.type === 'block_move' || effect.type === 'block_resize') {
        if (!validBlockInterval(after.start_at, after.end_at)) {
            invalidApplyReceipt();
        }
        return;
    }
    if (effect.type === 'block_cancel') {
        if (
            after.state !== 'cancelled' ||
            after.outcome !== null ||
            !isCanonicalInstant(after.cancelled_at, { nullable: false }) ||
            after.reminder_for_start_at !== null ||
            after.reminder_due_at !== null ||
            after.reminder_status !== 'not_eligible' ||
            after.reminder_attempt_id !== null ||
            after.reminder_attempting_at !== null ||
            after.reminder_attempted_at !== null ||
            after.reminder_failure_reason !== null
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    if (effect.type === 'block_restore') {
        if (
            after.state !== 'scheduled' ||
            after.cancelled_at !== null ||
            after.outcome !== null
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    if (effect.type === 'block_outcome') {
        if (
            !(
                after.outcome === null ||
                ['done', 'not_done'].includes(after.outcome)
            )
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    if (effect.type === 'block_notification') {
        if (!['default', 'muted'].includes(after.notification_mode)) {
            invalidApplyReceipt();
        }
        return;
    }
    if (
        effect.type !== 'block_lock_change' ||
        !['flexible', 'protected', 'locked'].includes(after.lock_policy)
    ) {
        invalidApplyReceipt();
    }
}

function assertCanonicalEffectOrder(effects) {
    for (let index = 1; index < effects.length; index += 1) {
        const left = effects[index - 1];
        const right = effects[index];
        const comparison =
            compareText(left.target_type, right.target_type) ||
            compareText(left.uid, right.uid) ||
            compareText(left.type, right.type);
        if (comparison >= 0) invalidApplyReceipt();
    }
}

function terminalTransactionTimestamp(effect) {
    if (effect.type === 'block_cancel') return effect.after.cancelled_at;
    if (effect.type !== 'task_lifecycle') return null;
    if (
        effect.before.archived_at === null &&
        effect.after.archived_at !== null
    ) {
        return effect.after.archived_at;
    }
    if (
        effect.before.status !== Task.STATUS.DONE &&
        effect.after.status === Task.STATUS.DONE
    ) {
        return effect.after.completed_at;
    }
    return null;
}

function validateTerminalEffects(effects) {
    if (!Array.isArray(effects) || containsSymbolicTime(effects)) {
        invalidApplyReceipt();
    }
    const protectedOptions = {};
    const protectedChoices = {};
    const seenTargets = new Set();
    for (const effect of effects) {
        const targetKey = `${effect?.target_type ?? ''}\u0000${effect?.uid ?? ''}`;
        if (seenTargets.has(targetKey) && effect?.target_type !== 'task')
            invalidApplyReceipt();
        seenTargets.add(targetKey);
        const lifecycleBlock =
            effect?.target_type === 'schedule_block' &&
            isContractEffect(effect);
        if (
            effect?.target_type === 'schedule_block' &&
            effect.before !== null &&
            !(lifecycleBlock
                ? validLifecycleBlockBefore(effect.before)
                : validPersistedBlockBefore(effect.before))
        ) {
            invalidApplyReceipt();
        }
        if (
            effect?.target_type === 'schedule_block' &&
            effect.type === 'block_cancel' &&
            !hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS) &&
            !(
                Date.parse(effect.before?.start_at) >
                Date.parse(effect.after?.cancelled_at)
            )
        ) {
            invalidApplyReceipt();
        }
        if (
            effect?.target_type === 'schedule_block' &&
            effect?.type === 'block_cancel' &&
            !isContractEffect(effect) &&
            Object.hasOwn(effect, 'condition') &&
            effect.condition !== null
        ) {
            protectedOptions[effect.uid] = {
                expected_version: effect.expected_version,
                choices: ['keep', 'cancel'],
            };
            protectedChoices[effect.uid] = 'cancel';
        }
    }
    try {
        selectProtectedEffects({
            effects: effects.filter((effect) => !isContractEffect(effect)),
            protectedOptions,
            protectedChoices,
        });
    } catch (_error) {
        invalidApplyReceipt();
    }
    for (const effect of effects) {
        if (isContractEffect(effect)) {
            assertContractTerminalEffect(effect);
            continue;
        }
        if (effect.target_type === 'task') {
            validateTaskTerminalSemantics(effect);
        } else if (hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS)) {
            validateDirectBlockTerminalSemantics(effect);
        }
    }
    const transactionTimestamps = effects
        .map(terminalTransactionTimestamp)
        .filter((value) => value !== null);
    if (
        transactionTimestamps.length > 1 &&
        new Set(transactionTimestamps).size !== 1
    ) {
        invalidApplyReceipt();
    }
    assertCanonicalEffectOrder(effects);
}

function assertTaskLifecycleMatchesOperation(effect, operation) {
    if (operation.action === 'archive') {
        if (
            effect.before.archived_at !== null ||
            !isCanonicalInstant(effect.after.archived_at, { nullable: false })
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    if (operation.action === 'reactivate') {
        if (
            !isCanonicalInstant(effect.before.archived_at, {
                nullable: false,
            }) ||
            effect.after.archived_at !== null
        ) {
            invalidApplyReceipt();
        }
        return;
    }
    const expectedStatus = {
        open: Task.STATUS.NOT_STARTED,
        waiting: Task.STATUS.WAITING,
        done: Task.STATUS.DONE,
        cancelled: Task.STATUS.CANCELLED,
    }[operation.state];
    if (effect.after.status !== expectedStatus) invalidApplyReceipt();
}

function assertPrimaryEffectMatchesOperation(effect, operation) {
    if (
        !operation ||
        operation.type !== effect.type ||
        operation.uid !== effect.uid
    ) {
        invalidApplyReceipt();
    }
    if (effect.target_type === 'task') {
        if (
            effect.expected_revision !==
            (effect.type === 'task_create' ? null : operation.expected_revision)
        ) {
            invalidApplyReceipt();
        }
        if (effect.type === 'task_lifecycle') {
            assertTaskLifecycleMatchesOperation(effect, operation);
            return;
        }
        if (effect.type === 'task_create') {
            for (const field of TASK_MUTATION_FIELDS) {
                const hasOperationValue = Object.hasOwn(operation, field);
                if (
                    (!hasOperationValue &&
                        !Object.hasOwn(TASK_CREATE_DEFAULTS, field)) ||
                    !canonicalEqual(
                        effect.after[field],
                        hasOperationValue
                            ? operation[field]
                            : TASK_CREATE_DEFAULTS[field]
                    )
                ) {
                    invalidApplyReceipt();
                }
            }
            return;
        }
        if (
            changedTaskFields(effect.before, effect.after).some(
                (field) => !Object.hasOwn(operation, field)
            )
        ) {
            invalidApplyReceipt();
        }
        for (const field of TASK_MUTATION_FIELDS) {
            if (
                Object.hasOwn(operation, field) &&
                !canonicalEqual(effect.after[field], operation[field])
            ) {
                invalidApplyReceipt();
            }
        }
        return;
    }
    if (
        effect.expected_version !==
        (effect.type === 'block_create' ? null : operation.expected_version)
    ) {
        invalidApplyReceipt();
    }
    // A replay must match the requested offset, including inherited offsets
    // on moves. A valid timestamp alone would allow a different reminder.
    if (effect.after.reminder_status === 'pending') {
        if (
            storedLeadMinutes(effect.after) !==
            operationLeadMinutes(operation, effect.before)
        )
            invalidApplyReceipt();
    } else if (operation.notification_lead_minutes != null) {
        invalidApplyReceipt();
    }
    const fieldsByType = {
        block_create: [
            'task_uid',
            'kind',
            'start_at',
            'end_at',
            'lock_policy',
            'notification_mode',
        ],
        block_move: ['start_at', 'end_at'],
        block_resize: ['start_at', 'end_at'],
        block_cancel: [],
        block_restore: [],
        block_outcome: ['outcome'],
        block_notification: ['notification_mode'],
        block_lock_change: ['lock_policy'],
    };
    for (const field of fieldsByType[effect.type] ?? []) {
        if (!canonicalEqual(effect.after[field], operation[field])) {
            invalidApplyReceipt();
        }
    }
}

function expectedPrimaryPrecondition(operation) {
    if (operation.type === 'task_create') {
        return {
            kind: 'row',
            target_type: 'task',
            uid: operation.uid,
            expected_absent: true,
        };
    }
    if (operation.type.startsWith('task_')) {
        return {
            kind: 'row',
            target_type: 'task',
            uid: operation.uid,
            expected_revision: operation.expected_revision,
        };
    }
    if (operation.type === 'recurrence_change') {
        return {
            kind: 'row',
            target_type: 'task',
            uid: operation.task_uid,
            expected_revision: operation.expected_revision,
        };
    }
    if (isContractOperation(operation)) return null;
    if (operation.type === 'block_create') {
        return {
            kind: 'row',
            target_type: 'schedule_block',
            uid: operation.uid,
            expected_absent: true,
        };
    }
    if (operation.type.startsWith('block_')) {
        return {
            kind: 'row',
            target_type: 'schedule_block',
            uid: operation.uid,
            expected_version: operation.expected_version,
        };
    }
    invalidApplyReceipt();
}

function validateReceiptPreconditions(receiptSeal, ownerUid) {
    try {
        buildPreviewSeal({
            contract_version: 1,
            owner_uid: ownerUid,
            context_from: receiptSeal.context_from,
            context_to: receiptSeal.context_to,
            context_etag: receiptSeal.context_etag,
            normalized_operations: receiptSeal.normalized_operations,
            preconditions: receiptSeal.preconditions,
            normalized_effects: [],
            impact_hash: receiptSeal.impact_hash,
            protected_options: {},
        });
    } catch (_error) {
        invalidApplyReceipt();
    }
    const seenTaskTargets = new Set();
    for (const operation of receiptSeal.normalized_operations) {
        const expected = expectedPrimaryPrecondition(operation);
        if (expected === null) continue;
        if (expected.target_type === 'task') {
            if (seenTaskTargets.has(expected.uid)) continue;
            seenTaskTargets.add(expected.uid);
        }
        const matches = receiptSeal.preconditions.filter(
            (item) =>
                item.kind === 'row' &&
                item.target_type === expected.target_type &&
                item.uid === expected.uid
        );
        if (matches.length !== 1 || !canonicalEqual(matches[0], expected)) {
            invalidApplyReceipt();
        }
    }
}

function assertTerminalCorrelatesWithReceipt(effects, receiptSeal, ownerUid) {
    if (
        receiptSeal === null ||
        typeof receiptSeal !== 'object' ||
        !Array.isArray(receiptSeal.normalized_operations) ||
        !Array.isArray(receiptSeal.preconditions)
    ) {
        invalidApplyReceipt();
    }
    validateReceiptPreconditions(receiptSeal, ownerUid);
    const settingsPreconditions = receiptSeal.preconditions.filter(
        (item) => item?.kind === 'settings'
    );
    if (
        settingsPreconditions.length !== 1 ||
        !hasExactKeys(settingsPreconditions[0], [
            'kind',
            'owner_uid',
            'expected_settings_etag',
        ]) ||
        settingsPreconditions[0].owner_uid !== ownerUid ||
        !SHA256.test(settingsPreconditions[0].expected_settings_etag ?? '')
    ) {
        invalidApplyReceipt();
    }
    const operations = new Map();
    const contractOperations =
        receiptSeal.normalized_operations.filter(isContractOperation);
    for (const operation of receiptSeal.normalized_operations) {
        if (isContractOperation(operation)) continue;
        const key = `${operation.type}\u0000${operation.uid}`;
        if (operations.has(key)) invalidApplyReceipt();
        operations.set(key, operation);
    }
    const directBlockOperationUids = new Set(
        [...operations.values()]
            .filter((operation) => operation.type.startsWith('block_'))
            .map((operation) => operation.uid)
    );
    const primaryTaskEffects = new Map(
        effects
            .filter((effect) => effect.target_type === 'task')
            .map((effect) => [effect.uid, effect])
    );
    const lifecycleBlockEffectsByUid = new Map();
    for (const effect of effects) {
        if (
            effect.target_type !== 'schedule_block' ||
            hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS)
        ) {
            continue;
        }
        const matches = lifecycleBlockEffectsByUid.get(effect.uid) ?? [];
        matches.push(effect);
        lifecycleBlockEffectsByUid.set(effect.uid, matches);
    }
    const matchedPrimaryOperationKeys = new Set();
    for (const effect of effects) {
        if (
            effect.lifecycle_impact === true &&
            ['block_cancel', 'block_retained'].includes(effect.type)
        ) {
            if (
                directBlockOperationUids.has(effect.uid) ||
                !primaryTaskEffects.has(effect.task_uid)
            )
                invalidApplyReceipt();
            continue;
        }
        if (isContractEffect(effect)) {
            if (effect.type === 'settings_replace') {
                const matches = contractOperations.filter(
                    (operation) =>
                        [
                            'day_constraints',
                            'planning_settings',
                            'agreement_ensure',
                        ].includes(operation.type) &&
                        operation.expected_settings_etag ===
                            effect.expected_etag
                );
                if (matches.length === 0) invalidApplyReceipt();
            } else {
                const match = contractOperations.find(
                    (operation) =>
                        operation.type === effect.type &&
                        (operation.task_uid ??
                            operation.note_uid ??
                            operation.uid) === effect.uid
                );
                if (!match) invalidApplyReceipt();
                if (
                    effect.type === 'occurrence_complete' &&
                    (match.occurrence_local_date !== effect.after.local_date ||
                        match.expected_revision !== effect.expected_revision)
                )
                    invalidApplyReceipt();
                if (
                    effect.type === 'inbox_capture' &&
                    (match.title !== effect.after.title ||
                        match.content !== effect.after.content)
                )
                    invalidApplyReceipt();
            }
            continue;
        }
        if (
            effect.target_type === 'task' ||
            hasExactKeys(effect, DIRECT_BLOCK_EFFECT_KEYS)
        ) {
            const operationKey = `${effect.type}\u0000${effect.uid}`;
            assertPrimaryEffectMatchesOperation(
                effect,
                operations.get(operationKey)
            );
            matchedPrimaryOperationKeys.add(operationKey);
            continue;
        }
        if (effect.target_type !== 'schedule_block') invalidApplyReceipt();
        if (directBlockOperationUids.has(effect.uid)) invalidApplyReceipt();
        const taskUid = effect.before?.task_uid;
        const operation = operations.get(`task_lifecycle\u0000${taskUid}`);
        const taskEffect = primaryTaskEffects.get(taskUid);
        const terminalOperation =
            operation?.action === 'archive' ||
            (operation?.action === 'set_state' &&
                ['done', 'cancelled'].includes(operation.state));
        const precondition = receiptSeal.preconditions.find(
            (item) =>
                item.kind === 'row' &&
                item.target_type === 'schedule_block' &&
                item.uid === effect.uid &&
                item.expected_version === effect.expected_version
        );
        if (
            !terminalOperation ||
            taskEffect?.type !== 'task_lifecycle' ||
            !precondition ||
            (effect.condition !== null &&
                receiptSeal.protected_choices[effect.uid] !== 'cancel')
        ) {
            invalidApplyReceipt();
        }
    }
    for (const [uid, choice] of Object.entries(receiptSeal.protected_choices)) {
        const matches = lifecycleBlockEffectsByUid.get(uid) ?? [];
        const preconditions = receiptSeal.preconditions.filter(
            (item) =>
                item.kind === 'row' &&
                item.target_type === 'schedule_block' &&
                item.uid === uid
        );
        if (preconditions.length !== 1) invalidApplyReceipt();
        if (choice === 'keep') {
            if (matches.length !== 0) invalidApplyReceipt();
            continue;
        }
        if (
            choice !== 'cancel' ||
            matches.length !== 1 ||
            matches[0].type !== 'block_cancel' ||
            matches[0].condition === null ||
            preconditions[0].expected_version !== matches[0].expected_version
        ) {
            invalidApplyReceipt();
        }
    }
    const protectedChoiceUids = new Set(
        Object.keys(receiptSeal.protected_choices)
    );
    for (const precondition of receiptSeal.preconditions) {
        if (
            precondition.kind !== 'row' ||
            precondition.target_type !== 'schedule_block' ||
            directBlockOperationUids.has(precondition.uid) ||
            protectedChoiceUids.has(precondition.uid)
        ) {
            continue;
        }
        const matches = lifecycleBlockEffectsByUid.get(precondition.uid) ?? [];
        if (
            matches.length !== 1 ||
            !['block_cancel', 'block_retained'].includes(matches[0].type) ||
            matches[0].condition !== null ||
            matches[0].expected_version !== precondition.expected_version
        ) {
            invalidApplyReceipt();
        }
    }
    for (const operation of operations.values()) {
        if (
            operationGuaranteesEffect(operation) &&
            !matchedPrimaryOperationKeys.has(
                `${operation.type}\u0000${operation.uid}`
            )
        ) {
            invalidApplyReceipt();
        }
    }
    for (const operation of contractOperations) {
        if (!operationGuaranteesEffect(operation)) continue;
        const uid = operation.task_uid ?? operation.note_uid ?? operation.uid;
        const matches = effects.filter(
            (effect) =>
                effect.type === operation.type &&
                effect.uid === uid &&
                (operation.expected_revision === undefined ||
                    effect.expected_revision === operation.expected_revision)
        );
        if (matches.length !== 1) invalidApplyReceipt();
    }
}

function assertApplyReceiptTerminal({
    response,
    effects,
    expectedRequestId,
    ownerUid,
    receiptSeal,
}) {
    let safeResponse;
    let safeEffects;
    try {
        safeResponse = JSON.parse(canonicalize(response));
        safeEffects = JSON.parse(canonicalize(effects));
    } catch (_error) {
        invalidApplyReceipt();
    }
    if (
        !hasExactKeys(safeResponse, APPLY_RESPONSE_KEYS) ||
        safeResponse.contract_version !== 1 ||
        !UUID_V4.test(safeResponse.request_id ?? '') ||
        safeResponse.request_id !== expectedRequestId ||
        !(
            safeResponse.context_etag === null ||
            SHA256.test(safeResponse.context_etag ?? '')
        ) ||
        !Array.isArray(safeResponse.effects) ||
        !Array.isArray(safeEffects)
    ) {
        invalidApplyReceipt();
    }
    const receiptHasNullContext =
        receiptSeal?.context_from === null &&
        receiptSeal?.context_to === null &&
        receiptSeal?.context_etag === null;
    const receiptHasRangedContext =
        typeof receiptSeal?.context_from === 'string' &&
        typeof receiptSeal?.context_to === 'string' &&
        SHA256.test(receiptSeal?.context_etag ?? '');
    if (
        (!receiptHasNullContext && !receiptHasRangedContext) ||
        receiptHasNullContext !== (safeResponse.context_etag === null)
    ) {
        invalidApplyReceipt();
    }
    validateTerminalEffects(safeEffects);
    assertTerminalCorrelatesWithReceipt(safeEffects, receiptSeal, ownerUid);
    if (canonicalize(safeResponse.effects) !== canonicalize(safeEffects)) {
        invalidApplyReceipt();
    }
    return deepFreeze(safeResponse);
}

async function dispatchPlannerEffects({
    principal,
    current,
    normalized,
    transaction,
    transactionNowMs,
}) {
    validateContractProtectedChoices({
        effects: current.effects,
        protectedOptions: current.protectedOptions,
        protectedChoices: normalized.protected_choices,
    });
    const selectedFoundation = selectProtectedEffects({
        effects: current.effects.filter((effect) => !isContractEffect(effect)),
        protectedOptions: {},
        protectedChoices: {},
    });
    const selectedContracts = current.effects
        .filter(isContractEffect)
        .filter((effect) => effect.type !== 'block_retained')
        .filter(
            (effect) =>
                effect.condition == null ||
                normalized.protected_choices[effect.uid] === 'cancel'
        );
    const selected = sortEffects([...selectedFoundation, ...selectedContracts]);
    await assertFinalSchedule({
        ownerUserId: principal.userId,
        effects: selected,
        contractState: current.contractState,
        transaction,
    });
    const materialized = materializeApplyTimestamps({
        effects: selected,
        transactionNowMs,
    });
    const scopePrepareRank = Object.freeze({ area: 0, goal: 1, project: 2 });
    const scopeRank = Object.freeze({ project: 0, goal: 1, area: 2 });
    const phase = (effect) => {
        if (effect.type === 'settings_replace') return 0;
        if (effect.type.startsWith('agreement_')) return 1;
        if (
            effect.type === 'scope_create' ||
            (effect.type === 'scope_lifecycle' &&
                effect.after.archived_at === null)
        )
            return 2;
        if (effect.type === 'scope_update') return 3;
        if (effect.type === 'task_create') return 4;
        if (effect.target_type === 'schedule_block') return 5;
        if (
            ['task', 'recurring_occurrence', 'inbox_item'].includes(
                effect.target_type
            )
        )
            return 6;
        if (effect.type === 'scope_lifecycle') return 7;
        throw new PlannerError(422, 'UNKNOWN_OPERATION');
    };
    const dispatchOrder = [...materialized].sort(
        (left, right) =>
            phase(left) - phase(right) ||
            (phase(left) === 2
                ? scopePrepareRank[left.target_type] -
                  scopePrepareRank[right.target_type]
                : 0) ||
            (phase(left) === 7
                ? scopeRank[left.target_type] - scopeRank[right.target_type]
                : 0) ||
            (current.contractState.effectOrder.get(
                [left.target_type, left.uid, left.type].join('\u0000')
            ) ?? Number.MAX_SAFE_INTEGER) -
                (current.contractState.effectOrder.get(
                    [right.target_type, right.uid, right.type].join('\u0000')
                ) ?? Number.MAX_SAFE_INTEGER) ||
            compareText(left.uid, right.uid) ||
            compareText(left.type, right.type)
    );
    const appliedByKey = new Map();
    for (const effect of dispatchOrder) {
        let applied = effect;
        if (isContractEffect(effect)) {
            applied = await applyContractEffect({
                actor: principal,
                effect,
                state: current.contractState,
                transaction,
                transactionNowMs,
            });
        } else if (
            effect.target_type === 'task' ||
            effect.type === 'block_cancel'
        ) {
            await applyTaskEffects({
                effects: [effect],
                actor: principal,
                transaction,
            });
        } else if (effect.target_type === 'schedule_block') {
            await applyBlockEffect({ effect, actor: principal, transaction });
        } else {
            throw new PlannerError(422, 'UNKNOWN_OPERATION');
        }
        const appliedEffect = applied?.type === effect.type ? applied : effect;
        current.contractState.operationIndex =
            current.contractState.effectOrder.get(
                [effect.target_type, effect.uid, effect.type].join('\u0000')
            ) ?? current.contractState.operationIndex;
        const stateEffect = appliedEffect.condition
            ? { ...appliedEffect, condition: null }
            : appliedEffect;
        advanceProgressivePlannerState({
            state: current.contractState,
            actor: principal,
            operation: { type: '__apply' },
            effects: [stateEffect],
        });
        appliedByKey.set(
            [effect.target_type, effect.uid, effect.type].join('\u0000'),
            appliedEffect
        );
    }
    const terminalMaterialized = sortEffects([
        ...materialized,
        ...materializeApplyTimestamps({
            effects: current.effects.filter(
                (effect) => effect.type === 'block_retained'
            ),
            transactionNowMs,
        }),
    ]);
    const terminalEffects = terminalMaterialized.map(
        (effect) =>
            appliedByKey.get(
                [effect.target_type, effect.uid, effect.type].join('\u0000')
            ) ?? effect
    );
    return terminalEffects;
}

async function applyPlannerChanges({ actor, envelope }) {
    const principal = assertServiceActor(actor);
    const safeEnvelope = snapshotEnvelope(envelope);
    const requestId = safeEnvelope.request_id;
    delete safeEnvelope.request_id;
    const neutralNormalized = normalizePlannerApplyEnvelopeForReceiptLookup(
        safeEnvelope,
        {
            actorKind: principal.kind,
            headerRequestId: requestId,
            ownerTimeZone: principal.ownerTimeZone,
        }
    );

    return withImmediateTransaction(
        sequelize,
        async ({ transaction, transactionNowMs }) => {
            const receipt = await findReceipt({
                actorUserId: principal.userId,
                requestId: neutralNormalized.request_id,
                transaction,
            });
            if (receipt) {
                const incomingReceiptSeal = buildIncomingReplaySeal({
                    receipt,
                    normalized: neutralNormalized,
                    actor: principal,
                });
                const replay = assertReplayOrConflict({
                    receipt,
                    incomingReceiptSeal,
                });
                return assertApplyReceiptTerminal({
                    response: replay.response,
                    effects: replay.effects,
                    expectedRequestId: neutralNormalized.request_id,
                    ownerUid: principal.ownerUid,
                    receiptSeal: incomingReceiptSeal,
                });
            }

            const normalized = normalizePlannerEnvelope(safeEnvelope, {
                mode: 'apply',
                actorKind: principal.kind,
                headerRequestId: requestId,
                ownerTimeZone: principal.ownerTimeZone,
            });

            const current = await buildCurrentPreview({
                actor: principal,
                normalized,
                transaction,
                transactionNowMs,
            });
            if (
                current.previewHash !== normalized.preview_hash ||
                current.impactHash !== normalized.impact_hash
            ) {
                throw new PlannerError(409, 'PREVIEW_CHANGED');
            }
            const terminalEffects = await dispatchPlannerEffects({
                principal,
                current,
                normalized,
                transaction,
                transactionNowMs,
            });
            deepFreeze(terminalEffects);

            const settingsEffect = terminalEffects.find(
                (effect) => effect.type === 'settings_replace'
            );
            const contextActor = settingsEffect
                ? { ...principal, ownerTimeZone: settingsEffect.after.timezone }
                : principal;
            const currentContext =
                normalized.context_from === null
                    ? null
                    : await getPlannerContext({
                          actor: contextActor,
                          from: normalized.context_from,
                          to: normalized.context_to,
                          query: null,
                          includeArchived: false,
                          transaction,
                      });
            const receiptSeal = buildApplyReceiptSeal({
                contract_version: 1,
                request_id: normalized.request_id,
                actor_kind: principal.kind,
                principal_record_id:
                    principal.kind === 'ui'
                        ? principal.ownerUid
                        : String(principal.apiTokenId),
                context_from: normalized.context_from,
                context_to: normalized.context_to,
                context_etag: normalized.context_etag,
                preview_hash: normalized.preview_hash,
                impact_hash: normalized.impact_hash,
                normalized_operations: normalized.operations,
                preconditions: current.preconditions,
                protected_choices: normalized.protected_choices,
            });
            const response = deepFreeze({
                contract_version: 1,
                request_id: normalized.request_id,
                effects: terminalEffects,
                context_etag: currentContext?.context_etag ?? null,
            });
            assertApplyReceiptTerminal({
                response,
                effects: terminalEffects,
                expectedRequestId: normalized.request_id,
                ownerUid: principal.ownerUid,
                receiptSeal,
            });
            await createReceipt({
                actorUserId: principal.userId,
                targetUserId: principal.userId,
                requestId: normalized.request_id,
                receiptSeal,
                terminalResponse: response,
                terminalEffects,
                transactionNowMs,
                transaction,
            });
            return response;
        }
    );
}

module.exports = {
    assertFinalSchedule,
    previewPlannerChanges,
    applyPlannerChanges,
};

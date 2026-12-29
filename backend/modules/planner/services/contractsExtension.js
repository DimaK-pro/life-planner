'use strict';

const { PlannerError } = require('../domain/errors');
const { computeScopeEtag, assertBottomUpBatch } = require('../domain/scopes');
const { previewSettingsAndAgreementEffects } = require('./previewService');
const {
    previewProgressiveSettingsOperation,
    applyCoalescedSettings,
} = require('./settingsService');
const { applyAgreementEffect } = require('./agreementService');
const {
    findOwnedScope,
    previewScopeMutation,
    previewScopeLifecycle,
    applyScopeEffect,
} = require('./scopeService');
const {
    createRecurrenceSnapshotContext,
    previewRecurrenceChange,
    applyRecurrenceChange,
} = require('./recurrenceService');
const {
    createProgressivePlannerState,
    assertOperationReferencesAvailable,
    advanceProgressivePlannerState,
    buildLifecycleImpact,
    collectOpenDescendantUids,
    validateProtectedChoices,
    previewTaskLifecycle,
    applyLifecycleEffects,
} = require('./lifecycleService');

const {
    previewOccurrenceComplete,
    applyOccurrenceComplete,
    previewInboxCapture,
    applyInboxCapture,
} = require('./pilotActions');

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const CONTRACT_OPERATION_TYPES = new Set([
    'day_constraints',
    'planning_settings',
    'agreement_ensure',
    'agreement_update',
    'scope_create',
    'scope_update',
    'scope_lifecycle',
    'recurrence_change',
    'task_lifecycle',
    'occurrence_complete',
    'inbox_capture',
]);
const CONTRACT_EFFECT_TYPES = new Set([
    'settings_replace',
    'agreement_ensure',
    'agreement_update',
    'scope_create',
    'scope_update',
    'scope_lifecycle',
    'recurrence_change',
    'task_lifecycle',
    'occurrence_complete',
    'inbox_capture',
]);
const CONTRACT_TERMINAL_EFFECT_KEYS = Object.freeze({
    occurrence_complete: [['type', 'target_type', 'uid', 'expected_revision', 'before', 'after']],
    inbox_capture: [['type', 'target_type', 'uid', 'before', 'after']],
    settings_replace: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_etag',
            'before',
            'after',
        ]),
    ]),
    agreement_ensure: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_absent',
            'before',
            'after',
        ]),
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_absent',
            'before',
            'after',
            'expected_settings_etag',
        ]),
    ]),
    agreement_update: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_etag',
            'before',
            'after',
        ]),
    ]),
    scope_create: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_absent',
            'before',
            'after',
        ]),
    ]),
    scope_update: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_etag',
            'before',
            'after',
        ]),
    ]),
    scope_lifecycle: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_etag',
            'before',
            'after',
        ]),
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_etag',
            'before',
            'after',
            'required_protected_choice_uids',
        ]),
    ]),
    recurrence_change: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'action',
            'expected_revision',
            'before',
            'after',
        ]),
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_revision',
            'before',
            'after',
            'condition',
        ]),
    ]),
    task_lifecycle: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_revision',
            'before',
            'after',
            'condition',
        ]),
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'expected_revision',
            'before',
            'after',
            'condition',
            'open_descendant_uids',
        ]),
    ]),
    block_retained: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'lifecycle_impact',
            'uid',
            'task_uid',
            'expected_version',
            'before',
            'after',
            'reason',
            'condition',
        ]),
    ]),
    block_cancel: Object.freeze([
        Object.freeze([
            'type',
            'target_type',
            'uid',
            'lifecycle_impact',
            'task_uid',
            'expected_version',
            'before',
            'after',
            'condition',
        ]),
    ]),
});
const SHA256_HEX = /^[0-9a-f]{64}$/;
const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UUID_EFFECT_TYPES = new Set([
    'agreement_ensure',
    'scope_create',
    'block_retained',
    'block_cancel',
]);
const CONTRACT_EFFECT_TARGETS = Object.freeze({
    occurrence_complete: ['recurring_occurrence'],
    inbox_capture: ['inbox_item'],
    settings_replace: Object.freeze(['settings']),
    agreement_ensure: Object.freeze(['agreement']),
    agreement_update: Object.freeze(['agreement']),
    scope_create: Object.freeze(['area', 'goal', 'project']),
    scope_update: Object.freeze(['area', 'goal', 'project']),
    scope_lifecycle: Object.freeze(['area', 'goal', 'project']),
    recurrence_change: Object.freeze(['task']),
    task_lifecycle: Object.freeze(['task']),
    block_retained: Object.freeze(['schedule_block']),
    block_cancel: Object.freeze(['schedule_block']),
});

function isContractOperation(operation) {
    return CONTRACT_OPERATION_TYPES.has(operation.type);
}

function isContractEffect(effect) {
    return (
        effect !== null &&
        typeof effect === 'object' &&
        !Array.isArray(effect) &&
        (CONTRACT_EFFECT_TYPES.has(effect.type) ||
            (['block_cancel', 'block_retained'].includes(effect.type) &&
                effect.lifecycle_impact === true))
    );
}

function invalidApplyReceipt() {
    throw new PlannerError(500, 'INVALID_APPLY_RECEIPT');
}

function exactOwnKeys(value, expected) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).length === expected.length &&
        expected.every((key) => Object.hasOwn(value, key))
    );
}

function validReceiptState(value, nullable = false) {
    return (
        (nullable && value === null) ||
        (value !== null && typeof value === 'object' && !Array.isArray(value))
    );
}

function validPositiveCas(value) {
    return (
        Number.isSafeInteger(value) &&
        value > 0 &&
        value < Number.MAX_SAFE_INTEGER
    );
}

function validPersistedUid(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 255;
}

function validSortedUidArray(value, validateUid) {
    return (
        Array.isArray(value) &&
        value.every(validateUid) &&
        new Set(value).size === value.length &&
        value.every((uid, index) => index === 0 || value[index - 1] < uid)
    );
}

function assertContractTerminalEffect(effect) {
    const variants = effect && CONTRACT_TERMINAL_EFFECT_KEYS[effect.type];
    if (
        !variants ||
        !variants.some((keys) => exactOwnKeys(effect, keys)) ||
        !CONTRACT_EFFECT_TARGETS[effect.type]?.includes(effect.target_type) ||
        !(UUID_EFFECT_TYPES.has(effect.type)
            ? UUID_V4.test(effect.uid ?? '')
            : validPersistedUid(effect.uid)) ||
        !validReceiptState(effect.before, true) ||
        !validReceiptState(effect.after)
    )
        invalidApplyReceipt();
    const permitsNullBefore =
        effect.type === 'inbox_capture' ||
        effect.type === 'scope_create' ||
        (effect.type === 'agreement_ensure' && effect.expected_absent === true);
    if (effect.before === null && !permitsNullBefore) invalidApplyReceipt();
    for (const key of ['expected_etag', 'expected_settings_etag']) {
        if (Object.hasOwn(effect, key) && !SHA256_HEX.test(effect[key] ?? ''))
            invalidApplyReceipt();
    }
    for (const key of ['expected_revision', 'expected_version']) {
        if (Object.hasOwn(effect, key) && !validPositiveCas(effect[key]))
            invalidApplyReceipt();
    }
    if (
        Object.hasOwn(effect, 'expected_absent') &&
        typeof effect.expected_absent !== 'boolean'
    )
        invalidApplyReceipt();
    if (effect.type === 'occurrence_complete') {
        if (!exactOwnKeys(effect.before, ['local_date', 'completed']) ||
            !exactOwnKeys(effect.after, ['local_date', 'completed']) ||
            effect.before.local_date !== effect.after.local_date ||
            !/^\d{4}-\d{2}-\d{2}$/.test(effect.after.local_date) ||
            effect.before.completed !== false || effect.after.completed !== true)
            invalidApplyReceipt();
    }
    if (effect.type === 'inbox_capture' &&
        (effect.before !== null || !UUID_V4.test(effect.uid) ||
         !exactOwnKeys(effect.after, ['title', 'content']) ||
         typeof effect.after.title !== 'string' || typeof effect.after.content !== 'string'))
        invalidApplyReceipt();
    if (effect.type === 'agreement_ensure') {
        if (
            (effect.expected_absent === true) !== (effect.before === null) ||
            (effect.expected_absent === true) !==
                Object.hasOwn(effect, 'expected_settings_etag')
        )
            invalidApplyReceipt();
    }
    if (
        effect.type === 'scope_create' &&
        (effect.expected_absent !== true || effect.before !== null)
    )
        invalidApplyReceipt();
    if (
        effect.type === 'recurrence_change' &&
        Object.hasOwn(effect, 'action') &&
        !['set', 'stop'].includes(effect.action)
    )
        invalidApplyReceipt();
    if (
        Object.hasOwn(effect, 'required_protected_choice_uids') &&
        !validSortedUidArray(effect.required_protected_choice_uids, (uid) =>
            UUID_V4.test(uid)
        )
    )
        invalidApplyReceipt();
    if (
        Object.hasOwn(effect, 'open_descendant_uids') &&
        !validSortedUidArray(effect.open_descendant_uids, validPersistedUid)
    )
        invalidApplyReceipt();
    if (effect.type === 'task_lifecycle' && effect.condition !== null)
        invalidApplyReceipt();
    if (
        effect.type === 'recurrence_change' &&
        Object.hasOwn(effect, 'condition') &&
        effect.condition !== null
    )
        invalidApplyReceipt();
    if (
        effect.type === 'block_retained' &&
        (effect.lifecycle_impact !== true ||
            effect.reason !== 'locked' ||
            effect.condition !== null ||
            !validPersistedUid(effect.task_uid))
    )
        invalidApplyReceipt();
    if (effect.type === 'block_cancel') {
        if (
            effect.lifecycle_impact !== true ||
            !validPersistedUid(effect.task_uid)
        )
            invalidApplyReceipt();
        if (
            effect.condition !== null &&
            (!exactOwnKeys(effect.condition, ['choice_key', 'equals']) ||
                effect.condition.choice_key !== effect.uid ||
                effect.condition.equals !== 'cancel')
        )
            invalidApplyReceipt();
    }
}

function assertPlannerJson(value, path = '$') {
    if (value instanceof Date)
        throw new PlannerError(500, 'NON_CANONICAL_EFFECT', { path });
    if (value === null || ['string', 'boolean'].includes(typeof value)) return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (Array.isArray(value)) {
        value.forEach((child, index) =>
            assertPlannerJson(child, `${path}[${index}]`)
        );
        return;
    }
    if (!value || Object.getPrototypeOf(value) !== Object.prototype)
        throw new PlannerError(500, 'NON_CANONICAL_EFFECT', { path });
    for (const [key, child] of Object.entries(value))
        assertPlannerJson(child, `${path}.${key}`);
}

async function previewContractEffects({
    actor,
    operations,
    transaction,
    transactionNowMs,
}) {
    assertBottomUpBatch(operations);
    const state = await createProgressivePlannerState({
        actor,
        operations,
        transaction,
    });
    state.recurrenceContext = createRecurrenceSnapshotContext({
        actor,
        transactionNowMs,
    });
    return Object.freeze({ state });
}

async function finalizeContractEffects({
    actor,
    operations,
    state,
    transaction,
}) {
    const effects = await previewSettingsAndAgreementEffects({
        actor,
        operations,
        transaction,
        settingsPreimage: state.settingsPreimage,
        normalizedSettingsOperations: state.normalizedSettingsOperations,
        settingsRefs: state.settingsRefs,
    });
    effects.forEach((effect) => assertPlannerJson(effect));
    return Object.freeze(effects);
}

async function finalizeLifecycleWarnings({
    actor,
    effects,
    state,
    transaction,
}) {
    const output = [];
    for (const effect of effects) {
        if (
            effect.target_type === 'task' &&
            effect.type === 'task_lifecycle' &&
            Object.hasOwn(effect, 'open_descendant_uids')
        ) {
            output.push(
                Object.freeze({
                    ...effect,
                    open_descendant_uids: await collectOpenDescendantUids({
                        actor,
                        taskUid: effect.uid,
                        state,
                        transaction,
                    }),
                })
            );
        } else output.push(effect);
    }
    return Object.freeze(output);
}

async function previewContractOperation({
    actor,
    operation,
    state,
    transaction,
    transactionNowMs,
}) {
    assertOperationReferencesAvailable({ state, operation });
    if (['day_constraints', 'planning_settings'].includes(operation.type)) {
        previewProgressiveSettingsOperation({ actor, operation, state });
        return Object.freeze({
            effects: Object.freeze([]),
            protectedOptions: Object.freeze({}),
        });
    }
    if (['agreement_ensure', 'agreement_update'].includes(operation.type)) {
        return Object.freeze({
            effects: Object.freeze([]),
            protectedOptions: Object.freeze({}),
        });
    }
    let effects = [];
    let protectedOptions = {};
    if (['scope_create', 'scope_update'].includes(operation.type)) {
        const effect = await previewScopeMutation({
            actor,
            operation,
            state,
            transaction,
        });
        if (effect) effects.push(effect);
    } else if (operation.type === 'scope_lifecycle') {
        const effect = await previewScopeLifecycle({
            actor,
            operation,
            state,
            transaction,
            transactionNowMs,
        });
        if (effect) effects.push(effect);
    } else if (operation.type === 'occurrence_complete') {
        const effect = await previewOccurrenceComplete({
            actor, operation, transaction, transactionNowMs,
        });
        if (effect) effects.push(effect);
    } else if (operation.type === 'inbox_capture') {
        const effect = await previewInboxCapture({ actor, operation, transaction });
        if (effect) effects.push(effect);
    } else if (operation.type === 'recurrence_change') {
        const effect = await previewRecurrenceChange({
            actor,
            operation,
            state,
            transaction,
            transactionNowMs,
            recurrenceContext: state.recurrenceContext,
        });
        if (effect) effects.push(effect);
        const taskEffect = effects.find(
            (candidate) => candidate.target_type === 'task'
        );
        if (
            operation.action === 'stop' &&
            taskEffect &&
            !state.lifecycleImpactedTaskUids.has(taskEffect.uid)
        ) {
            const impact = await buildLifecycleImpact({
                actor,
                operations: [operation],
                state,
                transactionNowMs,
                transaction,
            });
            effects.push(...impact.effects);
            protectedOptions = impact.protected_options;
            state.lifecycleImpactedTaskUids.add(taskEffect.uid);
        }
    } else if (operation.type === 'task_lifecycle') {
        effects.push(
            ...(await previewTaskLifecycle({
                actor,
                operation,
                state,
                transaction,
                transactionNowMs,
            }))
        );
        const taskEffect = effects.find(
            (candidate) => candidate.target_type === 'task'
        );
        if (
            taskEffect &&
            !state.lifecycleImpactedTaskUids.has(taskEffect.uid)
        ) {
            const impact = await buildLifecycleImpact({
                actor,
                operations: [operation],
                state,
                transactionNowMs,
                transaction,
            });
            effects.push(...impact.effects);
            protectedOptions = impact.protected_options;
            state.lifecycleImpactedTaskUids.add(taskEffect.uid);
        }
    } else {
        throw new PlannerError(422, 'UNKNOWN_OPERATION');
    }
    effects.forEach((effect) => assertPlannerJson(effect));
    return Object.freeze({
        effects: Object.freeze(effects),
        protectedOptions: Object.freeze(protectedOptions),
    });
}

async function existingScopePrecondition({
    actor,
    scopeType,
    uid,
    state,
    transaction,
}) {
    let row;
    try {
        row = await findOwnedScope(actor.userId, scopeType, uid, transaction);
    } catch (error) {
        if (error.code !== 'NOT_FOUND') throw error;
        const created = state.scopes[scopeType].get(uid);
        if (created && created.expected_absent === true) return null;
        throw new PlannerError(404, 'SCOPE_NOT_FOUND');
    }
    return Object.freeze({
        kind: 'row',
        target_type: scopeType,
        uid,
        expected_etag: computeScopeEtag({
            ownerUid: actor.ownerUid,
            scopeType,
            row,
        }),
    });
}

// Task 12 slices this composed precondition function byte-for-byte.
// prettier-ignore
async function collectContractPreconditions({ actor, operations, effects, state,
    transaction }) {
    const byKey = new Map();
    const add = (item) => {
        const key = [
            item.kind,
            item.target_type ?? '',
            item.uid ?? item.owner_uid,
        ].join('\u0000');
        const prior = byKey.get(key);
        if (prior && JSON.stringify(prior) !== JSON.stringify(item))
            throw new PlannerError(409, 'INCOMPLETE_PRECONDITIONS');
        byKey.set(key, Object.freeze(item));
    };
    for (const operation of operations) {
        // Task 12 verifies no-op scope CAS ownership byte-for-byte.
        // prettier-ignore
        if (operation.type === 'scope_lifecycle') add({ kind: 'row',
            target_type: operation.scope_type, uid: operation.uid,
            expected_etag: operation.expected_etag });
    }
    for (const effect of effects) {
        if (!isContractEffect(effect)) continue;
        if (effect.type === 'settings_replace')
            add({
                kind: 'settings',
                owner_uid: effect.uid,
                expected_settings_etag: effect.expected_etag,
            });
        else if (effect.type === 'agreement_update')
            add({
                kind: 'note',
                uid: effect.uid,
                expected_note_etag: effect.expected_etag,
            });
        else if (effect.type === 'agreement_ensure') {
            add(
                effect.expected_absent === true
                    ? {
                          kind: 'row',
                          target_type: 'note',
                          uid: effect.uid,
                          expected_absent: true,
                      }
                    : {
                          kind: 'note',
                          uid: effect.uid,
                          expected_note_etag: effect.before.etag,
                      }
            );
        } else if (
            ['scope_create', 'scope_update', 'scope_lifecycle'].includes(
                effect.type
            )
        )
            add({
                kind: 'row',
                target_type: effect.target_type,
                uid: effect.uid,
                ...(effect.expected_absent === true
                    ? { expected_absent: true }
                    : { expected_etag: effect.expected_etag }),
            });
        else if (effect.target_type === 'schedule_block')
            add({
                kind: 'row',
                target_type: 'schedule_block',
                uid: effect.uid,
                expected_version: effect.expected_version,
            });
    }
    const createdScopeKeys = new Set(
        operations
            .filter(({ type }) => type === 'scope_create')
            .map(({ scope_type, uid }) => `${scope_type}\u0000${uid}`)
    );
    for (const operation of operations) {
        for (const [field, scopeType] of [
            ['area_uid', 'area'],
            ['goal_uid', 'goal'],
            ['project_uid', 'project'],
        ]) {
            const uid = operation[field];
            if (!uid || createdScopeKeys.has(`${scopeType}\u0000${uid}`))
                continue;
            const item = await existingScopePrecondition({
                actor,
                scopeType,
                uid,
                state,
                transaction,
            });
            if (item) add(item);
        }
    }
    return Object.freeze(
        [...byKey.values()].sort((left, right) => {
            const a = [
                left.kind,
                left.target_type ?? '',
                left.uid ?? left.owner_uid,
            ].join('\u0000');
            const b = [
                right.kind,
                right.target_type ?? '',
                right.uid ?? right.owner_uid,
            ].join('\u0000');
            return compareText(a, b);
        })
    );
}

function validateContractProtectedChoices({
    effects,
    protectedOptions,
    protectedChoices,
}) {
    const impact = {
        impacts: effects
            .filter(
                ({ type }) =>
                    type === 'block_retained' || type === 'block_cancel'
            )
            .map((effect) => ({
                uid: effect.uid,
                lock_policy: effect.before.lock_policy,
            })),
    };
    validateProtectedChoices({ impact, protectedOptions, protectedChoices });
    for (const effect of effects.filter(
        ({ type }) => type === 'scope_lifecycle'
    )) {
        for (const uid of effect.required_protected_choice_uids || []) {
            if (protectedChoices?.[uid] !== 'cancel') {
                throw new PlannerError(422, 'SCOPE_NOT_EMPTY', {
                    conditional_block_uids: [uid],
                });
            }
        }
    }
}

async function applyContractEffect({
    actor,
    effect,
    state,
    transaction,
    transactionNowMs,
}) {
    if (effect.type === 'block_retained') return effect;
    if (effect.type === 'settings_replace')
        return applyCoalescedSettings({
            actor,
            effect,
            transaction,
            transactionNowMs,
        });
    if (
        effect.type === 'agreement_ensure' ||
        effect.type === 'agreement_update'
    )
        return applyAgreementEffect({
            actor,
            effect,
            transaction,
            transactionNowMs,
        });
    if (
        ['scope_create', 'scope_update', 'scope_lifecycle'].includes(
            effect.type
        )
    )
        return applyScopeEffect({
            actor,
            effect,
            state,
            transaction,
            transactionNowMs,
        });
    if (effect.type === 'occurrence_complete')
        return applyOccurrenceComplete({ actor, effect, transaction, transactionNowMs });
    if (effect.type === 'inbox_capture')
        return applyInboxCapture({ actor, effect, transaction });
    if (effect.type === 'recurrence_change')
        return applyRecurrenceChange({
            actor,
            effect,
            transaction,
            transactionNowMs,
            recurrenceContext: state.recurrenceContext,
        });
    if (
        effect.type === 'task_lifecycle' ||
        (effect.lifecycle_impact === true && effect.type === 'block_cancel')
    ) {
        const [applied] = await applyLifecycleEffects({
            actor,
            effects: [effect],
            state,
            transaction,
            transactionNowMs,
        });
        return applied;
    }
    throw new PlannerError(422, 'UNKNOWN_OPERATION');
}

module.exports = {
    CONTRACT_OPERATION_TYPES,
    CONTRACT_EFFECT_TYPES,
    CONTRACT_TERMINAL_EFFECT_KEYS,
    isContractOperation,
    isContractEffect,
    assertContractTerminalEffect,
    assertPlannerJson,
    previewContractEffects,
    finalizeContractEffects,
    finalizeLifecycleWarnings,
    previewContractOperation,
    assertOperationReferencesAvailable,
    advanceProgressivePlannerState,
    collectContractPreconditions,
    validateContractProtectedChoices,
    applyContractEffect,
};

'use strict';

const { Area, Goal, User } = require('../../../models');
const { PlannerError } = require('../domain/errors');
const {
    normalizeSettingsAggregate,
    computeSettingsEtag,
    validateDayConstraints,
    validatePlanningSettings,
    normalizeFinalSettings,
    coalesceSettingsOperations,
} = require('../domain/settings');
const {
    APPLY_TRANSACTION_TIME_V1,
    isApplyTransactionTimeV1,
    assertSymbolicEffectTimestamps,
} = require('../domain/effect-timestamps');

const jsonClone = (value) => JSON.parse(JSON.stringify(value));

function isIanaZone(value) {
    try {
        new Intl.DateTimeFormat('en', { timeZone: value }).format(0);
        return true;
    } catch (_error) {
        return false;
    }
}

async function normalizeSettingsOperations({ actor, operations, transaction }) {
    const [areas, goals] = await Promise.all([
        Area.findAll({ where: { user_id: actor.userId }, transaction }),
        Goal.findAll({ where: { user_id: actor.userId }, transaction }),
    ]);
    const areaRefs = new Map(
        areas.map((row) => [
            row.uid,
            {
                uid: row.uid,
                user_id: row.user_id,
                archived_at: row.archived_at,
            },
        ])
    );
    const goalRefs = new Map(
        goals.map((row) => [
            row.uid,
            {
                uid: row.uid,
                user_id: row.user_id,
                archived_at: row.archived_at,
                strategy_horizon_years: row.strategy_horizon_years,
            },
        ])
    );
    const refs = { areaRefs, goalRefs, ownerUserId: actor.userId, isIanaZone };
    return {
        normalized: operations.map((operation) =>
            operation.type === 'day_constraints'
                ? validateDayConstraints(operation, refs)
                : validatePlanningSettings(operation, refs)
        ),
        refs,
    };
}

const PROGRESSIVE_SETTINGS_FIELDS = Object.freeze([
    'timezone',
    'weekly_availability',
    'default_max_load_minutes',
    'today_override',
    'area_balance_targets',
    'goal_cadences',
    'weekly_rhythm',
    'active_mode',
]);

function rhythmAreaUids(rows) {
    return Array.isArray(rows)
        ? rows
              .map((row) => row?.primary_area_uid)
              .filter((uid) => typeof uid === 'string')
        : [];
}

function collectSettingsReferenceUids(lifePlanner) {
    const areaUids = new Set([
        ...Object.keys(lifePlanner?.area_balance_targets || {}),
        ...rhythmAreaUids(lifePlanner?.weekly_rhythm),
        ...rhythmAreaUids(lifePlanner?.today_override?.rhythm_override),
        ...rhythmAreaUids(lifePlanner?.active_mode?.rhythm_override),
    ]);
    const goalUids = new Set(Object.keys(lifePlanner?.goal_cadences || {}));
    return Object.freeze({
        areaUids: Object.freeze([...areaUids].sort()),
        goalUids: Object.freeze([...goalUids].sort()),
    });
}

function settingsRefsFromProgressiveState({ actor, state, lifePlanner }) {
    const { areaUids, goalUids } = collectSettingsReferenceUids(lifePlanner);
    const areaRefs = new Map(state.scopes.area);
    const goalRefs = new Map(state.scopes.goal);
    const ensure = (family, uid, refs) => {
        if (refs.has(uid)) return;
        const declaredAt = state.declaredAt.get(`${family}\u0000${uid}`);
        if (declaredAt !== undefined && declaredAt > state.operationIndex) {
            throw new PlannerError(422, 'INVALID_BATCH_ORDER', {
                family,
                uid,
                required_before_index: state.operationIndex,
            });
        }
        refs.set(uid, null);
    };
    areaUids.forEach((uid) => ensure('area', uid, areaRefs));
    goalUids.forEach((uid) => ensure('goal', uid, goalRefs));
    return { areaRefs, goalRefs, ownerUserId: actor.userId, isIanaZone };
}

function previewProgressiveSettingsOperation({ actor, operation, state }) {
    if (!['day_constraints', 'planning_settings'].includes(operation.type)) {
        throw new PlannerError(422, 'UNKNOWN_OPERATION');
    }
    if (state.settingsOperationTypes.has(operation.type)) {
        throw new PlannerError(422, 'SETTINGS_CONFLICT');
    }
    if (
        state.settingsExpectedEtag !== null &&
        state.settingsExpectedEtag !== operation.expected_settings_etag
    ) {
        throw new PlannerError(422, 'SETTINGS_CONFLICT');
    }
    const expected = computeSettingsEtag(state.settingsPreimage);
    if (operation.expected_settings_etag !== expected) {
        throw new PlannerError(412, 'STALE_VERSION');
    }
    const candidate = jsonClone(state.settings);
    let candidateTimezone = state.settingsTimezone;
    for (const field of PROGRESSIVE_SETTINGS_FIELDS) {
        if (!Object.hasOwn(operation, field)) continue;
        if (field === 'timezone') candidateTimezone = operation[field];
        else candidate[field] = jsonClone(operation[field]);
    }
    const inputRefs = settingsRefsFromProgressiveState({
        actor,
        state,
        lifePlanner: candidate,
    });
    const normalized =
        operation.type === 'day_constraints'
            ? validateDayConstraints(operation, inputRefs)
            : validatePlanningSettings(operation, inputRefs);
    const normalizedCandidate = jsonClone(state.settings);
    for (const [field, value] of Object.entries(normalized)) {
        if (['type', 'expected_settings_etag'].includes(field)) continue;
        if (field === 'timezone') candidateTimezone = value;
        else normalizedCandidate[field] = jsonClone(value);
    }
    const finalRefs = settingsRefsFromProgressiveState({
        actor,
        state,
        lifePlanner: normalizedCandidate,
    });
    state.settings = normalizeFinalSettings({
        lifePlanner: normalizedCandidate,
        refs: finalRefs,
    });
    state.settingsTimezone = candidateTimezone;
    state.settingsRefs = finalRefs;
    state.normalizedSettingsOperations.push(normalized);
    state.settingsOperationTypes.add(operation.type);
    state.settingsExpectedEtag = operation.expected_settings_etag;
    return normalized;
}

async function previewCoalescedSettings({
    actor,
    operations,
    agreementEnsure = null,
    transaction,
    preimage = null,
    normalizedOperations = null,
    refs = null,
}) {
    if (
        !Array.isArray(operations) ||
        (agreementEnsure !== null &&
            agreementEnsure.type !== 'agreement_ensure')
    ) {
        throw new PlannerError(422, 'SETTINGS_CONFLICT');
    }
    if (operations.length === 0 && agreementEnsure === null) return null;
    let settingsPreimage = preimage;
    if (settingsPreimage === null) {
        const user = await User.findByPk(actor.userId, { transaction });
        if (!user) throw new PlannerError(404, 'OWNER_NOT_FOUND');
        settingsPreimage = {
            ownerUid: actor.ownerUid,
            timezone: user.timezone,
            lifePlanner: normalizeSettingsAggregate(user),
        };
    }
    const expectedEtags = new Set([
        ...operations.map(
            ({ expected_settings_etag }) => expected_settings_etag
        ),
        ...(agreementEnsure ? [agreementEnsure.expected_settings_etag] : []),
    ]);
    if (expectedEtags.size !== 1)
        throw new PlannerError(422, 'SETTINGS_CONFLICT');
    const expectedSettingsEtag = [...expectedEtags][0];
    if (expectedSettingsEtag !== computeSettingsEtag(settingsPreimage)) {
        throw new PlannerError(412, 'STALE_VERSION');
    }
    let normalized;
    let normalizedRefs;
    if (normalizedOperations === null) {
        const result =
            operations.length === 0
                ? { normalized: [], refs: null }
                : await normalizeSettingsOperations({
                      actor,
                      operations,
                      transaction,
                  });
        normalized = result.normalized;
        normalizedRefs = result.refs;
    } else {
        normalized = normalizedOperations;
        normalizedRefs = refs;
    }
    const after =
        normalized.length === 0
            ? {
                  timezone: settingsPreimage.timezone,
                  lifePlanner: jsonClone(settingsPreimage.lifePlanner),
              }
            : coalesceSettingsOperations(
                  normalized,
                  settingsPreimage,
                  normalizedRefs
              ).after;
    if (agreementEnsure) {
        if (agreementEnsure.expected_pointer_absent === true) {
            if (settingsPreimage.lifePlanner.agreements_note_uid !== null) {
                throw new PlannerError(412, 'STALE_VERSION');
            }
            after.lifePlanner.agreements_note_uid = agreementEnsure.note_uid;
        } else if (agreementEnsure.expected_pointer_absent === false) {
            if (
                settingsPreimage.lifePlanner.agreements_note_uid !==
                agreementEnsure.note_uid
            ) {
                throw new PlannerError(412, 'STALE_VERSION');
            }
        } else {
            throw new PlannerError(412, 'STALE_VERSION');
        }
    }
    if (
        normalized.length === 0 &&
        agreementEnsure?.expected_pointer_absent === false
    )
        return null;
    const replacesToday = normalized.some(
        (operation) =>
            operation.type === 'day_constraints' &&
            Object.hasOwn(operation, 'today_override')
    );
    const confirmedAt =
        replacesToday && after.lifePlanner.today_override
            ? APPLY_TRANSACTION_TIME_V1
            : (after.lifePlanner.today_override?.confirmed_at ?? null);
    const effect = {
        type: 'settings_replace',
        target_type: 'settings',
        uid: actor.ownerUid,
        expected_etag: expectedSettingsEtag,
        before: settingsPreimage,
        after: { ...after, confirmed_at: confirmedAt },
    };
    assertSymbolicEffectTimestamps([effect]);
    return effect;
}

async function applyCoalescedSettings({
    actor,
    effect,
    transaction,
    transactionNowMs,
}) {
    if (!Number.isSafeInteger(transactionNowMs))
        throw new PlannerError(500, 'TRANSACTION_CLOCK_REQUIRED');
    if (isApplyTransactionTimeV1(effect.after?.confirmed_at))
        throw new Error('UNMATERIALIZED_EFFECT');
    const user = await User.findByPk(actor.userId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
    });
    const current = {
        ownerUid: actor.ownerUid,
        timezone: user.timezone,
        lifePlanner: normalizeSettingsAggregate(user),
    };
    if (computeSettingsEtag(current) !== effect.expected_etag)
        throw new PlannerError(412, 'STALE_VERSION');
    const nextLifePlanner = structuredClone(effect.after.lifePlanner);
    if (nextLifePlanner.today_override)
        nextLifePlanner.today_override.confirmed_at = effect.after.confirmed_at;
    const nextUi = {
        ...(user.ui_settings || {}),
        life_planner: nextLifePlanner,
    };
    const [changed] = await User.update(
        { timezone: effect.after.timezone, ui_settings: nextUi },
        {
            where: { id: actor.userId, updated_at: user.updated_at },
            transaction,
        }
    );
    if (changed !== 1) throw new PlannerError(412, 'STALE_VERSION');
    return effect;
}

module.exports = {
    collectSettingsReferenceUids,
    settingsRefsFromProgressiveState,
    previewProgressiveSettingsOperation,
    previewCoalescedSettings,
    applyCoalescedSettings,
};

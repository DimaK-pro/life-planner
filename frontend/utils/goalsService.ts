import type { Goal } from '../entities/Goal';
import { handleAuthResponse } from './authUtils';
import { getApiPath } from '../config/paths';
import {
    afterScopeCommit,
    applyPreparedScopeOperations,
    assertScopeOwner,
    deepFreeze,
    goalScopeOperation,
    loadPlannerOwnerContext,
    prepareScopeOperations,
    ScopePreviewCancelled,
    type DeepReadonly,
    type PreparedScopeOperations,
    type GoalScopeDraft,
    type ScopeOwnerCommitted,
} from './scopePlannerAdapter';
import { materializeScopeEffect } from './plannerEffectMapper';
import {
    appendArchiveFilter,
    appendArchivePage,
    readArchiveJson,
    sliceArchiveRows,
    type ArchiveFilter,
    type ArchivePage,
} from './archiveFilter';
import {
    requestRouteOwnedPreparedScope,
    type ScopeStaleReconciler,
} from '../components/Planner/PreparedScopeRequestHost';
import { PlannerHttpError } from './plannerService';
import { getCurrentUser } from './userUtils';
export const fetchGoals = async (
    areaUid?: string,
    archive: ArchiveFilter = 'active',
    page?: ArchivePage
): Promise<Goal[]> => {
    const params = new URLSearchParams();
    if (areaUid) params.set('area_uid', areaUid);
    appendArchiveFilter(params, archive);
    appendArchivePage(params, page);
    const suffix = params.toString();
    const data = await readArchiveJson(`goals${suffix ? `?${suffix}` : ''}`);
    return sliceArchiveRows<Goal>(data?.goals, page);
};
const captureGoalOwner = () => {
    const owner = getCurrentUser();
    if (!owner?.uid) throw new Error('SCOPE_OWNER_REQUIRED');
    if (!owner.timezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
    return { uid: owner.uid, timezone: owner.timezone };
};
const checkGoalOwner = (owner: { uid: string; timezone: string }) => {
    assertScopeOwner(owner.uid);
    if (getCurrentUser()?.timezone !== owner.timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
};
export const fetchGoalByUid = async (
    uid: string,
    expectedOwnerUid?: string
): Promise<Goal> => {
    const owner = expectedOwnerUid
            ? {
                  uid: expectedOwnerUid,
                  timezone: getCurrentUser()?.timezone ?? '',
              }
            : null,
        check = () => {
            if (owner) checkGoalOwner(owner);
        };
    check();
    const response = await fetch(getApiPath(`goals/${uid}`), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
    });
    check();
    if (!owner) {
        await handleAuthResponse(response, 'Failed to fetch goal.');
        return (await response.json()).goal;
    }
    let data: any;
    try {
        data = await response.json();
    } catch (error) {
        check();
        if (response.ok) throw error;
    }
    check();
    if (!response.ok)
        throw new PlannerHttpError(
            response.status,
            data?.code ?? 'GOAL_READ_FAILED',
            'Unable to read goal',
            data?.details
        );
    return data.goal;
};
export const fetchPlannerGoalByUid = async (uid: string): Promise<Goal> => {
    const owner = captureGoalOwner();
    checkGoalOwner(owner);
    const row = (
        await loadPlannerOwnerContext(
            { type: 'goal', uid, archived: false },
            owner.uid
        )
    ).goals.find((goal) => goal.uid === uid);
    checkGoalOwner(owner);
    if (!row) throw new Error('GOAL_REFETCH_MISSING');
    const native = await fetchGoalByUid(uid, owner.uid);
    checkGoalOwner(owner);
    if (native.uid !== uid) throw new Error('GOAL_NATIVE_UID_MISMATCH');
    if (!Number.isSafeInteger(native.id))
        throw new Error('GOAL_NATIVE_ID_MISSING');
    const nativeAreaUid = native.area_uid ?? native.Area?.uid ?? null;
    if (nativeAreaUid !== (row.area_uid ?? null))
        throw new Error('GOAL_NATIVE_RELATION_MISMATCH');
    return { ...native, ...row } as unknown as Goal;
};
const own = <T extends object>(value: T, key: PropertyKey) =>
    Object.prototype.hasOwnProperty.call(value, key);
interface GoalTarget {
    readonly uid: string;
    readonly expectedEtag: string | null;
    readonly current: DeepReadonly<Goal> | null;
}
export interface PreparedGoalMutation extends PreparedScopeOperations {
    readonly target: GoalTarget;
}
const finishGoal = (
    base: PreparedScopeOperations,
    target: GoalTarget
): PreparedGoalMutation =>
    deepFreeze({
        ...base,
        target: structuredClone(target),
    }) as PreparedGoalMutation;
export async function prepareCreateGoal(
    data: Omit<GoalScopeDraft, 'uid'>
): Promise<PreparedGoalMutation> {
    const uid = crypto.randomUUID(),
        draft: GoalScopeDraft = {
            uid,
            title: data.title,
            why: data.why ?? null,
            horizon: data.horizon,
            strategy_horizon_years: data.strategy_horizon_years ?? null,
            target_date: data.target_date ?? null,
            area_uid: data.area_uid ?? null,
            color: data.color ?? null,
            status: data.status,
        };
    return finishGoal(
        await prepareScopeOperations([goalScopeOperation(null, draft)]),
        { uid, expectedEtag: null, current: null }
    );
}
export async function prepareUpdateGoal(
    input: Goal,
    data: Partial<GoalScopeDraft>
): Promise<PreparedGoalMutation> {
    if (!input.uid) throw new Error('GOAL_UID_REQUIRED');
    if (!input.scope_etag) throw new Error('DISPLAYED_GOAL_ETAG_REQUIRED');
    const current = deepFreeze(structuredClone(input)) as DeepReadonly<Goal>,
        draft: GoalScopeDraft = {
            uid: current.uid!,
            title: data.title ?? current.title,
            why: own(data, 'why') ? (data.why ?? null) : (current.why ?? null),
            horizon: data.horizon ?? current.horizon,
            strategy_horizon_years: own(data, 'strategy_horizon_years')
                ? (data.strategy_horizon_years ?? null)
                : (current.strategy_horizon_years ?? null),
            target_date: own(data, 'target_date')
                ? (data.target_date ?? null)
                : (current.target_date ?? null),
            area_uid: own(data, 'area_uid')
                ? (data.area_uid ?? null)
                : (current.area_uid ?? null),
            color: own(data, 'color')
                ? (data.color ?? null)
                : (current.color ?? null),
            status: data.status ?? current.status,
        };
    return finishGoal(
        await prepareScopeOperations([
            goalScopeOperation(current as Goal, draft),
        ]),
        { uid: current.uid!, expectedEtag: current.scope_etag!, current }
    );
}
export async function applyPreparedGoal(
    prepared: PreparedGoalMutation,
    choices: Record<string, 'keep' | 'cancel'>
): Promise<{ goal: Goal }> {
    const result = await applyPreparedScopeOperations(prepared, choices),
        target = prepared.target,
        reconcileExact = async () => {
            const goal = await fetchPlannerGoalByUid(target.uid);
            if (goal.uid !== target.uid)
                throw new Error('GOAL_COMMITTED_RECONCILIATION_MISMATCH');
            return { goal };
        };
    return afterScopeCommit(
        [target.uid],
        async () => ({
            goal: await materializeScopeEffect({
                result,
                target: 'goal',
                uid: target.uid,
                types: [
                    target.expectedEtag === null
                        ? 'scope_create'
                        : 'scope_update',
                ],
                expectedEtag: target.expectedEtag,
                current: target.current ? [target.current as Goal] : [],
                read: fetchPlannerGoalByUid,
            }),
        }),
        reconcileExact
    );
}
const committed = async (value: Promise<{ goal: Goal } | null>) => {
    const result = await value;
    if (!result) throw new ScopePreviewCancelled();
    return result;
};
type GoalRouteMounted = { readonly current: boolean };
export const createGoal = async (
    data: Omit<GoalScopeDraft, 'uid'>,
    mounted: GoalRouteMounted,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<{ goal: Goal }>
): Promise<{ goal: Goal }> =>
    committed(
        requestRouteOwnedPreparedScope({
            mounted,
            factory: () => prepareCreateGoal(data),
            apply: applyPreparedGoal,
            onStale,
            onCommitted,
            targetUids: (prepared) => [prepared.target.uid],
        })
    );
export const updateGoal = async (
    input: Goal | string,
    data: Partial<GoalScopeDraft>,
    mounted: GoalRouteMounted,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<{ goal: Goal }>
): Promise<{ goal: Goal }> =>
    committed(
        requestRouteOwnedPreparedScope({
            mounted,
            factory: async () =>
                prepareUpdateGoal(
                    typeof input === 'string'
                        ? await fetchPlannerGoalByUid(input)
                        : input,
                    data
                ),
            apply: applyPreparedGoal,
            onStale,
            onCommitted,
            targetUids: (prepared) => [prepared.target.uid],
        })
    );

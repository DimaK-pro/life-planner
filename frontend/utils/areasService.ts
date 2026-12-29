import {
    appendArchiveFilter,
    appendArchivePage,
    readArchiveJson,
    sliceArchiveRows,
    type ArchiveFilter,
    type ArchivePage,
} from './archiveFilter';
import { Area } from '../entities/Area';
import type { Goal } from '../entities/Goal';
import {
    ScopePreviewCancelled,
    afterScopeCommit,
    applyPreparedScopeOperations,
    areaWithGoalLinksOperations,
    deepFreeze,
    loadPlannerOwnerContext,
    prepareScopeOperations,
    type DeepReadonly,
    type PreparedScopeOperations,
    type AreaScopeDraft,
    type ScopeOwnerCommitted,
} from './scopePlannerAdapter';
import { materializeScopeEffect } from './plannerEffectMapper';
import {
    requestRouteOwnedPreparedScope,
    type ScopeStaleReconciler,
} from '../components/Planner/PreparedScopeRequestHost';

export const fetchAreas = async (
    archive: ArchiveFilter = 'active',
    page?: ArchivePage
): Promise<Area[]> => {
    const params = new URLSearchParams();
    appendArchiveFilter(params, archive);
    appendArchivePage(params, page);
    const suffix = params.toString();
    const data = await readArchiveJson(`areas${suffix ? `?${suffix}` : ''}`);
    return sliceArchiveRows<Area>(data, page);
};

export interface AreaSaveDraft extends Omit<AreaScopeDraft, 'uid'> {
    selectedGoalUids: string[];
}
const readAreaByUid = async (uid: string): Promise<Area> => {
    const row = (
        await loadPlannerOwnerContext({ type: 'area', uid, archived: false })
    ).areas.find((area) => area.uid === uid);
    if (!row) throw new Error('AREA_REFETCH_MISSING');
    return row;
};
interface AreaTarget {
    readonly uid: string;
    readonly expectedEtag: string | null;
    readonly current: DeepReadonly<Area> | null;
}
export interface PreparedAreaMutation extends PreparedScopeOperations {
    readonly target: AreaTarget;
}
const finishArea = (
    base: PreparedScopeOperations,
    target: AreaTarget
): PreparedAreaMutation =>
    deepFreeze({
        ...base,
        target: structuredClone(target),
    }) as PreparedAreaMutation;
export async function prepareCreateArea(
    data: AreaSaveDraft,
    goals: Goal[]
): Promise<PreparedAreaMutation> {
    const uid = crypto.randomUUID(),
        operations = areaWithGoalLinksOperations(
            null,
            {
                uid,
                name: data.name,
                description: data.description,
                color: data.color,
            },
            goals,
            data.selectedGoalUids
        );
    return finishArea(await prepareScopeOperations(operations), {
        uid,
        expectedEtag: null,
        current: null,
    });
}
export async function prepareUpdateArea(
    input: Area,
    data: AreaSaveDraft,
    displayedGoals: Goal[]
): Promise<PreparedAreaMutation> {
    if (!input.uid) throw new Error('AREA_UID_REQUIRED');
    if (!input.scope_etag) throw new Error('DISPLAYED_AREA_ETAG_REQUIRED');
    for (const goal of displayedGoals)
        if (!goal.uid || !goal.scope_etag)
            throw new Error('DISPLAYED_GOAL_ETAG_REQUIRED');
    const current = deepFreeze(structuredClone(input)) as DeepReadonly<Area>,
        goals = deepFreeze(
            structuredClone(displayedGoals)
        ) as readonly DeepReadonly<Goal>[],
        operations = areaWithGoalLinksOperations(
            current as Area,
            {
                uid: current.uid!,
                name: data.name,
                description: data.description,
                color: data.color,
            },
            goals as Goal[],
            data.selectedGoalUids
        );
    return finishArea(await prepareScopeOperations(operations), {
        uid: current.uid!,
        expectedEtag: current.scope_etag!,
        current,
    });
}
export async function applyPreparedArea(
    prepared: PreparedAreaMutation,
    choices: Record<string, 'keep' | 'cancel'>
): Promise<Area> {
    const result = await applyPreparedScopeOperations(prepared, choices),
        target = prepared.target,
        reconcileExact = async () => {
            const area = await readAreaByUid(target.uid);
            if (area.uid !== target.uid)
                throw new Error('AREA_COMMITTED_RECONCILIATION_MISMATCH');
            return area;
        };
    return afterScopeCommit(
        [target.uid],
        () =>
            materializeScopeEffect({
                result,
                target: 'area',
                uid: target.uid,
                types: [
                    target.expectedEtag === null
                        ? 'scope_create'
                        : 'scope_update',
                ],
                expectedEtag: target.expectedEtag,
                current: target.current ? [target.current as Area] : [],
                read: readAreaByUid,
            }),
        reconcileExact
    );
}
export const upsertAreasByUid = (
    rows: readonly Area[],
    saved: Area
): Area[] => {
    let seen = false;
    const next = rows.map((row) => {
        if (row.uid !== saved.uid) return row;
        seen = true;
        return { ...row, ...saved };
    });
    return seen ? next : [...next, saved];
};
const committed = async (value: Promise<Area | null>) => {
    const result = await value;
    if (!result) throw new ScopePreviewCancelled();
    return result;
};
type AreaRouteMounted = { readonly current: boolean };
export const createArea = (
    data: AreaSaveDraft,
    goals: Goal[],
    mounted: AreaRouteMounted,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<Area>
): Promise<Area> =>
    committed(
        requestRouteOwnedPreparedScope({
            mounted,
            factory: () => prepareCreateArea(data, goals),
            apply: applyPreparedArea,
            onStale,
            onCommitted,
            targetUids: (prepared) => [prepared.target.uid],
        })
    );
export const updateArea = (
    current: Area,
    data: AreaSaveDraft,
    goals: Goal[],
    mounted: AreaRouteMounted,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<Area>
): Promise<Area> =>
    committed(
        requestRouteOwnedPreparedScope({
            mounted,
            factory: () => prepareUpdateArea(current, data, goals),
            apply: applyPreparedArea,
            onStale,
            onCommitted,
            targetUids: (prepared) => [prepared.target.uid],
        })
    );

import {
    appendArchiveFilter,
    appendArchivePage,
    readArchiveJson,
    sliceArchiveRows,
    type ArchiveFilter,
    type ArchivePage,
} from './archiveFilter';
import type { Project } from '../entities/Project';
import { getDefaultHeaders } from './authUtils';
import { getApiPath } from '../config/paths';
import { PlannerHttpError } from './plannerService';
import {
    requestPreparedScope,
    type ScopeStaleReconciler,
} from '../components/Planner/PreparedScopeRequestHost';
export { ScopePreviewCancelled } from './scopePlannerAdapter';
async function readProjectJson(
    path: string,
    expectedOwnerUid?: string
): Promise<any> {
    const owner = expectedOwnerUid
            ? {
                  uid: expectedOwnerUid,
                  timezone: getCurrentUser()?.timezone ?? '',
              }
            : null,
        check = () => {
            if (owner) checkProjectOwner(owner);
        };
    check();
    const response = await fetch(getApiPath(path), {
        credentials: 'include',
        headers: getDefaultHeaders(),
    });
    check();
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
            data?.code ?? 'PROJECT_READ_FAILED',
            'Unable to read projects',
            data?.details
        );
    return data;
}
export const fetchProjects = async (
    stateFilter = 'all',
    areaFilter = '',
    archive: ArchiveFilter = 'active',
    page?: ArchivePage,
    expectedOwnerUid?: string
): Promise<Project[]> => {
    const params = new URLSearchParams();
    if (stateFilter !== 'all') params.set('state', stateFilter);
    if (areaFilter) params.set('area', areaFilter);
    appendArchiveFilter(params, archive);
    appendArchivePage(params, page);
    const suffix = params.toString(),
        path = `projects${suffix ? `?${suffix}` : ''}`;
    const data = expectedOwnerUid
        ? await readProjectJson(path, expectedOwnerUid)
        : await readArchiveJson(path);
    return sliceArchiveRows<Project>(
        Array.isArray(data) ? data : data?.projects,
        page
    );
};
export const fetchGroupedProjects = async (
    stateFilter = 'all',
    areaFilter = '',
    expectedOwnerUid?: string
): Promise<Record<string, Project[]>> => {
    const params = new URLSearchParams({ grouped: 'true' });
    if (stateFilter !== 'all') params.set('state', stateFilter);
    if (areaFilter) params.set('area', areaFilter);
    return readProjectJson(`projects?${params}`, expectedOwnerUid);
};
export const fetchProjectById = (
    projectId: string,
    expectedOwnerUid?: string
): Promise<Project> =>
    readProjectJson(
        `project/${encodeURIComponent(projectId)}`,
        expectedOwnerUid
    );
export const fetchProjectBySlug = (
    uidSlug: string,
    expectedOwnerUid?: string
): Promise<Project> =>
    readProjectJson(`project/${encodeURIComponent(uidSlug)}`, expectedOwnerUid);
export function upsertProjectsByUid(
    rows: Project[],
    saved: Project | Project[],
    baseline?: Project[]
): Project[] {
    const incoming = Array.isArray(saved) ? saved : [saved],
        byUid = new Map(
            incoming.map((row) => {
                if (!row.uid) throw new Error('COMMITTED_PROJECT_UID_REQUIRED');
                return [row.uid, row] as const;
            })
        ),
        before = new Map(baseline?.map((row) => [row.uid, row])),
        seen = new Set<string>();
    const next = rows.map((row) => {
        const replacement = row.uid ? byUid.get(row.uid) : undefined;
        if (!replacement || !row.uid) return row;
        seen.add(row.uid);
        if (
            baseline &&
            JSON.stringify(row) !== JSON.stringify(before.get(row.uid))
        )
            return row;
        if (replacement === row) return row;
        return { ...row, ...replacement };
    });
    for (const row of incoming)
        if (
            row.uid &&
            !seen.has(row.uid) &&
            !(baseline && before.has(row.uid))
        ) {
            next.push(row);
            seen.add(row.uid);
        }
    return next;
}

import {
    afterScopeCommit,
    applyPreparedScopeOperations,
    deepFreeze,
    loadPlannerOwnerContext,
    prepareScopeOperations,
    projectScopeOperation,
    scopePlannerDepsForOwner,
    inheritPreparedScopeOwner,
    assertScopeOwner,
    type DeepReadonly,
    type PreparedScopeOperations,
    type ProjectScopeDraft,
    ScopePreviewCancelled,
    withScopeOwnerCommit,
    type ScopeOwnerCommitted,
} from './scopePlannerAdapter';
import { materializeScopeEffect, terminalEffect } from './plannerEffectMapper';
import type { PlannerApplyResult } from './plannerService';
import { getCurrentUser } from './userUtils';
interface ProjectTarget {
    readonly uid: string;
    readonly expectedEtag: string | null;
    readonly current: DeepReadonly<Project> | null;
}
export interface PreparedProjectMutation extends PreparedScopeOperations {
    readonly targets: readonly ProjectTarget[];
}
const projectOwners = new WeakMap<
    PreparedProjectMutation,
    { uid: string; timezone: string }
>();
const captureProjectOwner = () => {
    const owner = getCurrentUser();
    if (!owner?.uid) throw new Error('SCOPE_OWNER_REQUIRED');
    if (!owner.timezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
    return { uid: owner.uid, timezone: owner.timezone };
};
const checkProjectOwner = (owner: { uid: string; timezone: string }) => {
    assertScopeOwner(owner.uid);
    if (getCurrentUser()?.timezone !== owner.timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
};
const own = (value: object, key: PropertyKey) =>
    Object.prototype.hasOwnProperty.call(value, key);
const mergeProjectDraft = (
    current: Project,
    data: Partial<ProjectScopeDraft>
): ProjectScopeDraft => ({
    uid: current.uid!,
    name: data.name ?? current.name,
    description: own(data, 'description')
        ? (data.description ?? null)
        : (current.description ?? null),
    priority: own(data, 'priority')
        ? (data.priority ?? null)
        : (current.priority ?? null),
    due_date_at: own(data, 'due_date_at')
        ? (data.due_date_at ?? null)
        : (current.due_date_at ?? null),
    area_uid: own(data, 'area_uid')
        ? (data.area_uid ?? null)
        : (current.area_uid ?? current.area?.uid ?? null),
    goal_uid: own(data, 'goal_uid')
        ? (data.goal_uid ?? null)
        : (current.goal_uid ?? current.goal?.uid ?? current.Goal?.uid ?? null),
    color: own(data, 'color') ? (data.color ?? null) : (current.color ?? null),
    status: data.status ?? current.status,
});
const finish = (
    base: PreparedScopeOperations,
    targets: ProjectTarget[],
    owner: { uid: string; timezone: string }
): PreparedProjectMutation => {
    const prepared = inheritPreparedScopeOwner(
        base,
        deepFreeze({
            ...base,
            targets: structuredClone(targets),
        }) as PreparedProjectMutation
    );
    projectOwners.set(prepared, owner);
    return prepared;
};
const checkedProjectTimezone = async (
    owner: { uid: string; timezone: string },
    requested?: string
) => {
    checkProjectOwner(owner);
    if (requested !== undefined && requested !== owner.timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
    await loadPlannerOwnerContext(undefined, owner.uid);
    checkProjectOwner(owner);
    return owner.timezone;
};
export async function prepareCreateProject(
    data: Omit<ProjectScopeDraft, 'uid'>,
    ownerTimezone?: string
): Promise<PreparedProjectMutation> {
    const owner = captureProjectOwner(),
        draft = deepFreeze(structuredClone(data)),
        uid = crypto.randomUUID(),
        timezone = await checkedProjectTimezone(owner, ownerTimezone);
    return finish(
        await prepareScopeOperations(
            [projectScopeOperation(null, { ...draft, uid }, timezone)],
            scopePlannerDepsForOwner(owner.uid, owner.timezone)
        ),
        [{ uid, expectedEtag: null, current: null }],
        owner
    );
}
export async function prepareUpdateProject(
    input: Project,
    data: Partial<ProjectScopeDraft>,
    ownerTimezone?: string
): Promise<PreparedProjectMutation> {
    if (!input.uid) throw new Error('PROJECT_UID_REQUIRED');
    if (!/^[0-9a-f]{64}$/.test(input.scope_etag ?? ''))
        throw new Error('DISPLAYED_PROJECT_ETAG_REQUIRED');
    const owner = captureProjectOwner(),
        current = deepFreeze(structuredClone(input)),
        draft = deepFreeze(structuredClone(data)),
        timezone = await checkedProjectTimezone(owner, ownerTimezone);
    return finish(
        await prepareScopeOperations(
            [
                projectScopeOperation(
                    current as Project,
                    mergeProjectDraft(current as Project, draft),
                    timezone
                ),
            ],
            scopePlannerDepsForOwner(owner.uid, owner.timezone)
        ),
        [{ uid: current.uid!, expectedEtag: current.scope_etag!, current }],
        owner
    );
}
export async function prepareCreateProjects(
    rows: Array<Omit<ProjectScopeDraft, 'uid'>>,
    ownerTimezone?: string
): Promise<PreparedProjectMutation> {
    const owner = captureProjectOwner(),
        drafts = deepFreeze(structuredClone(rows)),
        targets = drafts.map(() => ({
            uid: crypto.randomUUID(),
            expectedEtag: null,
            current: null,
        })),
        timezone = await checkedProjectTimezone(owner, ownerTimezone);
    return finish(
        await prepareScopeOperations(
            drafts.map((row, index) =>
                projectScopeOperation(
                    null,
                    { ...row, uid: targets[index].uid },
                    timezone
                )
            ),
            scopePlannerDepsForOwner(owner.uid, owner.timezone)
        ),
        targets,
        owner
    );
}
const canonicalProject = async (
    uid: string,
    owner: { uid: string; timezone: string }
): Promise<Project> => {
    checkProjectOwner(owner);
    const context = await loadPlannerOwnerContext(
        { type: 'project', uid, archived: false },
        owner.uid
    );
    checkProjectOwner(owner);
    const row = context.projects.find((project) => project.uid === uid);
    if (!row) throw new Error('PROJECT_REFETCH_MISSING');
    const native = await fetchProjectBySlug(uid, owner.uid);
    checkProjectOwner(owner);
    if (native.uid !== uid) throw new Error('PROJECT_NATIVE_UID_MISMATCH');
    if (!Number.isSafeInteger(native.id))
        throw new Error('PROJECT_NATIVE_ID_MISSING');
    const nativeArea = native.area ?? (native as any).Area ?? null,
        nativeGoal = native.goal ?? native.Goal ?? null,
        nativeAreaUid = native.area_uid ?? nativeArea?.uid ?? null,
        nativeGoalUid = native.goal_uid ?? nativeGoal?.uid ?? null;
    if (
        nativeAreaUid !== (row.area_uid ?? null) ||
        nativeGoalUid !== (row.goal_uid ?? null)
    )
        throw new Error('PROJECT_NATIVE_RELATION_MISMATCH');
    return { ...native, ...row } as unknown as Project;
};
const validateProjectReceipt = (
    prepared: PreparedProjectMutation,
    result: PlannerApplyResult
) => {
    if (
        !result ||
        result.contract_version !== 1 ||
        result.request_id !== prepared.idempotencyKey ||
        !Array.isArray(result.effects)
    )
        throw new Error('PROJECT_RECEIPT_INVALID');
    for (const [index, target] of prepared.targets.entries()) {
        const effect = terminalEffect(result, 'project', target.uid, [
                target.expectedEtag === null ? 'scope_create' : 'scope_update',
            ]),
            after = effect.after,
            change = prepared.changes[index] as unknown as Record<
                string,
                unknown
            >;
        if (
            !after ||
            after.uid !== target.uid ||
            typeof after.etag !== 'string' ||
            !/^[0-9a-f]{64}$/.test(after.etag) ||
            after.etag === target.expectedEtag ||
            after.archived_at !== null
        )
            throw new Error('PROJECT_RECEIPT_INVALID');
        if (
            target.expectedEtag === null
                ? effect.expected_absent !== true || effect.before !== null
                : effect.expected_etag !== target.expectedEtag ||
                  effect.before?.uid !== target.uid
        )
            throw new Error('PROJECT_RECEIPT_CAS_INVALID');
        for (const key of [
            'name',
            'description',
            'priority',
            'due_date_at',
            'area_uid',
            'goal_uid',
            'color',
            'status',
        ])
            if (change[key] !== undefined && after[key] !== change[key])
                throw new Error('PROJECT_RECEIPT_FIELDS_INVALID');
        if (target.expectedEtag === null && after.status !== 'not_started')
            throw new Error('PROJECT_RECEIPT_FIELDS_INVALID');
    }
};
const committedProjectReceipts = new WeakMap<
    PreparedProjectMutation,
    PlannerApplyResult
>();
export async function applyPreparedProjects(
    prepared: PreparedProjectMutation,
    choices: Record<string, 'keep' | 'cancel'>
): Promise<Project[]> {
    const owner = projectOwners.get(prepared);
    if (!owner) throw new Error('PREPARED_PROJECT_OWNER_REQUIRED');
    checkProjectOwner(owner);
    let result = committedProjectReceipts.get(prepared);
    if (!result) {
        result = await applyPreparedScopeOperations(prepared, choices);
        validateProjectReceipt(prepared, result);
        result = deepFreeze(structuredClone(result)) as PlannerApplyResult;
        committedProjectReceipts.set(prepared, result);
    }
    const targetUids = prepared.targets.map((target) => target.uid),
        read = (uid: string) => canonicalProject(uid, owner),
        reconcileExact = async () => {
            checkProjectOwner(owner);
            const rows = await Promise.all(targetUids.map(read));
            checkProjectOwner(owner);
            return rows;
        };
    return afterScopeCommit(
        targetUids,
        () => {
            checkProjectOwner(owner);
            return Promise.all(
                prepared.targets.map((target) =>
                    materializeScopeEffect({
                        result: result!,
                        target: 'project',
                        uid: target.uid,
                        types: [
                            target.expectedEtag === null
                                ? 'scope_create'
                                : 'scope_update',
                        ],
                        expectedEtag: target.expectedEtag,
                        current: target.current
                            ? [target.current as Project]
                            : [],
                        read,
                    })
                )
            );
        },
        reconcileExact
    );
}
export async function applyPreparedProject(
    prepared: PreparedProjectMutation,
    choices: Record<string, 'keep' | 'cancel'>
): Promise<Project> {
    if (prepared.targets.length !== 1)
        throw new Error('SINGLE_PROJECT_REQUIRED');
    return (await applyPreparedProjects(prepared, choices))[0];
}

const committed = async <T>(promise: Promise<T | null>): Promise<T> => {
    const saved = await promise;
    if (saved === null) throw new ScopePreviewCancelled();
    return saved;
};
export const createProject = (
    data: Omit<ProjectScopeDraft, 'uid'>,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<Project>
): Promise<Project> => {
    const owner = captureProjectOwner(),
        snapshot = structuredClone(data);
    return committed(
        requestPreparedScope(
            () => {
                checkProjectOwner(owner);
                return prepareCreateProject(snapshot);
            },
            (prepared, choices) =>
                withScopeOwnerCommit(
                    prepared.targets.map((target) => target.uid),
                    () => applyPreparedProject(prepared, choices),
                    onCommitted
                ),
            onStale,
            owner.uid
        )
    );
};
export const updateProject = (
    input: Project,
    data: Partial<ProjectScopeDraft>,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<Project>
): Promise<Project> => {
    if (!input.uid) throw new Error('PROJECT_UID_REQUIRED');
    if (!/^[0-9a-f]{64}$/.test(input.scope_etag ?? ''))
        throw new Error('DISPLAYED_PROJECT_ETAG_REQUIRED');
    const owner = captureProjectOwner(),
        snapshot = structuredClone(input),
        patch = structuredClone(data);
    return committed(
        requestPreparedScope(
            () => {
                checkProjectOwner(owner);
                return prepareUpdateProject(snapshot, patch);
            },
            (prepared, choices) =>
                withScopeOwnerCommit(
                    prepared.targets.map((target) => target.uid),
                    () => applyPreparedProject(prepared, choices),
                    onCommitted
                ),
            onStale,
            owner.uid
        )
    );
};
export const createProjects = (
    rows: Array<Omit<ProjectScopeDraft, 'uid'>>,
    onStale: ScopeStaleReconciler,
    onCommitted: ScopeOwnerCommitted<Project[]>
): Promise<Project[]> => {
    const owner = captureProjectOwner(),
        snapshot = structuredClone(rows);
    return committed(
        requestPreparedScope(
            () => {
                checkProjectOwner(owner);
                return prepareCreateProjects(snapshot);
            },
            (prepared, choices) =>
                withScopeOwnerCommit(
                    prepared.targets.map((target) => target.uid),
                    () => applyPreparedProjects(prepared, choices),
                    onCommitted
                ),
            onStale,
            owner.uid
        )
    );
};

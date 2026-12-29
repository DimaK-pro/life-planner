import type { Task, PriorityType } from '../entities/Task';
import {
    toLifePlannerState,
    type LifePlannerTaskState,
} from '../constants/taskStatus';
import { TaskPreviewCancelled } from './taskMutationErrors';
import {
    applyPlannerChanges,
    getPlannerContext,
    previewPlannerChanges,
    isPlannerConflict,
    type PlannerOperation,
    type PlannerPreview,
} from './plannerService';
import type { ContextSeal } from '../entities/PlannerContext';
import { materializeTaskEffect } from './plannerEffectMapper';
import { fetchTaskByUid } from './tasksService';
import {
    ownerDateStartInstant,
    ownerLocalDate,
    ownerWallTimeToInstant,
} from './ownerTime';
import { getCurrentUser } from './userUtils';

export interface PlannerTaskCreateDraft {
    uid: string;
    owner_timezone: string;
    name: string;
    note?: string | null;
    priority?: number;
    due_date?: string | null;
    defer_until?: string | null;
    estimated_minutes?: number | null;
    parent_task_uid?: string | null;
    project_uid?: string | null;
    goal_uid?: string | null;
    area_uid?: string | null;
    tag_names?: string[];
}
type Frozen<T> = T extends object
    ? { readonly [K in keyof T]: Frozen<T[K]> }
    : T;
const freezeTaskValue = <T>(value: T): Frozen<T> => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const child of Object.values(value as Record<string, unknown>))
            freezeTaskValue(child);
        Object.freeze(value);
    }
    return value as Frozen<T>;
};
type TaskMaterializer = (input: {
    result: Awaited<ReturnType<typeof applyPlannerChanges>>;
    uid: string;
    types: readonly string[];
    expectedRevision: number | null;
    expectedTerminalRevision?: number;
    current: readonly Task[];
}) => Promise<Task>;
export interface PlannerAdapterDeps {
    preview: typeof previewPlannerChanges;
    apply: typeof applyPlannerChanges;
    newRequestId(): string;
    materializeTask?: TaskMaterializer;
    fetchTask?(uid: string): Promise<Task>;
    loadContextSeal?(): Promise<ContextSeal>;
}
const defaultTaskMaterializer: TaskMaterializer = (input) =>
    materializeTaskEffect({ ...input, read: fetchTaskByUid });
const assertAdapterOwner = (ownerUid: string) => {
    if (getCurrentUser()?.uid !== ownerUid)
        throw new Error('PLANNER_OWNER_CHANGED');
};
export async function loadCurrentPlannerContextSeal(
    expectedOwnerUid?: string
): Promise<ContextSeal> {
    const owner = getCurrentUser();
    if (!owner?.uid || !owner.timezone)
        throw new Error('OWNER_TIMEZONE_REQUIRED');
    if (expectedOwnerUid) assertAdapterOwner(expectedOwnerUid);
    const today = ownerLocalDate(new Date(), owner.timezone),
        context = await getPlannerContext(
            { from: today, to: today, includeArchived: false },
            expectedOwnerUid
        );
    if (expectedOwnerUid) assertAdapterOwner(expectedOwnerUid);
    if (context.settings.timezone !== owner.timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
    return {
        from: context.from,
        to: context.to,
        context_etag: context.context_etag,
    };
}
export async function plannerContextForChanges(
    changes: readonly Frozen<PlannerOperation>[],
    deps: PlannerAdapterDeps
): Promise<Frozen<ContextSeal> | undefined> {
    if (changes.length <= 1) return undefined;
    const context = await (
        deps.loadContextSeal ?? loadCurrentPlannerContextSeal
    )();
    if (!context.from || !context.to || !context.context_etag)
        throw new Error('PLANNER_CONTEXT_SEAL_INVALID');
    return freezeTaskValue(structuredClone(context));
}
const plannerPreviewInput = (
    changes: PlannerOperation[],
    context: Frozen<ContextSeal> | undefined
) => (context ? { changes, context: context as ContextSeal } : { changes });
export const defaultPlannerAdapterDeps: PlannerAdapterDeps = {
    preview: previewPlannerChanges,
    apply: applyPlannerChanges,
    newRequestId: () => crypto.randomUUID(),
    materializeTask: defaultTaskMaterializer,
    fetchTask: fetchTaskByUid,
    loadContextSeal: loadCurrentPlannerContextSeal,
};
export const plannerAdapterDepsForOwner = (
    ownerUid: string
): PlannerAdapterDeps => {
    const read = async (uid: string) => {
        assertAdapterOwner(ownerUid);
        const row = await fetchTaskByUid(uid, ownerUid);
        assertAdapterOwner(ownerUid);
        return row;
    };
    return {
        preview: (input) => previewPlannerChanges(input, ownerUid),
        apply: (input) => applyPlannerChanges(input, ownerUid),
        newRequestId: () => crypto.randomUUID(),
        materializeTask: (input) => materializeTaskEffect({ ...input, read }),
        fetchTask: read,
        loadContextSeal: () => loadCurrentPlannerContextSeal(ownerUid),
    };
};
export const normalizeTagNames = (values: string[] = []) =>
    [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
export const normalizeFormInstant = (
    value: string | null,
    timezone: string
): string | null => {
    if (value === null) return null;
    const instant = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? new Date(ownerDateStartInstant(value, timezone))
        : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
          ? new Date(ownerWallTimeToInstant(value, timezone, 'reject'))
          : new Date(value);
    if (Number.isNaN(instant.getTime())) throw new Error('INVALID_TASK_DATE');
    if (instant.getUTCSeconds() !== 0 || instant.getUTCMilliseconds() !== 0)
        throw new Error('TASK_DATE_WHOLE_MINUTE_REQUIRED');
    return instant.toISOString();
};
export const taskCreateOperation = (
    draft: PlannerTaskCreateDraft
): PlannerOperation => ({
    type: 'task_create',
    uid: draft.uid,
    expected_absent: true,
    name: draft.name.trim(),
    ...(draft.note !== undefined ? { note: draft.note } : {}),
    ...(draft.priority !== undefined ? { priority: draft.priority } : {}),
    ...(draft.due_date !== undefined
        ? {
              due_date: normalizeFormInstant(
                  draft.due_date,
                  draft.owner_timezone
              ),
          }
        : {}),
    ...(draft.defer_until !== undefined
        ? {
              defer_until: normalizeFormInstant(
                  draft.defer_until,
                  draft.owner_timezone
              ),
          }
        : {}),
    ...(draft.estimated_minutes !== undefined
        ? { estimated_minutes: draft.estimated_minutes }
        : {}),
    ...(draft.parent_task_uid !== undefined
        ? { parent_task_uid: draft.parent_task_uid }
        : {}),
    ...(draft.project_uid !== undefined
        ? { project_uid: draft.project_uid }
        : {}),
    ...(draft.goal_uid !== undefined ? { goal_uid: draft.goal_uid } : {}),
    ...(draft.area_uid !== undefined ? { area_uid: draft.area_uid } : {}),
    ...(draft.tag_names !== undefined
        ? { tag_names: normalizeTagNames(draft.tag_names) }
        : {}),
});
export const plannerPriority = (
    value: PriorityType | number | undefined
): number | undefined => {
    if (typeof value === 'number') {
        if (!Number.isInteger(value) || value < 0 || value > 2)
            throw new Error('INVALID_TASK_PRIORITY');
        return value;
    }
    return value === 'low'
        ? 0
        : value === 'medium'
          ? 1
          : value === 'high'
            ? 2
            : undefined;
};
const taskRelationUid = (
    name: string,
    directUid: unknown,
    legacyId: unknown,
    nested?: { id?: unknown; uid?: unknown } | null
): string | null => {
    for (const value of [directUid, nested?.uid]) {
        if (
            value !== undefined &&
            value !== null &&
            (typeof value !== 'string' || value.length === 0)
        )
            throw new Error(`${name.toUpperCase()}_REQUIRED`);
    }
    const uid = directUid ?? nested?.uid;
    if (uid === undefined || uid === null) {
        if (
            (legacyId !== undefined && legacyId !== null) ||
            (nested?.id !== undefined && nested?.id !== null)
        )
            throw new Error(`${name.toUpperCase()}_REQUIRED`);
        return null;
    }
    return uid as string;
};
export function toPlannerTaskCreateDraft(
    task: Task,
    ownerTimezone: string
): PlannerTaskCreateDraft {
    const project_uid = taskRelationUid(
            'project_uid',
            task.project_uid,
            task.project_id,
            task.Project
        ),
        goal_uid = taskRelationUid('goal_uid', task.goal_uid, task.goal_id),
        area_uid = taskRelationUid(
            'area_uid',
            task.area_uid,
            task.area_id,
            task.Area
        ),
        parent_task_uid = taskRelationUid(
            'parent_task_uid',
            task.parent_task_uid,
            task.parent_task_id,
            task.parent_task
        );
    if (!ownerTimezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
    if (!task.uid) throw new Error('TASK_CREATE_UID_REQUIRED');
    return {
        uid: task.uid,
        owner_timezone: ownerTimezone,
        name: task.name,
        note: task.note ?? null,
        priority: plannerPriority(task.priority),
        due_date: task.due_date ?? null,
        defer_until: task.defer_until ?? null,
        estimated_minutes: task.estimated_minutes ?? null,
        parent_task_uid,
        project_uid,
        goal_uid,
        area_uid,
        tag_names: (task.tags ?? []).map((tag) => tag.name),
    };
}
export interface PreparedTaskCreate {
    readonly draft: Frozen<PlannerTaskCreateDraft>;
    readonly changes: readonly Frozen<PlannerOperation>[];
    readonly context?: Frozen<ContextSeal>;
    readonly preview: Frozen<Awaited<ReturnType<typeof previewPlannerChanges>>>;
    readonly idempotencyKey: string;
    readonly fingerprint: string;
    readonly terminalTypes: readonly string[];
    readonly expectedTerminalRevision: number;
}
export async function prepareTaskCreate(
    draft: PlannerTaskCreateDraft,
    deps = defaultPlannerAdapterDeps
): Promise<PreparedTaskCreate> {
    const frozenDraft = freezeTaskValue(structuredClone(draft)),
        changes = freezeTaskValue(
            structuredClone([taskCreateOperation(draft)] as PlannerOperation[])
        ),
        context = await plannerContextForChanges(changes, deps),
        preview = freezeTaskValue(
            structuredClone(
                await deps.preview(
                    plannerPreviewInput(changes as PlannerOperation[], context)
                )
            )
        );
    if (Object.keys(preview.protected_options).length)
        throw new Error('TASK_CREATE_PROTECTED_CHOICE_UNSUPPORTED');
    return freezeTaskValue({
        draft: frozenDraft,
        changes,
        ...(context ? { context } : {}),
        preview,
        idempotencyKey: deps.newRequestId(),
        fingerprint: JSON.stringify(changes),
        terminalTypes: ['task_create'],
        expectedTerminalRevision: 1,
    });
}
export class TaskCreatePostCommitError extends Error {
    readonly cause: unknown;
    readonly uid: string;
    readonly reconcile: () => Promise<Task>;
    constructor(cause: unknown, uid: string, reconcile: () => Promise<Task>) {
        super(
            `TASK_CREATE_COMMITTED_REFRESH_FAILED: ${cause instanceof Error ? cause.message : 'unknown error'}`
        );
        this.name = 'TaskCreatePostCommitError';
        this.cause = cause;
        this.uid = uid;
        this.reconcile = reconcile;
    }
}
export async function applyPreparedTaskCreate(
    prepared: PreparedTaskCreate,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    if (deps === defaultPlannerAdapterDeps)
        deps = preparedMutationDeps.get(prepared) ?? deps;
    const applied = await deps.apply({
            changes: prepared.changes as PlannerOperation[],
            ...(prepared.context
                ? { context: prepared.context as ContextSeal }
                : {}),
            previewHash: prepared.preview.preview_hash,
            impactHash: prepared.preview.impact_hash,
            protectedChoices: {},
            idempotencyKey: prepared.idempotencyKey,
        }),
        reconcile = async () => {
            const canonical = await (deps.fetchTask ?? fetchTaskByUid)(
                prepared.draft.uid
            );
            if (
                canonical.uid !== prepared.draft.uid ||
                canonical.planner_revision !== prepared.expectedTerminalRevision
            )
                throw new Error(
                    'TASK_CREATE_COMMITTED_RECONCILIATION_MISMATCH'
                );
            return canonical;
        };
    try {
        return await (deps.materializeTask ?? defaultTaskMaterializer)({
            result: applied,
            uid: prepared.draft.uid,
            types: prepared.terminalTypes,
            expectedRevision: null,
            expectedTerminalRevision: prepared.expectedTerminalRevision,
            current: [],
        });
    } catch (caught) {
        throw new TaskCreatePostCommitError(
            caught,
            prepared.draft.uid,
            reconcile
        );
    }
}
export async function submitTaskCreate(
    draft: PlannerTaskCreateDraft,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    return applyPreparedTaskCreate(await prepareTaskCreate(draft, deps), deps);
}

export type PlannerTaskUpdatePatch = Partial<
    Pick<
        PlannerTaskCreateDraft,
        | 'name'
        | 'note'
        | 'priority'
        | 'due_date'
        | 'defer_until'
        | 'estimated_minutes'
        | 'parent_task_uid'
        | 'project_uid'
        | 'goal_uid'
        | 'area_uid'
        | 'tag_names'
    >
>;
export interface PreparedTaskUpdate {
    readonly task: Frozen<Task>;
    readonly changes: readonly [Frozen<PlannerOperation>];
    readonly preview: Frozen<PlannerPreview>;
    readonly idempotencyKey: string;
}
const preparedMutationDeps = new WeakMap<object, PlannerAdapterDeps>();
const captureMutationDeps = (deps: PlannerAdapterDeps): PlannerAdapterDeps => {
    if (deps !== defaultPlannerAdapterDeps) return deps;
    const owner = getCurrentUser();
    if (!owner?.uid) throw new Error('TASK_STATE_OWNER_REQUIRED');
    return plannerAdapterDepsForOwner(owner.uid);
};
const retainMutationDeps = <T extends object>(
    prepared: T,
    deps: PlannerAdapterDeps
): T => {
    preparedMutationDeps.set(prepared, deps);
    return prepared;
};
const applyMutationDeps = (
    prepared: object,
    deps: PlannerAdapterDeps
): PlannerAdapterDeps =>
    deps === defaultPlannerAdapterDeps
        ? (preparedMutationDeps.get(prepared) ?? captureMutationDeps(deps))
        : deps;
const choiceKeys = (value: Record<string, unknown>) =>
    Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const preparedChoices = new WeakMap<
    object,
    Frozen<Record<string, 'keep' | 'cancel'>>
>();
const sealPreparedChoices = (
    prepared: { readonly preview: Frozen<PlannerPreview> },
    choices: Record<string, 'keep' | 'cancel'>
): Frozen<Record<string, 'keep' | 'cancel'>> => {
    const keys = choiceKeys(choices);
    if (
        JSON.stringify(choiceKeys(prepared.preview.protected_options)) !==
            JSON.stringify(keys) ||
        keys.some((key) => choices[key] !== 'keep' && choices[key] !== 'cancel')
    )
        throw new Error('PROTECTED_CHOICES_INCOMPLETE');
    const previous = preparedChoices.get(prepared);
    if (previous) {
        if (keys.some((key) => previous[key] !== choices[key]))
            throw new Error('PROTECTED_CHOICES_CHANGED');
        return previous;
    }
    const sealed = freezeTaskValue(structuredClone(choices));
    preparedChoices.set(prepared, sealed);
    return sealed;
};
const normalizePriorityPatch = (
    patch: PlannerTaskUpdatePatch
): Pick<PlannerTaskUpdatePatch, 'priority'> => {
    if (!Object.prototype.hasOwnProperty.call(patch, 'priority')) return {};
    const priority = plannerPriority(patch.priority);
    if (priority === undefined)
        throw new Error('TASK_PRIORITY_CLEAR_FORBIDDEN');
    return { priority };
};
export async function prepareTaskUpdate(
    task: Task,
    patch: PlannerTaskUpdatePatch,
    ownerTimezone: string,
    deps = defaultPlannerAdapterDeps
): Promise<PreparedTaskUpdate> {
    deps = captureMutationDeps(deps);
    if (!task.uid || !task.planner_revision)
        throw new Error('TASK_REVISION_REQUIRED');
    const frozenTask = freezeTaskValue(structuredClone(task));
    const normalized = {
        ...patch,
        ...normalizePriorityPatch(patch),
        ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        ...(patch.due_date !== undefined
            ? { due_date: normalizeFormInstant(patch.due_date, ownerTimezone) }
            : {}),
        ...(patch.defer_until !== undefined
            ? {
                  defer_until: normalizeFormInstant(
                      patch.defer_until,
                      ownerTimezone
                  ),
              }
            : {}),
        ...(patch.tag_names !== undefined
            ? { tag_names: normalizeTagNames(patch.tag_names) }
            : {}),
    };
    const changes = freezeTaskValue(
        structuredClone([
            {
                type: 'task_update',
                uid: task.uid,
                expected_revision: task.planner_revision,
                ...normalized,
            },
        ] as [PlannerOperation])
    );
    const preview = freezeTaskValue(
        structuredClone(
            await deps.preview({ changes: changes as [PlannerOperation] })
        )
    );
    return retainMutationDeps(
        freezeTaskValue({
            task: frozenTask,
            changes,
            preview,
            idempotencyKey: deps.newRequestId(),
        }),
        deps
    );
}
export class TaskUpdatePostCommitError extends Error {
    readonly cause: unknown;
    readonly reconcile: (() => Promise<Task>) | null;
    constructor(cause: unknown, reconcile?: () => Promise<Task>) {
        super(
            `TASK_UPDATE_COMMITTED_REFRESH_FAILED: ${cause instanceof Error ? cause.message : 'unknown error'}`
        );
        this.name = 'TaskUpdatePostCommitError';
        this.cause = cause;
        this.reconcile = reconcile ?? null;
    }
}
export async function applyPreparedTaskUpdate(
    prepared: PreparedTaskUpdate,
    protectedChoices: Record<string, 'keep' | 'cancel'>,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    deps = applyMutationDeps(prepared, deps);
    const sealed = sealPreparedChoices(prepared, protectedChoices);
    const task = prepared.task as Task;
    const applied = await deps.apply({
        changes: prepared.changes as [PlannerOperation],
        previewHash: prepared.preview.preview_hash,
        impactHash: prepared.preview.impact_hash,
        protectedChoices: sealed as Record<string, 'keep' | 'cancel'>,
        idempotencyKey: prepared.idempotencyKey,
    });
    try {
        return await (deps.materializeTask ?? defaultTaskMaterializer)({
            result: applied,
            uid: task.uid,
            types: ['task_update'],
            expectedRevision: task.planner_revision,
            current: [task],
        });
    } catch (caught) {
        throw new TaskUpdatePostCommitError(caught, async () => {
            const canonical = await (deps.fetchTask ?? fetchTaskByUid)(
                task.uid!
            );
            if (
                canonical.uid !== task.uid ||
                canonical.planner_revision !== task.planner_revision! + 1
            )
                throw new Error(
                    'TASK_UPDATE_COMMITTED_RECONCILIATION_MISMATCH'
                );
            return canonical;
        });
    }
}
export async function submitTaskUpdate(
    task: Task,
    patch: PlannerTaskUpdatePatch,
    ownerTimezone: string,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    // The module host also owns surviving quick field edits (for example a
    // quadrant move), so a lost Apply response cannot manufacture a new key.
    const capturedTask = freezeTaskValue(structuredClone(task)) as Task;
    const capturedPatch = freezeTaskValue(structuredClone(patch));
    const captured = captureMutationDeps(deps);
    const prepare = async () => {
        const prepared = await prepareTaskUpdate(
            capturedTask,
            capturedPatch as PlannerTaskUpdatePatch,
            ownerTimezone,
            captured
        );
        if (choiceKeys(prepared.preview.protected_options).length)
            throw new Error('PROTECTED_CHOICE_REQUIRES_EDITOR');
        return prepared;
    };
    if (deps !== defaultPlannerAdapterDeps)
        return applyPreparedTaskUpdate(await prepare(), {}, captured);
    const owner = getCurrentUser();
    if (!owner?.uid || !capturedTask.uid)
        throw new Error('TASK_STATE_OWNER_REQUIRED');
    const { requestPreparedTaskState } = await import(
        '../components/Planner/PreparedTaskStateHost'
    );
    assertAdapterOwner(owner.uid);
    const result = await requestPreparedTaskState(
        capturedTask.uid!,
        prepare,
        (prepared, choices) =>
            applyPreparedTaskUpdate(prepared, choices, captured),
        'fields'
    );
    if (!result) throw new TaskPreviewCancelled();
    return result;
}

export interface PlannerSubtaskDraft extends PlannerTaskUpdatePatch {
    uid: string;
    planner_revision: number | null;
    name: string;
}
const subtaskDraftFromTask = (
    parentUid: string,
    child: Task,
    uid: string
): PlannerSubtaskDraft => {
    const priority = plannerPriority(child.priority);
    return {
        uid,
        planner_revision: child.planner_revision ?? null,
        name: child.name,
        note: child.note ?? null,
        ...(priority === undefined ? {} : { priority }),
        due_date: child.due_date ?? null,
        defer_until: child.defer_until ?? null,
        estimated_minutes: child.estimated_minutes ?? null,
        parent_task_uid: parentUid,
        project_uid: taskRelationUid(
            'project_uid',
            child.project_uid,
            child.project_id,
            child.Project
        ),
        goal_uid: taskRelationUid('goal_uid', child.goal_uid, child.goal_id),
        area_uid: taskRelationUid(
            'area_uid',
            child.area_uid,
            child.area_id,
            child.Area
        ),
        tag_names: normalizeTagNames((child.tags ?? []).map((tag) => tag.name)),
    };
};
const comparableSubtaskDraft = (draft: PlannerSubtaskDraft) => {
    const value: Partial<PlannerSubtaskDraft> = { ...draft };
    delete value.uid;
    delete value.planner_revision;
    delete value.parent_task_uid;
    return JSON.stringify(value);
};
export function mergePlannerSubtaskView(
    canonical: readonly Task[],
    drafts: readonly PlannerSubtaskDraft[]
): Task[] {
    const byUid = new Map(drafts.map((draft) => [draft.uid, draft])),
        seen = new Set<string>(),
        merge = (base: Task | undefined, draft: PlannerSubtaskDraft): Task => {
            seen.add(draft.uid);
            return {
                ...(base ?? { status: 'not_started', completed_at: null }),
                ...draft,
                uid: draft.uid,
                name: draft.name,
                status: base?.status ?? 'not_started',
                completed_at: base?.completed_at ?? null,
                tags: draft.tag_names?.map((name) => ({ name })) ?? base?.tags,
            } as Task;
        };
    const rows = canonical.map((child) =>
        child.uid && byUid.has(child.uid)
            ? merge(child, byUid.get(child.uid)!)
            : child
    );
    for (const draft of drafts)
        if (!seen.has(draft.uid)) rows.push(merge(undefined, draft));
    return rows;
}
export function reconcilePlannerSubtaskDrafts(
    parentUid: string,
    canonical: readonly Task[],
    current: readonly PlannerSubtaskDraft[],
    next: readonly Task[],
    newUid: () => string = () => crypto.randomUUID()
): PlannerSubtaskDraft[] {
    const canonicalByUid = new Map(
            canonical.flatMap((child) =>
                child.uid ? [[child.uid, child] as const] : []
            )
        ),
        currentByUid = new Map(current.map((draft) => [draft.uid, draft])),
        seen = new Set<string>(),
        result: PlannerSubtaskDraft[] = [];
    for (const child of next) {
        const uid = child.uid ?? newUid();
        if (seen.has(uid)) throw new Error('SUBTASK_UID_DUPLICATE');
        seen.add(uid);
        const baseline = canonicalByUid.get(uid),
            retained = currentByUid.get(uid);
        if (
            baseline &&
            (!Number.isSafeInteger(baseline.planner_revision) ||
                baseline.planner_revision >= Number.MAX_SAFE_INTEGER)
        )
            throw new Error('SUBTASK_REVISION_REQUIRED');
        const candidate = subtaskDraftFromTask(
            parentUid,
            { ...(baseline ?? {}), ...(retained ?? {}), ...child, uid } as Task,
            uid
        );
        candidate.planner_revision =
            baseline?.planner_revision ?? retained?.planner_revision ?? null;
        if (
            !baseline ||
            comparableSubtaskDraft(candidate) !==
                comparableSubtaskDraft(
                    subtaskDraftFromTask(parentUid, baseline, uid)
                )
        )
            result.push(candidate);
    }
    for (const baseline of canonical)
        if (baseline.uid && !seen.has(baseline.uid))
            throw new Error('SUBTASK_REMOVAL_REQUIRES_LIFECYCLE');
    return result;
}
interface TaskGraphTarget {
    readonly uid: string;
    readonly revision: number | null;
    readonly current: Frozen<Task> | null;
}
export interface PreparedTaskGraphUpdate {
    readonly parent: Frozen<Task>;
    readonly changes: readonly Frozen<PlannerOperation>[];
    readonly context?: Frozen<ContextSeal>;
    readonly preview: Frozen<PlannerPreview>;
    readonly idempotencyKey: string;
    readonly targets: readonly TaskGraphTarget[];
}
export interface TaskGraphCommitResult {
    task: Task;
    subtasks: Task[];
}
export class TaskGraphPostCommitError extends Error {
    readonly cause: unknown;
    readonly targetUids: readonly string[];
    readonly reconcile: () => Promise<TaskGraphCommitResult>;
    constructor(
        cause: unknown,
        targetUids: readonly string[],
        reconcile: () => Promise<TaskGraphCommitResult>
    ) {
        super(
            `TASK_GRAPH_COMMITTED_REFRESH_FAILED: ${cause instanceof Error ? cause.message : 'unknown error'}`
        );
        this.name = 'TaskGraphPostCommitError';
        this.cause = cause;
        this.targetUids = Object.freeze([...targetUids]);
        this.reconcile = reconcile;
    }
}
const normalizeGraphPatch = (
    patch: PlannerTaskUpdatePatch,
    timezone: string
): PlannerTaskUpdatePatch => ({
    ...patch,
    ...normalizePriorityPatch(patch),
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.due_date !== undefined
        ? { due_date: normalizeFormInstant(patch.due_date, timezone) }
        : {}),
    ...(patch.defer_until !== undefined
        ? { defer_until: normalizeFormInstant(patch.defer_until, timezone) }
        : {}),
    ...(patch.tag_names !== undefined
        ? { tag_names: normalizeTagNames(patch.tag_names) }
        : {}),
});
export async function prepareTaskGraphUpdate(
    parent: Task,
    parentPatch: PlannerTaskUpdatePatch,
    subtasks: readonly PlannerSubtaskDraft[],
    ownerTimezone: string,
    deps = defaultPlannerAdapterDeps
): Promise<PreparedTaskGraphUpdate> {
    deps = captureMutationDeps(deps);
    if (!parent.uid || !parent.planner_revision)
        throw new Error('TASK_REVISION_REQUIRED');
    const frozenParent = freezeTaskValue(structuredClone(parent));
    const changes: PlannerOperation[] = [],
        targets: TaskGraphTarget[] = [];
    if (Object.keys(parentPatch).length) {
        changes.push({
            type: 'task_update',
            uid: parent.uid,
            expected_revision: parent.planner_revision,
            ...normalizeGraphPatch(parentPatch, ownerTimezone),
        });
        targets.push({
            uid: parent.uid,
            revision: parent.planner_revision,
            current: structuredClone(parent),
        });
    }
    for (const child of subtasks) {
        if (!child.uid) throw new Error('SUBTASK_UID_REQUIRED');
        const patch = normalizeGraphPatch(
            { ...child, parent_task_uid: parent.uid },
            ownerTimezone
        );
        delete (patch as any).uid;
        delete (patch as any).planner_revision;
        if (child.planner_revision === null) {
            changes.push(
                taskCreateOperation({
                    uid: child.uid,
                    owner_timezone: ownerTimezone,
                    ...patch,
                    name: patch.name ?? child.name,
                })
            );
            targets.push({ uid: child.uid, revision: null, current: null });
        } else {
            changes.push({
                type: 'task_update',
                uid: child.uid,
                expected_revision: child.planner_revision,
                ...patch,
            });
            targets.push({
                uid: child.uid,
                revision: child.planner_revision,
                current: structuredClone(child as Task),
            });
        }
    }
    if (!changes.length) throw new Error('TASK_GRAPH_EMPTY');
    const frozenChanges = freezeTaskValue(structuredClone(changes)),
        context = await plannerContextForChanges(frozenChanges, deps),
        preview = freezeTaskValue(
            structuredClone(
                await deps.preview(
                    plannerPreviewInput(
                        frozenChanges as PlannerOperation[],
                        context
                    )
                )
            )
        );
    return retainMutationDeps(
        freezeTaskValue({
            parent: frozenParent,
            changes: frozenChanges,
            ...(context ? { context } : {}),
            preview,
            idempotencyKey: deps.newRequestId(),
            targets,
        }),
        deps
    );
}
const graphResult = (
    prepared: PreparedTaskGraphUpdate,
    rows: Task[]
): TaskGraphCommitResult => {
    const parentRow =
        rows.find((row) => row.uid === prepared.parent.uid) ??
        (prepared.parent as Task);
    return {
        task: parentRow,
        subtasks: rows.filter((row) => row.uid !== prepared.parent.uid),
    };
};
export async function applyPreparedTaskGraphUpdate(
    prepared: PreparedTaskGraphUpdate,
    choices: Record<string, 'keep' | 'cancel'>,
    deps = defaultPlannerAdapterDeps
): Promise<TaskGraphCommitResult> {
    deps = applyMutationDeps(prepared, deps);
    const sealed = sealPreparedChoices(prepared, choices);
    const result = await deps.apply({
            changes: prepared.changes as PlannerOperation[],
            ...(prepared.context
                ? { context: prepared.context as ContextSeal }
                : {}),
            previewHash: prepared.preview.preview_hash,
            impactHash: prepared.preview.impact_hash,
            protectedChoices: sealed as Record<string, 'keep' | 'cancel'>,
            idempotencyKey: prepared.idempotencyKey,
        }),
        targetUids = prepared.targets.map((target) => target.uid),
        reconcile = async () => {
            const rows = await Promise.all(
                targetUids.map((uid) => (deps.fetchTask ?? fetchTaskByUid)(uid))
            );
            if (
                rows.length !== targetUids.length ||
                rows.some((row, index) => row.uid !== targetUids[index])
            )
                throw new Error('TASK_GRAPH_COMMITTED_RECONCILIATION_MISMATCH');
            return graphResult(prepared, rows);
        };
    try {
        const rows = await Promise.all(
            prepared.targets.map((target) =>
                (deps.materializeTask ?? defaultTaskMaterializer)({
                    result,
                    uid: target.uid,
                    types: [
                        target.revision === null
                            ? 'task_create'
                            : 'task_update',
                    ],
                    expectedRevision: target.revision,
                    current: target.current ? [target.current as Task] : [],
                })
            )
        );
        return graphResult(prepared, rows);
    } catch (caught) {
        throw new TaskGraphPostCommitError(caught, targetUids, reconcile);
    }
}

export interface PreparedTaskState {
    readonly task: Frozen<Task>;
    readonly state: LifePlannerTaskState;
    readonly changes: readonly [Frozen<PlannerOperation>];
    readonly preview: Frozen<PlannerPreview>;
    readonly idempotencyKey: string;
}
export class TaskStatePostCommitError extends Error {
    readonly cause: unknown;
    readonly taskUid: string | null;
    readonly reconcile: (() => Promise<Task>) | null;
    constructor(
        cause: unknown,
        taskUid?: string,
        reconcile?: () => Promise<Task>
    ) {
        super(
            `TASK_STATE_COMMITTED_REFRESH_FAILED: ${cause instanceof Error ? cause.message : 'unknown error'}`
        );
        this.name = 'TaskStatePostCommitError';
        this.cause = cause;
        this.taskUid = taskUid ?? null;
        this.reconcile = reconcile ?? null;
    }
}
export interface TaskStateOwnerRecoveryDeps {
    fetchTask(uid: string): Promise<Task>;
    reloadPlannerContext(): Promise<unknown>;
    publish(task: Task): void;
}
export async function reloadTaskPlannerOwners(
    taskUid: string,
    deps: TaskStateOwnerRecoveryDeps
): Promise<Task> {
    const canonical = await deps.fetchTask(taskUid);
    await deps.reloadPlannerContext();
    deps.publish(canonical);
    return canonical;
}
export async function reconcileTaskStateOwnerFailure(
    caught: unknown,
    taskUid: string,
    deps: TaskStateOwnerRecoveryDeps
): Promise<boolean> {
    if (
        !isPlannerConflict(caught) &&
        !(caught instanceof TaskStatePostCommitError)
    )
        return false;
    await reloadTaskPlannerOwners(taskUid, deps);
    return true;
}
export type TaskIngressRecoveryOutcome = 'conflict' | 'committed';
export interface TaskIngressOwnerRecoveryDeps
    extends TaskStateOwnerRecoveryDeps {
    reloadList(): Promise<void>;
}
export async function reloadTaskIngressOwners(
    taskUid: string,
    deps: TaskIngressOwnerRecoveryDeps
): Promise<Task> {
    const canonical = await deps.fetchTask(taskUid);
    await deps.reloadPlannerContext();
    await deps.reloadList();
    deps.publish(canonical);
    return canonical;
}
export async function reconcileTaskIngressOwnerFailure(
    caught: unknown,
    taskUid: string,
    deps: TaskIngressOwnerRecoveryDeps
): Promise<TaskIngressRecoveryOutcome | null> {
    const outcome: TaskIngressRecoveryOutcome | null = isPlannerConflict(caught)
        ? 'conflict'
        : caught instanceof TaskStatePostCommitError ||
            caught instanceof TaskUpdatePostCommitError
          ? 'committed'
          : null;
    if (!outcome) return null;
    await reloadTaskIngressOwners(taskUid, deps);
    return outcome;
}
export async function prepareTaskState(
    task: Task,
    state: LifePlannerTaskState,
    deps = defaultPlannerAdapterDeps
): Promise<PreparedTaskState> {
    deps = captureMutationDeps(deps);
    if (!task.uid || !task.planner_revision)
        throw new Error('TASK_REVISION_REQUIRED');
    const frozenTask = freezeTaskValue(structuredClone(task)),
        changes = freezeTaskValue(
            structuredClone([
                {
                    type: 'task_lifecycle',
                    uid: task.uid,
                    expected_revision: task.planner_revision,
                    action: 'set_state',
                    state,
                },
            ] as [PlannerOperation])
        ),
        preview = freezeTaskValue(
            structuredClone(
                await deps.preview({ changes: changes as [PlannerOperation] })
            )
        );
    return retainMutationDeps(
        freezeTaskValue({
            task: frozenTask,
            state,
            changes,
            preview,
            idempotencyKey: deps.newRequestId(),
        }),
        deps
    );
}
export async function applyPreparedTaskState(
    prepared: PreparedTaskState,
    choices: Record<string, 'keep' | 'cancel'>,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    deps = applyMutationDeps(prepared, deps);
    const sealed = sealPreparedChoices(prepared, choices);
    const task = prepared.task as Task,
        applied = await deps.apply({
            changes: prepared.changes as [PlannerOperation],
            previewHash: prepared.preview.preview_hash,
            impactHash: prepared.preview.impact_hash,
            protectedChoices: sealed as Record<string, 'keep' | 'cancel'>,
            idempotencyKey: prepared.idempotencyKey,
        }),
        reconcile = async () => {
            const canonical = await (deps.fetchTask ?? fetchTaskByUid)(
                task.uid!
            );
            if (
                canonical.uid !== task.uid ||
                canonical.planner_revision !== task.planner_revision! + 1
            )
                throw new Error('TASK_STATE_COMMITTED_RECONCILIATION_MISMATCH');
            return canonical;
        };
    try {
        return await (deps.materializeTask ?? defaultTaskMaterializer)({
            result: applied,
            uid: task.uid!,
            types: ['task_lifecycle'],
            expectedRevision: task.planner_revision!,
            current: [task],
        });
    } catch (caught) {
        throw new TaskStatePostCommitError(caught, task.uid!, reconcile);
    }
}
export async function submitTaskState(
    task: Task,
    state: LifePlannerTaskState,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    if (deps !== defaultPlannerAdapterDeps)
        return applyPreparedTaskState(
            await prepareTaskState(task, state, deps),
            {},
            deps
        );
    const owner = getCurrentUser();
    if (!owner?.uid || !task.uid) throw new Error('TASK_STATE_OWNER_REQUIRED');
    const captured = plannerAdapterDepsForOwner(owner.uid),
        { requestPreparedTaskState } = await import(
            '../components/Planner/PreparedTaskStateHost'
        );
    assertAdapterOwner(owner.uid);
    const result = await requestPreparedTaskState(
        task.uid,
        () => prepareTaskState(task, state, captured),
        (prepared, choices) =>
            applyPreparedTaskState(prepared, choices, captured)
    );
    if (!result) throw new TaskPreviewCancelled();
    return result;
}
const stableValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stableValue);
    if (value && typeof value === 'object') {
        const row = value as Record<string, unknown>;
        return Object.fromEntries(
            Object.keys(row)
                .filter((key) => row[key] !== undefined)
                .sort()
                .map((key) => [key, stableValue(row[key])])
        );
    }
    return value === undefined ? null : value;
};
const same = (left: unknown, right: unknown) =>
    JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
export function legacyTaskUpdatePatch(
    current: Task,
    incoming: Partial<Task>
): { patch: PlannerTaskUpdatePatch; state: LifePlannerTaskState | null } {
    for (const key of [
        'project_id',
        'goal_id',
        'area_id',
        'assigned_to',
        'subtasks',
        'parent_task_id',
    ] as const)
        if (
            Object.prototype.hasOwnProperty.call(incoming, key) &&
            !same(incoming[key] ?? null, current[key] ?? null)
        )
            throw new Error(`LEGACY_${key.toUpperCase()}_MUTATION_FORBIDDEN`);
    const patch: PlannerTaskUpdatePatch = {};
    const put = <K extends keyof PlannerTaskUpdatePatch>(
        key: K,
        value: PlannerTaskUpdatePatch[K],
        before: unknown
    ) => {
        if (!same(value, before)) patch[key] = value;
    };
    if (Object.prototype.hasOwnProperty.call(incoming, 'name'))
        put('name', incoming.original_name ?? incoming.name, current.name);
    if (Object.prototype.hasOwnProperty.call(incoming, 'note'))
        put('note', incoming.note ?? null, current.note ?? null);
    if (Object.prototype.hasOwnProperty.call(incoming, 'priority')) {
        const priority = plannerPriority(incoming.priority),
            before = plannerPriority(current.priority);
        if (priority === undefined) {
            if (before !== undefined)
                throw new Error('TASK_PRIORITY_CLEAR_FORBIDDEN');
        } else put('priority', priority, before);
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'due_date'))
        put('due_date', incoming.due_date ?? null, current.due_date ?? null);
    if (Object.prototype.hasOwnProperty.call(incoming, 'defer_until'))
        put(
            'defer_until',
            incoming.defer_until ?? null,
            current.defer_until ?? null
        );
    if (Object.prototype.hasOwnProperty.call(incoming, 'estimated_minutes'))
        put(
            'estimated_minutes',
            incoming.estimated_minutes ?? null,
            current.estimated_minutes ?? null
        );
    if (Object.prototype.hasOwnProperty.call(incoming, 'parent_task'))
        put(
            'parent_task_uid',
            taskRelationUid(
                'parent_task_uid',
                incoming.parent_task?.uid,
                incoming.parent_task?.id,
                incoming.parent_task
            ),
            current.parent_task?.uid ?? null
        );
    if (
        Object.prototype.hasOwnProperty.call(incoming, 'project_uid') ||
        Object.prototype.hasOwnProperty.call(incoming, 'Project')
    )
        put(
            'project_uid',
            same(incoming.Project, current.Project) &&
                same(incoming.project_uid, current.project_uid)
                ? (current.project_uid ?? current.Project?.uid ?? null)
                : taskRelationUid(
                      'project_uid',
                      incoming.project_uid,
                      undefined,
                      incoming.Project
                  ),
            current.project_uid ?? current.Project?.uid ?? null
        );
    if (Object.prototype.hasOwnProperty.call(incoming, 'goal_uid'))
        put('goal_uid', incoming.goal_uid ?? null, current.goal_uid ?? null);
    if (
        Object.prototype.hasOwnProperty.call(incoming, 'area_uid') ||
        Object.prototype.hasOwnProperty.call(incoming, 'Area')
    )
        put(
            'area_uid',
            same(incoming.Area, current.Area) &&
                same(incoming.area_uid, current.area_uid)
                ? (current.area_uid ?? current.Area?.uid ?? null)
                : taskRelationUid(
                      'area_uid',
                      incoming.area_uid,
                      undefined,
                      incoming.Area
                  ),
            current.area_uid ?? current.Area?.uid ?? null
        );
    if (Object.prototype.hasOwnProperty.call(incoming, 'tags'))
        put(
            'tag_names',
            (incoming.tags ?? []).map((tag) => tag.name),
            (current.tags ?? []).map((tag) => tag.name)
        );
    const state =
        Object.prototype.hasOwnProperty.call(incoming, 'status') &&
        toLifePlannerState(incoming.status!) !==
            toLifePlannerState(current.status)
            ? toLifePlannerState(incoming.status!)
            : null;
    if (state && Object.keys(patch).length)
        throw new Error('LEGACY_MIXED_STATE_AND_FIELD_MUTATION_FORBIDDEN');
    return { patch, state };
}
export async function submitLegacyTaskUpdate(
    current: Task,
    incoming: Partial<Task>,
    ownerTimezone: string,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    const normalized = legacyTaskUpdatePatch(current, incoming);
    if (normalized.state)
        return submitTaskState(current, normalized.state, deps);
    if (Object.keys(normalized.patch).length === 0) return current;
    return submitTaskUpdate(current, normalized.patch, ownerTimezone, deps);
}

type RecurrenceCommon = {
    recurrence_interval: number;
    recurrence_end_date?: string | null;
};
export type RecurrenceDraft =
    | ({ recurrence_type: 'daily' } & RecurrenceCommon)
    | ({
          recurrence_type: 'weekly';
          recurrence_weekdays: [number, ...number[]];
      } & RecurrenceCommon)
    | ({
          recurrence_type: 'monthly';
          recurrence_month_day: number;
      } & RecurrenceCommon)
    | ({
          recurrence_type: 'monthly_weekday';
          recurrence_weekday: number;
          recurrence_week_of_month: 1 | 2 | 3 | 4 | 5 | -1;
      } & RecurrenceCommon)
    | ({ recurrence_type: 'monthly_last_day' } & RecurrenceCommon);
const RECURRENCE_INTERVAL_MAX = {
    daily: 30,
    weekly: 52,
    monthly: 24,
    monthly_weekday: 24,
    monthly_last_day: 24,
} as const;
const assertRecurrenceType = (type: unknown): void => {
    if (
        typeof type !== 'string' ||
        !Object.prototype.hasOwnProperty.call(RECURRENCE_INTERVAL_MAX, type)
    )
        throw new Error('INVALID_RECURRENCE_TYPE');
};
const recurrenceLocalDate = (value: unknown): Date | null => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
        return null;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 1 || year > 9999) return null;
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    return date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
        ? date
        : null;
};
const assertRecurrenceDraft = (draft: RecurrenceDraft): RecurrenceDraft => {
    assertRecurrenceType(draft.recurrence_type);
    if (
        draft.recurrence_end_date !== undefined &&
        draft.recurrence_end_date !== null &&
        !recurrenceLocalDate(draft.recurrence_end_date)
    )
        throw new Error('INVALID_RECURRENCE_END_DATE');
    if (
        !Number.isInteger(draft.recurrence_interval) ||
        draft.recurrence_interval < 1 ||
        draft.recurrence_interval >
            RECURRENCE_INTERVAL_MAX[draft.recurrence_type]
    )
        throw new Error('INVALID_RECURRENCE_INTERVAL');
    if (
        draft.recurrence_type === 'weekly' &&
        (draft.recurrence_weekdays.length === 0 ||
            draft.recurrence_weekdays.some(
                (value) => !Number.isInteger(value) || value < 0 || value > 6
            ))
    )
        throw new Error('INVALID_RECURRENCE_WEEKDAYS');
    if (
        draft.recurrence_type === 'monthly' &&
        (!Number.isInteger(draft.recurrence_month_day) ||
            draft.recurrence_month_day < 1 ||
            draft.recurrence_month_day > 31)
    )
        throw new Error('INVALID_RECURRENCE_MONTH_DAY');
    if (
        draft.recurrence_type === 'monthly_weekday' &&
        (!Number.isInteger(draft.recurrence_weekday) ||
            draft.recurrence_weekday < 0 ||
            draft.recurrence_weekday > 6 ||
            ![1, 2, 3, 4, 5, -1].includes(draft.recurrence_week_of_month))
    )
        throw new Error('INVALID_RECURRENCE_MONTHLY_WEEKDAY');
    const common = {
        recurrence_interval: draft.recurrence_interval,
        ...(draft.recurrence_end_date !== undefined
            ? { recurrence_end_date: draft.recurrence_end_date }
            : {}),
    };
    switch (draft.recurrence_type) {
        case 'weekly':
            return {
                ...common,
                recurrence_type: draft.recurrence_type,
                recurrence_weekdays: [...draft.recurrence_weekdays],
            };
        case 'monthly':
            return {
                ...common,
                recurrence_type: draft.recurrence_type,
                recurrence_month_day: draft.recurrence_month_day,
            };
        case 'monthly_weekday':
            return {
                ...common,
                recurrence_type: draft.recurrence_type,
                recurrence_weekday: draft.recurrence_weekday,
                recurrence_week_of_month: draft.recurrence_week_of_month,
            };
        default:
            return { ...common, recurrence_type: draft.recurrence_type };
    }
};
export function recurrenceSetOperation(
    task: Task,
    draft: RecurrenceDraft
): Extract<PlannerOperation, { type: 'recurrence_change' }> {
    if (
        !task.uid ||
        !Number.isInteger(task.planner_revision) ||
        task.planner_revision! < 1
    )
        throw new Error('TASK_REVISION_REQUIRED');
    if (!task.due_date) throw new Error('RECURRENCE_DUE_DATE_REQUIRED');
    if (
        draft.recurrence_end_date !== undefined &&
        draft.recurrence_end_date !== null &&
        !/^\d{4}-\d{2}-\d{2}$/.test(draft.recurrence_end_date)
    )
        throw new Error('INVALID_RECURRENCE_END_DATE');
    return {
        type: 'recurrence_change',
        task_uid: task.uid,
        expected_revision: task.planner_revision,
        action: 'set',
        ...assertRecurrenceDraft(draft),
    };
}
export function taskCreateWithRecurrenceOperations(
    draft: PlannerTaskCreateDraft,
    recurrence: RecurrenceDraft
): PlannerOperation[] {
    const create = taskCreateOperation(draft);
    if (!('due_date' in create) || !create.due_date)
        throw new Error('RECURRENCE_DUE_DATE_REQUIRED');
    return [
        create,
        {
            type: 'recurrence_change',
            task_uid: draft.uid,
            expected_revision: 1,
            action: 'set',
            ...assertRecurrenceDraft(recurrence),
        },
    ];
}
export async function prepareTaskCreateWithRecurrence(
    draft: PlannerTaskCreateDraft,
    recurrence: RecurrenceDraft,
    deps = defaultPlannerAdapterDeps
): Promise<PreparedTaskCreate> {
    deps = captureMutationDeps(deps);
    const frozenDraft = freezeTaskValue(structuredClone(draft)),
        changes = freezeTaskValue(
            structuredClone(
                taskCreateWithRecurrenceOperations(draft, recurrence)
            )
        ),
        context = await plannerContextForChanges(changes, deps),
        preview = freezeTaskValue(
            structuredClone(
                await deps.preview(
                    plannerPreviewInput(changes as PlannerOperation[], context)
                )
            )
        );
    if (Object.keys(preview.protected_options).length)
        throw new Error('TASK_CREATE_PROTECTED_CHOICE_UNSUPPORTED');
    return retainMutationDeps(
        freezeTaskValue({
            draft: frozenDraft,
            changes,
            ...(context ? { context } : {}),
            preview,
            idempotencyKey: deps.newRequestId(),
            fingerprint: JSON.stringify(changes),
            terminalTypes: ['recurrence_change'],
            expectedTerminalRevision: 2,
        }),
        deps
    );
}
export async function submitTaskCreateWithRecurrence(
    draft: PlannerTaskCreateDraft,
    recurrence: RecurrenceDraft,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    return applyPreparedTaskCreate(
        await prepareTaskCreateWithRecurrence(draft, recurrence, deps),
        deps
    );
}
const recurrenceAnchor = (
    dueDate: string,
    ownerTimezone: string
): { weekday: number; monthDay: number; weekOfMonth: 1 | 2 | 3 | 4 | 5 } => {
    const localDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDate)
            ? dueDate
            : ownerLocalDate(new Date(dueDate), ownerTimezone),
        [year, month, day] = localDate.split('-').map(Number),
        weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return {
        weekday,
        monthDay: day,
        weekOfMonth: Math.min(5, Math.ceil(day / 7)) as 1 | 2 | 3 | 4 | 5,
    };
};
export function recurrenceDraftFor(
    type: RecurrenceDraft['recurrence_type'],
    anchorLocalDate: string,
    ownerTimezone: string,
    common: RecurrenceCommon = {
        recurrence_interval: 1,
        recurrence_end_date: null,
    }
): RecurrenceDraft {
    assertRecurrenceType(type);
    const anchor = recurrenceAnchor(anchorLocalDate, ownerTimezone);
    if (type === 'weekly')
        return {
            ...common,
            recurrence_type: type,
            recurrence_weekdays: [anchor.weekday],
        };
    if (type === 'monthly')
        return {
            ...common,
            recurrence_type: type,
            recurrence_month_day: anchor.monthDay,
        };
    if (type === 'monthly_weekday')
        return {
            ...common,
            recurrence_type: type,
            recurrence_weekday: anchor.weekday,
            recurrence_week_of_month: anchor.weekOfMonth,
        };
    return { ...common, recurrence_type: type };
}
export function recurrenceDraftFromTask(
    task: Task,
    ownerTimezone: string
): RecurrenceDraft | null {
    const type = task.recurrence_type;
    if (!type || type === 'none') return null;
    if (!task.due_date) throw new Error('RECURRENCE_DUE_DATE_REQUIRED');
    const common = {
            recurrence_interval: task.recurrence_interval ?? 1,
            recurrence_end_date: task.recurrence_end_date
                ? /^\d{4}-\d{2}-\d{2}$/.test(task.recurrence_end_date)
                    ? task.recurrence_end_date
                    : ownerLocalDate(
                          new Date(task.recurrence_end_date),
                          ownerTimezone
                      )
                : null,
        },
        anchor = recurrenceDraftFor(type, task.due_date, ownerTimezone, common);
    if (type === 'weekly')
        return {
            ...common,
            recurrence_type: type,
            recurrence_weekdays: (task.recurrence_weekdays?.length
                ? task.recurrence_weekdays
                : (
                      anchor as Extract<
                          RecurrenceDraft,
                          { recurrence_type: 'weekly' }
                      >
                  ).recurrence_weekdays) as [number, ...number[]],
        };
    if (type === 'monthly')
        return {
            ...common,
            recurrence_type: type,
            recurrence_month_day:
                task.recurrence_month_day ??
                (
                    anchor as Extract<
                        RecurrenceDraft,
                        { recurrence_type: 'monthly' }
                    >
                ).recurrence_month_day,
        };
    if (type === 'monthly_weekday')
        return {
            ...common,
            recurrence_type: type,
            recurrence_weekday:
                task.recurrence_weekday ??
                (
                    anchor as Extract<
                        RecurrenceDraft,
                        { recurrence_type: 'monthly_weekday' }
                    >
                ).recurrence_weekday,
            recurrence_week_of_month: (task.recurrence_week_of_month ??
                (
                    anchor as Extract<
                        RecurrenceDraft,
                        { recurrence_type: 'monthly_weekday' }
                    >
                ).recurrence_week_of_month) as 1 | 2 | 3 | 4 | 5 | -1,
        };
    return anchor;
}

export async function prepareTaskRecurrence(
    task: Task,
    operation: PlannerOperation,
    deps = defaultPlannerAdapterDeps
): Promise<PreparedTaskUpdate> {
    deps = captureMutationDeps(deps);
    if (
        !task.uid ||
        !Number.isInteger(task.planner_revision) ||
        task.planner_revision! < 1
    )
        throw new Error('TASK_REVISION_REQUIRED');
    if (
        operation.type !== 'recurrence_change' ||
        operation.action !== 'set' ||
        operation.task_uid !== task.uid ||
        operation.expected_revision !== task.planner_revision
    )
        throw new Error('TASK_RECURRENCE_OPERATION_MISMATCH');
    const normalized = recurrenceSetOperation(
        task,
        operation as RecurrenceDraft
    );
    const keys = Object.keys(normalized) as Array<keyof typeof normalized>;
    if (
        Object.keys(operation).length !== keys.length ||
        keys.some((key) => !same(operation[key], normalized[key]))
    )
        throw new Error('TASK_RECURRENCE_OPERATION_MISMATCH');
    const frozenTask = freezeTaskValue(structuredClone(task));
    const changes = freezeTaskValue(
        structuredClone([normalized] as [PlannerOperation])
    );
    const preview = freezeTaskValue(
        structuredClone(
            await deps.preview({ changes: changes as [PlannerOperation] })
        )
    );
    return retainMutationDeps(
        freezeTaskValue({
            task: frozenTask,
            changes,
            preview,
            idempotencyKey: deps.newRequestId(),
        }),
        deps
    );
}
export async function applyPreparedTaskRecurrence(
    prepared: PreparedTaskUpdate,
    choices: Record<string, 'keep' | 'cancel'>,
    deps = defaultPlannerAdapterDeps
): Promise<Task> {
    deps = applyMutationDeps(prepared, deps);
    const sealed = sealPreparedChoices(prepared, choices),
        task = prepared.task as Task;
    const applied = await deps.apply({
        changes: prepared.changes as [PlannerOperation],
        previewHash: prepared.preview.preview_hash,
        impactHash: prepared.preview.impact_hash,
        protectedChoices: sealed as Record<string, 'keep' | 'cancel'>,
        idempotencyKey: prepared.idempotencyKey,
    });
    const reconcile = async () => {
        const canonical = await (deps.fetchTask ?? fetchTaskByUid)(task.uid!);
        if (
            canonical.uid !== task.uid ||
            canonical.planner_revision !== task.planner_revision! + 1
        )
            throw new Error(
                'TASK_RECURRENCE_COMMITTED_RECONCILIATION_MISMATCH'
            );
        return canonical;
    };
    try {
        return await (deps.materializeTask ?? defaultTaskMaterializer)({
            result: applied,
            uid: task.uid!,
            types: ['recurrence_change'],
            expectedRevision: task.planner_revision!,
            current: [task],
        });
    } catch (caught) {
        throw new TaskStatePostCommitError(caught, task.uid!, reconcile);
    }
}

import type { Project, ProjectStatus } from '../entities/Project';
import type { Goal, GoalHorizon, GoalStatus } from '../entities/Goal';
import { validatePlannerMutationContext } from '../hooks/usePlannerMutationContext';
import {
    normalizeFormInstant,
    plannerPriority,
    plannerContextForChanges,
    defaultPlannerAdapterDeps,
    type PlannerAdapterDeps,
} from './taskPlannerAdapter';
import type {
    ContextSeal,
    PlannerContextEnvelope,
} from '../entities/PlannerContext';
import {
    getPlannerContext,
    previewPlannerChanges,
    applyPlannerChanges,
    type PlannerContextScopeLookup,
    type PlannerApplyResult,
    type PlannerOperation,
    type PreparedPlannerAttempt,
} from './plannerService';
import { getCurrentUser } from './userUtils';
import { ownerLocalDate } from './ownerTime';
export async function loadPlannerOwnerContext(
    target?: PlannerContextScopeLookup,
    expectedOwnerUid?: string
): Promise<PlannerContextEnvelope> {
    const owner = getCurrentUser(),
        ownerUid = expectedOwnerUid ?? owner?.uid;
    if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
    assertScopeOwner(ownerUid);
    if (!owner?.timezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
    const timezone = owner.timezone,
        today = ownerLocalDate(new Date(), timezone);
    const context = await getPlannerContext(
        {
            from: today,
            to: today,
            ...(target
                ? { scope: structuredClone(target) }
                : { includeArchived: false as const }),
        },
        ownerUid
    );
    assertScopeOwner(ownerUid);
    if (getCurrentUser()?.timezone !== timezone)
        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
    validatePlannerMutationContext(context, target, today, timezone);
    return context;
}
export async function loadPlannerOwnerTimezone(): Promise<string> {
    return (await loadPlannerOwnerContext()).settings.timezone;
}

export interface ProjectScopeDraft {
    uid: string;
    name: string;
    description?: string | null;
    priority?: Project['priority'];
    due_date_at?: string | null;
    area_uid?: string | null;
    goal_uid?: string | null;
    color?: string | null;
    status?: ProjectStatus;
}
export function projectScopeOperation(
    current: Project | null,
    draft: ProjectScopeDraft,
    ownerTimezone: string
): PlannerOperation {
    const fields = {
        name: draft.name.trim(),
        description: draft.description,
        priority: plannerPriority(draft.priority ?? undefined) ?? null,
        due_date_at:
            draft.due_date_at === undefined
                ? undefined
                : normalizeFormInstant(draft.due_date_at, ownerTimezone),
        area_uid: draft.area_uid,
        goal_uid: draft.goal_uid,
        color: draft.color,
    };
    return current
        ? {
              type: 'scope_update',
              scope_type: 'project',
              uid: current.uid!,
              expected_etag: current.scope_etag!,
              ...fields,
              ...(draft.status !== undefined ? { status: draft.status } : {}),
          }
        : {
              type: 'scope_create',
              scope_type: 'project',
              uid: draft.uid,
              expected_absent: true,
              ...fields,
          };
}
export type StrategyHorizonYears = 1 | 3 | 5 | null;
export interface GoalScopeDraft {
    uid: string;
    title: string;
    why: string | null;
    horizon: GoalHorizon;
    strategy_horizon_years: StrategyHorizonYears;
    target_date: string | null;
    area_uid: string | null;
    color: string | null;
    status: GoalStatus;
}
export interface AreaScopeDraft {
    uid: string;
    name: string;
    description?: string | null;
    color?: string | null;
}
export function areaScopeOperation(
    current: import('../entities/Area').Area | null,
    draft: AreaScopeDraft
): PlannerOperation {
    if (!draft.uid || !draft.name.trim())
        throw new Error('AREA_FIELDS_REQUIRED');
    if (current && (!current.uid || !current.scope_etag))
        throw new Error('AREA_ETAG_REQUIRED');
    const fields = {
        name: draft.name.trim(),
        description: draft.description ?? null,
        color: draft.color ?? null,
    };
    return current
        ? {
              type: 'scope_update',
              scope_type: 'area',
              uid: current.uid!,
              expected_etag: current.scope_etag!,
              ...fields,
          }
        : {
              type: 'scope_create',
              scope_type: 'area',
              uid: draft.uid,
              expected_absent: true,
              ...fields,
          };
}
export function areaWithGoalLinksOperations(
    current: import('../entities/Area').Area | null,
    draft: AreaScopeDraft,
    goals: Goal[],
    selectedGoalUids: string[]
): PlannerOperation[] {
    const selected = new Set(selectedGoalUids),
        changed = goals
            .filter(
                (goal) =>
                    selected.has(goal.uid!) !== (goal.area_uid === draft.uid)
            )
            .sort((a, b) => (a.uid! < b.uid! ? -1 : a.uid! > b.uid! ? 1 : 0));
    const links = changed.map((goal) => {
        if (!goal.uid || !goal.scope_etag)
            throw new Error('GOAL_ETAG_REQUIRED');
        return {
            type: 'scope_update' as const,
            scope_type: 'goal' as const,
            uid: goal.uid,
            expected_etag: goal.scope_etag,
            area_uid: selected.has(goal.uid) ? draft.uid : null,
        };
    });
    return [areaScopeOperation(current, draft), ...links];
}
export function goalScopeOperation(
    current: Goal | null,
    draft: GoalScopeDraft
): PlannerOperation {
    if (!draft.uid || !draft.title.trim())
        throw new Error('GOAL_FIELDS_REQUIRED');
    const fields = {
        title: draft.title.trim(),
        why: draft.why,
        horizon:
            draft.strategy_horizon_years === null
                ? draft.horizon
                : ('year' as const),
        strategy_horizon_years: draft.strategy_horizon_years,
        target_date: draft.target_date,
        area_uid: draft.area_uid,
        color: draft.color,
    };
    if (current && (!current.uid || !current.scope_etag))
        throw new Error('GOAL_ETAG_REQUIRED');
    return current
        ? {
              type: 'scope_update',
              scope_type: 'goal',
              uid: current.uid!,
              expected_etag: current.scope_etag!,
              ...fields,
              status: draft.status,
          }
        : {
              type: 'scope_create',
              scope_type: 'goal',
              uid: draft.uid,
              expected_absent: true,
              ...fields,
          };
}
export type DeepReadonly<T> = T extends (...args: any[]) => any
    ? T
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;
export const deepFreeze = <T>(input: T): DeepReadonly<T> => {
    if (input && typeof input === 'object' && !Object.isFrozen(input)) {
        for (const value of Object.values(input as Record<string, unknown>))
            deepFreeze(value);
        Object.freeze(input);
    }
    return input as DeepReadonly<T>;
};
export interface PreparedScopeOperations {
    readonly changes: PreparedPlannerAttempt['changes'];
    readonly context?: PreparedPlannerAttempt['context'];
    readonly preview: PreparedPlannerAttempt['preview'];
    readonly idempotencyKey: string;
}
const sortedKeys = (value: Record<string, unknown>) =>
    Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const preparedScopeChoices = new WeakMap<
    PreparedScopeOperations,
    DeepReadonly<Record<string, 'keep' | 'cancel'>>
>();
export class ScopePreviewCancelled extends Error {
    constructor() {
        super('SCOPE_PREVIEW_CANCELLED');
        this.name = 'ScopePreviewCancelled';
    }
}
export type ScopeAuthoritativeReload<T = unknown> = (
    saved?: T
) => Promise<void>;
export class ScopePostCommitError<T = unknown> extends Error {
    readonly cause: unknown;
    readonly targetUids: readonly string[];
    readonly reconcile: () => Promise<T>;
    readonly reconcileAuthoritatively:
        | ((reload: ScopeAuthoritativeReload<T>) => Promise<T>)
        | null;
    readonly deferReconcile: boolean;
    constructor(
        cause: unknown,
        targetUids: readonly string[],
        reconcile: () => Promise<T>,
        options: {
            deferReconcile?: boolean;
            reconcileAuthoritatively?: (
                reload: ScopeAuthoritativeReload<T>
            ) => Promise<T>;
        } = {}
    ) {
        super(
            `SCOPE_COMMITTED_REFRESH_FAILED: ${cause instanceof Error ? cause.message : 'unknown error'}`
        );
        this.name = 'ScopePostCommitError';
        this.cause = cause;
        this.targetUids = Object.freeze([...targetUids]);
        this.reconcile = reconcile;
        this.reconcileAuthoritatively =
            options.reconcileAuthoritatively ?? null;
        this.deferReconcile = options.deferReconcile === true;
    }
}
export async function afterScopeCommit<T>(
    targetUids: readonly string[],
    materialize: () => Promise<T>,
    reconcileExact: () => Promise<T>
): Promise<T> {
    try {
        return await materialize();
    } catch (caught) {
        throw new ScopePostCommitError(caught, targetUids, reconcileExact);
    }
}
export interface ScopeOwnerCommitted<T> {
    (saved: T): void | Promise<void>;
    afterAuthoritativeReload?: (saved: T) => void | Promise<void>;
}
export class ScopeOwnerChanged extends Error {
    readonly expectedOwnerUid: string;
    readonly actualOwnerUid: string | null;
    constructor(expectedOwnerUid: string, actualOwnerUid: string | null) {
        super('SCOPE_OWNER_CHANGED');
        this.name = 'ScopeOwnerChanged';
        this.expectedOwnerUid = expectedOwnerUid;
        this.actualOwnerUid = actualOwnerUid;
    }
}
const requireScopeOwnerUid = (): string => {
    const uid = getCurrentUser()?.uid;
    if (!uid) throw new Error('SCOPE_OWNER_REQUIRED');
    return uid;
};
export const assertScopeOwner = (expectedOwnerUid: string): void => {
    const actual = getCurrentUser()?.uid ?? null;
    if (actual !== expectedOwnerUid)
        throw new ScopeOwnerChanged(expectedOwnerUid, actual);
};
export const preparedScopeTargetUids = (
    prepared: PreparedScopeOperations
): readonly string[] =>
    Object.freeze([
        ...new Set(
            prepared.changes.flatMap((change) =>
                ['uid', 'task_uid', 'block_uid', 'note_uid'].flatMap((key) => {
                    const value = (
                        change as unknown as Record<string, unknown>
                    )[key];
                    return typeof value === 'string' ? [value] : [];
                })
            )
        ),
    ]);
export class ScopeRouteOwnerUnavailable extends Error {
    constructor() {
        super('SCOPE_ROUTE_OWNER_UNAVAILABLE');
        this.name = 'ScopeRouteOwnerUnavailable';
    }
}
export async function withMountedScopeOwner<T>(
    ownerUid: string,
    mounted: { readonly current: boolean },
    work: () => T | Promise<T>
): Promise<T> {
    if (!mounted.current) throw new ScopeRouteOwnerUnavailable();
    assertScopeOwner(ownerUid);
    const result = await work();
    if (!mounted.current) throw new ScopeRouteOwnerUnavailable();
    assertScopeOwner(ownerUid);
    return result;
}
export async function withScopeOwnerCommit<T>(
    targetUids: readonly string[],
    runApply: () => Promise<T>,
    onCommitted: ScopeOwnerCommitted<T>
): Promise<T> {
    const ownerUid = requireScopeOwnerUid();
    const assertOwner = () => assertScopeOwner(ownerUid);
    assertOwner();
    let durableCompleted = false;
    let superseded: ScopePostCommitError<T> | null = null;
    const rememberSuperseded = (caught: unknown) => {
        if (
            caught instanceof ScopePostCommitError &&
            caught.deferReconcile &&
            caught.cause instanceof Error &&
            caught.cause.message === 'SCOPE_CLIENT_CAS_FAILED' &&
            JSON.stringify([...caught.targetUids].sort()) ===
                JSON.stringify([...targetUids].sort())
        )
            superseded = caught as ScopePostCommitError<T>;
    };
    const refreshSuperseded = async (remember: (value: T) => void) => {
        if (!superseded) return;
        assertOwner();
        const value = await superseded.reconcile();
        remember(value);
        superseded = null;
        assertOwner();
    };
    const publishValue = async (value: T) => {
        assertOwner();
        try {
            await onCommitted(value);
        } catch (caught) {
            rememberSuperseded(caught);
            throw caught;
        }
        assertOwner();
    };
    const reloadValue = async (
        reload: ScopeAuthoritativeReload<T>,
        value?: T
    ) => {
        assertOwner();
        try {
            await reload(value);
        } catch (caught) {
            rememberSuperseded(caught);
            throw caught;
        }
        assertOwner();
    };
    const afterReload = async (value: T) => {
        assertOwner();
        if (!durableCompleted && onCommitted.afterAuthoritativeReload) {
            await onCommitted.afterAuthoritativeReload(value);
            durableCompleted = true;
            assertOwner();
        }
        return value;
    };
    let saved: T;
    try {
        saved = await runApply();
    } catch (caught) {
        if (!(caught instanceof ScopePostCommitError)) throw caught;
        const committed = caught as ScopePostCommitError<T>;
        let canonical: T | undefined,
            hasCanonical = false;
        const remember = async (read: () => Promise<T>) => {
            assertOwner();
            if (!hasCanonical) {
                canonical = await read();
                hasCanonical = true;
                assertOwner();
            }
            return canonical!;
        };
        const readCanonical = async () => {
            if (superseded)
                await refreshSuperseded((value) => {
                    canonical = value;
                    hasCanonical = true;
                });
            return remember(committed.reconcile);
        };
        const readCanonicalAuthoritatively = async (
            reload: ScopeAuthoritativeReload<T>
        ) => {
            assertOwner();
            if (superseded)
                await refreshSuperseded((value) => {
                    canonical = value;
                    hasCanonical = true;
                });
            if (hasCanonical) {
                await reloadValue(reload, canonical!);
                assertOwner();
                return canonical!;
            }
            return remember(
                committed.reconcileAuthoritatively
                    ? () =>
                          committed.reconcileAuthoritatively!((value) =>
                              reloadValue(reload, value)
                          )
                    : async () => {
                          const value = await committed.reconcile();
                          canonical = value;
                          hasCanonical = true;
                          assertOwner();
                          await reloadValue(reload, value);
                          assertOwner();
                          return value;
                      }
            );
        };
        const publishCanonical = async () => {
            const value = await readCanonical();
            assertOwner();
            await publishValue(value);
            return value;
        };
        const authoritative = async (reload: ScopeAuthoritativeReload<T>) =>
            afterReload(await readCanonicalAuthoritatively(reload));
        throw new ScopePostCommitError(
            committed.cause,
            committed.targetUids,
            publishCanonical,
            { reconcileAuthoritatively: authoritative }
        );
    }
    const publishSaved = async () => {
        assertOwner();
        if (superseded)
            await refreshSuperseded((value) => {
                saved = value;
            });
        await publishValue(saved);
        return saved;
    };
    const authoritative = async (reload: ScopeAuthoritativeReload<T>) => {
        assertOwner();
        if (superseded)
            await refreshSuperseded((value) => {
                saved = value;
            });
        await reloadValue(reload, saved);
        assertOwner();
        return afterReload(saved);
    };
    try {
        return await publishSaved();
    } catch (caught) {
        throw new ScopePostCommitError(
            superseded?.cause ?? caught,
            targetUids,
            publishSaved,
            {
                deferReconcile: true,
                reconcileAuthoritatively: authoritative,
            }
        );
    }
}
export function scopePlannerDepsForOwner(
    ownerUid: string,
    timezone = getCurrentUser()?.timezone
): PlannerAdapterDeps {
    const check = () => {
        assertScopeOwner(ownerUid);
        if (!timezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
        if (getCurrentUser()?.timezone !== timezone)
            throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
    };
    check();
    return {
        preview: async (input) => {
            check();
            const preview = await previewPlannerChanges(input, ownerUid);
            check();
            return preview;
        },
        apply: async (input) => {
            check();
            const result = await applyPlannerChanges(input, ownerUid);
            check();
            return result;
        },
        newRequestId: () => {
            check();
            return crypto.randomUUID();
        },
        loadContextSeal: async () => {
            check();
            const context = await loadPlannerOwnerContext(undefined, ownerUid);
            check();
            return {
                from: context.from,
                to: context.to,
                context_etag: context.context_etag,
            };
        },
    };
}
const preparedScopeDeps = new WeakMap<
    PreparedScopeOperations,
    PlannerAdapterDeps
>();
export function inheritPreparedScopeOwner<T extends PreparedScopeOperations>(
    source: PreparedScopeOperations,
    target: T
): T {
    const deps = preparedScopeDeps.get(source);
    if (deps) preparedScopeDeps.set(target, deps);
    return target;
}
export async function prepareScopeOperations(
    operations: PlannerOperation[],
    deps = defaultPlannerAdapterDeps
): Promise<PreparedScopeOperations> {
    const captured =
        deps === defaultPlannerAdapterDeps
            ? scopePlannerDepsForOwner(requireScopeOwnerUid())
            : deps;
    const changes = deepFreeze(structuredClone(operations)),
        context = await plannerContextForChanges(changes, captured);
    const preview = await captured.preview(
        context
            ? {
                  changes: changes as PlannerOperation[],
                  context: context as ContextSeal,
              }
            : { changes: changes as PlannerOperation[] }
    );
    const prepared = deepFreeze({
        changes,
        ...(context ? { context } : {}),
        preview: deepFreeze(structuredClone(preview)),
        idempotencyKey: captured.newRequestId(),
    });
    preparedScopeDeps.set(prepared, captured);
    return prepared;
}
export async function applyPreparedScopeOperations(
    prepared: PreparedScopeOperations,
    choices: Record<string, 'keep' | 'cancel'>,
    deps = defaultPlannerAdapterDeps
): Promise<PlannerApplyResult> {
    if (
        Object.values(choices).some(
            (value) => value !== 'keep' && value !== 'cancel'
        ) ||
        JSON.stringify(
            sortedKeys(
                prepared.preview.protected_options as Record<string, unknown>
            )
        ) !== JSON.stringify(sortedKeys(choices))
    )
        throw new Error('PROTECTED_CHOICES_INCOMPLETE');
    let frozen = preparedScopeChoices.get(prepared);
    if (
        frozen &&
        sortedKeys(choices).some((key) => frozen![key] !== choices[key])
    )
        throw new Error('PROTECTED_CHOICES_CHANGED');
    if (!frozen) {
        frozen = deepFreeze(structuredClone(choices));
        preparedScopeChoices.set(prepared, frozen);
    }
    const captured =
        preparedScopeDeps.get(prepared) ??
        (deps === defaultPlannerAdapterDeps
            ? scopePlannerDepsForOwner(requireScopeOwnerUid())
            : deps);
    return captured.apply({
        changes: prepared.changes as PlannerOperation[],
        ...(prepared.context
            ? { context: prepared.context as ContextSeal }
            : {}),
        previewHash: prepared.preview.preview_hash,
        impactHash: prepared.preview.impact_hash,
        protectedChoices: frozen as Record<string, 'keep' | 'cancel'>,
        idempotencyKey: prepared.idempotencyKey,
    });
}

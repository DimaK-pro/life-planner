import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, {
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
    UNSAFE_NavigationContext,
    UNSAFE_LocationContext,
} from 'react-router-dom';
import { installTaskEstimateGuard } from '../Task/TaskEstimateCard';
import {
    assertScopeOwner,
    preparedScopeTargetUids,
    ScopeOwnerChanged,
    ScopeRouteOwnerUnavailable,
    ScopePostCommitError,
    withMountedScopeOwner,
    withScopeOwnerCommit,
    type PreparedScopeOperations,
    type ScopeOwnerCommitted,
} from '../../utils/scopePlannerAdapter';
import {
    PlannerHttpError,
    isPlannerConflict,
} from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import PreparedScopeRequestDialog from './PreparedScopeRequestDialog';
import {
    claimScopeMutation,
    releaseScopeMutation,
} from '../../utils/plannerScopeAdmission';
import {
    fetchTaskByUid,
    fetchTasks,
    mergeTaskCreatePublication,
    reconcileTaskIngressRows,
} from '../../utils/tasksService';
import { useStore } from '../../store/useStore';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { validatePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { ownerLocalDate } from '../../utils/ownerTime';
import { clearCsrfToken } from '../../utils/csrfService';
import type { Task } from '../../entities/Task';
import type { Project } from '../../entities/Project';

// The authenticated Layout owns this fallback. It can recover a Task or Project after its
// original dropdown/page disappeared, without reusing that route's callbacks.
export async function reloadPreparedScopeOwners(
    ownerUid: string,
    reloadContext: () => Promise<PlannerContextEnvelope>,
    saved?: unknown
): Promise<void> {
    assertScopeOwner(ownerUid);
    const timezone = getCurrentUser()?.timezone;
    if (!timezone) throw new Error('OWNER_TIMEZONE_REQUIRED');
    const check = () => {
            assertScopeOwner(ownerUid);
            if (getCurrentUser()?.timezone !== timezone)
                throw new Error('SCOPE_OWNER_TIMEZONE_CHANGED');
        },
        prepared = entries.get(ownerUid)?.prepared;
    const minimum = new Map<string, number>();
    for (const change of prepared?.changes ?? []) {
        const value = change as unknown as Record<string, unknown>,
            uid =
                change.type === 'recurrence_change'
                    ? change.task_uid
                    : ['task_create', 'task_update', 'task_lifecycle'].includes(
                            change.type
                        )
                      ? value.uid
                      : null;
        if (typeof uid === 'string')
            minimum.set(
                uid,
                Math.max(
                    minimum.get(uid) ?? 1,
                    typeof value.expected_revision === 'number'
                        ? value.expected_revision +
                              (saved === undefined ? 0 : 1)
                        : 1
                )
            );
    }
    const baseline = [...useStore.getState().tasksStore.tasks],
        projectBaseline = [...useStore.getState().projectsStore.projects],
        canonical: Task[] = [],
        records = Array.isArray(saved) ? saved : [saved];
    const known = records.flatMap((value) =>
        value && typeof value === 'object'
            ? [
                  value,
                  (value as { task?: unknown }).task,
                  (value as { row?: unknown }).row,
              ].filter(Boolean)
            : []
    ) as Task[];
    for (const [uid, min] of minimum) {
        let row = known.find(
            (value) => value.uid === uid && value.planner_revision !== undefined
        );
        if (!row) {
            row = await fetchTaskByUid(uid, ownerUid);
            check();
        }
        if (
            row.uid !== uid ||
            !Number.isSafeInteger(row.planner_revision) ||
            row.planner_revision! < min ||
            typeof row.etag !== 'string' ||
            !new RegExp(
                '^"task:[0-9a-f]{64}:' + row.planner_revision + '"$'
            ).test(row.etag)
        )
            throw new Error('TASK_OWNER_RELOAD_INVALID');
        canonical.push(row);
    }
    const context = await reloadContext();
    check();
    validatePlannerMutationContext(
        context,
        undefined,
        ownerLocalDate(new Date(), timezone),
        timezone
    );
    // A committed Project is already materialized. Publishing it after its
    // original form disappeared must not create another request or native read.
    if (saved !== undefined) {
        const projectChanges = (prepared?.changes ?? []).filter(
            (change) =>
                (change.type === 'scope_create' ||
                    change.type === 'scope_update') &&
                change.scope_type === 'project'
        );
        const store = useStore.getState().projectsStore;
        let rows = store.projects;
        for (const change of projectChanges) {
            if (
                change.type !== 'scope_create' &&
                change.type !== 'scope_update'
            )
                continue;
            const matches = records.filter((value): value is Project =>
                Boolean(
                    value &&
                        typeof value === 'object' &&
                        (value as Project).uid === change.uid
                )
            );
            if (
                matches.length !== 1 ||
                typeof matches[0].name !== 'string' ||
                !/^[0-9a-f]{64}$/.test(matches[0].scope_etag ?? '')
            )
                throw new Error('PROJECT_OWNER_RELOAD_INVALID');
            const row = matches[0],
                previous = projectBaseline.find(
                    (value) => value.uid === row.uid
                ),
                current = rows.find((value) => value.uid === row.uid);
            // Keep a concurrent change or removal. Opaque ETags are compared only
            // for equality with the displayed preimage or the committed row.
            if (previous && !current) continue;
            if (
                current &&
                (current !== previous ||
                    (current.scope_etag &&
                        current.scope_etag !== row.scope_etag &&
                        (change.type !== 'scope_update' ||
                            current.scope_etag !== change.expected_etag)))
            )
                continue;
            rows = current
                ? rows.map((value) => (value.uid === row.uid ? row : value))
                : [...rows, row];
        }
        check();
        if (rows !== store.projects) store.setProjects(rows);
    }
    if (minimum.size) {
        const authoritative = (await fetchTasks('', ownerUid)).tasks;
        check();
        const complete = canonical.reduce((rows, row) => {
            const existing = rows.find(
                (candidate) => candidate.uid === row.uid
            );
            return existing &&
                (existing.planner_revision ?? -1) <= row.planner_revision!
                ? rows.map((candidate) =>
                      candidate.uid === row.uid ? row : candidate
                  )
                : mergeTaskCreatePublication(rows, row);
        }, authoritative);
        const live = useStore.getState().tasksStore;
        live.setTasks(reconcileTaskIngressRows(baseline, live.tasks, complete));
    }
}
export interface PreparedScopeRouteOwner<T> {
    mounted?: { readonly current: boolean };
    key: string;
    ownerUid?: string | null;
    matches(prepared: PreparedScopeOperations): boolean;
    publish(saved: T): void | Promise<void>;
    settle?(saved: T): void | Promise<void>;
    reload(caught?: unknown): void | Promise<void>;
}
type RouteRegistration = {
    id: number;
    ownerUid: string;
    key: string;
    current: { current: PreparedScopeRouteOwner<unknown> };
};
const routeOwners = new Map<
    string,
    Map<string, Map<number, RouteRegistration>>
>();
let routeSequence = 0;
export function usePreparedScopeRouteOwner<T>(
    options: PreparedScopeRouteOwner<T>
): void {
    const actualOwner = getCurrentUser()?.uid ?? null,
        sourceOwner = useRef(
            options.ownerUid === undefined ? actualOwner : options.ownerUid
        ),
        current = useRef(options);
    current.current = options;
    useLayoutEffect(() => {
        const ownerUid = sourceOwner.current;
        if (
            !ownerUid ||
            ownerUid !== actualOwner ||
            (options.ownerUid !== undefined && options.ownerUid !== ownerUid)
        )
            return;
        const ownerRoutes =
                routeOwners.get(ownerUid) ??
                new Map<string, Map<number, RouteRegistration>>(),
            sameKey =
                ownerRoutes.get(options.key) ??
                new Map<number, RouteRegistration>(),
            id = ++routeSequence;
        sameKey.set(id, {
            id,
            ownerUid,
            key: options.key,
            current: current as unknown as RouteRegistration['current'],
        });
        ownerRoutes.set(options.key, sameKey);
        routeOwners.set(ownerUid, ownerRoutes);
        return () => {
            sameKey.delete(id);
            if (!sameKey.size) ownerRoutes.delete(options.key);
            if (!ownerRoutes.size) routeOwners.delete(ownerUid);
        };
    }, [actualOwner, options.ownerUid, options.key]);
}
const currentRouteOwner = (
    attempt: ScopeAttempt
): RouteRegistration | undefined => {
    assertScopeOwner(attempt.ownerUid);
    if (!attempt.prepared && !attempt.routeKey) return;
    return [...(routeOwners.get(attempt.ownerUid)?.values() ?? [])]
        .flatMap((byId) => [...byId.values()])
        .filter(
            (registration) =>
                registration.current.current.mounted !==
                    attempt.originMounted &&
                (attempt.prepared
                    ? registration.current.current.matches(attempt.prepared)
                    : registration.key === attempt.routeKey)
        )
        .sort((a, b) => b.id - a.id)[0];
};
const originalRouteAvailable = (attempt: ScopeAttempt) => {
    if (!attempt.originMounted?.current) return false;
    const registrations = [
        ...(routeOwners.get(attempt.ownerUid)?.values() ?? []),
    ]
        .flatMap((byId) => [...byId.values()])
        .filter(
            (registration) =>
                registration.current.current.mounted === attempt.originMounted
        );
    return (
        registrations.length === 0 ||
        registrations.some((registration) =>
            attempt.prepared
                ? registration.current.current.matches(attempt.prepared)
                : registration.key === attempt.routeKey
        )
    );
};
const useFreshRoute = async (
    attempt: ScopeAttempt,
    saved: unknown,
    hasSaved: boolean
) => {
    const registration = currentRouteOwner(attempt);
    if (!registration) return false;
    const check = () => {
        assertScopeOwner(attempt.ownerUid);
        if (
            routeOwners
                .get(attempt.ownerUid)
                ?.get(registration.key)
                ?.get(registration.id) !== registration
        )
            throw new Error('SCOPE_RECOVERY_ROUTE_CHANGED');
    };
    check();
    const settled = registration.current.current.settle;
    if (hasSaved) await registration.current.current.publish(saved);
    else
        await registration.current.current.reload(
            attempt.staleCause ?? attempt.postCommit?.cause
        );
    assertScopeOwner(attempt.ownerUid);
    if (hasSaved && settled) attempt.freshSettlement = settled;
    return true;
};
type Factory<P extends PreparedScopeOperations> = () => Promise<P>;
type Apply<P extends PreparedScopeOperations, T> = (
    prepared: P,
    choices: Record<string, 'keep' | 'cancel'>
) => Promise<T>;
export interface ScopeStaleReconciler {
    (caught: unknown, saved?: unknown): Promise<void>;
    afterAuthoritativeReload?(caught: unknown): void | Promise<void>;
}
type Phase =
    | 'preparing'
    | 'ready'
    | 'applying'
    | 'ambiguous'
    | 'stale-reload'
    | 'postcommit-reload';
interface Waiter {
    settled: boolean;
    resolve(value: unknown | null): void;
    reject(error: unknown): void;
}
interface ScopeAttempt {
    readonly id: number;
    readonly trigger: HTMLElement | null;
    readonly ownerUid: string;
    readonly factory: Factory<PreparedScopeOperations>;
    readonly originMounted: { readonly current: boolean } | null;
    readonly routeKey: string | null;
    freshSettlement: ((saved: unknown) => void | Promise<void>) | null;
    readonly onSettled: ((saved: unknown) => void | Promise<void>) | null;
    readonly apply: Apply<PreparedScopeOperations, unknown>;
    readonly onStale: ScopeStaleReconciler;
    readonly waiter: Waiter;
    phase: Phase;
    prepared: PreparedScopeOperations | null;
    choices: Record<string, 'keep' | 'cancel'>;
    sealedChoices: Readonly<Record<string, 'keep' | 'cancel'>> | null;
    dispatchStarted: boolean;
    error: string | null;
    staleCause: unknown | null;
    staleAuthoritative: boolean;
    postCommit: ScopePostCommitError<unknown> | null;
    preparePromise: Promise<void> | null;
    applyPromise: Promise<void> | null;
    recoveryPromise: Promise<void> | null;
    authRequired: boolean;
    authSuspended: boolean;
    restoreAuthRoute: (() => void) | null;
}
export interface PreparedScopeAttemptSnapshot {
    readonly version: number;
    readonly entry: null | {
        readonly phase: Phase;
        readonly prepared: PreparedScopeOperations | null;
        readonly choices: Readonly<Record<string, 'keep' | 'cancel'>>;
        readonly busy: boolean;
        readonly error: string | null;
        readonly needsReload: boolean;
        readonly backLocked: boolean;
        readonly ownerUid: string;
        readonly authRequired: boolean;
        readonly authSuspended: boolean;
    };
}
const entries = new Map<string, ScopeAttempt>(),
    snapshots = new Map<string, PreparedScopeAttemptSnapshot>(),
    listeners = new Map<string, Set<() => void>>(),
    mountedOwners = new Set<string>(),
    freshReloaders = new Map<string, ScopeStaleReconciler>();
let sequence = 0,
    version = 0;
let closeGuardInstalled = false;
const guardLeases = new Map<string, { release: () => void }>();
const isScopeAuthenticationFailure = (caught: unknown): boolean =>
    (caught instanceof PlannerHttpError &&
        (caught.status === 401 || caught.status === 403)) ||
    (caught instanceof ScopePostCommitError &&
        isScopeAuthenticationFailure(caught.cause));
const resumeAuthenticatedScope = (event: Event) => {
    if (event instanceof CustomEvent && event.detail === null) return;
    const ownerUid = getCurrentUser()?.uid;
    if (!ownerUid) return;
    const attempt = entries.get(ownerUid);
    if (!attempt?.authSuspended) return;
    clearCsrfToken();
    attempt.restoreAuthRoute?.();
    attempt.authSuspended = false;
    publish(ownerUid);
};
const closeGuard = (event: BeforeUnloadEvent) => {
    if ([...entries.values()].some((entry) => entry.dispatchStarted)) {
        event.preventDefault();
        event.returnValue = '';
    }
};
const installCloseGuard = () => {
    if (!closeGuardInstalled && typeof window !== 'undefined') {
        window.addEventListener('beforeunload', closeGuard);
        window.addEventListener('userLoggedIn', resumeAuthenticatedScope);
        closeGuardInstalled = true;
    }
};
const EMPTY = Object.freeze({
        version: 0,
        entry: null,
    }) as PreparedScopeAttemptSnapshot,
    currentOwnerUid = () => {
        const uid = getCurrentUser()?.uid;
        if (!uid) throw new Error('SCOPE_OWNER_REQUIRED');
        return uid;
    };
const publish = (ownerUid: string) => {
    if (entries.size) installCloseGuard();
    const attempt = entries.get(ownerUid),
        publicPrepared =
            attempt &&
            (attempt.phase === 'ready' ||
                attempt.phase === 'applying' ||
                attempt.phase === 'ambiguous')
                ? attempt.prepared
                : null;
    snapshots.set(
        ownerUid,
        Object.freeze({
            version: ++version,
            entry: attempt
                ? Object.freeze({
                      ownerUid,
                      authRequired: attempt.authRequired,
                      authSuspended: attempt.authSuspended,
                      phase: attempt.phase,
                      prepared: publicPrepared,
                      choices: Object.freeze({ ...attempt.choices }),
                      busy:
                          attempt.phase === 'preparing' ||
                          attempt.phase === 'applying' ||
                          attempt.recoveryPromise !== null,
                      error: attempt.error,
                      needsReload:
                          attempt.phase === 'stale-reload' ||
                          attempt.phase === 'postcommit-reload',
                      backLocked:
                          attempt.dispatchStarted ||
                          attempt.phase === 'stale-reload' ||
                          attempt.phase === 'postcommit-reload',
                  })
                : null,
        })
    );
    for (const listener of listeners.get(ownerUid) ?? []) listener();
};
export const getPreparedScopeRequestSnapshot = (
    ownerUid: string
): PreparedScopeAttemptSnapshot => snapshots.get(ownerUid) ?? EMPTY;
export const subscribePreparedScopeRequest = (
    ownerUid: string,
    listener: () => void
) => {
    const set = listeners.get(ownerUid) ?? new Set<() => void>();
    set.add(listener);
    listeners.set(ownerUid, set);
    return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(ownerUid);
    };
};
const focusCleanups = new Set<() => void>();
const restoreScopeTrigger = (attempt: ScopeAttempt) => {
    const trigger = attempt.trigger;
    if (!trigger) return;
    const observer = new MutationObserver(() => restore()),
        cleanup = () => {
            observer.disconnect();
            if (timer !== undefined) clearTimeout(timer);
            focusCleanups.delete(cleanup);
        },
        restore = () => {
            if (
                !trigger.isConnected ||
                getCurrentUser()?.uid !== attempt.ownerUid ||
                entries.has(attempt.ownerUid)
            ) {
                cleanup();
                return;
            }
            if (trigger.matches(':disabled')) return;
            for (
                let node: HTMLElement | null = trigger;
                node;
                node = node.parentElement
            ) {
                const style = window.getComputedStyle(node);
                if (
                    node.hidden ||
                    style.display === 'none' ||
                    style.visibility === 'hidden'
                ) {
                    cleanup();
                    return;
                }
            }
            trigger.focus();
            cleanup();
        };
    focusCleanups.add(cleanup);
    observer.observe(trigger, {
        attributes: true,
        attributeFilter: ['disabled'],
    });
    queueMicrotask(restore);
    const timer = setTimeout(() => {
        restore();
        cleanup();
    }, 250);
};
const isCurrent = (attempt: ScopeAttempt) =>
        entries.get(attempt.ownerUid) === attempt,
    settle = (
        attempt: ScopeAttempt,
        value: unknown | null,
        error?: unknown
    ) => {
        if (attempt.waiter.settled) return;
        attempt.waiter.settled = true;
        if (error === undefined) attempt.waiter.resolve(value);
        else attempt.waiter.reject(error);
    },
    clear = (attempt: ScopeAttempt) => {
        if (!isCurrent(attempt)) return;
        entries.delete(attempt.ownerUid);
        releaseScopeMutation(attempt.ownerUid);
        publish(attempt.ownerUid);
        restoreScopeTrigger(attempt);
    },
    finish = (
        attempt: ScopeAttempt,
        value: unknown | null,
        error?: unknown
    ) => {
        const routed =
            value !== null && error === undefined
                ? currentRouteOwner(attempt)
                : undefined;
        const freshSettlement =
            attempt.freshSettlement ?? routed?.current.current.settle;
        const completed = originalRouteAvailable(attempt)
            ? (attempt.onSettled ?? freshSettlement)
            : (freshSettlement ?? attempt.onSettled);
        clear(attempt);
        if (!completed || value === null || error !== undefined) {
            settle(attempt, value, error);
            return;
        }
        void (async () => {
            try {
                assertScopeOwner(attempt.ownerUid);
                await completed(value);
                assertScopeOwner(attempt.ownerUid);
                settle(attempt, value);
            } catch (caught) {
                settle(attempt, value, caught);
            }
        })();
    },
    definitiveClientError = (caught: unknown) =>
        caught instanceof PlannerHttpError &&
        caught.status >= 400 &&
        caught.status < 500 &&
        caught.status !== 408;
const retryStale = async (attempt: ScopeAttempt): Promise<void> => {
    if (
        !isCurrent(attempt) ||
        attempt.phase !== 'stale-reload' ||
        attempt.staleCause === null
    )
        return;
    if (attempt.recoveryPromise) return attempt.recoveryPromise;
    const work = (async () => {
        attempt.error = null;
        publish(attempt.ownerUid);
        try {
            assertScopeOwner(attempt.ownerUid);
            if (!attempt.staleAuthoritative) {
                try {
                    await attempt.onStale(attempt.staleCause);
                } catch (localFailure) {
                    if (
                        originalRouteAvailable(attempt) &&
                        !(localFailure instanceof ScopeRouteOwnerUnavailable)
                    )
                        throw localFailure;
                    const fresh = freshReloaders.get(attempt.ownerUid);
                    const routed = await useFreshRoute(
                        attempt,
                        undefined,
                        false
                    );
                    if (!fresh && !routed) throw localFailure;
                    await fresh?.(attempt.staleCause);
                }
                assertScopeOwner(attempt.ownerUid);
                attempt.staleAuthoritative = true;
            }
            await attempt.onStale.afterAuthoritativeReload?.(
                attempt.staleCause
            );
            assertScopeOwner(attempt.ownerUid);
            clear(attempt);
        } catch (caught) {
            if (isCurrent(attempt)) {
                attempt.authRequired = isScopeAuthenticationFailure(caught);
                attempt.error = `Scope changed, but authoritative reload failed: ${caught instanceof Error ? caught.message : plannerText('unknown reload error')}. Reload before editing again.`;
                publish(attempt.ownerUid);
            }
        }
    })();
    attempt.recoveryPromise = work;
    publish(attempt.ownerUid);
    await work;
    if (isCurrent(attempt)) {
        attempt.recoveryPromise = null;
        publish(attempt.ownerUid);
    }
};
const retryPostCommit = async (attempt: ScopeAttempt): Promise<void> => {
    if (
        !isCurrent(attempt) ||
        attempt.phase !== 'postcommit-reload' ||
        !attempt.postCommit
    )
        return;
    if (attempt.recoveryPromise) return attempt.recoveryPromise;
    const work = (async () => {
        attempt.error = null;
        publish(attempt.ownerUid);
        try {
            assertScopeOwner(attempt.ownerUid);
            let result: unknown;
            try {
                result = await attempt.postCommit!.reconcile();
            } catch (localFailure) {
                if (
                    originalRouteAvailable(attempt) &&
                    !(localFailure instanceof ScopeRouteOwnerUnavailable)
                )
                    throw localFailure;
                const fresh = freshReloaders.get(attempt.ownerUid),
                    authoritative =
                        attempt.postCommit!.reconcileAuthoritatively;
                if (!authoritative) throw localFailure;
                result = await authoritative(async (saved) => {
                    const routed = await useFreshRoute(
                        attempt,
                        saved,
                        saved !== undefined
                    );
                    if (!fresh && !routed) throw localFailure;
                    await fresh?.(attempt.postCommit!.cause, saved);
                });
            }
            assertScopeOwner(attempt.ownerUid);
            finish(attempt, result);
        } catch (caught) {
            if (isCurrent(attempt)) {
                attempt.authRequired = isScopeAuthenticationFailure(caught);
                attempt.error = `Scope committed, but recovery failed: ${caught instanceof Error ? caught.message : plannerText('unknown error')}. Reload retries only the committed target.`;
                publish(attempt.ownerUid);
            }
        }
    })();
    attempt.recoveryPromise = work;
    publish(attempt.ownerUid);
    await work;
    if (isCurrent(attempt)) {
        attempt.recoveryPromise = null;
        publish(attempt.ownerUid);
    }
};
const retainConflict = (attempt: ScopeAttempt, caught: unknown) => {
    attempt.phase = 'stale-reload';
    attempt.staleCause = caught;
    attempt.staleAuthoritative = false;
    attempt.error = plannerText(
        'Scope changed. Reload authoritative data before another preview.'
    );
    settle(attempt, null);
    publish(attempt.ownerUid);
    void retryStale(attempt);
};
const retainPostCommit = (
    attempt: ScopeAttempt,
    caught: ScopePostCommitError<unknown>
) => {
    attempt.phase = 'postcommit-reload';
    attempt.postCommit = caught;
    attempt.authRequired = isScopeAuthenticationFailure(caught);
    attempt.error = caught.deferReconcile
        ? `Scope committed, but owner publication failed: ${caught.cause instanceof Error ? caught.cause.message : plannerText('unknown error')}. Reload retries publication or a fresh owner reload for the same committed target.`
        : plannerText(
              'Scope committed, but exact canonical recovery failed. Reload retries only the same target.'
          );
    publish(attempt.ownerUid);
    if (!caught.deferReconcile)
        void Promise.resolve().then(() => retryPostCommit(attempt));
};
const prepareAttempt = (attempt: ScopeAttempt): Promise<void> => {
    if (attempt.preparePromise) return attempt.preparePromise;
    const work = (async () => {
        try {
            assertScopeOwner(attempt.ownerUid);
            const prepared = await attempt.factory();
            if (!isCurrent(attempt)) return;
            attempt.prepared = prepared;
            assertScopeOwner(attempt.ownerUid);
            attempt.phase = 'ready';
            attempt.error = null;
            publish(attempt.ownerUid);
        } catch (caught) {
            if (!isCurrent(attempt)) return;
            if (caught instanceof ScopeOwnerChanged) {
                attempt.phase = attempt.prepared ? 'ready' : 'preparing';
                attempt.error = plannerText(
                    'The original owner must return before this exact preview can continue.'
                );
                publish(attempt.ownerUid);
                return;
            }
            if (isPlannerConflict(caught)) {
                retainConflict(attempt, caught);
                return;
            }
            finish(attempt, null, caught);
        }
    })();
    attempt.preparePromise = work;
    publish(attempt.ownerUid);
    void work.finally(() => {
        if (isCurrent(attempt)) {
            attempt.preparePromise = null;
            publish(attempt.ownerUid);
        }
    });
    return work;
};
export function requestPreparedScope<P extends PreparedScopeOperations, T>(
    factory: Factory<P>,
    apply: Apply<P, T>,
    onStale: ScopeStaleReconciler,
    capturedOwnerUid?: string,
    originMounted?: { readonly current: boolean },
    onSettled?: (saved: T) => void | Promise<void>,
    routeKey?: string
): Promise<T | null> {
    const ownerUid = capturedOwnerUid ?? currentOwnerUid();
    assertScopeOwner(ownerUid);
    if (!mountedOwners.has(ownerUid))
        throw new Error('PREPARED_SCOPE_HOST_NOT_MOUNTED');
    const existing = entries.get(ownerUid);
    if (existing)
        throw new Error(
            existing.dispatchStarted ||
            existing.phase === 'ambiguous' ||
            existing.phase === 'stale-reload' ||
            existing.phase === 'postcommit-reload'
                ? 'SCOPE_RELOAD_REQUIRED'
                : 'SCOPE_PREVIEW_ALREADY_OPEN'
        );
    const trigger =
        typeof document !== 'undefined' &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
            ? document.activeElement
            : null;
    claimScopeMutation(ownerUid);
    let resolve!: (value: unknown | null) => void,
        reject!: (error: unknown) => void;
    const result = new Promise<T | null>((ok, fail) => {
            resolve = (value) => ok(value as T | null);
            reject = fail;
        }),
        attempt: ScopeAttempt = {
            id: ++sequence,
            trigger,
            routeKey: routeKey ?? null,
            freshSettlement: null,
            originMounted: originMounted ?? null,
            onSettled: (onSettled as ScopeAttempt['onSettled']) ?? null,
            ownerUid,
            factory: factory as Factory<PreparedScopeOperations>,
            apply: apply as Apply<PreparedScopeOperations, unknown>,
            onStale,
            waiter: { settled: false, resolve, reject },
            phase: 'preparing',
            prepared: null,
            choices: {},
            sealedChoices: null,
            dispatchStarted: false,
            error: null,
            staleCause: null,
            staleAuthoritative: false,
            postCommit: null,
            preparePromise: null,
            applyPromise: null,
            recoveryPromise: null,
            authRequired: false,
            authSuspended: false,
            restoreAuthRoute: null,
        };
    void result.catch(() => undefined);
    entries.set(ownerUid, attempt);
    publish(ownerUid);
    void prepareAttempt(attempt);
    return result;
}
const syntheticOwnerRecovery = (
    attempt: ScopeAttempt,
    value: unknown,
    cause: unknown
) =>
    new ScopePostCommitError(
        cause,
        preparedScopeTargetUids(attempt.prepared!),
        async () => {
            assertScopeOwner(attempt.ownerUid);
            return value;
        },
        {
            deferReconcile: true,
            reconcileAuthoritatively: async (reload) => {
                assertScopeOwner(attempt.ownerUid);
                await reload(value);
                assertScopeOwner(attempt.ownerUid);
                return value;
            },
        }
    );
export function applyPreparedScopeRequest(ownerUid: string): Promise<void> {
    const attempt = entries.get(ownerUid);
    if (
        !attempt ||
        !attempt.prepared ||
        !['ready', 'ambiguous'].includes(attempt.phase)
    )
        return Promise.resolve();
    if (attempt.applyPromise) return attempt.applyPromise;
    try {
        assertScopeOwner(ownerUid);
    } catch (caught) {
        attempt.error =
            caught instanceof Error ? caught.message : 'SCOPE_OWNER_CHANGED';
        publish(ownerUid);
        return Promise.resolve();
    }
    if (!attempt.dispatchStarted) {
        const required = Object.keys(
            attempt.prepared.preview.protected_options
        );
        if (
            required.length !== Object.keys(attempt.choices).length ||
            required.some(
                (key) => !['keep', 'cancel'].includes(attempt.choices[key])
            )
        ) {
            attempt.error = plannerText(
                'Choose an outcome for every protected block before applying.'
            );
            publish(ownerUid);
            return Promise.resolve();
        }
        attempt.sealedChoices = Object.freeze(structuredClone(attempt.choices));
        attempt.dispatchStarted = true;
    }
    attempt.phase = 'applying';
    attempt.error = null;
    const work = (async () => {
        try {
            const value = await attempt.apply(
                attempt.prepared!,
                attempt.sealedChoices as Record<string, 'keep' | 'cancel'>
            );
            if (!isCurrent(attempt)) return;
            try {
                assertScopeOwner(ownerUid);
                finish(attempt, value);
            } catch (caught) {
                retainPostCommit(
                    attempt,
                    syntheticOwnerRecovery(attempt, value, caught)
                );
            }
        } catch (caught) {
            if (!isCurrent(attempt)) return;
            if (caught instanceof ScopePostCommitError) {
                retainPostCommit(
                    attempt,
                    caught as ScopePostCommitError<unknown>
                );
                return;
            }
            if (isPlannerConflict(caught)) {
                retainConflict(attempt, caught);
                return;
            }
            if (definitiveClientError(caught)) {
                finish(attempt, null, caught);
                return;
            }
            attempt.phase = 'ambiguous';
            attempt.error = `Apply outcome is unknown${caught instanceof Error ? `: ${caught.message}` : ''}. Retry uses the exact frozen request and idempotency key.`;
            publish(ownerUid);
        }
    })();
    attempt.applyPromise = work;
    publish(ownerUid);
    void work.finally(() => {
        if (isCurrent(attempt)) {
            attempt.applyPromise = null;
            publish(ownerUid);
        }
    });
    return work;
}
export const choosePreparedScopeRequest = (
    ownerUid: string,
    key: string,
    value: 'keep' | 'cancel'
) => {
    const attempt = entries.get(ownerUid);
    if (!attempt || attempt.phase !== 'ready' || attempt.dispatchStarted)
        return;
    assertScopeOwner(ownerUid);
    if (
        !attempt.prepared ||
        !Object.prototype.hasOwnProperty.call(
            attempt.prepared.preview.protected_options,
            key
        ) ||
        !['keep', 'cancel'].includes(value)
    )
        throw new Error('SCOPE_CHOICE_UNKNOWN');
    attempt.choices = { ...attempt.choices, [key]: value };
    publish(ownerUid);
};
export const backPreparedScopeRequest = (ownerUid: string) => {
    const attempt = entries.get(ownerUid);
    if (
        !attempt ||
        attempt.dispatchStarted ||
        !['preparing', 'ready'].includes(attempt.phase)
    )
        return;
    finish(attempt, null);
};
export const reloadPreparedScopeRequest = (ownerUid: string): Promise<void> => {
    const attempt = entries.get(ownerUid);
    if (!attempt) return Promise.resolve();
    return attempt.phase === 'stale-reload'
        ? retryStale(attempt)
        : attempt.phase === 'postcommit-reload'
          ? retryPostCommit(attempt)
          : Promise.resolve();
};
const registerHost = (ownerUid: string, reload?: ScopeStaleReconciler) => {
    if (mountedOwners.has(ownerUid))
        throw new Error('PREPARED_SCOPE_HOST_DUPLICATE');
    mountedOwners.add(ownerUid);
    if (reload) freshReloaders.set(ownerUid, reload);
    const retained = entries.get(ownerUid);
    if (retained?.phase === 'preparing' && !retained.preparePromise)
        void prepareAttempt(retained);
    return () => {
        mountedOwners.delete(ownerUid);
        if (!reload || freshReloaders.get(ownerUid) === reload)
            freshReloaders.delete(ownerUid);
    };
};
export const __resetPreparedScopeRequestsForTests = () => {
    if (closeGuardInstalled) {
        window.removeEventListener('beforeunload', closeGuard);
        window.removeEventListener('userLoggedIn', resumeAuthenticatedScope);
        closeGuardInstalled = false;
    }
    for (const attempt of entries.values()) {
        releaseScopeMutation(attempt.ownerUid);
        settle(attempt, null, new Error('SCOPE_TEST_RESET'));
    }
    const owners = new Set([...entries.keys(), ...snapshots.keys()]);
    for (const cleanup of focusCleanups) cleanup();
    for (const lease of guardLeases.values()) lease.release();
    guardLeases.clear();
    routeOwners.clear();
    entries.clear();
    snapshots.clear();
    mountedOwners.clear();
    freshReloaders.clear();
    for (const owner of owners) publish(owner);
};
export interface RouteOwnedPreparedScopeRequest<
    P extends PreparedScopeOperations,
    T,
> {
    capturedOwnerUid?: string;
    routeKey?: string;
    mounted: { readonly current: boolean };
    factory: Factory<P>;
    apply(prepared: P, choices: Record<string, 'keep' | 'cancel'>): Promise<T>;
    onCommitted: ScopeOwnerCommitted<T>;
    onSettled?(saved: T): void | Promise<void>;
    onStale: ScopeStaleReconciler;
    targetUids?(prepared: P): readonly string[];
}
export function requestRouteOwnedPreparedScope<
    P extends PreparedScopeOperations,
    T,
>(options: RouteOwnedPreparedScopeRequest<P, T>): Promise<T | null> {
    const ownerUid = options.capturedOwnerUid ?? currentOwnerUid(),
        stale = Object.assign(
            async (caught: unknown) => {
                assertScopeOwner(ownerUid);
                if (!options.mounted.current)
                    throw new ScopeRouteOwnerUnavailable();
                await options.onStale(caught);
                assertScopeOwner(ownerUid);
            },
            options.onStale.afterAuthoritativeReload
                ? {
                      afterAuthoritativeReload: (caught: unknown) =>
                          options.onStale.afterAuthoritativeReload!(caught),
                  }
                : {}
        );
    return requestPreparedScope(
        options.factory,
        (prepared, choices) =>
            withScopeOwnerCommit(
                options.targetUids?.(prepared) ??
                    preparedScopeTargetUids(prepared),
                () => options.apply(prepared, choices),
                Object.assign(
                    (value: T) =>
                        withMountedScopeOwner(ownerUid, options.mounted, () =>
                            options.onCommitted(value)
                        ),
                    options.onCommitted.afterAuthoritativeReload
                        ? {
                              afterAuthoritativeReload: async (value: T) => {
                                  assertScopeOwner(ownerUid);
                                  await options.onCommitted
                                      .afterAuthoritativeReload!(value);
                                  assertScopeOwner(ownerUid);
                              },
                          }
                        : {}
                )
            ),
        stale,
        ownerUid,
        options.mounted,
        options.onSettled,
        options.routeKey
    );
}
export function usePreparedScopeRequestLocked(): boolean {
    const ownerUid = useCurrentScopeOwner(),
        subscribe = useMemo(
            () => (listener: () => void) =>
                ownerUid
                    ? subscribePreparedScopeRequest(ownerUid, listener)
                    : () => {},
            [ownerUid]
        ),
        read = useMemo(
            () => () =>
                ownerUid ? getPreparedScopeRequestSnapshot(ownerUid) : EMPTY,
            [ownerUid]
        );
    return useSyncExternalStore(subscribe, read, read).entry !== null;
}
function useCurrentScopeOwner() {
    const [, refresh] = useState(0);
    useEffect(() => {
        const changed = () => refresh((value) => value + 1);
        window.addEventListener('userLoggedIn', changed);
        window.addEventListener('currentUserChanged', changed);
        window.addEventListener('storage', changed);
        return () => {
            window.removeEventListener('userLoggedIn', changed);
            window.removeEventListener('currentUserChanged', changed);
            window.removeEventListener('storage', changed);
        };
    }, []);
    return getCurrentUser()?.uid ?? null;
}
export default function PreparedScopeRequestHost({
    labels = {},
    reload,
}: {
    labels?: Readonly<Record<string, string>>;
    reload?: ScopeStaleReconciler;
}) {
    usePlannerLanguage();

    const ownerUid = useCurrentScopeOwner(),
        subscribe = useMemo(
            () => (listener: () => void) =>
                ownerUid
                    ? subscribePreparedScopeRequest(ownerUid, listener)
                    : () => {},
            [ownerUid]
        ),
        read = useMemo(
            () => () =>
                ownerUid ? getPreparedScopeRequestSnapshot(ownerUid) : EMPTY,
            [ownerUid]
        ),
        snapshot = useSyncExternalStore(subscribe, read, read);
    const navigation = useContext(UNSAFE_NavigationContext),
        location = useContext(UNSAFE_LocationContext)?.location;
    const boundary = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (!ownerUid) return;
        const navigator = navigation?.navigator ?? {
            push: () => {},
            replace: () => {},
            go: () => {},
        };
        guardLeases.get(ownerUid)?.release();
        const release = installTaskEstimateGuard({
            navigator,
            isLocked: () => {
                const retained = entries.get(ownerUid);
                return (
                    getCurrentUser()?.uid === ownerUid &&
                    Boolean(
                        retained &&
                            !retained.authSuspended &&
                            (retained.dispatchStarted ||
                                retained.phase === 'stale-reload')
                    )
                );
            },
            boundary: () => boundary.current,
            onAuthRecovery: () => {
                const retained = entries.get(ownerUid);
                if (retained) {
                    retained.authSuspended = true;
                    publish(ownerUid);
                }
            },
            onBlocked: () => {
                const first = boundary.current?.querySelector<HTMLElement>(
                    'button:not(:disabled)'
                );
                (first ?? boundary.current)?.focus();
            },
        });
        const lease = { release };
        guardLeases.set(ownerUid, lease);
        return () => {
            if (entries.get(ownerUid)?.authSuspended) return;
            if (guardLeases.get(ownerUid) === lease) {
                release();
                guardLeases.delete(ownerUid);
            }
        };
    }, [ownerUid, navigation?.navigator]);
    useLayoutEffect(() => {
        if (!ownerUid || location?.pathname === '/login') return;
        const retained = entries.get(ownerUid);
        if (retained?.authSuspended) {
            retained.authSuspended = false;
            publish(ownerUid);
        }
    }, [ownerUid, location?.pathname]);
    useEffect(
        () => (ownerUid ? registerHost(ownerUid, reload) : undefined),
        [ownerUid, reload]
    );
    const controller = useMemo(
        () => ({
            prepared: snapshot.entry?.prepared ?? null,
            choices: { ...(snapshot.entry?.choices ?? {}) },
            busy: snapshot.entry?.busy ?? false,
            error: snapshot.entry?.error ?? null,
            needsReload: snapshot.entry?.needsReload ?? false,
            backLocked: snapshot.entry?.backLocked ?? false,
            request: async () => {
                throw new Error('USE_REQUEST_PREPARED_SCOPE');
            },
            choose: (key: string, value: 'keep' | 'cancel') => {
                if (ownerUid) choosePreparedScopeRequest(ownerUid, key, value);
            },
            applyNow: () =>
                ownerUid
                    ? applyPreparedScopeRequest(ownerUid)
                    : Promise.resolve(),
            reloadNow: () =>
                ownerUid
                    ? reloadPreparedScopeRequest(ownerUid)
                    : Promise.resolve(),
            back: () => {
                if (ownerUid) backPreparedScopeRequest(ownerUid);
            },
            isApplying: () => snapshot.entry?.phase === 'applying',
            requiresReload: () => Boolean(snapshot.entry),
        }),
        [ownerUid, snapshot]
    );
    const signIn = () => {
        if (!ownerUid || !navigation) return;
        const retained = entries.get(ownerUid);
        if (!retained?.authRequired) return;
        const restore = location
            ? `${location.pathname}${location.search}${location.hash}`
            : '/today';
        retained.restoreAuthRoute = () =>
            navigation.navigator.replace(restore, null);
        retained.authSuspended = true;
        publish(ownerUid);
        clearCsrfToken();
        window.dispatchEvent(new CustomEvent('userLoggedIn', { detail: null }));
        navigation.navigator.push('/login', null);
    };
    return ownerUid && !snapshot.entry?.authSuspended
        ? createPortal(
              <div
                  ref={boundary}
                  tabIndex={-1}
                  data-planner-scope-owner={ownerUid}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
              >
                  <PreparedScopeRequestDialog
                      title={plannerText('Confirm planner changes')}
                      onSignIn={
                          snapshot.entry?.authRequired ? signIn : undefined
                      }
                      controller={controller}
                      labels={labels}
                  />
              </div>,
              document.body
          )
        : null;
}

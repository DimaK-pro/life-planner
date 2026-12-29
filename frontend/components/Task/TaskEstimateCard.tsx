import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { FormEvent, useEffect, useRef, useState } from 'react';
import type { Task } from '../../entities/Task';
import { getStatusString } from '../../constants/taskStatus';
import {
    applyPreparedPlannerAttempt,
    isPlannerConflict,
    PlannerHttpError,
    preparePlannerAttempt,
    type PlannerApplyResult,
    type PreparedPlannerAttempt,
} from '../../utils/plannerService';
import {
    materializeTaskEffect,
    terminalEffect,
} from '../../utils/plannerEffectMapper';
import { getApiPath } from '../../config/paths';
import { getDefaultHeaders } from '../../utils/authUtils';
import { TaskPreviewCancelled } from '../../utils/taskMutationErrors';

export async function readTaskEstimate(uid: string): Promise<Task> {
    const response = await fetch(
        getApiPath(`task/${encodeURIComponent(uid)}`),
        {
            credentials: 'include',
            headers: getDefaultHeaders(),
        }
    );
    if (!response.ok)
        throw new PlannerHttpError(
            response.status,
            'TASK_REFETCH_FAILED',
            response.status === 401
                ? plannerText('Authentication required')
                : 'Failed to fetch task.'
        );
    return response.json();
}

export function publishTaskEstimateRows(
    rows: Task[],
    uid: string,
    expectedRevision: number,
    updated: Task
): Task[] {
    const matches = rows.filter((row) => row.uid === uid);
    const current = matches[0];
    const reconciled =
        current?.planner_revision === updated.planner_revision &&
        typeof updated.etag === 'string' &&
        updated.etag.length > 0 &&
        current?.etag === updated.etag;
    if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 1 ||
        !Number.isSafeInteger(updated.planner_revision) ||
        updated.planner_revision! < expectedRevision ||
        matches.length !== 1 ||
        updated.uid !== uid ||
        (current.planner_revision !== expectedRevision && !reconciled)
    )
        throw new Error('TASK_CLIENT_CAS_FAILED');
    return rows.map((row) => (row.uid === uid ? updated : row));
}

export function installTaskEstimateGuard(input: {
    navigator: {
        push(...args: any[]): any;
        replace(...args: any[]): any;
        go(...args: any[]): any;
    };
    isLocked(): boolean;
    boundary(): HTMLElement | null;
    onBlocked(): void;
    onAuthRecovery?(): void;
}): () => void {
    const historySnapshot = () => ({
        state: window.history.state,
        href: window.location.href,
    });
    let saved = historySnapshot();
    const original = {
        push: input.navigator.push,
        replace: input.navigator.replace,
        go: input.navigator.go,
    };
    const wrapped = { ...original };
    for (const method of ['push', 'replace', 'go'] as const) {
        wrapped[method] = (...args: any[]) => {
            if (input.isLocked()) {
                const destination = args[0];
                const pathname =
                    typeof destination === 'string'
                        ? destination.split(/[?#]/, 1)[0]
                        : destination?.pathname;
                if (method !== 'go' && pathname === '/login') {
                    input.onAuthRecovery?.();
                } else {
                    input.onBlocked();
                    return;
                }
            }
            const result = original[method].apply(input.navigator, args);
            saved = historySnapshot();
            return result;
        };
        input.navigator[method] = wrapped[method];
    }
    const preventOutside = (event: Event) => {
        if (!input.isLocked()) return;
        const boundary = input.boundary();
        if (
            boundary &&
            (event.composedPath().includes(boundary) ||
                (event.target instanceof Node &&
                    boundary.contains(event.target)))
        )
            return;
        event.preventDefault();
        event.stopImmediatePropagation();
        input.onBlocked();
    };
    const preventClose = (event: BeforeUnloadEvent) => {
        if (!input.isLocked()) return;
        event.preventDefault();
        event.returnValue = '';
    };
    const preventTraversal = (event: PopStateEvent) => {
        if (!input.isLocked()) {
            saved = historySnapshot();
            return;
        }
        event.stopImmediatePropagation();
        const previous = saved.state?.idx;
        const current = window.history.state?.idx;
        if (Number.isSafeInteger(previous) && Number.isSafeInteger(current)) {
            if (previous === current && window.location.href === saved.href)
                return;
            if (previous !== current) {
                try {
                    window.history.go(previous - current);
                    input.onBlocked();
                    return;
                } catch {
                    /* Keep the mounted editor if history traversal is unavailable. */
                }
            }
        }
        window.history.replaceState(saved.state, '', saved.href);
        input.onBlocked();
    };
    window.addEventListener('click', preventOutside, true);
    window.addEventListener('keydown', preventOutside, true);
    window.addEventListener('beforeunload', preventClose);
    window.addEventListener('popstate', preventTraversal, true);
    return () => {
        for (const method of ['push', 'replace', 'go'] as const)
            if (input.navigator[method] === wrapped[method])
                input.navigator[method] = original[method];
        window.removeEventListener('click', preventOutside, true);
        window.removeEventListener('keydown', preventOutside, true);
        window.removeEventListener('beforeunload', preventClose);
        window.removeEventListener('popstate', preventTraversal, true);
    };
}

export interface TaskEstimateTarget {
    readonly ownerUid: string;
    readonly uid: string;
    readonly revision: number;
    readonly minutes: number | null;
}
export interface TaskEstimateSession {
    ownerUid: string;
    task: Task;
    isCurrent(): boolean;
    currentRows(): Task[];
    read(uid: string): Promise<Task>;
    publish(expectedRevision: number, updated: Task): void;
    onDispatch(): void;
    onSealChange?(sealed: boolean): void;
    reload?(): Promise<void>;
}
export function createTaskEstimateController(
    deps: {
        prepare?: typeof preparePlannerAttempt;
        apply?: typeof applyPreparedPlannerAttempt;
        materialize?: typeof materializeTaskEffect;
    } = {}
) {
    const prepare = deps.prepare ?? preparePlannerAttempt;
    const apply = deps.apply ?? applyPreparedPlannerAttempt;
    const materialize = deps.materialize ?? materializeTaskEffect;
    let pending = false;
    let sealed = false;
    let authRequired = false;
    let target: TaskEstimateTarget | null = null;
    let attempt: PreparedPlannerAttempt | null = null;
    let committed: PlannerApplyResult | null = null;
    let preimage: Task | null = null;
    const discard = (session: TaskEstimateSession) => {
        const wasSealed = sealed;
        target = null;
        attempt = null;
        preimage = null;
        committed = null;
        sealed = false;
        authRequired = false;
        if (wasSealed) session.onSealChange?.(false);
    };
    return {
        get pending() {
            return pending;
        },
        get sealed() {
            return sealed;
        },
        get authRequired() {
            return authRequired;
        },
        get target() {
            return target;
        },
        async save(minutes: number | null, session: TaskEstimateSession) {
            if (pending) throw new Error('TASK_ESTIMATE_PENDING');
            if (
                sealed &&
                target &&
                (target.ownerUid !== session.ownerUid ||
                    target.uid !== session.task.uid ||
                    target.minutes !== minutes)
            )
                throw new Error('TASK_ESTIMATE_SEALED');
            const assertCurrent = () => {
                if (!session.isCurrent())
                    throw new Error('TASK_ESTIMATE_SESSION_CHANGED');
            };
            assertCurrent();
            pending = true;
            try {
                if (!target) {
                    target = Object.freeze({
                        ownerUid: session.ownerUid,
                        uid: session.task.uid!,
                        revision: session.task.planner_revision!,
                        minutes,
                    });
                    preimage = structuredClone(session.task);
                }
                if (!attempt)
                    attempt = await prepare({
                        changes: [
                            {
                                type: 'task_update',
                                uid: target.uid,
                                expected_revision: target.revision,
                                estimated_minutes: minutes,
                            },
                        ],
                    });
                assertCurrent();
                sealed = true;
                session.onSealChange?.(true);
                if (!committed) {
                    session.onDispatch();
                    committed = await apply(attempt, {});
                }
                assertCurrent();
                if (committed.request_id !== attempt.idempotencyKey)
                    throw new Error('TASK_ESTIMATE_RECEIPT_MISMATCH');
                let updated: Task;
                let publicationRevision = target.revision;
                const observed: { row?: Task; cacheRevision?: number } = {};
                try {
                    updated = await materialize({
                        result: committed,
                        uid: target.uid,
                        types: ['task_update'],
                        expectedRevision: target.revision,
                        current: [preimage!],
                        read: async (uid) => {
                            observed.cacheRevision = session
                                .currentRows()
                                .find(
                                    (row) => row.uid === uid
                                )?.planner_revision;
                            const row = await session.read(uid);
                            assertCurrent();
                            observed.row = row;
                            return row;
                        },
                    });
                } catch (caught) {
                    const row = observed.row;
                    if (
                        !(caught instanceof Error) ||
                        caught.message !== 'TASK_REFETCH_CAS_FAILED' ||
                        !row ||
                        !Number.isSafeInteger(row.planner_revision) ||
                        row.planner_revision! <= target.revision + 1
                    )
                        throw caught;
                    // A matching receipt proves the write. A later native version
                    // is reconciled read-only; it is never presented as that old effect.
                    const effect = terminalEffect(
                        committed,
                        'task',
                        target.uid,
                        ['task_update']
                    );
                    const after = effect.after as Record<string, unknown>;
                    const nativeStates = [
                        'not_started',
                        'in_progress',
                        'done',
                        'archived',
                        'waiting',
                        'cancelled',
                        'planned',
                    ];
                    const statusValid =
                        typeof row.status === 'number'
                            ? Number.isInteger(row.status) &&
                              row.status >= 0 &&
                              row.status <= 6
                            : nativeStates.includes(row.status);
                    if (
                        after.planner_revision !== target.revision + 1 ||
                        row.uid !== target.uid ||
                        typeof row.etag !== 'string' ||
                        !/^"task:[0-9a-f]{64}:([1-9]\d*)"$/.test(row.etag) ||
                        row.etag.slice(row.etag.lastIndexOf(':') + 1, -1) !==
                            String(row.planner_revision) ||
                        !statusValid ||
                        !Number.isSafeInteger(observed.cacheRevision) ||
                        observed.cacheRevision! < 1
                    )
                        throw new Error('TASK_ESTIMATE_RECONCILIATION_INVALID');
                    updated = {
                        ...row,
                        status:
                            typeof row.status === 'number'
                                ? getStatusString(row.status)
                                : row.status,
                    };
                    publicationRevision = observed.cacheRevision!;
                }
                assertCurrent();
                session.publish(publicationRevision, updated);
                discard(session);
            } catch (caught) {
                if (
                    sealed &&
                    caught instanceof PlannerHttpError &&
                    (caught.status === 401 || caught.status === 403)
                )
                    authRequired = true;
                if (isPlannerConflict(caught)) {
                    discard(session);
                    if (session.isCurrent() && session.reload) {
                        await session.reload();
                        assertCurrent();
                    }
                } else if (!sealed) discard(session);
                throw caught;
            } finally {
                pending = false;
            }
        },
    };
}

export interface TaskEstimateCardProps {
    estimatedMinutes: number | null;
    disabled: boolean;
    sealed?: boolean;
    onSignIn?(): void;
    onSave(minutes: number | null): Promise<void>;
}

export const parseEstimate = (value: string): number | null => {
    if (value.trim() === '') return null;
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) {
        throw new Error(plannerText('Enter a whole number from 5 to 1440'));
    }
    return minutes;
};

const TaskEstimateCard: React.FC<TaskEstimateCardProps> = ({
    estimatedMinutes,
    disabled,
    sealed = false,
    onSave,
    onSignIn,
}) => {
    usePlannerLanguage();

    const [value, setValue] = useState(
        estimatedMinutes === null ? '' : String(estimatedMinutes)
    );
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const mounted = useRef(true);
    const savingRef = useRef(false);
    const syncedEstimate = useRef(estimatedMinutes);
    const dirty = useRef(false);
    const generation = useRef(0);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            generation.current++;
        };
    }, []);
    useEffect(() => {
        if (sealed || saving || syncedEstimate.current === estimatedMinutes)
            return;
        syncedEstimate.current = estimatedMinutes;
        if (dirty.current) return;
        setValue(estimatedMinutes === null ? '' : String(estimatedMinutes));
        setError(null);
    }, [estimatedMinutes, sealed, saving]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (disabled || savingRef.current) return;
        const token = ++generation.current;
        setError(null);
        try {
            const parsed = parseEstimate(value);
            savingRef.current = true;
            setSaving(true);
            await onSave(parsed);
            dirty.current = false;
        } catch (caught) {
            if (
                mounted.current &&
                generation.current === token &&
                !(caught instanceof TaskPreviewCancelled)
            ) {
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to save estimate')
                );
            }
        } finally {
            savingRef.current = false;
            if (mounted.current && generation.current === token)
                setSaving(false);
        }
    };

    return (
        <form
            onSubmit={submit}
            className="border-b border-gray-200 py-4 dark:border-gray-700"
        >
            <label
                htmlFor="task-estimate"
                className="block text-sm font-medium text-gray-700 dark:text-gray-200"
            >
                {plannerText('Estimated minutes')}
            </label>
            <div className="mt-2 flex items-center gap-2">
                <input
                    id="task-estimate"
                    inputMode="numeric"
                    value={value}
                    disabled={disabled || saving || sealed}
                    onChange={(event) => {
                        if (!disabled && !savingRef.current && !sealed) {
                            dirty.current = true;
                            setValue(event.target.value);
                        }
                    }}
                    className="w-28 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                />
                <button
                    type="submit"
                    disabled={disabled || saving}
                    className="rounded-lg bg-blue-600 px-3 py-2 text-sm text-white disabled:opacity-50"
                >
                    {plannerText('Save estimate')}
                </button>
                {onSignIn && (
                    <button
                        type="button"
                        onClick={onSignIn}
                        disabled={saving}
                        className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200"
                    >
                        {plannerText('Sign in to retry')}
                    </button>
                )}
            </div>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {plannerText('Estimate for planning, not tracked time.')}
            </p>
            {error && (
                <p role="alert" className="mt-2 text-sm text-red-600">
                    {error}
                </p>
            )}
        </form>
    );
};

export default TaskEstimateCard;

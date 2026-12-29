import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    assertScopeMutationIdle,
    registerTaskMutationActivity,
} from '../../utils/plannerScopeAdmission';
import React, {
    useCallback,
    useEffect,
    useRef,
    useSyncExternalStore,
} from 'react';
import type { Task } from '../../entities/Task';
import {
    fetchTaskByUid,
    fetchTasks,
    reconcileTaskIngressRows,
} from '../../utils/tasksService';
import { PlannerHttpError } from '../../utils/plannerService';
import {
    TaskStatePostCommitError,
    TaskUpdatePostCommitError,
    type PreparedTaskState,
    type PreparedTaskUpdate,
} from '../../utils/taskPlannerAdapter';
import { getTaskGraphAttemptSnapshot } from '../../utils/taskGraphAttemptRegistry';
import { getCurrentUser } from '../../utils/userUtils';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { useStore } from '../../store/useStore';
import PlannerPreviewDialog from './PlannerPreviewDialog';
type Choice = 'keep' | 'cancel';
type Factory = () => Promise<PreparedTaskUpdate>;
type Apply = (
    prepared: PreparedTaskUpdate,
    choices: Record<string, Choice>
) => Promise<Task>;
export type TaskStateAttemptPhase =
    | 'preparing'
    | 'ready'
    | 'applying'
    | 'ambiguous'
    | 'committed-reconcile'
    | 'publication'
    | 'definitive-reload'
    | 'rejected';
interface Entry {
    kind: 'state' | 'fields' | 'recurrence';
    attemptId: string;
    ownerUid: string;
    taskUid: string;
    phase: TaskStateAttemptPhase;
    factory: Factory;
    apply: Apply;
    prepared?: PreparedTaskUpdate;
    choices: Record<string, Choice>;
    sealedChoices?: Readonly<Record<string, Choice>>;
    preparePromise?: Promise<PreparedTaskUpdate>;
    applyPromise?: Promise<Task | null>;
    recoveryPromise?: Promise<Task | null>;
    postCommit?: TaskStatePostCommitError | TaskUpdatePostCommitError;
    result?: Task;
    error?: unknown;
    completion: Promise<Task | null>;
    resolve(value: Task | null): void;
    reject(error: unknown): void;
    settled: boolean;
}
export interface TaskStateAttemptSnapshot {
    kind: 'state' | 'fields' | 'recurrence';
    version: number;
    ownerUid: string | null;
    active: boolean;
    attemptId: string | null;
    taskUid: string | null;
    phase: TaskStateAttemptPhase | 'idle';
    prepared: PreparedTaskUpdate | null;
    choices: Readonly<Record<string, Choice>>;
    message: string | null;
}
export class TaskStateAttemptReloaded extends Error {
    readonly cause: unknown;
    constructor(cause: unknown) {
        super('TASK_STATE_DEFINITIVE_RESULT_RELOADED');
        this.name = 'TaskStateAttemptReloaded';
        this.cause = cause;
    }
}
interface Owners {
    publish(task: Task): Promise<Task>;
    reloadDefinitive(taskUid: string): Promise<void>;
}
const entries = new Map<string, Entry>(),
    listeners = new Set<() => void>(),
    snapshots = new Map<string, TaskStateAttemptSnapshot>();
let version = 0;
let closeGuardInstalled = false;
const closeGuard = (event: BeforeUnloadEvent) => {
    if (
        [...entries.values()].some((row) =>
            [
                'applying',
                'ambiguous',
                'committed-reconcile',
                'publication',
            ].includes(row.phase)
        )
    ) {
        event.preventDefault();
        event.returnValue = '';
    }
};
const installCloseGuard = () => {
    if (!closeGuardInstalled && typeof window !== 'undefined') {
        window.addEventListener('beforeunload', closeGuard);
        closeGuardInstalled = true;
    }
};
const EMPTY: TaskStateAttemptSnapshot = Object.freeze({
    kind: 'state',
    version: 0,
    ownerUid: null,
    active: false,
    attemptId: null,
    taskUid: null,
    phase: 'idle',
    prepared: null,
    choices: Object.freeze({}),
    message: null,
});
registerTaskMutationActivity('task-state', (ownerUid) => entries.has(ownerUid));
const assertOwner = (ownerUid: string) => {
        if (getCurrentUser()?.uid !== ownerUid)
            throw new Error('TASK_STATE_OWNER_CHANGED');
    },
    message = (caught: unknown) =>
        caught instanceof Error
            ? caught.message
            : caught === undefined
              ? null
              : plannerText('Unknown Task state failure');
const emit = (ownerUid: string) => {
    installCloseGuard();
    version++;
    const entry = entries.get(ownerUid);
    snapshots.set(
        ownerUid,
        Object.freeze({
            kind: entry?.kind ?? 'state',
            version,
            ownerUid,
            active: Boolean(entry),
            attemptId: entry?.attemptId ?? null,
            taskUid: entry?.taskUid ?? null,
            phase: entry?.phase ?? 'idle',
            prepared: entry?.prepared ?? null,
            choices: Object.freeze({ ...entry?.choices }),
            message: message(entry?.error),
        })
    );
    for (const listener of listeners) listener();
};
const detach = (entry: Entry) => {
    if (entries.get(entry.ownerUid) !== entry) return false;
    entries.delete(entry.ownerUid);
    emit(entry.ownerUid);
    return true;
};
const settle = (entry: Entry, value: Task | null, caught?: unknown) => {
    if (entry.settled) return;
    entry.settled = true;
    detach(entry);
    if (caught === undefined) entry.resolve(value);
    else entry.reject(caught);
};
const rejectRetained = (entry: Entry, caught: unknown) => {
    if (entry.settled) return;
    entry.settled = true;
    entry.prepared = undefined;
    entry.sealedChoices = undefined;
    entry.choices = {};
    entry.phase = 'rejected';
    entry.error = caught;
    entry.reject(caught);
    emit(entry.ownerUid);
};
const sameKeys = (
    left: Record<string, unknown>,
    right: Record<string, unknown>
) => {
    const a = Object.keys(left).sort(),
        b = Object.keys(right).sort();
    return a.length === b.length && a.every((key, index) => key === b[index]);
};
const isConflict = (caught: unknown) =>
        caught instanceof PlannerHttpError &&
        (caught.status === 409 || caught.status === 412),
    isDefinitive = (caught: unknown) =>
        caught instanceof PlannerHttpError &&
        caught.status >= 400 &&
        caught.status < 500 &&
        caught.status !== 408;
export const getPreparedTaskStateSnapshot = (
    ownerUid: string | null = getCurrentUser()?.uid ?? null
): TaskStateAttemptSnapshot => {
    if (!ownerUid) return EMPTY;
    let snapshot = snapshots.get(ownerUid);
    if (!snapshot) {
        snapshot = Object.freeze({ ...EMPTY, ownerUid });
        snapshots.set(ownerUid, snapshot);
    }
    return snapshot;
};
export const subscribePreparedTaskStateActivity = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
export const isPreparedTaskStateActive = (
    ownerUid: string | null = getCurrentUser()?.uid ?? null
) => Boolean(ownerUid && entries.has(ownerUid));
export const usePreparedTaskStateActivity = () =>
    useSyncExternalStore(
        subscribePreparedTaskStateActivity,
        isPreparedTaskStateActive,
        isPreparedTaskStateActive
    );
export const __resetPreparedTaskStateAttemptsForTests = () => {
    if (closeGuardInstalled) {
        window.removeEventListener('beforeunload', closeGuard);
        closeGuardInstalled = false;
    }
    entries.clear();
    snapshots.clear();
    version++;
    for (const listener of listeners) listener();
};
const prepareEntry = (entry: Entry): Promise<PreparedTaskUpdate> => {
    if (entry.prepared) return Promise.resolve(entry.prepared);
    if (entry.preparePromise) return entry.preparePromise;
    const pending = (async () => {
        assertOwner(entry.ownerUid);
        const prepared = await entry.factory();
        if (entries.get(entry.ownerUid) !== entry)
            throw new Error('TASK_STATE_ATTEMPT_SUPERSEDED');
        if (prepared.task.uid !== entry.taskUid)
            throw new Error('TASK_STATE_PREPARED_UID_MISMATCH');
        entry.prepared = prepared;
        entry.phase = 'ready';
        entry.error = undefined;
        emit(entry.ownerUid);
        assertOwner(entry.ownerUid);
        if (entry.kind === 'fields')
            void applyPreparedTaskStateAttempt(entry.ownerUid).catch(
                () => undefined
            );
        return prepared;
    })();
    entry.preparePromise = pending;
    void pending
        .catch((caught) => {
            if (entries.get(entry.ownerUid) !== entry) return;
            entry.error = caught;
            if (
                caught instanceof Error &&
                (caught.message === 'TASK_STATE_OWNER_CHANGED' ||
                    caught.message === 'PLANNER_OWNER_CHANGED')
            ) {
                entry.phase = entry.prepared ? 'ready' : 'preparing';
                emit(entry.ownerUid);
            } else if (isConflict(caught)) {
                entry.prepared = undefined;
                entry.phase = 'definitive-reload';
                emit(entry.ownerUid);
            } else settle(entry, null, caught);
        })
        .finally(() => {
            if (entry.preparePromise === pending)
                entry.preparePromise = undefined;
        });
    return pending;
};
export function requestPreparedTaskState(
    taskUid: string,
    factory: () => Promise<PreparedTaskState>,
    apply: (
        prepared: PreparedTaskState,
        choices: Record<string, Choice>
    ) => Promise<Task>
): Promise<Task | null>;
export function requestPreparedTaskState(
    taskUid: string,
    factory: Factory,
    apply: Apply,
    kind: 'fields' | 'recurrence'
): Promise<Task | null>;
export function requestPreparedTaskState<T extends PreparedTaskUpdate>(
    taskUid: string,
    factory: () => Promise<T>,
    apply: (prepared: T, choices: Record<string, Choice>) => Promise<Task>,
    kind: 'state' | 'fields' | 'recurrence' = 'state'
): Promise<Task | null> {
    const ownerUid = getCurrentUser()?.uid;
    if (!ownerUid || !taskUid)
        throw new Error('TASK_STATE_OWNER_TASK_REQUIRED');
    assertOwner(ownerUid);
    assertScopeMutationIdle(ownerUid);
    const graph = getTaskGraphAttemptSnapshot(ownerUid);
    if (entries.has(ownerUid) || graph.entries.length || graph.terminals.length)
        throw new Error('TASK_GRAPH_OR_STATE_WORK_ACTIVE');
    let resolve!: (value: Task | null) => void,
        reject!: (error: unknown) => void;
    const completion = new Promise<Task | null>((yes, no) => {
            resolve = yes;
            reject = no;
        }),
        entry: Entry = {
            attemptId: crypto.randomUUID(),
            ownerUid,
            taskUid,
            phase: 'preparing',
            kind,
            factory,
            apply: (prepared, choices) => apply(prepared as T, choices),
            choices: {},
            completion,
            resolve,
            reject,
            settled: false,
        };
    void completion.catch(() => undefined);
    entries.set(ownerUid, entry);
    emit(ownerUid);
    void prepareEntry(entry).catch(() => undefined);
    return completion;
}
export function setPreparedTaskStateChoice(
    ownerUid: string,
    uid: string,
    value: Choice
) {
    const entry = entries.get(ownerUid);
    if (!entry?.prepared || entry.phase !== 'ready' || entry.sealedChoices)
        throw new Error('TASK_STATE_CHOICE_LOCKED');
    if (
        !Object.prototype.hasOwnProperty.call(
            entry.prepared.preview.protected_options,
            uid
        )
    )
        throw new Error('TASK_STATE_CHOICE_UNKNOWN');
    entry.choices = { ...entry.choices, [uid]: value };
    emit(ownerUid);
}
export function cancelPreparedTaskState(ownerUid: string) {
    const entry = entries.get(ownerUid);
    if (entry?.phase === 'ready') settle(entry, null);
}
export function acknowledgePreparedTaskStateRejection(ownerUid: string) {
    const entry = entries.get(ownerUid);
    if (entry?.phase === 'rejected') detach(entry);
}
export function applyPreparedTaskStateAttempt(
    ownerUid: string
): Promise<Task | null> {
    const entry = entries.get(ownerUid);
    if (!entry) throw new Error('TASK_STATE_ATTEMPT_REQUIRED');
    if (entry.applyPromise) return entry.applyPromise;
    if (
        (entry.phase !== 'ready' && entry.phase !== 'ambiguous') ||
        !entry.prepared
    )
        throw new Error('TASK_STATE_ATTEMPT_NOT_APPLICABLE');
    if (!entry.sealedChoices) {
        if (!sameKeys(entry.prepared.preview.protected_options, entry.choices))
            return Promise.reject(new Error('PROTECTED_CHOICES_INCOMPLETE'));
        entry.sealedChoices = Object.freeze(structuredClone(entry.choices));
    }
    const frozen = entry.prepared,
        sealed = entry.sealedChoices as Record<string, Choice>;
    entry.phase = 'applying';
    entry.error = undefined;
    emit(ownerUid);
    const pending = (async () => {
        try {
            assertOwner(ownerUid);
            const saved = await entry.apply(frozen, sealed);
            if (entries.get(ownerUid) !== entry) return null;
            entry.result = saved;
            entry.phase = 'publication';
            entry.error = undefined;
            emit(ownerUid);
            assertOwner(ownerUid);
            return saved;
        } catch (caught) {
            if (entries.get(ownerUid) !== entry) return null;
            if (entry.phase === 'publication' && entry.result) {
                entry.error = undefined;
                emit(ownerUid);
                throw caught;
            }
            entry.error = caught;
            if (
                caught instanceof TaskStatePostCommitError ||
                caught instanceof TaskUpdatePostCommitError
            ) {
                entry.postCommit = caught;
                entry.phase = 'committed-reconcile';
                emit(ownerUid);
            } else if (isConflict(caught)) {
                entry.prepared = undefined;
                entry.sealedChoices = undefined;
                entry.choices = {};
                entry.phase = 'definitive-reload';
                emit(ownerUid);
            } else if (isDefinitive(caught)) rejectRetained(entry, caught);
            else {
                entry.phase = 'ambiguous';
                emit(ownerUid);
            }
            throw caught;
        }
    })();
    entry.applyPromise = pending;
    void pending
        .finally(() => {
            if (entry.applyPromise === pending) entry.applyPromise = undefined;
        })
        .catch(() => undefined);
    return pending;
}
export function recoverPreparedTaskState(
    ownerUid: string,
    owners: Owners
): Promise<Task | null> {
    const entry = entries.get(ownerUid);
    if (!entry) return Promise.resolve(null);
    if (entry.recoveryPromise) return entry.recoveryPromise;
    const pending = (async () => {
        assertOwner(ownerUid);
        if (entry.phase === 'ambiguous')
            await applyPreparedTaskStateAttempt(ownerUid);
        if (entry.phase === 'committed-reconcile' && !entry.result) {
            const exact = entry.postCommit?.reconcile
                ? await entry.postCommit.reconcile()
                : await fetchTaskByUid(entry.taskUid, ownerUid);
            if (entries.get(ownerUid) !== entry) return null;
            entry.result = exact;
            entry.phase = 'publication';
            entry.error = undefined;
            emit(ownerUid);
        }
        if (entry.phase === 'publication') {
            if (!entry.result)
                throw new Error('TASK_STATE_PUBLICATION_RESULT_REQUIRED');
            const published = await owners.publish(entry.result);
            assertOwner(ownerUid);
            settle(entry, published);
            return published;
        }
        if (entry.phase === 'definitive-reload') {
            const original = entry.error;
            await owners.reloadDefinitive(entry.taskUid);
            assertOwner(ownerUid);
            settle(entry, null, new TaskStateAttemptReloaded(original));
            return null;
        }
        if (entry.phase === 'preparing') {
            await prepareEntry(entry);
            return null;
        }
        throw new Error('TASK_STATE_RECOVERY_NOT_AVAILABLE');
    })();
    entry.recoveryPromise = pending;
    void pending
        .catch((caught) => {
            if (entries.get(ownerUid) === entry) {
                entry.error = caught;
                emit(ownerUid);
            }
        })
        .finally(() => {
            if (entry.recoveryPromise === pending)
                entry.recoveryPromise = undefined;
        });
    return pending;
}
const upsert = (rows: Task[], saved: Task) => {
    const index = rows.findIndex((row) => row.uid === saved.uid);
    if (index < 0) return [saved, ...rows];
    const current = rows[index];
    if ((current.planner_revision ?? -1) >= (saved.planner_revision ?? -1))
        return rows;
    return rows.map((row, rowIndex) => (rowIndex === index ? saved : row));
};
function useSnapshot(ownerUid: string | null) {
    const read = useCallback(
        () => getPreparedTaskStateSnapshot(ownerUid),
        [ownerUid]
    );
    return useSyncExternalStore(subscribePreparedTaskStateActivity, read, read);
}
export default function PreparedTaskStateHost() {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? null,
        snapshot = useSnapshot(ownerUid),
        { reload: reloadPlannerContext } = usePlannerMutationContext(),
        automatic = useRef(new Set<string>()),
        assertCurrent = useCallback(() => {
            if (!ownerUid || getCurrentUser()?.uid !== ownerUid)
                throw new Error('TASK_STATE_OWNER_CHANGED');
        }, [ownerUid]),
        publish = useCallback(
            async (saved: Task) => {
                assertCurrent();
                const baseline = [...useStore.getState().tasksStore.tasks];
                await reloadPlannerContext();
                assertCurrent();
                const authoritative = (await fetchTasks('', ownerUid!)).tasks;
                assertCurrent();
                const next = upsert(
                    reconcileTaskIngressRows(
                        baseline,
                        useStore.getState().tasksStore.tasks,
                        authoritative
                    ),
                    saved
                );
                useStore.getState().tasksStore.setTasks(next);
                return next.find((row) => row.uid === saved.uid) ?? saved;
            },
            [assertCurrent, reloadPlannerContext]
        ),
        reloadDefinitive = useCallback(
            async (taskUid: string) => {
                assertCurrent();
                const baseline = [...useStore.getState().tasksStore.tasks];
                const canonical = await fetchTaskByUid(taskUid, ownerUid!);
                assertCurrent();
                await reloadPlannerContext();
                assertCurrent();
                const authoritative = (await fetchTasks('', ownerUid!)).tasks;
                assertCurrent();
                useStore
                    .getState()
                    .tasksStore.setTasks(
                        upsert(
                            reconcileTaskIngressRows(
                                baseline,
                                useStore.getState().tasksStore.tasks,
                                authoritative
                            ),
                            canonical
                        )
                    );
            },
            [assertCurrent, reloadPlannerContext]
        ),
        recover = useCallback(
            () =>
                ownerUid
                    ? recoverPreparedTaskState(ownerUid, {
                          publish,
                          reloadDefinitive,
                      })
                    : Promise.reject(new Error('TASK_STATE_OWNER_REQUIRED')),
            [ownerUid, publish, reloadDefinitive]
        );
    useEffect(() => {
        const autoPublish =
                snapshot.phase === 'publication' && !snapshot.message,
            autoPrepare =
                snapshot.phase === 'preparing' && Boolean(snapshot.message);
        if (
            !ownerUid ||
            snapshot.ownerUid !== ownerUid ||
            !snapshot.attemptId ||
            (!autoPublish && !autoPrepare)
        )
            return;
        const key = `${snapshot.attemptId}:${snapshot.phase}:${snapshot.message ?? ''}`;
        if (automatic.current.has(key)) return;
        automatic.current.add(key);
        void recover().catch(() => undefined);
    }, [ownerUid, recover, snapshot]);
    if (!ownerUid || snapshot.ownerUid !== ownerUid || !snapshot.active)
        return null;
    const applying = snapshot.phase === 'applying',
        review = snapshot.prepared && (snapshot.phase === 'ready' || applying),
        subject =
            snapshot.kind === 'fields'
                ? 'task changes'
                : snapshot.kind === 'recurrence'
                  ? 'recurrence'
                  : 'task state',
        label =
            snapshot.phase === 'ambiguous'
                ? `Retry exact ${subject}`
                : snapshot.phase === 'committed-reconcile' ||
                    snapshot.phase === 'publication'
                  ? `Reload committed ${subject}`
                  : snapshot.phase === 'definitive-reload'
                    ? `Reload ${subject} owners`
                    : snapshot.phase === 'rejected'
                      ? `Acknowledge rejected ${subject}`
                      : snapshot.phase === 'preparing' && snapshot.message
                        ? `Resume exact ${subject} preview`
                        : plannerText('Task changes in progress');
    return (
        <>
            {review && (
                <PlannerPreviewDialog
                    open
                    title={
                        snapshot.kind === 'fields'
                            ? plannerText('Confirm task changes')
                            : snapshot.kind === 'recurrence'
                              ? plannerText('Confirm recurrence')
                              : plannerText('Confirm task state')
                    }
                    labels={{
                        [snapshot.prepared!.task.uid!]:
                            snapshot.prepared!.task.name,
                    }}
                    preview={snapshot.prepared!.preview}
                    choices={snapshot.choices as Record<string, Choice>}
                    busy={applying}
                    onChoice={(uid, value) =>
                        setPreparedTaskStateChoice(ownerUid, uid, value)
                    }
                    onApply={async () => {
                        try {
                            await applyPreparedTaskStateAttempt(ownerUid);
                        } catch {
                            /* The registry retains failure and recovery state. */
                        }
                    }}
                    onClose={() => cancelPreparedTaskState(ownerUid)}
                />
            )}
            <aside
                role="status"
                aria-label={
                    snapshot.kind === 'fields'
                        ? plannerText('Task changes recovery')
                        : snapshot.kind === 'recurrence'
                          ? plannerText('Recurrence recovery')
                          : plannerText('Task state recovery')
                }
            >
                <p>
                    {snapshot.phase === 'ambiguous'
                        ? plannerText(
                              'The Apply outcome is unknown; retry uses the exact frozen request and choices.'
                          )
                        : snapshot.phase === 'committed-reconcile' ||
                            snapshot.phase === 'publication'
                          ? plannerText(
                                'The change committed; only exact reconciliation and same-owner publication remain.'
                            )
                          : snapshot.phase === 'definitive-reload'
                            ? plannerText(
                                  'The rejected preview was destroyed; canonical Task, planner context, and owning list must reload.'
                              )
                            : snapshot.phase === 'rejected'
                              ? plannerText(
                                    'The server rejected this change without committing; acknowledge before another preview.'
                                )
                              : plannerText(
                                    'The exact Task attempt is retained across navigation.'
                                )}
                </p>
                {snapshot.message && <p role="alert">{snapshot.message}</p>}
                {!review && (
                    <button
                        type="button"
                        disabled={
                            (snapshot.phase === 'preparing' &&
                                !snapshot.message) ||
                            snapshot.phase === 'applying'
                        }
                        onClick={() =>
                            snapshot.phase === 'rejected'
                                ? acknowledgePreparedTaskStateRejection(
                                      ownerUid
                                  )
                                : void recover().catch(() => undefined)
                        }
                    >
                        {label}
                    </button>
                )}
            </aside>
        </>
    );
}

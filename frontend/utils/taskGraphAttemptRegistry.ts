import {
    assertScopeMutationIdle,
    registerTaskMutationActivity,
} from './plannerScopeAdmission';
import { getCurrentUser } from './userUtils';
import { isPreparedTaskStateActive } from '../components/Planner/PreparedTaskStateHost';
import type { Task } from '../entities/Task';
import { PlannerHttpError } from './plannerService';
import {
    TaskGraphPostCommitError,
    plannerAdapterDepsForOwner,
    applyPreparedTaskGraphUpdate,
    prepareTaskGraphUpdate,
    type PlannerSubtaskDraft,
    type PlannerTaskUpdatePatch,
    type PreparedTaskGraphUpdate,
    type TaskGraphCommitResult,
} from './taskPlannerAdapter';
type Choice = 'keep' | 'cancel';
export type TaskGraphAttemptPhase =
    | 'preparing'
    | 'ready'
    | 'applying'
    | 'ambiguous'
    | 'committed-reconcile'
    | 'publication'
    | 'definitive-reload';
interface TaskGraphEntry {
    readonly attemptId: string;
    readonly ownerUid: string;
    readonly parentUid: string;
    phase: TaskGraphAttemptPhase;
    review: boolean;
    prepared?: PreparedTaskGraphUpdate;
    choices: Record<string, Choice>;
    sealedChoices?: Readonly<Record<string, Choice>>;
    preparePromise?: Promise<PreparedTaskGraphUpdate>;
    applyPromise?: Promise<TaskGraphCommitResult>;
    recoveryPromise?: Promise<TaskGraphCommitResult | null>;
    postCommit?: TaskGraphPostCommitError;
    result?: TaskGraphCommitResult;
    error?: unknown;
}
export interface TaskGraphAttemptView {
    readonly attemptId: string;
    readonly parentUid: string;
    readonly phase: TaskGraphAttemptPhase;
    readonly review: boolean;
    readonly prepared: PreparedTaskGraphUpdate | null;
    readonly choices: Readonly<Record<string, Choice>>;
    readonly pendingCount: number;
    readonly message: string | null;
}
export interface TaskGraphTerminalAck {
    readonly attemptId: string;
    readonly parentUid: string;
    readonly outcome: 'published' | 'reloaded' | 'rejected';
    readonly message: string | null;
}
export interface TaskGraphAttemptSnapshot {
    readonly version: number;
    readonly ownerUid: string | null;
    readonly entries: readonly TaskGraphAttemptView[];
    readonly terminals: readonly TaskGraphTerminalAck[];
}
export interface TaskGraphRecoveryOwners {
    publish(result: TaskGraphCommitResult): Promise<void>;
    reloadDefinitive(parentUid: string): Promise<void>;
}
export class TaskGraphAttemptLocked extends Error {
    readonly ownerUid: string;
    readonly parentUid: string;
    constructor(ownerUid: string, parentUid: string) {
        super('TASK_GRAPH_ATTEMPT_LOCKED');
        this.name = 'TaskGraphAttemptLocked';
        this.ownerUid = ownerUid;
        this.parentUid = parentUid;
    }
}
const entriesByOwner = new Map<string, Map<string, TaskGraphEntry>>(),
    terminalsByOwner = new Map<string, Map<string, TaskGraphTerminalAck>>(),
    listenersByOwner = new Map<string, Set<() => void>>(),
    snapshots = new Map<string, TaskGraphAttemptSnapshot>();
let version = 0;
registerTaskMutationActivity('task-graph', (ownerUid) =>
    Boolean(
        entriesByOwner.get(ownerUid)?.size ||
            terminalsByOwner.get(ownerUid)?.size
    )
);
const assertOwner = (ownerUid: string) => {
    if (getCurrentUser()?.uid !== ownerUid)
        throw new Error('TASK_GRAPH_OWNER_CHANGED');
};
let closeGuardInstalled = false;
const closeGuard = (event: BeforeUnloadEvent) => {
    if (
        [...entriesByOwner.values()].some((rows) =>
            [...rows.values()].some((row) =>
                [
                    'applying',
                    'ambiguous',
                    'committed-reconcile',
                    'publication',
                ].includes(row.phase)
            )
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
const EMPTY: TaskGraphAttemptSnapshot = Object.freeze({
    version: 0,
    ownerUid: null,
    entries: Object.freeze([]),
    terminals: Object.freeze([]),
});
const ownerEntries = (ownerUid: string) => {
    let rows = entriesByOwner.get(ownerUid);
    if (!rows) {
        rows = new Map();
        entriesByOwner.set(ownerUid, rows);
    }
    return rows;
};
const entryFor = (ownerUid: string, parentUid: string) =>
    entriesByOwner.get(ownerUid)?.get(parentUid);
const message = (caught: unknown) =>
    caught instanceof Error
        ? caught.message
        : caught === undefined
          ? null
          : 'Unknown task graph failure';
const view = (entry: TaskGraphEntry): TaskGraphAttemptView =>
    Object.freeze({
        attemptId: entry.attemptId,
        parentUid: entry.parentUid,
        phase: entry.phase,
        review: entry.review,
        prepared: entry.prepared ?? null,
        choices: Object.freeze({ ...entry.choices }),
        pendingCount: entry.prepared?.changes.length ?? 0,
        message: message(entry.error),
    });
const emit = (ownerUid: string) => {
    installCloseGuard();
    version++;
    const rows = entriesByOwner.get(ownerUid),
        terminals = terminalsByOwner.get(ownerUid),
        snapshot = Object.freeze({
            version,
            ownerUid,
            entries: Object.freeze(rows ? [...rows.values()].map(view) : []),
            terminals: Object.freeze(terminals ? [...terminals.values()] : []),
        });
    snapshots.set(ownerUid, snapshot);
    for (const listener of listenersByOwner.get(ownerUid) ?? []) listener();
};
const detach = (entry: TaskGraphEntry) => {
    const rows = entriesByOwner.get(entry.ownerUid);
    if (rows?.get(entry.parentUid) !== entry) return false;
    rows.delete(entry.parentUid);
    if (rows.size === 0) entriesByOwner.delete(entry.ownerUid);
    return true;
};
const clear = (entry: TaskGraphEntry) => {
    if (detach(entry)) emit(entry.ownerUid);
};
const complete = (
    entry: TaskGraphEntry,
    outcome: TaskGraphTerminalAck['outcome'],
    caught?: unknown
) => {
    if (!detach(entry)) return;
    let terminals = terminalsByOwner.get(entry.ownerUid);
    if (!terminals) {
        terminals = new Map();
        terminalsByOwner.set(entry.ownerUid, terminals);
    }
    terminals.set(
        entry.parentUid,
        Object.freeze({
            attemptId: entry.attemptId,
            parentUid: entry.parentUid,
            outcome,
            message: message(caught),
        })
    );
    emit(entry.ownerUid);
};
const focus = (entry: TaskGraphEntry) => {
    for (const row of ownerEntries(entry.ownerUid).values())
        row.review = row === entry;
    emit(entry.ownerUid);
};
const destroyPrepared = (entry: TaskGraphEntry) => {
    entry.prepared = undefined;
    entry.preparePromise = undefined;
    entry.choices = {};
    entry.sealedChoices = undefined;
    entry.postCommit = undefined;
    entry.result = undefined;
    entry.review = false;
};
const isConflict = (caught: unknown) =>
    caught instanceof PlannerHttpError &&
    (caught.status === 409 || caught.status === 412);
const isDefinitiveApplyFailure = (caught: unknown) =>
    caught instanceof PlannerHttpError &&
    caught.status >= 400 &&
    caught.status < 500 &&
    caught.status !== 408;
const sameKeys = (
    left: Record<string, unknown>,
    right: Record<string, unknown>
) => {
    const a = Object.keys(left).sort(),
        b = Object.keys(right).sort();
    return a.length === b.length && a.every((key, index) => key === b[index]);
};

export const getTaskGraphAttemptSnapshot = (
    ownerUid: string | null
): TaskGraphAttemptSnapshot => {
    if (!ownerUid) return EMPTY;
    let snapshot = snapshots.get(ownerUid);
    if (!snapshot) {
        snapshot = Object.freeze({
            version: 0,
            ownerUid,
            entries: Object.freeze([]),
            terminals: Object.freeze([]),
        });
        snapshots.set(ownerUid, snapshot);
    }
    return snapshot;
};
export const subscribeTaskGraphAttempts = (
    ownerUid: string,
    listener: () => void
) => {
    let listeners = listenersByOwner.get(ownerUid);
    if (!listeners) {
        listeners = new Set();
        listenersByOwner.set(ownerUid, listeners);
    }
    listeners.add(listener);
    return () => {
        listeners!.delete(listener);
        if (listeners!.size === 0) listenersByOwner.delete(ownerUid);
    };
};
export const acknowledgeTaskGraphTerminal = (
    ownerUid: string,
    parentUid: string,
    attemptId: string
) => {
    const terminals = terminalsByOwner.get(ownerUid),
        terminal = terminals?.get(parentUid);
    if (!terminal || terminal.attemptId !== attemptId) return;
    terminals!.delete(parentUid);
    if (terminals!.size === 0) terminalsByOwner.delete(ownerUid);
    emit(ownerUid);
};
export const __resetTaskGraphAttemptsForTests = () => {
    if (closeGuardInstalled) {
        window.removeEventListener('beforeunload', closeGuard);
        closeGuardInstalled = false;
    }
    entriesByOwner.clear();
    terminalsByOwner.clear();
    snapshots.clear();
    version++;
    for (const [ownerUid, listeners] of listenersByOwner) {
        snapshots.set(
            ownerUid,
            Object.freeze({
                version,
                ownerUid,
                entries: Object.freeze([]),
                terminals: Object.freeze([]),
            })
        );
        for (const listener of listeners) listener();
    }
};

export function prepareTaskGraphAttempt(
    ownerUid: string,
    parent: Task,
    parentPatch: PlannerTaskUpdatePatch,
    subtasks: readonly PlannerSubtaskDraft[],
    ownerTimezone: string
): Promise<PreparedTaskGraphUpdate> {
    assertOwner(ownerUid);
    assertScopeMutationIdle(ownerUid);
    if (isPreparedTaskStateActive(ownerUid))
        throw new Error('TASK_GRAPH_OR_STATE_WORK_ACTIVE');
    if (!ownerUid || !parent.uid)
        throw new Error('TASK_GRAPH_OWNER_PARENT_REQUIRED');
    const existing = entryFor(ownerUid, parent.uid),
        terminal = terminalsByOwner.get(ownerUid)?.get(parent.uid);
    if (terminal) throw new TaskGraphAttemptLocked(ownerUid, parent.uid);
    if (existing) {
        if (existing.phase === 'preparing') {
            focus(existing);
            return existing.preparePromise!;
        }
        if (existing.phase === 'ready' && existing.prepared) {
            focus(existing);
            return Promise.resolve(existing.prepared);
        }
        throw new TaskGraphAttemptLocked(ownerUid, parent.uid);
    }
    const capturedParent = structuredClone(parent),
        capturedPatch = structuredClone(parentPatch),
        capturedSubtasks = structuredClone(subtasks),
        entry: TaskGraphEntry = {
            attemptId: crypto.randomUUID(),
            ownerUid,
            parentUid: parent.uid,
            phase: 'preparing',
            review: true,
            choices: {},
        };
    let resolve!: (value: PreparedTaskGraphUpdate) => void,
        reject!: (caught: unknown) => void;
    const pending = new Promise<PreparedTaskGraphUpdate>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    entry.preparePromise = pending;
    ownerEntries(ownerUid).set(parent.uid, entry);
    focus(entry);
    try {
        assertOwner(ownerUid);
        void prepareTaskGraphUpdate(
            capturedParent,
            capturedPatch,
            capturedSubtasks,
            ownerTimezone,
            plannerAdapterDepsForOwner(ownerUid)
        ).then(resolve, reject);
    } catch (caught) {
        reject(caught);
    }
    void pending.then(
        (prepared) => {
            if (entryFor(ownerUid, parent.uid) !== entry) return;
            entry.preparePromise = undefined;
            entry.prepared = prepared;
            entry.phase = 'ready';
            entry.error = undefined;
            emit(ownerUid);
        },
        (caught) => {
            if (entryFor(ownerUid, parent.uid) !== entry) return;
            if (isConflict(caught)) {
                entry.error = caught;
                destroyPrepared(entry);
                entry.phase = 'definitive-reload';
                emit(ownerUid);
            } else clear(entry);
        }
    );
    return pending;
}
export function openTaskGraphReview(ownerUid: string, parentUid: string) {
    assertOwner(ownerUid);
    const entry = entryFor(ownerUid, parentUid);
    if (!entry || entry.phase !== 'ready' || !entry.prepared)
        throw new TaskGraphAttemptLocked(ownerUid, parentUid);
    focus(entry);
}
export function closeTaskGraphReview(ownerUid: string, parentUid: string) {
    assertOwner(ownerUid);
    const entry = entryFor(ownerUid, parentUid);
    if (!entry || entry.phase !== 'ready') return;
    entry.review = false;
    emit(ownerUid);
}
export function setTaskGraphChoice(
    ownerUid: string,
    parentUid: string,
    choiceUid: string,
    value: Choice
) {
    assertOwner(ownerUid);
    const entry = entryFor(ownerUid, parentUid);
    if (
        !entry ||
        entry.phase !== 'ready' ||
        !entry.prepared ||
        entry.sealedChoices
    )
        throw new TaskGraphAttemptLocked(ownerUid, parentUid);
    if (
        !Object.prototype.hasOwnProperty.call(
            entry.prepared.preview.protected_options,
            choiceUid
        )
    )
        throw new Error('TASK_GRAPH_CHOICE_UNKNOWN');
    entry.choices = { ...entry.choices, [choiceUid]: value };
    emit(ownerUid);
}

export function applyTaskGraphAttempt(
    ownerUid: string,
    parentUid: string
): Promise<TaskGraphCommitResult> {
    assertOwner(ownerUid);
    const entry = entryFor(ownerUid, parentUid);
    if (!entry) throw new TaskGraphAttemptLocked(ownerUid, parentUid);
    if (entry.applyPromise) return entry.applyPromise;
    if (entry.phase === 'publication' && entry.result)
        return Promise.resolve(entry.result);
    if (
        (entry.phase !== 'ready' && entry.phase !== 'ambiguous') ||
        !entry.prepared
    )
        throw new TaskGraphAttemptLocked(ownerUid, parentUid);
    if (!entry.sealedChoices) {
        if (!sameKeys(entry.prepared.preview.protected_options, entry.choices))
            return Promise.reject(new Error('PROTECTED_CHOICES_INCOMPLETE'));
        entry.sealedChoices = Object.freeze(structuredClone(entry.choices));
    }
    const frozen = entry.prepared,
        sealed = entry.sealedChoices as Record<string, Choice>;
    entry.phase = 'applying';
    entry.review = false;
    entry.error = undefined;
    emit(ownerUid);
    const pending = (async () => {
        try {
            const result = await applyPreparedTaskGraphUpdate(
                frozen,
                sealed,
                plannerAdapterDepsForOwner(ownerUid)
            );
            entry.result = result;
            entry.phase = 'publication';
            entry.error = undefined;
            emit(ownerUid);
            return result;
        } catch (caught) {
            entry.error = caught;
            if (caught instanceof TaskGraphPostCommitError) {
                entry.postCommit = caught;
                entry.phase = 'committed-reconcile';
                emit(ownerUid);
            } else if (isConflict(caught)) {
                destroyPrepared(entry);
                entry.phase = 'definitive-reload';
                emit(ownerUid);
            } else if (isDefinitiveApplyFailure(caught)) {
                destroyPrepared(entry);
                complete(entry, 'rejected', caught);
            } else {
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

export function recoverTaskGraphAttempt(
    ownerUid: string,
    parentUid: string,
    owners: TaskGraphRecoveryOwners
): Promise<TaskGraphCommitResult | null> {
    assertOwner(ownerUid);
    const entry = entryFor(ownerUid, parentUid);
    if (!entry) return Promise.resolve(null);
    if (entry.recoveryPromise) return entry.recoveryPromise;
    const pending = (async () => {
        try {
            if (entry.phase === 'ambiguous')
                await applyTaskGraphAttempt(ownerUid, parentUid);
            if (entry.phase === 'committed-reconcile') {
                if (!entry.result) {
                    const exact = await entry.postCommit!.reconcile();
                    entry.result = exact;
                    entry.phase = 'publication';
                    entry.error = undefined;
                    emit(ownerUid);
                }
            }
            if (entry.phase === 'publication') {
                if (!entry.result)
                    throw new Error('TASK_GRAPH_PUBLICATION_RESULT_REQUIRED');
                const exact = entry.result;
                assertOwner(ownerUid);
                await owners.publish(exact);
                assertOwner(ownerUid);
                complete(entry, 'published');
                return exact;
            }
            if (entry.phase === 'definitive-reload') {
                await owners.reloadDefinitive(parentUid);
                assertOwner(ownerUid);
                complete(entry, 'reloaded');
                return null;
            }
            throw new TaskGraphAttemptLocked(ownerUid, parentUid);
        } catch (caught) {
            if (entryFor(ownerUid, parentUid) === entry) {
                entry.error = caught;
                emit(ownerUid);
            }
            throw caught;
        }
    })();
    entry.recoveryPromise = pending;
    void pending
        .finally(() => {
            if (entry.recoveryPromise === pending)
                entry.recoveryPromise = undefined;
        })
        .catch(() => undefined);
    return pending;
}

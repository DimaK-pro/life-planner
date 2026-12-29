import {
    assertScopeMutationIdle,
    registerTaskMutationActivity,
} from './plannerScopeAdmission';
import {
    claimInboxConversion,
    registerCommittedInboxConversion,
    releaseInboxConversionClaim,
} from './inboxCommittedConversion';
import { Metrics } from '../entities/Metrics';
import { Task } from '../entities/Task';
import { handleAuthResponse, getDefaultHeaders } from './authUtils';
import { getApiPath } from '../config/paths';
import { toLifePlannerState } from '../constants/taskStatus';
import { TaskPreviewCancelled } from './taskMutationErrors';
import { PlannerHttpError } from './plannerService';

const assertTaskReadOwner = (ownerUid?: string) => {
    if (ownerUid && getCurrentUser()?.uid !== ownerUid)
        throw new Error('TASK_READ_OWNER_CHANGED');
};
const acceptTaskRead = async (
    response: Response,
    ownerUid: string | undefined,
    message: string
) => {
    assertTaskReadOwner(ownerUid);
    if (!ownerUid) {
        await handleAuthResponse(response, message);
        return;
    }
    if (!response.ok)
        throw new PlannerHttpError(
            response.status,
            response.status === 401
                ? 'AUTHENTICATION_REQUIRED'
                : 'TASK_READ_FAILED',
            message
        );
};

export interface GroupedTasks {
    [groupName: string]: Task[];
}

export const fetchTasks = async (
    query = '',
    expectedOwnerUid?: string
): Promise<{
    tasks: Task[];
    metrics: Metrics;
    groupedTasks?: GroupedTasks;
    tasks_in_progress?: Task[];
    tasks_today_plan?: Task[];
    tasks_due_today?: Task[];
    tasks_overdue?: Task[];
    suggested_tasks?: Task[];
    tasks_completed_today?: Task[];
    pagination?: {
        total: number;
        limit: number;
        offset: number;
        hasMore: boolean;
    };
}> => {
    assertTaskReadOwner(expectedOwnerUid);
    // For today view, include dashboard task lists
    const includeLists = query.includes('type=today');
    const tasksQuery =
        includeLists && !query.includes('include_lists')
            ? `${query}${query.includes('?') ? '&' : '?'}include_lists=true`
            : query;

    // Fetch tasks and metrics in parallel for better performance
    const [tasksResponse, metricsResponse] = await Promise.all([
        fetch(getApiPath(`tasks${tasksQuery}`), {
            credentials: 'include',
            headers: getDefaultHeaders(),
        }),
        fetch(getApiPath('tasks/metrics'), {
            credentials: 'include',
            headers: getDefaultHeaders(),
        }),
    ]);

    await acceptTaskRead(
        tasksResponse,
        expectedOwnerUid,
        'Failed to fetch tasks.'
    );
    await acceptTaskRead(
        metricsResponse,
        expectedOwnerUid,
        'Failed to fetch metrics.'
    );

    const tasksResult = await tasksResponse.json();
    const metrics = await metricsResponse.json();
    assertTaskReadOwner(expectedOwnerUid);

    if (!Array.isArray(tasksResult.tasks)) {
        throw new Error('Resulting tasks are not an array.');
    }

    return {
        tasks: tasksResult.tasks,
        metrics: metrics,
        groupedTasks: tasksResult.groupedTasks,
        // Dashboard task lists (only present when include_lists=true)
        tasks_in_progress: tasksResult.tasks_in_progress,
        tasks_today_plan: tasksResult.tasks_today_plan,
        tasks_due_today: tasksResult.tasks_due_today,
        tasks_overdue: tasksResult.tasks_overdue,
        suggested_tasks: tasksResult.suggested_tasks,
        tasks_completed_today: tasksResult.tasks_completed_today,
        // Pagination metadata
        pagination: tasksResult.pagination,
    };
};

import { getCurrentUser } from './userUtils';
export class TaskCreateAttemptLocked extends Error {
    constructor() {
        super('TASK_CREATE_ATTEMPT_LOCKED');
        this.name = 'TaskCreateAttemptLocked';
    }
}
export class TaskCreatePreviewCancelled extends Error {
    constructor() {
        super('TASK_CREATE_PREVIEW_CANCELLED');
        this.name = 'TaskCreatePreviewCancelled';
    }
}
const TASK_CREATE_DRAFT_KEY_UID = '00000000-0000-4000-8000-000000000000';
type TaskCreateAttemptPhase =
    | 'preparing'
    | 'ready'
    | 'applying'
    | 'ambiguous'
    | 'postcommit'
    | 'publication'
    | 'definitive_reload';
interface TaskCreateEntry {
    ownerUid: string;
    semanticKey: string;
    uid: string;
    fingerprint: string;
    draft: import('./taskPlannerAdapter').PlannerTaskCreateDraft;
    recurrence: import('./taskPlannerAdapter').RecurrenceDraft | null;
    inboxUid?: string;
    inboxRegistered?: boolean;
    phase: TaskCreateAttemptPhase;
    preparePromise?: Promise<import('./taskPlannerAdapter').PreparedTaskCreate>;
    prepared?: import('./taskPlannerAdapter').PreparedTaskCreate;
    applyPromise?: Promise<void>;
    recoveryPromise?: Promise<Task | null>;
    postCommit?: import('./taskPlannerAdapter').TaskCreatePostCommitError;
    result?: Task;
    error?: unknown;
    terminalError?: unknown;
    completion: Promise<Task>;
    resolve(task: Task): void;
    reject(error: unknown): void;
    settled: boolean;
}
export interface TaskCreateAttemptSnapshot {
    version: number;
    ownerUid: string | null;
    locked: boolean;
    phase: TaskCreateAttemptPhase | 'idle';
    uid: string | null;
    prepared: import('./taskPlannerAdapter').PreparedTaskCreate | null;
    message: string | null;
}
const taskCreatePreparing = new Map<string, number>();
const taskCreateEntries = new Map<string, TaskCreateEntry>();
let selectedTaskCreateOwnerUid: string | null = null,
    taskCreateVersion = 0,
    taskCreateSnapshot: TaskCreateAttemptSnapshot = {
        version: 0,
        ownerUid: null,
        locked: false,
        phase: 'idle',
        uid: null,
        prepared: null,
        message: null,
    };
const taskCreateListeners = new Set<() => void>();
let taskCreateCloseGuardInstalled = false;
const guardTaskCreateDocumentClose = (event: BeforeUnloadEvent) => {
    if (
        [...taskCreateEntries.values()].some((entry) =>
            ['applying', 'ambiguous', 'postcommit', 'publication'].includes(
                entry.phase
            )
        )
    ) {
        event.preventDefault();
        event.returnValue = '';
    }
};
const installTaskCreateCloseGuard = () => {
    if (!taskCreateCloseGuardInstalled && typeof window !== 'undefined') {
        window.addEventListener('beforeunload', guardTaskCreateDocumentClose);
        taskCreateCloseGuardInstalled = true;
    }
};
registerTaskMutationActivity(
    'task-create',
    (ownerUid) =>
        taskCreateEntries.has(ownerUid) ||
        (taskCreatePreparing.get(ownerUid) ?? 0) > 0
);
const isCurrentTaskCreateEntry = (entry: TaskCreateEntry) =>
    !entry.settled && taskCreateEntries.get(entry.ownerUid) === entry;
const assertTaskCreateOwner = (ownerUid: string) => {
    if (getCurrentUser()?.uid !== ownerUid)
        throw new Error('TASK_CREATE_OWNER_CHANGED');
};
const emitTaskCreate = (
    ownerUid: string | null = selectedTaskCreateOwnerUid
) => {
    if (ownerUid !== selectedTaskCreateOwnerUid) return;
    taskCreateVersion++;
    const entry = ownerUid ? (taskCreateEntries.get(ownerUid) ?? null) : null;
    taskCreateSnapshot = {
        version: taskCreateVersion,
        ownerUid,
        locked: entry !== null,
        phase: entry?.phase ?? 'idle',
        uid: entry?.uid ?? null,
        prepared: entry?.prepared ?? null,
        message: entry?.error instanceof Error ? entry.error.message : null,
    };
    for (const listener of taskCreateListeners) listener();
};
const clearTaskCreate = (entry: TaskCreateEntry) => {
    if (taskCreateEntries.get(entry.ownerUid) === entry) {
        taskCreateEntries.delete(entry.ownerUid);
        emitTaskCreate(entry.ownerUid);
    }
};
const settleTaskCreate = (
    entry: TaskCreateEntry,
    task?: Task,
    caught?: unknown
) => {
    if (entry.settled) return;
    entry.settled = true;
    clearTaskCreate(entry);
    if (caught === undefined && task) entry.resolve(task);
    else
        entry.reject(
            caught ?? new Error('TASK_CREATE_TERMINAL_RESULT_REQUIRED')
        );
};
export const subscribeTaskCreateAttempt = (listener: () => void) => {
    taskCreateListeners.add(listener);
    return () => taskCreateListeners.delete(listener);
};
export const getTaskCreateAttemptSnapshot = () => taskCreateSnapshot;
export const selectTaskCreateAttemptOwner = (ownerUid: string | null) => {
    selectedTaskCreateOwnerUid = ownerUid;
    emitTaskCreate(ownerUid);
};
export const __resetTaskCreateAttemptForTests = () => {
    taskCreatePreparing.clear();
    taskCreateEntries.clear();
    selectedTaskCreateOwnerUid = null;
    if (taskCreateCloseGuardInstalled) {
        window.removeEventListener(
            'beforeunload',
            guardTaskCreateDocumentClose
        );
        taskCreateCloseGuardInstalled = false;
    }
    emitTaskCreate(null);
};
export const mergeTaskCreatePublication = (
    rows: Task[],
    saved: Task,
    position: 'front' | 'back' = 'front'
): Task[] => {
    const index = rows.findIndex((row) => row.uid === saved.uid);
    if (index >= 0) {
        const existing = rows[index];
        if ((existing.planner_revision ?? -1) >= (saved.planner_revision ?? -1))
            return rows;
        return rows.map((row, rowIndex) => (rowIndex === index ? saved : row));
    }
    return position === 'front' ? [saved, ...rows] : [...rows, saved];
};
const registerTaskInbox = (entry: TaskCreateEntry, created: Task) => {
    if (!entry.inboxUid || entry.inboxRegistered) return;
    if (!created.uid) throw new Error('TASK_CREATE_UID_REQUIRED');
    registerCommittedInboxConversion(
        entry.ownerUid,
        entry.inboxUid,
        'task',
        created.uid
    );
    entry.inboxRegistered = true;
};
const prepareTaskCreateEntry = (
    entry: TaskCreateEntry
): Promise<import('./taskPlannerAdapter').PreparedTaskCreate> => {
    if (!isCurrentTaskCreateEntry(entry))
        return Promise.reject(new TaskCreateAttemptLocked());
    if (entry.prepared) return Promise.resolve(entry.prepared);
    if (entry.preparePromise) return entry.preparePromise;
    const pending = (async () => {
        assertTaskCreateOwner(entry.ownerUid);
        const adapter = await import('./taskPlannerAdapter');
        assertTaskCreateOwner(entry.ownerUid);
        const deps = adapter.plannerAdapterDepsForOwner(entry.ownerUid),
            prepared = entry.recurrence
                ? await adapter.prepareTaskCreateWithRecurrence(
                      entry.draft,
                      entry.recurrence,
                      deps
                  )
                : await adapter.prepareTaskCreate(entry.draft, deps);
        if (taskCreateEntries.get(entry.ownerUid) !== entry)
            throw new TaskCreateAttemptLocked();
        entry.prepared = prepared;
        entry.phase = 'ready';
        entry.error = undefined;
        emitTaskCreate(entry.ownerUid);
        assertTaskCreateOwner(entry.ownerUid);
        return prepared;
    })();
    entry.preparePromise = pending;
    void pending
        .catch((caught) => {
            if (taskCreateEntries.get(entry.ownerUid) !== entry) return;
            entry.error = caught;
            if (
                caught instanceof Error &&
                (caught.message === 'TASK_CREATE_OWNER_CHANGED' ||
                    caught.message === 'PLANNER_OWNER_CHANGED')
            ) {
                entry.phase = entry.prepared ? 'ready' : 'preparing';
                emitTaskCreate(entry.ownerUid);
            } else {
                if (entry.inboxUid)
                    releaseInboxConversionClaim(
                        entry.ownerUid,
                        entry.inboxUid,
                        'task'
                    );
                settleTaskCreate(entry, undefined, caught);
            }
        })
        .finally(() => {
            if (entry.preparePromise === pending)
                entry.preparePromise = undefined;
        });
    return pending;
};
const runTaskCreateEntry = (entry: TaskCreateEntry): Promise<void> => {
    if (entry.applyPromise) return entry.applyPromise;
    if (
        entry.phase === 'publication' ||
        entry.phase === 'postcommit' ||
        entry.phase === 'definitive_reload'
    )
        return Promise.resolve();
    if (entry.phase !== 'ready' && entry.phase !== 'ambiguous')
        return Promise.reject(new TaskCreateAttemptLocked());
    const pending = (async () => {
        assertTaskCreateOwner(entry.ownerUid);
        const [adapter, { PlannerHttpError }] = await Promise.all([
            import('./taskPlannerAdapter'),
            import('./plannerService'),
        ]);
        if (!isCurrentTaskCreateEntry(entry)) return;
        assertTaskCreateOwner(entry.ownerUid);
        try {
            const prepared = await prepareTaskCreateEntry(entry);
            if (!isCurrentTaskCreateEntry(entry)) return;
            assertTaskCreateOwner(entry.ownerUid);
            entry.phase = 'applying';
            entry.error = undefined;
            emitTaskCreate(entry.ownerUid);
            const created = await adapter.applyPreparedTaskCreate(
                prepared,
                adapter.plannerAdapterDepsForOwner(entry.ownerUid)
            );
            assertTaskCreateOwner(entry.ownerUid);
            registerTaskInbox(entry, created);
            entry.result = created;
            entry.phase = 'publication';
            entry.error = undefined;
            emitTaskCreate(entry.ownerUid);
        } catch (caught) {
            if (taskCreateEntries.get(entry.ownerUid) !== entry) return;
            entry.error = caught;
            if (caught instanceof adapter.TaskCreatePostCommitError) {
                entry.postCommit = caught;
                entry.phase = 'postcommit';
                emitTaskCreate(entry.ownerUid);
            } else if (
                caught instanceof PlannerHttpError &&
                (caught.status === 409 || caught.status === 412)
            ) {
                entry.terminalError = caught;
                entry.phase = 'definitive_reload';
                emitTaskCreate(entry.ownerUid);
            } else if (
                caught instanceof PlannerHttpError &&
                caught.status >= 400 &&
                caught.status < 500 &&
                caught.status !== 408
            ) {
                if (entry.inboxUid)
                    releaseInboxConversionClaim(
                        entry.ownerUid,
                        entry.inboxUid,
                        'task'
                    );
                settleTaskCreate(entry, undefined, caught);
            } else {
                entry.phase = 'ambiguous';
                emitTaskCreate(entry.ownerUid);
            }
        }
    })();
    entry.applyPromise = pending;
    void pending
        .catch((caught) => {
            if (
                taskCreateEntries.get(entry.ownerUid) === entry &&
                entry.phase === 'preparing'
            ) {
                entry.error = caught;
                emitTaskCreate(entry.ownerUid);
            }
        })
        .finally(() => {
            if (entry.applyPromise === pending) entry.applyPromise = undefined;
        });
    return pending;
};
export const applyTaskCreateAttempt = async (
    ownerUid: string
): Promise<void> => {
    const entry = taskCreateEntries.get(ownerUid);
    if (!entry) throw new TaskCreateAttemptLocked();
    assertTaskCreateOwner(ownerUid);
    await runTaskCreateEntry(entry);
};
export const cancelTaskCreateAttempt = (ownerUid: string): void => {
    const entry = taskCreateEntries.get(ownerUid);
    if (!entry || entry.phase !== 'ready') return;
    assertTaskCreateOwner(ownerUid);
    if (entry.inboxUid)
        releaseInboxConversionClaim(ownerUid, entry.inboxUid, 'task');
    settleTaskCreate(entry, undefined, new TaskCreatePreviewCancelled());
};
const createTaskAttempt = async (
    taskData: Task,
    inboxUid?: string
): Promise<Task> => {
    const owner = getCurrentUser();
    if (!owner?.uid || !owner.timezone)
        throw new Error('OWNER_TIMEZONE_REQUIRED');
    assertScopeMutationIdle(owner.uid);
    if (inboxUid) claimInboxConversion(owner.uid, inboxUid, 'task', true);
    taskCreatePreparing.set(
        owner.uid,
        (taskCreatePreparing.get(owner.uid) ?? 0) + 1
    );
    try {
        assertTaskCreateOwner(owner.uid);
        const adapter = await import('./taskPlannerAdapter');
        assertTaskCreateOwner(owner.uid);
        const recurrence = adapter.recurrenceDraftFromTask(
                taskData,
                owner.timezone
            ),
            provisional = adapter.toPlannerTaskCreateDraft(
                { ...taskData, uid: taskData.uid ?? TASK_CREATE_DRAFT_KEY_UID },
                owner.timezone
            ),
            semanticKey = JSON.stringify({
                draft: { ...provisional, uid: TASK_CREATE_DRAFT_KEY_UID },
                recurrence,
            });
        let entry = taskCreateEntries.get(owner.uid);
        if (entry) {
            if (
                entry.semanticKey !== semanticKey ||
                entry.inboxUid !== inboxUid
            )
                throw new TaskCreateAttemptLocked();
            void prepareTaskCreateEntry(entry).catch(() => undefined);
            return entry.completion;
        }
        const uid = taskData.uid ?? crypto.randomUUID(),
            draft = adapter.toPlannerTaskCreateDraft(
                { ...taskData, uid },
                owner.timezone
            ),
            operations = recurrence
                ? adapter.taskCreateWithRecurrenceOperations(draft, recurrence)
                : [adapter.taskCreateOperation(draft)],
            fingerprint = JSON.stringify(operations);
        let resolve!: (task: Task) => void, reject!: (error: unknown) => void;
        const completion = new Promise<Task>((yes, no) => {
            resolve = yes;
            reject = no;
        });
        entry = {
            ownerUid: owner.uid,
            semanticKey,
            uid,
            fingerprint,
            draft,
            recurrence,
            ...(inboxUid ? { inboxUid } : {}),
            phase: 'preparing',
            completion,
            resolve,
            reject,
            settled: false,
        };
        taskCreateEntries.set(owner.uid, entry);
        installTaskCreateCloseGuard();
        emitTaskCreate(owner.uid);
        void prepareTaskCreateEntry(entry).catch(() => undefined);
        return completion;
    } catch (caught) {
        const active = taskCreateEntries.get(owner.uid);
        if (inboxUid && active?.inboxUid !== inboxUid)
            releaseInboxConversionClaim(owner.uid, inboxUid, 'task');
        throw caught;
    } finally {
        const count = (taskCreatePreparing.get(owner.uid) ?? 1) - 1;
        if (count > 0) taskCreatePreparing.set(owner.uid, count);
        else taskCreatePreparing.delete(owner.uid);
    }
};
export const createTask = (taskData: Task): Promise<Task> =>
    createTaskAttempt(taskData);
export const createTaskFromInbox = (
    inboxUid: string,
    taskData: Task
): Promise<Task> => createTaskAttempt(taskData, inboxUid);
export const recoverTaskCreateAttempt = async (
    ownerUid: string,
    onAuthoritativeReload: (created: Task | null) => Promise<Task | null>
): Promise<Task | null> => {
    const entry = taskCreateEntries.get(ownerUid);
    if (!entry) return null;
    if (entry.recoveryPromise) return entry.recoveryPromise;
    const recovery = (async () => {
        try {
            assertTaskCreateOwner(ownerUid);
            if (entry.phase === 'preparing') {
                await prepareTaskCreateEntry(entry);
                assertTaskCreateOwner(ownerUid);
                return null;
            }
            if (entry.phase === 'ambiguous') {
                await runTaskCreateEntry(entry);
                assertTaskCreateOwner(ownerUid);
            }
            if (entry.phase === 'postcommit') {
                if (!entry.result) {
                    const created = await entry.postCommit!.reconcile();
                    assertTaskCreateOwner(ownerUid);
                    registerTaskInbox(entry, created);
                    entry.result = created;
                }
                entry.phase = 'publication';
                entry.error = undefined;
                emitTaskCreate(ownerUid);
            }
            if (entry.phase === 'publication') {
                if (!entry.result)
                    throw new Error('TASK_CREATE_PUBLICATION_RESULT_REQUIRED');
                const published = await onAuthoritativeReload(entry.result);
                assertTaskCreateOwner(ownerUid);
                if (!published)
                    throw new Error(
                        'TASK_CREATE_AUTHORITATIVE_RESULT_REQUIRED'
                    );
                settleTaskCreate(entry, published);
                return published;
            }
            if (entry.phase === 'definitive_reload') {
                const noCommit = entry.terminalError;
                await onAuthoritativeReload(null);
                assertTaskCreateOwner(ownerUid);
                if (entry.inboxUid)
                    releaseInboxConversionClaim(
                        entry.ownerUid,
                        entry.inboxUid,
                        'task'
                    );
                settleTaskCreate(entry, undefined, noCommit);
                return null;
            }
            throw new TaskCreateAttemptLocked();
        } catch (caught) {
            if (taskCreateEntries.get(ownerUid) === entry) {
                entry.error = caught;
                emitTaskCreate(ownerUid);
            }
            throw caught;
        } finally {
            entry.recoveryPromise = undefined;
        }
    })();
    entry.recoveryPromise = recovery;
    return recovery;
};

export const updateTask = async (
    taskUid: string,
    taskData: Partial<Task>,
    displayedTask: Task
): Promise<Task> => {
    const owner = getCurrentUser();
    if (!owner?.uid || !owner.timezone)
        throw new Error('OWNER_TIMEZONE_REQUIRED');
    const current = structuredClone(displayedTask),
        incoming = structuredClone(taskData);
    if (
        !current ||
        current.uid !== taskUid ||
        !Number.isSafeInteger(current.planner_revision) ||
        current.planner_revision! < 1 ||
        current.planner_revision! >= Number.MAX_SAFE_INTEGER
    )
        throw new Error('DISPLAYED_TASK_REVISION_REQUIRED');
    if (current.habit_mode)
        throw new Error('HABIT_UPDATE_REQUIRES_NATIVE_HABIT_SURFACE');
    const { submitLegacyTaskUpdate } = await import('./taskPlannerAdapter');
    if (getCurrentUser()?.uid !== owner.uid)
        throw new Error('TASK_MUTATION_OWNER_CHANGED');
    return submitLegacyTaskUpdate(current, incoming, owner.timezone);
};
export const toggleTaskCompletion = async (
    taskUid: string,
    currentTask: Task
): Promise<Task> => {
    const owner = getCurrentUser();
    if (!owner?.uid) throw new Error('TASK_MUTATION_OWNER_REQUIRED');
    const task = structuredClone(currentTask);
    if (
        !task ||
        task.uid !== taskUid ||
        !Number.isSafeInteger(task.planner_revision) ||
        task.planner_revision! < 1 ||
        task.planner_revision! >= Number.MAX_SAFE_INTEGER
    )
        throw new Error('DISPLAYED_TASK_REVISION_REQUIRED');
    if (task.habit_mode) throw new Error('HABIT_UI_DISABLED');
    const { submitTaskState } = await import('./taskPlannerAdapter');
    if (getCurrentUser()?.uid !== owner.uid)
        throw new Error('TASK_MUTATION_OWNER_CHANGED');
    return submitTaskState(
        task,
        toLifePlannerState(task.status) === 'done' ? 'open' : 'done'
    );
};
export type TaskIngressCommit = (
    taskUid: string,
    taskData: Partial<Task>,
    displayedTask: Task
) => Promise<Task>;
export async function commitTaskIngress(
    displayed: Task,
    incoming: Task,
    commit: TaskIngressCommit = updateTask
): Promise<Task | null> {
    const before = displayed?.planner_revision,
        after = incoming?.planner_revision;
    if (
        !displayed?.uid ||
        incoming?.uid !== displayed.uid ||
        !Number.isSafeInteger(before) ||
        Number(before) < 1 ||
        !Number.isSafeInteger(after)
    )
        throw new Error('DISPLAYED_TASK_REVISION_REQUIRED');
    if (Number(after) < Number(before)) throw new Error('STALE_DISPLAYED_TASK');
    if (Number(after) > Number(before)) return incoming;
    try {
        return await commit(displayed.uid, incoming, displayed);
    } catch (caught) {
        if (caught instanceof TaskPreviewCancelled) return null;
        throw caught;
    }
}

export const fetchTaskById = async (taskId: number): Promise<Task> => {
    const response = await fetch(getApiPath(`task/${taskId}`), {
        credentials: 'include',
        headers: getDefaultHeaders(),
    });

    await handleAuthResponse(response, 'Failed to fetch task.');
    return await response.json();
};

export const fetchTaskByUid = async (
    uid: string,
    expectedOwnerUid?: string
): Promise<Task> => {
    assertTaskReadOwner(expectedOwnerUid);
    const response = await fetch(
        getApiPath(`task/${encodeURIComponent(uid)}`),
        {
            credentials: 'include',
            // A child's mutation does not change the parent's Task ETag, but it
            // does change this detail projection. Never reuse that HTTP body.
            cache: 'no-store',
            headers: getDefaultHeaders(),
        }
    );

    await acceptTaskRead(response, expectedOwnerUid, 'Failed to fetch task.');
    const task = await response.json();
    assertTaskReadOwner(expectedOwnerUid);
    return task;
};

export const fetchSubtasks = async (parentTaskUid: string): Promise<Task[]> => {
    const response = await fetch(getApiPath(`task/${parentTaskUid}/subtasks`), {
        credentials: 'include',
        headers: getDefaultHeaders(),
    });

    await handleAuthResponse(response, 'Failed to fetch subtasks.');
    return await response.json();
};

export interface TaskIteration {
    date: string;
    utc_date: string;
}

export const fetchTaskNextIterations = async (
    taskUid: string,
    startFromDate?: string
): Promise<TaskIteration[]> => {
    const url = startFromDate
        ? getApiPath(
              `task/${taskUid}/next-iterations?startFromDate=${startFromDate}`
          )
        : getApiPath(`task/${taskUid}/next-iterations`);

    const response = await fetch(url, {
        credentials: 'include',
        headers: getDefaultHeaders(),
    });

    await handleAuthResponse(response, 'Failed to fetch task iterations.');
    const result = await response.json();
    return result.iterations || [];
};

export const reconcileTaskIngressRows = (
    baseline: Task[],
    current: Task[],
    authoritative: Task[]
): Task[] => {
    const before = new Map(
        baseline.filter((row) => row.uid).map((row) => [row.uid, row])
    );
    const live = new Map(
        current.filter((row) => row.uid).map((row) => [row.uid, row])
    );
    const next = authoritative
        .filter((row) => !row.uid || !before.has(row.uid) || live.has(row.uid))
        .map((row) => {
            const existing = row.uid ? live.get(row.uid) : undefined;
            if (!existing) return row;
            const currentRevision = existing.planner_revision ?? -1,
                readRevision = row.planner_revision ?? -1;
            return currentRevision > readRevision ||
                (existing !== before.get(row.uid) &&
                    currentRevision === readRevision)
                ? existing
                : row;
        });
    const present = new Set(
        next.filter((row) => row.uid).map((row) => row.uid)
    );
    for (const row of current) {
        if (row.uid && !present.has(row.uid) && before.get(row.uid) !== row) {
            next.push(row);
            present.add(row.uid);
        }
    }
    return next;
};

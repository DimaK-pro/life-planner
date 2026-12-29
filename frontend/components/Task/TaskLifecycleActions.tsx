import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { Task } from '../../entities/Task';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
} from '../../utils/plannerService';
import {
    materializeTaskEffect,
    terminalEffect,
} from '../../utils/plannerEffectMapper';
import { getStatusString } from '../../constants/taskStatus';
import { readTaskEstimate } from './TaskEstimateCard';
import { getCurrentUser } from '../../utils/userUtils';
import {
    afterScopeCommit,
    assertScopeOwner,
} from '../../utils/scopePlannerAdapter';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    usePreparedScopeRouteOwner,
} from '../Planner/PreparedScopeRequestHost';
export type TaskLifecycleIntent = 'archive' | 'reactivate' | 'stop_series';
export interface TaskLifecycleActionsProps {
    task: Task;
    recoveryOnly?: boolean;
    impactLabels?: Readonly<Record<string, string>>;
    onCommitted(updated: Task, expectedRevision: number): void | Promise<void>;
    onSettled?(updated: Task): void | Promise<void>;
}
export const operationFor = (
    task: Task,
    intent: TaskLifecycleIntent
): PlannerOperation => {
    if (
        !task.uid ||
        !Number.isSafeInteger(task.planner_revision) ||
        task.planner_revision! < 1
    )
        throw new Error('TASK_PRECONDITION_MISSING');
    return intent === 'stop_series'
        ? {
              type: 'recurrence_change',
              task_uid: task.uid,
              expected_revision: task.planner_revision!,
              action: 'stop',
          }
        : {
              type: 'task_lifecycle',
              uid: task.uid,
              expected_revision: task.planner_revision!,
              action: intent,
          };
};
const actionClassName =
    'w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-800';
const validatedRead = (
    row: Task,
    uid: string,
    minimumRevision: number
): Task => {
    const revision = row.planner_revision;
    const statusValid =
        typeof row.status === 'number'
            ? Number.isInteger(row.status) && row.status >= 0 && row.status <= 6
            : [
                  'open',
                  'not_started',
                  'in_progress',
                  'done',
                  'archived',
                  'waiting',
                  'cancelled',
                  'planned',
              ].includes(row.status);
    if (
        !Number.isSafeInteger(minimumRevision) ||
        minimumRevision < 1 ||
        row.uid !== uid ||
        !Number.isSafeInteger(revision) ||
        revision! < minimumRevision ||
        typeof row.etag !== 'string' ||
        !/^"task:[0-9a-f]{64}:([1-9]\d*)"$/.test(row.etag) ||
        row.etag.slice(row.etag.lastIndexOf(':') + 1, -1) !==
            String(revision) ||
        !statusValid
    )
        throw new Error('TASK_LIFECYCLE_RECONCILIATION_INVALID');
    return {
        ...row,
        status:
            typeof row.status === 'number'
                ? getStatusString(row.status)
                : row.status,
    };
};
const TaskLifecycleActions: React.FC<TaskLifecycleActionsProps> = ({
    task,
    onCommitted,
    onSettled,
    recoveryOnly = false,
}) => {
    usePlannerLanguage();

    const [busy, setBusy] = useState(false),
        [error, setError] = useState<string | null>(null),
        mounted = useRef(true),
        activation = useRef(false),
        registryLocked = usePreparedScopeRequestLocked();
    const identity = useRef({ ownerUid: getCurrentUser()?.uid, task });
    identity.current = { ownerUid: getCurrentUser()?.uid, task };
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    usePreparedScopeRouteOwner<{ task: Task; expectedRevision: number }>({
        mounted,
        key: `task:${task.uid ?? ''}`,
        matches: (prepared) =>
            !('kind' in prepared) &&
            prepared.changes.some(
                (change) =>
                    (change.type === 'task_lifecycle' &&
                        change.uid === task.uid) ||
                    (change.type === 'recurrence_change' &&
                        change.task_uid === task.uid &&
                        change.action === 'stop')
            ),
        publish: async (value) => {
            if (value.task.uid !== task.uid)
                throw new Error('TASK_LIFECYCLE_SESSION_CHANGED');
            await onCommitted(value.task, value.expectedRevision);
        },
        settle: onSettled ? (value) => onSettled(value.task) : undefined,
        reload: async () => {
            const owner = getCurrentUser()?.uid ?? '',
                uid = task.uid!;
            assertScopeOwner(owner);
            const fresh = validatedRead(
                await readTaskEstimate(uid),
                uid,
                task.planner_revision ?? 1
            );
            assertScopeOwner(owner);
            await onCommitted(
                fresh,
                task.planner_revision ?? fresh.planner_revision!
            );
        },
    });
    const begin = async (intent: TaskLifecycleIntent) => {
        if (activation.current || registryLocked || recoveryOnly) return;
        activation.current = true;
        setBusy(true);
        setError(null);
        const ownerUid = getCurrentUser()?.uid ?? '',
            current = structuredClone(task),
            uid = current.uid!,
            expectedRevision = current.planner_revision!;
        const assertRoute = () => {
            assertScopeOwner(ownerUid);
            if (
                identity.current.ownerUid !== ownerUid ||
                identity.current.task.uid !== uid
            )
                throw new Error('TASK_LIFECYCLE_SESSION_CHANGED');
        };
        const read = async () => {
            assertScopeOwner(ownerUid);
            const value = await readTaskEstimate(uid);
            assertScopeOwner(ownerUid);
            return value;
        };
        try {
            await requestRouteOwnedPreparedScope({
                routeKey: `task:${uid}`,
                mounted,
                factory: () => {
                    assertRoute();
                    return preparePlannerAttempt(
                        { changes: [operationFor(current, intent)] },
                        {
                            preview: previewPlannerChanges,
                            newRequestId: () => crypto.randomUUID(),
                        }
                    );
                },
                apply: async (prepared, choices) => {
                    const result = await applyPreparedPlannerAttempt(
                        prepared,
                        choices,
                        { apply: applyPlannerChanges }
                    );
                    if (result.request_id !== prepared.idempotencyKey)
                        throw new Error('TASK_LIFECYCLE_RECEIPT_MISMATCH');
                    const types = [
                        intent === 'stop_series'
                            ? 'recurrence_change'
                            : 'task_lifecycle',
                    ];
                    const effect = terminalEffect(result, 'task', uid, types);
                    if (
                        effect.after?.planner_revision !==
                            expectedRevision + 1 ||
                        (intent === 'stop_series'
                            ? effect.action !== 'stop' ||
                              effect.after?.recurrence_type !== 'none' ||
                              effect.after?.completion_based !== false ||
                              [
                                  'recurrence_interval',
                                  'recurrence_end_date',
                                  'recurrence_weekday',
                                  'recurrence_weekdays',
                                  'recurrence_month_day',
                                  'recurrence_week_of_month',
                              ].some((field) => effect.after?.[field] !== null)
                            : typeof effect.after?.status !== 'number' ||
                              ![0, 1, 2, 4, 5, 6].includes(effect.after.status))
                    )
                        throw new Error(
                            'TASK_LIFECYCLE_RECONCILIATION_INVALID'
                        );
                    const canonical = async () => {
                        let observed: Task | undefined,
                            publicationRevision = expectedRevision;
                        const displayedRevision =
                            identity.current.ownerUid === ownerUid &&
                            identity.current.task.uid === uid
                                ? identity.current.task.planner_revision
                                : expectedRevision;
                        let next: Task;
                        try {
                            next = await materializeTaskEffect({
                                result,
                                uid,
                                types,
                                expectedRevision,
                                current: [current],
                                read: async () => {
                                    observed = await read();
                                    return observed;
                                },
                            });
                        } catch (caught) {
                            if (
                                !(caught instanceof Error) ||
                                caught.message !== 'TASK_REFETCH_CAS_FAILED' ||
                                !observed ||
                                !Number.isSafeInteger(displayedRevision) ||
                                displayedRevision! < 1
                            )
                                throw caught;
                            next = validatedRead(
                                observed,
                                uid,
                                expectedRevision + 2
                            );
                            publicationRevision = displayedRevision!;
                        }
                        return {
                            task: next,
                            expectedRevision: publicationRevision,
                        };
                    };
                    return afterScopeCommit([uid], canonical, canonical);
                },
                onCommitted: async (value) => {
                    assertRoute();
                    await onCommitted(value.task, value.expectedRevision);
                },
                onSettled: onSettled
                    ? (value) => onSettled(value.task)
                    : undefined,
                onStale: async () => {
                    assertRoute();
                    const fresh = validatedRead(
                        await read(),
                        uid,
                        expectedRevision
                    );
                    assertRoute();
                    await onCommitted(fresh, expectedRevision);
                    if (mounted.current)
                        setError(
                            plannerText(
                                'Task changed. Fresh values loaded; preview again.'
                            )
                        );
                },
            });
        } catch (caught) {
            if (mounted.current && identity.current.ownerUid === ownerUid)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to change task')
                );
        } finally {
            activation.current = false;
            if (mounted.current) setBusy(false);
        }
    };
    if (recoveryOnly) return null;
    const disabled = busy || registryLocked;
    return (
        <div
            className="flex flex-wrap gap-2"
            aria-busy={busy}
            onClick={(event) => event.stopPropagation()}
        >
            <button
                type="button"
                className={actionClassName}
                disabled={disabled}
                onClick={() =>
                    void begin(task.archived_at ? 'reactivate' : 'archive')
                }
            >
                {task.archived_at
                    ? plannerText('Reactivate task')
                    : plannerText('Archive task')}
            </button>
            {task.recurrence_type && task.recurrence_type !== 'none' && (
                <button
                    type="button"
                    className={actionClassName}
                    disabled={disabled}
                    onClick={() => void begin('stop_series')}
                >
                    {plannerText('Stop series')}
                </button>
            )}
            {error && <p role="alert">{error}</p>}
        </div>
    );
};
export default TaskLifecycleActions;

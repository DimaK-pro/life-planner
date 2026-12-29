import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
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
import {
    applyTaskGraphAttempt,
    closeTaskGraphReview,
    getTaskGraphAttemptSnapshot,
    openTaskGraphReview,
    recoverTaskGraphAttempt,
    setTaskGraphChoice,
    subscribeTaskGraphAttempts,
    type TaskGraphAttemptView,
} from '../../utils/taskGraphAttemptRegistry';
import type { TaskGraphCommitResult } from '../../utils/taskPlannerAdapter';
import { getCurrentUser } from '../../utils/userUtils';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { useStore } from '../../store/useStore';
import PlannerPreviewDialog from './PlannerPreviewDialog';
// Child changes do not advance an untouched parent revision; keep the fresh list/cache projection on ties.
const upsert = (rows: Task[], incoming: readonly Task[]) => {
    const byUid = new Map(
            incoming.flatMap((row) =>
                row.uid ? [[row.uid, row] as const] : []
            )
        ),
        seen = new Set<string>(),
        next = rows.map((row) => {
            const replacement = row.uid ? byUid.get(row.uid) : undefined;
            if (!replacement || !row.uid) return row;
            seen.add(row.uid);
            const before = row.planner_revision ?? -1,
                after = replacement.planner_revision ?? -1;
            return before >= after ? row : replacement;
        });
    for (const row of incoming)
        if (row.uid && !seen.has(row.uid)) next.push(row);
    return next;
};
export function useTaskGraphAttemptSnapshot(ownerUid: string | null) {
    const subscribe = useCallback(
            (listener: () => void) =>
                ownerUid
                    ? subscribeTaskGraphAttempts(ownerUid, listener)
                    : () => undefined,
            [ownerUid]
        ),
        read = useCallback(
            () => getTaskGraphAttemptSnapshot(ownerUid),
            [ownerUid]
        );
    return useSyncExternalStore(subscribe, read, read);
}
const buttonLabel = (entry: TaskGraphAttemptView) =>
    entry.phase === 'ready'
        ? plannerText('Review exact task changes')
        : entry.phase === 'ambiguous'
          ? plannerText('Retry exact task graph')
          : entry.phase === 'committed-reconcile' ||
              entry.phase === 'publication'
            ? plannerText('Reload committed task graph')
            : entry.phase === 'definitive-reload'
              ? plannerText('Reload task graph owners')
              : plannerText('Task graph in progress');
export default function TaskGraphAttemptHost() {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? null,
        snapshot = useTaskGraphAttemptSnapshot(ownerUid),
        { reload: reloadPlannerContext } = usePlannerMutationContext(),
        automatic = useRef(new Set<string>()),
        assertOwner = useCallback(() => {
            if (!ownerUid || getCurrentUser()?.uid !== ownerUid)
                throw new Error('TASK_GRAPH_OWNER_CHANGED');
        }, [ownerUid]);
    const publish = useCallback(
            async (result: TaskGraphCommitResult) => {
                assertOwner();
                const baseline = [...useStore.getState().tasksStore.tasks];
                const canonical = await fetchTaskByUid(
                    result.task.uid!,
                    ownerUid!
                );
                assertOwner();
                if (
                    canonical.uid !== result.task.uid ||
                    typeof canonical.planner_revision !== 'number' ||
                    !Number.isSafeInteger(canonical.planner_revision) ||
                    canonical.planner_revision < 1 ||
                    canonical.planner_revision <
                        (result.task.planner_revision ?? 0)
                )
                    throw new Error(
                        'TASK_GRAPH_PARENT_RECONCILIATION_MISMATCH'
                    );
                await reloadPlannerContext();
                assertOwner();
                const authoritative = (await fetchTasks('', ownerUid!)).tasks;
                assertOwner();
                useStore
                    .getState()
                    .tasksStore.setTasks(
                        upsert(
                            reconcileTaskIngressRows(
                                baseline,
                                useStore.getState().tasksStore.tasks,
                                upsert(authoritative, [canonical])
                            ),
                            result.subtasks
                        )
                    );
            },
            [assertOwner, reloadPlannerContext]
        ),
        reloadDefinitive = useCallback(
            async (parentUid: string) => {
                assertOwner();
                const baseline = [...useStore.getState().tasksStore.tasks];
                const canonical = await fetchTaskByUid(parentUid, ownerUid!);
                assertOwner();
                await reloadPlannerContext();
                assertOwner();
                const authoritative = (await fetchTasks('', ownerUid!)).tasks;
                assertOwner();
                useStore
                    .getState()
                    .tasksStore.setTasks(
                        upsert(
                            reconcileTaskIngressRows(
                                baseline,
                                useStore.getState().tasksStore.tasks,
                                authoritative
                            ),
                            [canonical]
                        )
                    );
            },
            [assertOwner, reloadPlannerContext]
        ),
        recover = useCallback(
            (parentUid: string) => {
                if (!ownerUid)
                    return Promise.reject(
                        new Error('TASK_GRAPH_OWNER_REQUIRED')
                    );
                return recoverTaskGraphAttempt(ownerUid, parentUid, {
                    publish,
                    reloadDefinitive,
                });
            },
            [ownerUid, publish, reloadDefinitive]
        );
    useEffect(() => {
        if (!ownerUid) return;
        for (const entry of snapshot.entries) {
            if (
                entry.phase !== 'publication' ||
                entry.message ||
                automatic.current.has(entry.attemptId)
            )
                continue;
            automatic.current.add(entry.attemptId);
            void recover(entry.parentUid).catch(() => undefined);
        }
    }, [ownerUid, recover, snapshot]);
    if (!ownerUid || snapshot.entries.length === 0) return null;
    const review = snapshot.entries.find(
        (entry) => entry.phase === 'ready' && entry.review && entry.prepared
    );
    return (
        <>
            {review?.prepared && (
                <PlannerPreviewDialog
                    open
                    title={plannerText('Confirm task changes')}
                    labels={Object.fromEntries(
                        [
                            review.prepared.parent,
                            ...review.prepared.changes,
                        ].flatMap((row) =>
                            'uid' in row &&
                            row.uid &&
                            'name' in row &&
                            typeof row.name === 'string'
                                ? [[row.uid, row.name]]
                                : []
                        )
                    )}
                    preview={review.prepared.preview}
                    choices={
                        review.choices as Record<string, 'keep' | 'cancel'>
                    }
                    busy={false}
                    onChoice={(uid, value) =>
                        setTaskGraphChoice(
                            ownerUid,
                            review.parentUid,
                            uid,
                            value
                        )
                    }
                    onApply={async () => {
                        try {
                            await applyTaskGraphAttempt(
                                ownerUid,
                                review.parentUid
                            );
                        } catch {
                            /* The registry retains failure and recovery state. */
                        }
                    }}
                    onClose={() =>
                        closeTaskGraphReview(ownerUid, review.parentUid)
                    }
                />
            )}
            <aside
                role="status"
                aria-label={plannerText('Task graph recovery')}
            >
                {snapshot.entries.map((entry) => (
                    <div key={entry.attemptId}>
                        <p>
                            {entry.phase === 'ready'
                                ? plannerText(
                                      'The exact Task graph preview is retained across navigation.'
                                  )
                                : entry.phase === 'ambiguous'
                                  ? plannerText(
                                        'The Apply outcome is unknown; retry uses the exact frozen graph.'
                                    )
                                  : entry.phase === 'committed-reconcile' ||
                                      entry.phase === 'publication'
                                    ? plannerText(
                                          'The graph is committed; only exact reconciliation/publication remains.'
                                      )
                                    : entry.phase === 'definitive-reload'
                                      ? plannerText(
                                            'The stale graph was destroyed; canonical Task, planner context, and owning list must reload.'
                                        )
                                      : plannerText(
                                            'The exact Task graph operation is in progress.'
                                        )}
                        </p>
                        {entry.message && <p role="alert">{entry.message}</p>}
                        {!(entry.phase === 'ready' && entry.review) && (
                            <button
                                type="button"
                                disabled={
                                    entry.phase === 'preparing' ||
                                    entry.phase === 'applying'
                                }
                                onClick={() => {
                                    if (entry.phase === 'ready')
                                        openTaskGraphReview(
                                            ownerUid,
                                            entry.parentUid
                                        );
                                    else
                                        void recover(entry.parentUid).catch(
                                            () => undefined
                                        );
                                }}
                            >
                                {buttonLabel(entry)}
                            </button>
                        )}
                    </div>
                ))}
            </aside>
        </>
    );
}

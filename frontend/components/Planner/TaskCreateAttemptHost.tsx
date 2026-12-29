import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import { ownerLocalDate } from '../../utils/ownerTime';
import type { Task } from '../../entities/Task';
import React, {
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import {
    applyTaskCreateAttempt,
    cancelTaskCreateAttempt,
    fetchTasks,
    getTaskCreateAttemptSnapshot,
    mergeTaskCreatePublication,
    recoverTaskCreateAttempt,
    selectTaskCreateAttemptOwner,
    subscribeTaskCreateAttempt,
} from '../../utils/tasksService';
import { getCurrentUser } from '../../utils/userUtils';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { useStore } from '../../store/useStore';
import PlannerPreviewDialog from './PlannerPreviewDialog';
export const useTaskCreateAttemptSnapshot = () =>
    useSyncExternalStore(
        subscribeTaskCreateAttempt,
        getTaskCreateAttemptSnapshot,
        getTaskCreateAttemptSnapshot
    );
// An authoritative list may have started before another cache publication.
// Preserve changes since its baseline and accept absence only for unchanged rows.
const reconcileTaskCreateRows = (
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
export default function TaskCreateAttemptHost() {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? null;
    return (
        <TaskCreateOwnerHost
            key={ownerUid ?? 'signed-out'}
            ownerUid={ownerUid}
        />
    );
}
function TaskCreateOwnerHost({ ownerUid }: { ownerUid: string | null }) {
    usePlannerLanguage();

    const snapshot = useTaskCreateAttemptSnapshot(),
        { context, reload: reloadPlannerContext } = usePlannerMutationContext(),
        [error, setError] = useState<string | null>(null),
        [isRecovering, setIsRecovering] = useState(false),
        mounted = useRef(true),
        recovering = useRef(false),
        autoPublication = useRef<string | null>(null),
        assertOwner = () => {
            if (
                !mounted.current ||
                !ownerUid ||
                getCurrentUser()?.uid !== ownerUid
            )
                throw new Error('TASK_CREATE_OWNER_CHANGED');
        };
    useEffect(() => {
        mounted.current = true;
        selectTaskCreateAttemptOwner(ownerUid);
        return () => {
            mounted.current = false;
            selectTaskCreateAttemptOwner(null);
        };
    }, [ownerUid]);
    const recover = async () => {
        if (!ownerUid || snapshot.ownerUid !== ownerUid || recovering.current)
            return;
        recovering.current = true;
        setIsRecovering(true);
        setError(null);
        try {
            assertOwner();
            await recoverTaskCreateAttempt(ownerUid, async (created) => {
                assertOwner();
                const baseline = [...useStore.getState().tasksStore.tasks];
                await reloadPlannerContext();
                assertOwner();
                const authoritative = (await fetchTasks('', ownerUid)).tasks;
                assertOwner();
                const live = useStore.getState().tasksStore,
                    reconciled = reconcileTaskCreateRows(
                        baseline,
                        live.tasks,
                        authoritative
                    ),
                    next = created
                        ? mergeTaskCreatePublication(reconciled, created)
                        : reconciled;
                if (next !== live.tasks) live.setTasks(next);
                return created
                    ? (next.find((row) => row.uid === created.uid) ?? created)
                    : null;
            });
            assertOwner();
        } catch (caught) {
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Task create recovery failed')
                );
        } finally {
            recovering.current = false;
            if (mounted.current) setIsRecovering(false);
        }
    };
    useEffect(() => {
        const autoPublish =
                snapshot.phase === 'publication' && !snapshot.message,
            autoPrepare =
                snapshot.phase === 'preparing' && Boolean(snapshot.message);
        if (snapshot.ownerUid !== ownerUid || (!autoPublish && !autoPrepare)) {
            autoPublication.current = null;
            return;
        }
        const key = `${ownerUid}:${snapshot.uid}:${snapshot.phase}:${snapshot.message ?? ''}`;
        if (!snapshot.uid || autoPublication.current === key) return;
        autoPublication.current = key;
        void recover();
    }, [
        ownerUid,
        snapshot.ownerUid,
        snapshot.phase,
        snapshot.message,
        snapshot.uid,
    ]);
    if (
        !ownerUid ||
        getCurrentUser()?.uid !== ownerUid ||
        snapshot.ownerUid !== ownerUid ||
        !snapshot.locked
    )
        return null;
    const applying = snapshot.phase === 'applying',
        review =
            Boolean(snapshot.prepared) &&
            (snapshot.phase === 'ready' || applying),
        message = snapshot.message ?? error;
    const draft = snapshot.prepared?.draft;
    const parent = draft?.parent_task_uid
        ? context?.tasks?.find((t) => t.uid === draft.parent_task_uid)
        : null;
    const due = draft?.due_date;
    const day =
        due &&
        (due.length === 10
            ? due
            : ownerLocalDate(new Date(due), draft.owner_timezone));
    const named = [
        draft?.name,
        day && day.split('-').reverse().join('.'),
        parent && plannerText('Parent task') + ' · ' + parent.name,
        context?.projects?.find((p) => p.uid === draft?.project_uid)?.name,
        context?.areas?.find((a) => a.uid === draft?.area_uid)?.name,
    ]
        .filter(Boolean)
        .join(' · ');
    return (
        <>
            {review && (
                <PlannerPreviewDialog
                    open
                    title={plannerText('Confirm Task create')}
                    applyLabel={plannerText(
                        draft?.parent_task_uid ? 'Save subtask' : 'Save task'
                    )}
                    preview={snapshot.prepared!.preview}
                    labels={{
                        [snapshot.prepared!.draft.uid]: named,
                    }}
                    choices={{}}
                    busy={applying}
                    onChoice={() => undefined}
                    onApply={async () => {
                        try {
                            await applyTaskCreateAttempt(ownerUid);
                        } catch {
                            // The service retains the attempt and its recovery error.
                        }
                    }}
                    onClose={() => cancelTaskCreateAttempt(ownerUid)}
                />
            )}{' '}
            {!review && (
                <aside
                    role="status"
                    aria-label={plannerText('Task create recovery')}
                    aria-busy={isRecovering}
                    className="mx-auto my-4 w-full max-w-3xl space-y-2 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200"
                >
                    <p>
                        {snapshot.phase === 'ambiguous'
                            ? plannerText(
                                  'The Task create outcome is unknown. Retry reuses the exact UID and idempotency key.'
                              )
                            : snapshot.phase === 'postcommit' ||
                                snapshot.phase === 'publication'
                              ? plannerText(
                                    'The Task was committed; reload publishes that exact Task without creating another.'
                                )
                              : snapshot.phase === 'preparing'
                                ? plannerText(
                                      'The exact Task create is preparing its server preview.'
                                  )
                                : plannerText(
                                      'Task create is sealed until authoritative owners reload.'
                                  )}
                    </p>
                    {message && (
                        <p
                            role="alert"
                            className="break-words text-red-600 dark:text-red-400"
                        >
                            {message}
                        </p>
                    )}
                    <button
                        type="button"
                        className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700"
                        disabled={
                            (snapshot.phase === 'preparing' &&
                                !snapshot.message) ||
                            snapshot.phase === 'applying' ||
                            isRecovering
                        }
                        onClick={() => void recover()}
                    >
                        {snapshot.phase === 'ambiguous'
                            ? plannerText('Retry exact Task create')
                            : snapshot.phase === 'preparing'
                              ? plannerText('Resume exact Task create')
                              : plannerText('Reload Task create')}
                    </button>
                </aside>
            )}
        </>
    );
}

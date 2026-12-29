import {
    plannerText,
    usePlannerLanguage,
} from '../../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { Task } from '../../../entities/Task';
import type {
    PlannerSubtaskDraft,
    PlannerTaskUpdatePatch,
} from '../../../utils/taskPlannerAdapter';
import { getCurrentUser } from '../../../utils/userUtils';
import {
    acknowledgeTaskGraphTerminal,
    getTaskGraphAttemptSnapshot,
    openTaskGraphReview,
    prepareTaskGraphAttempt,
} from '../../../utils/taskGraphAttemptRegistry';
import { isPreparedTaskStateActive } from '../../Planner/PreparedTaskStateHost';
import { useTaskGraphAttemptSnapshot } from '../../Planner/TaskGraphAttemptHost';
interface Props {
    task: Task;
    draft: PlannerTaskUpdatePatch;
    subtasks: PlannerSubtaskDraft[];
    ownerTimezone: string;
    disabled?: boolean;
    onDiscard(): void;
}
const TaskEditDraftPanel: React.FC<Props> = ({
    task,
    draft,
    subtasks,
    ownerTimezone,
    disabled = false,
    onDiscard,
}) => {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? null,
        snapshot = useTaskGraphAttemptSnapshot(ownerUid),
        entry = task.uid
            ? snapshot.entries.find((row) => row.parentUid === task.uid)
            : undefined,
        terminal = task.uid
            ? snapshot.terminals.find((row) => row.parentUid === task.uid)
            : undefined,
        [localError, setLocalError] = useState<string | null>(null),
        mounted = useRef(true),
        identity = useRef({ ownerUid, taskUid: task.uid, version: 0 });
    if (
        identity.current.ownerUid !== ownerUid ||
        identity.current.taskUid !== task.uid
    )
        identity.current = {
            ownerUid,
            taskUid: task.uid,
            version: identity.current.version + 1,
        };
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        setLocalError(null);
    }, [
        ownerUid,
        task.uid,
        task.planner_revision,
        entry?.attemptId,
        terminal?.attemptId,
    ]);
    useEffect(() => {
        if (
            !ownerUid ||
            !task.uid ||
            !terminal ||
            terminal.outcome === 'rejected' ||
            getCurrentUser()?.uid !== ownerUid
        )
            return;
        const live = getTaskGraphAttemptSnapshot(ownerUid).terminals.find(
            (row) => row.parentUid === task.uid
        );
        if (live?.attemptId !== terminal.attemptId) return;
        onDiscard();
        acknowledgeTaskGraphTerminal(ownerUid, task.uid, terminal.attemptId);
    }, [onDiscard, ownerUid, task.uid, terminal]);
    const localPending = Object.keys(draft).length + subtasks.length,
        pending = entry?.prepared ? entry.pendingCount : localPending,
        busy = entry?.phase === 'preparing' || entry?.phase === 'applying',
        locked = Boolean(entry || terminal),
        stateBlocked = disabled || isPreparedTaskStateActive();
    const preview = () => {
        if (!ownerUid || !task.uid || localPending === 0 || entry || terminal)
            return;
        if (disabled || isPreparedTaskStateActive()) {
            setLocalError(
                plannerText(
                    'Finish the active Task state change before previewing graph edits.'
                )
            );
            return;
        }
        setLocalError(null);
        const version = identity.current.version,
            report = (caught: unknown) => {
                if (
                    mounted.current &&
                    identity.current.version === version &&
                    getCurrentUser()?.uid === ownerUid
                )
                    setLocalError(
                        caught instanceof Error
                            ? caught.message
                            : plannerText('Unable to preview task changes')
                    );
            };
        try {
            void prepareTaskGraphAttempt(
                ownerUid,
                task,
                structuredClone(draft),
                structuredClone(subtasks),
                ownerTimezone
            ).catch(report);
        } catch (caught) {
            report(caught);
        }
    };
    const review = () => {
        if (
            !ownerUid ||
            !task.uid ||
            entry?.phase !== 'ready' ||
            disabled ||
            isPreparedTaskStateActive()
        )
            return;
        openTaskGraphReview(ownerUid, task.uid);
    };
    const message = entry?.message ?? localError;
    return (
        <section
            aria-label={plannerText('Pending task changes')}
            className="border-t border-gray-200 pt-4 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-200"
        >
            <p>
                {pending} {plannerText('pending task graph changes')}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
                <button
                    type="button"
                    className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={
                        !ownerUid ||
                        !task.uid ||
                        stateBlocked ||
                        busy ||
                        Boolean(entry && entry.phase !== 'ready') ||
                        Boolean(terminal) ||
                        (!entry && pending === 0)
                    }
                    onClick={entry ? review : preview}
                >
                    {entry?.phase === 'ready'
                        ? plannerText('Review task changes')
                        : plannerText('Preview task changes')}
                </button>
                <button
                    type="button"
                    className="rounded-lg border border-gray-300 px-3 py-2 text-sm transition-colors duration-150 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-800"
                    disabled={locked || pending === 0}
                    onClick={() => {
                        if (!locked) onDiscard();
                    }}
                >
                    {plannerText('Discard task changes')}
                </button>
            </div>
            {entry && (
                <p>
                    {plannerText('Exact Task graph retained:')} {entry.phase}.
                </p>
            )}
            {terminal && (
                <p>
                    {terminal.outcome === 'rejected'
                        ? plannerText(
                              'The rejected Task graph is released explicitly before a corrected preview.'
                          )
                        : plannerText(
                              'Authoritative Task graph completion is acknowledged before a new preview.'
                          )}
                </p>
            )}
            {terminal?.outcome === 'rejected' && (
                <>
                    <p role="alert">
                        {terminal.message ??
                            plannerText('Task graph request was rejected.')}
                    </p>
                    <button
                        type="button"
                        onClick={() => {
                            if (ownerUid && task.uid)
                                acknowledgeTaskGraphTerminal(
                                    ownerUid,
                                    task.uid,
                                    terminal.attemptId
                                );
                        }}
                    >
                        {plannerText('Return to task draft')}
                    </button>
                </>
            )}
            {message && <p role="alert">{message}</p>}
        </section>
    );
};
export default TaskEditDraftPanel;

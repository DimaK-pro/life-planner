import { useMemo } from 'react';
import type { Task } from '../../entities/Task';
import { isTaskInProgress } from '../../constants/taskStatus';
import { focusInfo } from '../../utils/plannerFocus';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { isTaskActive, isTaskCompleted } from '../../constants/taskStatus';
import { taskDeadline, displayDeadline } from '../../utils/taskDeadline';
import { addOwnerLocalDays, ownerLocalDate } from '../../utils/ownerTime';

// Recommendations follow the same dependencies as Focus. The deadline
// list still shows blocked work, so it remains visible and schedulable.
export function projectNext(
    tasks: Task[],
    context: PlannerContextEnvelope | null,
    now: number
) {
    if (!context) return null;
    const entries = new Map(context.tasks.map((t) => [t.uid, t]));
    const active = tasks.filter(
        (t) => !t.archived_at && isTaskActive(t.status)
    );
    const parents = new Set(
        active
            .map(
                (t) => t.parent_task_uid ?? entries.get(t.uid!)?.parent_task_uid
            )
            .filter(Boolean)
    );
    const candidates = active.flatMap((task) => {
        const entry = entries.get(task.uid!);
        if (
            !entry ||
            entry.archived_at ||
            entry.state !== 'open' ||
            parents.has(entry.uid)
        )
            return [];
        const focus = focusInfo(context, entry, now);
        if (focus.blocked) return [];
        return [{ task, focus, priority: entry.priority ?? 0 }];
    });
    candidates.sort(
        (a, b) =>
            b.focus.score - a.focus.score ||
            b.priority - a.priority ||
            a.focus.due - b.focus.due ||
            (a.task.created_at ?? '').localeCompare(b.task.created_at ?? '') ||
            (a.task.id ?? 0) - (b.task.id ?? 0)
    );
    return candidates[0]?.task ?? null;
}

export const useProjectMetrics = (
    tasks: Task[],
    timezone: string,
    now: number,
    context: PlannerContextEnvelope | null
) => {
    const entries = useMemo(
        () => new Map(context?.tasks?.map((t) => [t.uid, t])),
        [context]
    );
    const stats = useMemo(() => {
        const visible = tasks.filter(
            (t) =>
                !t.archived_at &&
                (isTaskActive(t.status) || isTaskCompleted(t.status))
        );
        const open = visible.filter((t) => isTaskActive(t.status));
        const total = visible.length;
        const completed = total - open.length;
        const inProgress = open.filter((t) =>
            isTaskInProgress(t.status)
        ).length;
        const today = ownerLocalDate(new Date(now), timezone);
        const horizon = addOwnerLocalDays(today, 13);
        const upcoming = open
            .flatMap((task) => {
                const due = taskDeadline(
                    displayDeadline(task, entries.get(task.uid!)),
                    timezone,
                    now
                );
                return due && due.day <= horizon ? [{ task, due }] : [];
            })
            .sort(
                (a, b) =>
                    a.due.day.localeCompare(b.due.day) ||
                    (a.due.clock || '24:00').localeCompare(
                        b.due.clock || '24:00'
                    )
            );
        const finished = visible
            .filter((t) => isTaskCompleted(t.status) && t.completed_at)
            .map((t) => ownerLocalDate(new Date(t.completed_at!), timezone));
        const within = (days: number) => {
            const from = addOwnerLocalDays(today, 1 - days);
            return finished.filter((d) => d >= from && d <= today).length;
        };
        const lastWeek = within(7),
            prevWeek = within(14) - lastWeek;
        return {
            taskStats: {
                total,
                completed,
                inProgress,
                notStarted: open.length - inProgress,
                overdue: upcoming.filter((a) => a.due.overdue).length,
                completionRate: total
                    ? Math.round((completed / total) * 100)
                    : 0,
            },
            upcoming,
            monthlyCompleted: within(30),
            weeklyPace: { lastWeek, prevWeek },
        };
    }, [tasks, timezone, now, entries]);

    const nextBestAction = useMemo(
        () => projectNext(tasks, context, now),
        [tasks, context, now]
    );
    return { ...stats, nextBestAction };
};

import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useMemo, useState } from 'react';
import {
    ArrowPathIcon,
    SparklesIcon,
    XMarkIcon,
} from '@heroicons/react/24/outline';
import type { Task } from '../../entities/Task';
import { visibleLifePlannerState } from '../../constants/taskStatus';
interface Props {
    metrics: {
        tasks_due_today: Task[];
        suggested_tasks: Task[];
        today_plan_tasks?: Task[];
    };
    projects: Array<{ id?: number; name: string }>;
    onOpenTask(task: Task): void;
    onClose?(): void;
}
const NextTaskSuggestion: React.FC<Props> = ({
    metrics,
    projects,
    onOpenTask,
    onClose,
}) => {
    usePlannerLanguage();

    const [index, setIndex] = useState(0);
    const candidates = useMemo(() => {
        const seen = new Set<string | number>(),
            rows = [
                ...(metrics.today_plan_tasks ?? []),
                ...metrics.tasks_due_today,
                ...metrics.suggested_tasks,
            ];
        return rows.filter((task) => {
            const key = task.uid ?? task.id!;
            if (
                seen.has(key) ||
                !['open', 'waiting'].includes(
                    visibleLifePlannerState(task) ?? ''
                )
            )
                return false;
            seen.add(key);
            return true;
        });
    }, [metrics]);
    if (!candidates.length) return null;
    const task = candidates[index % candidates.length],
        project =
            task.Project?.name ??
            projects.find((row) => row.id === task.project_id)?.name;
    return (
        <aside
            aria-label={plannerText('Next action')}
            className="relative rounded-lg border border-gray-200 border-l-4 border-l-purple-500 bg-white p-4 dark:border-gray-700 dark:border-l-purple-500 dark:bg-gray-900"
        >
            {onClose && (
                <button
                    type="button"
                    aria-label={plannerText('Close next action')}
                    onClick={onClose}
                    className="absolute right-2 top-2 rounded-lg p-1 text-gray-400 transition-colors hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:text-gray-300"
                >
                    <XMarkIcon className="h-5 w-5" />
                </button>
            )}
            <div className="flex items-start gap-3">
                <SparklesIcon className="mt-0.5 h-5 w-5 shrink-0 text-purple-500 dark:text-purple-400" />
                <div className="min-w-0 flex-1 space-y-3 pr-6">
                    <p className="text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                        {plannerText('Choose a next action')}
                    </p>
                    <div className="space-y-1">
                        <strong className="block break-words font-medium text-gray-900 dark:text-gray-100">
                            {task.name}
                        </strong>
                        {project && (
                            <p className="break-words text-sm text-gray-500 dark:text-gray-400">
                                {project}
                            </p>
                        )}
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <button
                            type="button"
                            onClick={() => onOpenTask(task)}
                            className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-offset-gray-900"
                        >
                            {plannerText('Open task details')}
                        </button>
                        {candidates.length > 1 && (
                            <button
                                type="button"
                                onClick={() => setIndex((value) => value + 1)}
                                className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                            >
                                <ArrowPathIcon className="h-4 w-4" />
                                {plannerText('Another next action')}
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </aside>
    );
};
export default NextTaskSuggestion;

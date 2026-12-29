import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useMemo } from 'react';
import type { RowPlan } from './PlannerRows';
import TaskList from './TaskList';
import type { Task } from '../../entities/Task';
import type { Project } from '../../entities/Project';
import { visibleLifePlannerState } from '../../constants/taskStatus';
import { sortTasksByPriorityDueDateProject } from '../../utils/taskSortUtils';
interface Props {
    rowPlan?: RowPlan;
    todayPlanTasks: Task[] | undefined;
    projects: Project[];
    onTaskUpdate(task: Task): Promise<void>;
    onTaskCommitted(task: Task, expectedRevision: number): void | Promise<void>;
    onToggleToday?(taskId: number, task?: Task): Promise<void>;
    onTaskCompletionToggle?(task: Task): void;
}
const TodayPlan: React.FC<Props> = ({
    rowPlan,
    todayPlanTasks,
    projects,
    onTaskUpdate,
    onTaskCommitted,
    onToggleToday,
    onTaskCompletionToggle,
}) => {
    usePlannerLanguage();

    const rows = useMemo(
        () =>
            sortTasksByPriorityDueDateProject(
                (todayPlanTasks ?? []).filter((task) => {
                    const state = visibleLifePlannerState(task);
                    return state === 'open' || state === 'waiting';
                })
            ),
        [todayPlanTasks]
    );
    if (!rows.length)
        return (
            <div>
                <p className="lp-empty">
                    {plannerText('No open or waiting tasks planned for today.')}
                </p>
            </div>
        );
    return (
        <TaskList
            rowPlan={rowPlan}
            tasks={rows}
            projects={projects}
            onTaskUpdate={onTaskUpdate}
            onTaskCommitted={onTaskCommitted}
            onToggleToday={onToggleToday}
            onTaskCompletionToggle={onTaskCompletionToggle}
        />
    );
};
export default TodayPlan;

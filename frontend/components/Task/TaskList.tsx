import { taskTree } from '../../utils/taskTree';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
import TaskItem from './TaskItem';
import { PlannerRow, type RowPlan } from './PlannerRows';
import { Project } from '../../entities/Project';
import { Task } from '../../entities/Task';

interface TaskListProps {
    rowPlan?: RowPlan;
    hierarchyContext?: RowPlan['context'];
    stateDisabled?: boolean;
    stateReloadUid?: string | null;
    onStateReload?: () => Promise<void>;
    tasks: Task[];
    onTaskUpdate: (task: Task) => Promise<void>;
    onTaskCommitted: (
        task: Task,
        expectedRevision: number
    ) => void | Promise<void>;
    onTaskCompletionToggle?: (task: Task) => void;
    onTaskCreate?: (task: Task) => void;
    projects: Project[];
    hideProjectName?: boolean;
    onToggleToday?: (taskId: number, task?: Task) => Promise<void>;
    showCompletedTasks?: boolean;
    isInCompletedSection?: boolean;
    isUpcomingView?: boolean;
    showSuggestionChips?: boolean;
}

const TaskList: React.FC<TaskListProps> = ({
    rowPlan,
    hierarchyContext,
    tasks: sourceTasks,
    onTaskUpdate,
    stateDisabled,
    stateReloadUid,
    onStateReload,
    onTaskCommitted,
    onTaskCompletionToggle,
    projects,
    hideProjectName = false,
    onToggleToday,
    showCompletedTasks = false,
    isInCompletedSection = false,
    isUpcomingView = false,
    showSuggestionChips = false,
}) => {
    usePlannerLanguage();
    const tasks = sourceTasks.filter((task) => !task.archived_at);
    // Conditionally filter tasks based on showCompletedTasks prop
    const filteredTasks = showCompletedTasks
        ? tasks
        : tasks.filter((task) => {
              const isCompleted =
                  task.status === 'done' ||
                  task.status === 'archived' ||
                  task.status === 'cancelled' ||
                  task.status === 2 ||
                  task.status === 3 ||
                  task.status === 5;
              return !isCompleted;
          });

    if (rowPlan?.groupProjects && filteredTasks.length) {
        const groups = new Map<string, Task[]>();
        const parent = new Map(
            rowPlan.context?.tasks.map((t) => [t.uid, t.project_uid])
        );
        for (const t of filteredTasks) {
            const key = parent.get(t.uid!) || t.Project?.uid || '';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(t);
        }
        return (
            <>
                {Array.from(groups, ([key, rows]) => (
                    <section key={key}>
                        <h2 className="lp-project-label">
                            {rowPlan.context?.projects.find(
                                (p) => p.uid === key
                            )?.name ||
                                rows[0].Project?.name ||
                                'Без проекта'}
                        </h2>
                        <TaskList
                            rowPlan={{ ...rowPlan, groupProjects: false }}
                            tasks={rows}
                            projects={projects}
                            onTaskUpdate={onTaskUpdate}
                            onTaskCommitted={onTaskCommitted}
                            onTaskCompletionToggle={onTaskCompletionToggle}
                            onToggleToday={onToggleToday}
                            stateDisabled={stateDisabled}
                            stateReloadUid={stateReloadUid}
                            onStateReload={onStateReload}
                            showCompletedTasks={showCompletedTasks}
                        />
                    </section>
                ))}
            </>
        );
    }
    if (rowPlan)
        return (
            <div className="lp-task-list">
                {taskTree(
                    filteredTasks,
                    rowPlan.context,
                    rowPlan.view === 'project' || rowPlan.view === 'backlog'
                ).map(({ task, branch }) => (
                    <PlannerRow
                        key={task.uid ?? task.id}
                        task={task}
                        plan={rowPlan}
                        branch={branch}
                        disabled={stateDisabled}
                        requiresReload={
                            stateDisabled &&
                            !!stateReloadUid &&
                            task.uid === stateReloadUid
                        }
                        onTaskUpdate={onTaskUpdate}
                    >
                        {task.id != null && (
                            <TaskItem
                                task={task}
                                projects={projects}
                                onTaskUpdate={onTaskUpdate}
                                onTaskCommitted={onTaskCommitted}
                                onTaskCompletionToggle={onTaskCompletionToggle}
                                onToggleToday={onToggleToday}
                                stateDisabled={stateDisabled}
                                stateReloadUid={stateReloadUid}
                                onStateReload={onStateReload}
                                showCompletedTasks={showCompletedTasks}
                            />
                        )}
                    </PlannerRow>
                ))}
                {!filteredTasks.length && (
                    <p className="lp-empty">
                        {plannerText('No tasks here yet')}
                    </p>
                )}
            </div>
        );
    return (
        <div className="task-list-container space-y-1.5 overflow-visible">
            {filteredTasks.length > 0 ? (
                taskTree(filteredTasks, hierarchyContext, false).map(
                    ({ task, branch }) => (
                        <div
                            key={task.id}
                            className="task-item-wrapper transition-all duration-200 ease-in-out overflow-visible relative hover:z-[10000] focus-within:z-[10000]"
                            data-testid={`task-item-${task.id}`}
                        >
                            {branch.parent && (
                                <span className="lp-parent-path">
                                    ↳ {branch.parent}
                                </span>
                            )}
                            <TaskItem
                                stateDisabled={stateDisabled}
                                stateReloadUid={stateReloadUid}
                                onStateReload={onStateReload}
                                task={task}
                                onTaskUpdate={onTaskUpdate}
                                onTaskCommitted={onTaskCommitted}
                                onTaskCompletionToggle={onTaskCompletionToggle}
                                projects={projects}
                                hideProjectName={hideProjectName}
                                onToggleToday={onToggleToday}
                                isInCompletedSection={isInCompletedSection}
                                isUpcomingView={isUpcomingView}
                                showCompletedTasks={showCompletedTasks}
                                showSuggestionChips={showSuggestionChips}
                            />
                        </div>
                    )
                )
            ) : (
                <p className="text-gray-500 dark:text-gray-400 text-center mt-4">
                    {plannerText('No tasks available.')}
                </p>
            )}
        </div>
    );
};

export default TaskList;

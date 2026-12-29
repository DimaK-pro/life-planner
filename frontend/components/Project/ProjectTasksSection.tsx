import { plannerText } from '../../utils/plannerTranslation';
import React from 'react';
import { Project } from '../../entities/Project';
import { Task } from '../../entities/Task';
import AutoSuggestNextActionBox from './AutoSuggestNextActionBox';
import NewTask, { type NewTaskScheduleDraft } from '../Task/NewTask';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { nextBlocks } from '../../utils/plannerFocus';
import TaskList from '../Task/TaskList';
import { TFunction } from 'i18next';

interface ProjectTasksSectionProps {
    refresh: () => Promise<unknown>;
    taskContext: PlannerContextEnvelope | null;
    now: number;
    stateDisabled?: boolean;
    stateReloadUid?: string | null;
    onStateReload?: () => Promise<void>;
    project: Project | null;
    displayTasks: Task[];
    showAutoSuggestForm: boolean;
    onAddNextAction: (projectUid: string, description: string) => void;
    onDismissNextAction: () => void;
    onTaskCreate: (
        taskName: string,
        schedule?: NewTaskScheduleDraft
    ) => Promise<void>;
    plannerContext?: PlannerContextEnvelope | null;
    plannerReady: boolean;
    onTaskUpdate: (task: Task) => Promise<void>;
    onTaskCommitted: (
        task: Task,
        expectedRevision: number
    ) => void | Promise<void>;
    onTaskCompletionToggle: (task: Task) => void;
    onToggleToday: (taskId: number, task?: Task) => Promise<void>;
    allProjects: Project[];
    showCompleted: boolean;
    taskSearchQuery: string;
    t: TFunction;
}

const ProjectTasksSection: React.FC<ProjectTasksSectionProps> = ({
    project,
    refresh,
    taskContext,
    now,
    displayTasks,
    showAutoSuggestForm,
    onAddNextAction,
    onDismissNextAction,
    onTaskCreate,
    plannerContext,
    plannerReady,
    onTaskUpdate,
    stateDisabled,
    stateReloadUid,
    onStateReload,
    onTaskCommitted,
    onTaskCompletionToggle,
    onToggleToday,
    allProjects,
    showCompleted,
    taskSearchQuery,
    t,
}) => {
    return (
        <div className="xl:col-span-2 flex flex-col gap-2">
            {showAutoSuggestForm && (
                <div className="transition-all duration-300 ease-in-out opacity-100 transform translate-y-0">
                    <AutoSuggestNextActionBox
                        onAddAction={(actionDescription) => {
                            if (project?.uid) {
                                onAddNextAction(project.uid, actionDescription);
                            }
                        }}
                        onDismiss={onDismissNextAction}
                    />
                </div>
            )}

            <details className="lp-project-create">
                <summary>Добавить задачу</summary>
                <NewTask
                    onTaskCreate={onTaskCreate}
                    allowRecurrence
                    context={plannerContext}
                    fixedProjectUid={project?.uid}
                    disabled={!plannerReady}
                />
            </details>

            <div className="transition-all duration-300 ease-in-out overflow-visible">
                {displayTasks.length > 0 ? (
                    <div className="transition-all duration-300 ease-in-out opacity-100 transform translate-y-0 overflow-visible">
                        <TaskList
                            rowPlan={{
                                view: 'project',
                                context: taskContext,
                                refresh,
                                now,
                                schedule: nextBlocks(
                                    taskContext?.blocks ?? [],
                                    now
                                ),
                                projectUid: project?.uid,
                            }}
                            stateDisabled={stateDisabled}
                            stateReloadUid={stateReloadUid}
                            onStateReload={onStateReload}
                            tasks={displayTasks}
                            onTaskUpdate={onTaskUpdate}
                            onTaskCommitted={onTaskCommitted}
                            onTaskCompletionToggle={onTaskCompletionToggle}
                            projects={allProjects}
                            hideProjectName={true}
                            onToggleToday={onToggleToday}
                            showCompletedTasks={showCompleted}
                        />
                    </div>
                ) : (
                    <div className="transition-all duration-300 ease-in-out opacity-100 transform translate-y-0">
                        <p className="text-gray-500 dark:text-gray-400">
                            {taskSearchQuery.trim()
                                ? t(
                                      'tasks.noTasksAvailable',
                                      'No tasks available.'
                                  )
                                : showCompleted
                                  ? t(
                                        'project.noCompletedTasks',
                                        plannerText('No completed tasks.')
                                    )
                                  : t(
                                        'project.noTasks',
                                        plannerText('No tasks.')
                                    )}
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
};

export default ProjectTasksSection;

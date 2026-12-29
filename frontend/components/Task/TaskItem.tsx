import { TaskPreviewCancelled } from '../../utils/taskMutationErrors';
import { useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from './TaskEstimateCard';
import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Task } from '../../entities/Task';
import { Project } from '../../entities/Project';
import TaskHeader from './TaskHeader';
import { useToast } from '../Shared/ToastContext';
import { isTaskCompleted } from '../../constants/taskStatus';
import {
    ExclamationTriangleIcon,
    BoltIcon,
    ArrowPathIcon,
    ClockIcon,
    ScaleIcon,
    ArrowRightCircleIcon,
    SparklesIcon,
} from '@heroicons/react/24/outline';
import {
    toggleTaskCompletion,
    updateTask,
    fetchSubtasks,
} from '../../utils/tasksService';
import { isTaskOverdueInTodayPlan } from '../../utils/dateUtils';
import { useTranslation } from 'react-i18next';
import { getApiPath } from '../../config/paths';

const getPriorityBorderClassName = (
    priority?: Task['priority'] | number
): string => {
    let normalizedPriority = priority;
    if (typeof normalizedPriority === 'number') {
        const priorityNames: Array<'low' | 'medium' | 'high'> = [
            'low',
            'medium',
            'high',
        ];
        normalizedPriority = priorityNames[normalizedPriority] || undefined;
    }
    switch (normalizedPriority) {
        case 'high':
            return 'border-l-4 border-l-[var(--peach)]';
        case 'medium':
            return 'border-l-4 border-l-[var(--blue)]';
        case 'low':
            return 'border-l-4 border-l-[var(--ice)]';
        default:
            return 'border-l-4 border-l-transparent';
    }
};

interface TaskItemProps {
    stateDisabled?: boolean;
    stateReloadUid?: string | null;
    onStateReload?: () => Promise<void>;
    task: Task;
    onTaskUpdate: (task: Task) => Promise<void>;
    onTaskCommitted: (
        task: Task,
        expectedRevision: number
    ) => void | Promise<void>;
    onTaskCompletionToggle?: (task: Task) => void;
    projects: Project[];
    hideProjectName?: boolean;
    onToggleToday?: (taskId: number, task?: Task) => Promise<void>;
    isUpcomingView?: boolean;
    showCompletedTasks?: boolean;
    isInCompletedSection?: boolean;
    hideStatusControl?: boolean;
    isKanbanView?: boolean;
    showSuggestionChips?: boolean;
    compact?: boolean;
}

const TaskItem: React.FC<TaskItemProps> = ({
    task,
    onTaskUpdate,
    stateDisabled,
    stateReloadUid,
    onStateReload,
    onTaskCommitted,
    onTaskCompletionToggle,
    projects,
    hideProjectName = false,
    onToggleToday,
    isUpcomingView = false,
    showCompletedTasks = false,
    isInCompletedSection = false,
    hideStatusControl = false,
    isKanbanView = false,
    showSuggestionChips = false,
    compact = false,
}) => {
    const navigate = useNavigate();
    const location = useLocation();
    const { t } = useTranslation();
    const [projectList, setProjectList] = useState<Project[]>(projects);
    const { showErrorToast, showUndoToast } = useToast();
    const [isAnimatingOut, setIsAnimatingOut] = useState(false);

    // Status menu state
    const [isStatusMenuOpen, setIsStatusMenuOpen] = useState(false);

    // Subtasks state
    const [subtasks, setSubtasks, publishSubtasks] = useTaskProjection<Task[]>(
        []
    );
    const [loadingSubtasks, setLoadingSubtasks] = useState(false);
    const [showSubtasks, setShowSubtasks] = useState(false);

    // Update projectList when projects prop changes
    useEffect(() => {
        setProjectList(projects);
    }, [projects]);

    const loadSubtasks = useCallback(async () => {
        if (!task.uid) return;

        setLoadingSubtasks(true);
        try {
            const subtasksData = await fetchSubtasks(task.uid);
            setSubtasks(subtasksData);
        } catch (error) {
            console.error('Failed to load subtasks:', error);
            setSubtasks([]);
        } finally {
            setLoadingSubtasks(false);
        }
    }, [task.id]);

    const visibleSubtasks = subtasks.filter((subtask) => !subtask.archived_at);

    // Keep archived source rows for CAS while measuring the visible children.
    const calculateCompletionPercentage = () => {
        if (visibleSubtasks.length === 0) return 0;
        const completedCount = visibleSubtasks.filter(
            (subtask) =>
                subtask.status === 'done' ||
                subtask.status === 2 ||
                subtask.status === 'archived' ||
                subtask.status === 3
        ).length;
        return Math.round((completedCount / visibleSubtasks.length) * 100);
    };

    const completionPercentage = calculateCompletionPercentage();
    const shouldShowSubtasksIcon =
        visibleSubtasks.length > 0 || loadingSubtasks;

    useEffect(() => {
        const subtasksData = task.subtasks || [];
        setSubtasks(subtasksData);
    }, [task.id, task.subtasks]);

    useEffect(() => {
        setShowSubtasks(false);
    }, [task.id]);
    const fromState = { state: { from: location.pathname + location.search } };

    const handleTaskClick = () => {
        if (task.uid) {
            if (task.habit_mode) {
                navigate(`/habit/${task.uid}`);
            } else {
                navigate(`/task/${task.uid}`, fromState);
            }
        }
    };

    const handleSubtasksToggle = async (e: React.MouseEvent) => {
        e.stopPropagation();

        if (!showSubtasks) {
            if (subtasks.length === 0) {
                await loadSubtasks();
            }
            setShowSubtasks(true);
        } else {
            setShowSubtasks(false);
        }
    };

    const handleEdit = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (task.uid) {
            navigate(`/task/${task.uid}`, fromState);
        }
    };

    const handleToggleCompletion = async () => {
        if (task.id) {
            try {
                // Check if task is being completed (not uncompleted)
                const isCompletingTask =
                    task.status !== 'done' &&
                    task.status !== 2 &&
                    task.status !== 'archived' &&
                    task.status !== 3;

                const previousStatus = task.status;

                // If completing the task in upcoming view and not showing completed tasks, trigger animation
                if (isCompletingTask && isUpcomingView && !showCompletedTasks) {
                    setIsAnimatingOut(true);
                    // Wait for animation to complete before updating state
                    await new Promise((resolve) => setTimeout(resolve, 300));
                }

                const response = await toggleTaskCompletion(task.uid!, task);

                // Show undo toast on completion
                if (isCompletingTask) {
                    showUndoToast(
                        <>
                            Task{' '}
                            <span className="font-semibold">
                                &apos;{task.name}&apos;
                            </span>{' '}
                            completed.
                        </>,
                        async () => {
                            try {
                                const {
                                    // eslint-disable-next-line @typescript-eslint/no-unused-vars
                                    subtasks: _taskSubtasks,
                                    ...taskWithoutSubtasks
                                } = task;
                                const reverted = await updateTask(
                                    task.uid!,
                                    {
                                        ...taskWithoutSubtasks,
                                        status: previousStatus,
                                        completed_at: null,
                                    },
                                    response
                                );
                                if (onTaskCompletionToggle) {
                                    onTaskCompletionToggle(reverted);
                                } else {
                                    await onTaskUpdate({
                                        ...taskWithoutSubtasks,
                                        ...reverted,
                                    });
                                }
                            } catch (caught) {
                                if (caught instanceof TaskPreviewCancelled)
                                    return;
                                showErrorToast(
                                    'Failed to undo task completion.'
                                );
                            }
                        }
                    );
                }

                // Handle the updated task
                if (onTaskCompletionToggle) {
                    onTaskCompletionToggle(response);
                } else {
                    // Merge the response with existing task data to preserve subtasks
                    const mergedTask = {
                        ...task,
                        ...response,
                        // Explicitly preserve subtasks data from original task
                        subtasks: response.subtasks || task.subtasks || [],
                    };
                    await onTaskUpdate(mergedTask);
                }

                // Only refresh if parent-child logic was executed (affecting other tasks)
                if (response.parent_child_logic_executed) {
                    // Instead of refreshing, let's refetch and update the task data
                    setTimeout(async () => {
                        try {
                            // Refetch the current task with updated subtasks
                            const updatedTaskResponse = await fetch(
                                getApiPath(`task/${task.uid}`)
                            );
                            if (updatedTaskResponse.ok) {
                                const updatedTaskData =
                                    await updatedTaskResponse.json();
                                await onTaskUpdate(updatedTaskData);
                            }
                        } catch (error) {
                            console.error(
                                'Error refetching task after parent-child logic:',
                                error
                            );
                            // Fallback to refresh if API call fails
                            window.location.reload();
                        }
                    }, 200);
                }
            } catch (error) {
                if (error instanceof TaskPreviewCancelled) {
                    setIsAnimatingOut(false);
                    return;
                }
                console.error('Error toggling task completion:', error);
                setIsAnimatingOut(false); // Reset animation state on error
            }
        }
    };

    // Use the project from the task's included data if available, otherwise find from projectList
    let project =
        task.Project || projectList.find((p) => p.id === task.project_id);

    // If project exists but doesn't have an ID, add the ID from task.project_id
    if (project && !project.id && task.project_id) {
        project = { ...project, id: task.project_id };
    }

    // Check if task is in progress to apply pulsing border animation
    const isInProgress = task.status === 'in_progress' || task.status === 1;

    // Check if task is overdue (created yesterday or earlier and not completed)
    const isOverdue = isTaskOverdueInTodayPlan(task);

    const priorityBorderClass =
        isInCompletedSection || isTaskCompleted(task.status)
            ? 'border-l-4 border-l-[var(--accent)]'
            : getPriorityBorderClassName(task.priority);

    return (
        <div className={`relative ${isStatusMenuOpen ? 'z-[10001]' : ''}`}>
            <div
                className={`lp-list-entry rounded-lg shadow-sm bg-white dark:bg-gray-900 relative overflow-visible transition-colors duration-200 ease-in-out hover:ring-1 hover:ring-gray-200 dark:hover:ring-gray-700 ${priorityBorderClass} ${
                    isInProgress
                        ? 'ring-1 ring-blue-500/60 dark:ring-blue-600/60'
                        : ''
                } ${isAnimatingOut ? 'opacity-0' : 'opacity-100'}`}
            >
                <TaskHeader
                    stateDisabled={stateDisabled}
                    onStateReload={
                        task.uid === stateReloadUid ? onStateReload : undefined
                    }
                    task={task}
                    project={project}
                    onTaskClick={handleTaskClick}
                    onToggleCompletion={handleToggleCompletion}
                    hideProjectName={hideProjectName}
                    onToggleToday={onToggleToday}
                    onTaskUpdate={onTaskUpdate}
                    onTaskCommitted={onTaskCommitted}
                    isOverdue={isOverdue}
                    showSubtasks={showSubtasks}
                    hasSubtasks={shouldShowSubtasksIcon}
                    onSubtasksToggle={
                        shouldShowSubtasksIcon
                            ? handleSubtasksToggle
                            : undefined
                    }
                    onEdit={handleEdit}
                    isUpcomingView={isUpcomingView}
                    onMenuOpenChange={setIsStatusMenuOpen}
                    hideStatusControl={hideStatusControl}
                    isKanbanView={isKanbanView}
                    compact={compact}
                />

                {/* Progress bar at bottom of parent task */}
                {visibleSubtasks.length > 0 && (
                    <div className="absolute bottom-0 left-0 right-0 h-0.5 opacity-100">
                        <div className="absolute inset-0 bg-gray-200 dark:bg-gray-700 ml-1 rounded-r-lg overflow-hidden">
                            <div
                                className="h-full bg-[var(--accent)] transition-all duration-500 ease-out"
                                style={{ width: `${completionPercentage}%` }}
                            />
                        </div>
                    </div>
                )}
            </div>

            {/* Suggestion reason row - only in Suggested section */}
            {showSuggestionChips &&
                task._suggestionMeta &&
                (() => {
                    const { reason, reasonLabel, reasonColor } =
                        task._suggestionMeta;
                    const iconProps = {
                        className: 'h-3.5 w-3.5 flex-shrink-0',
                    };
                    const icon =
                        reason === 'due' ? (
                            <ExclamationTriangleIcon {...iconProps} />
                        ) : reason === 'goal' ? (
                            <ArrowRightCircleIcon {...iconProps} />
                        ) : reason === 'high' ? (
                            <BoltIcon {...iconProps} />
                        ) : reason === 'revive' ? (
                            <ArrowPathIcon {...iconProps} />
                        ) : reason === 'aging_review' ? (
                            <ClockIcon {...iconProps} />
                        ) : reason === 'area_balance' ? (
                            <ScaleIcon {...iconProps} />
                        ) : reason === 'fits_now' ? (
                            <SparklesIcon {...iconProps} />
                        ) : (
                            <ArrowRightCircleIcon {...iconProps} />
                        );
                    return (
                        <div
                            className="flex items-center gap-2 ml-4 px-3 py-1.5 rounded-b-lg text-[11px] select-none"
                            style={{
                                backgroundColor: `${reasonColor}12`,
                                color: `${reasonColor}cc`,
                            }}
                        >
                            {icon}
                            <span className="font-light leading-tight">
                                {reasonLabel}
                            </span>
                        </div>
                    );
                })()}

            {/* Subtasks displayed as full task item cards */}
            {showSubtasks &&
                (visibleSubtasks.length > 0 || loadingSubtasks) &&
                !(task.status === 'archived' || task.status === 3) && (
                    <div className="mt-1 ml-4 space-y-1 relative z-0">
                        {loadingSubtasks ? (
                            <div className="text-sm text-gray-500 dark:text-gray-400 px-3 py-2">
                                {t('loading.subtasks', 'Loading subtasks...')}
                            </div>
                        ) : (
                            visibleSubtasks.map((subtask) => (
                                <TaskItem
                                    stateDisabled={stateDisabled}
                                    stateReloadUid={stateReloadUid}
                                    onStateReload={onStateReload}
                                    key={subtask.id ?? subtask.uid}
                                    task={subtask}
                                    onTaskCommitted={(
                                        updated,
                                        expectedRevision
                                    ) =>
                                        publishSubtasks((rows) =>
                                            publishTaskEstimateRows(
                                                rows,
                                                updated.uid!,
                                                expectedRevision,
                                                updated
                                            )
                                        )
                                    }
                                    onTaskUpdate={async (updated) => {
                                        setSubtasks((prev) =>
                                            prev.map((st) =>
                                                st.id === updated.id
                                                    ? updated
                                                    : st
                                            )
                                        );
                                    }}
                                    projects={projects}
                                    hideProjectName
                                    compact
                                />
                            ))
                        )}
                    </div>
                )}
        </div>
    );
};

export default React.memo(TaskItem);

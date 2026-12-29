import { getCurrentUser } from '../../utils/userUtils';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { useTaskIngressOwnerRecovery } from '../../hooks/useTaskIngressOwnerRecovery';
import { commitTaskIngress, fetchTaskByUid } from '../../utils/tasksService';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { useStore, useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from '../Task/TaskEstimateCard';
import { getApiPath } from '../../config/paths';
import { Task } from '../../entities/Task';
import { Project } from '../../entities/Project';
import TaskItem from '../Task/TaskItem';

const URGENT_TAG = 'urgent';

const isUrgent = (task: Task) =>
    task.tags?.some((tag) => tag.name.toLowerCase() === URGENT_TAG) ?? false;

const isImportant = (task: Task) =>
    (typeof task.priority === 'number' ? task.priority : 0) >= 1;

interface Quadrant {
    key: string;
    tasks: Task[];
}

const QUADRANT_AXES: Record<string, { important: boolean; urgent: boolean }> = {
    do_now: { important: true, urgent: true },
    schedule: { important: true, urgent: false },
    delegate: { important: false, urgent: true },
    eliminate: { important: false, urgent: false },
};

const EisenhowerMatrix: React.FC = () => {
    const { t } = useTranslation();
    const projects: Project[] = useStore(
        (state: any) => state.projectsStore.projects
    );

    const [tasks, setTasks, publishTasks] = useTaskProjection<Task[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

    const [draggingTaskId, setDraggingTaskId] = useState<number | null>(null);
    const [dragOverQuadrant, setDragOverQuadrant] = useState<string | null>(
        null
    );
    // Counter per quadrant to handle dragLeave bubbling from child elements
    const dragEnterCounters = useRef<Record<string, number>>({});

    useEffect(() => {
        const fetchTasks = async () => {
            setLoading(true);
            setError(null);
            try {
                const res = await fetch(
                    getApiPath(
                        'tasks?client_side_filtering=true&status=active&limit=10000&offset=0'
                    )
                );
                if (!res.ok) throw new Error('Failed to fetch tasks');
                const data = await res.json();
                setTasks(data.tasks || []);
            } catch (e) {
                setError((e as Error).message);
            } finally {
                setLoading(false);
            }
        };
        fetchTasks();
    }, []);

    const quadrants: Quadrant[] = useMemo(() => {
        const active = tasks.filter((t) => {
            if (t.archived_at) return false;
            const done =
                t.status === 'done' ||
                t.status === 'archived' ||
                t.status === 2 ||
                t.status === 3;
            return !done;
        });
        return [
            {
                key: 'do_now',
                tasks: active.filter((t) => isImportant(t) && isUrgent(t)),
            },
            {
                key: 'schedule',
                tasks: active.filter((t) => isImportant(t) && !isUrgent(t)),
            },
            {
                key: 'delegate',
                tasks: active.filter((t) => !isImportant(t) && isUrgent(t)),
            },
            {
                key: 'eliminate',
                tasks: active.filter((t) => !isImportant(t) && !isUrgent(t)),
            },
        ];
    }, [tasks]);

    const toggleCollapsed = (key: string) => {
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const handleTaskCommitted = (
        updatedTask: Task,
        expectedRevision: number
    ) => {
        publishTasks((current) =>
            publishTaskEstimateRows(
                current,
                updatedTask.uid!,
                expectedRevision,
                updatedTask
            )
        );
    };

    const reloadEisenhowerTaskList = async (
        expectedOwnerUid = getCurrentUser()?.uid
    ) => {
        const assertOwner = () => {
            if (getCurrentUser()?.uid !== expectedOwnerUid)
                throw new Error('TASK_INGRESS_OWNER_CHANGED');
        };
        assertOwner();
        const response = await fetch(
            getApiPath(
                'tasks?client_side_filtering=true&status=active&limit=10000&offset=0'
            )
        );
        assertOwner();
        if (!response.ok) throw new Error('Failed to reload Eisenhower tasks');
        const data = await response.json();
        assertOwner();
        setTasks(data.tasks || []);
    };
    const [taskIngressError, setTaskIngressError] = useState<string | null>(
        null
    );
    const { reload: reloadPlannerContext } = usePlannerMutationContext();
    const publishTaskIngress = (fresh: Task) =>
        setTasks((current) =>
            current.map((row) =>
                row.uid === fresh.uid ? { ...row, ...fresh } : row
            )
        );
    const taskIngress = useTaskIngressOwnerRecovery({
        fetchTask: fetchTaskByUid,
        reloadPlannerContext,
        reloadList: reloadEisenhowerTaskList,
        publish: publishTaskIngress,
    });
    const handleTaskUpdate = async (incoming: Task, propagate = true) => {
        if (taskIngress.disabled) {
            const locked = new Error('TASK_INGRESS_RELOAD_REQUIRED');
            setTaskIngressError(locked.message);
            if (propagate) throw locked;
            return;
        }
        const displayed = tasks.find((row) => row.uid === incoming.uid);
        if (!displayed) throw new Error('DISPLAYED_TASK_REQUIRED');
        try {
            const saved = await commitTaskIngress(displayed, incoming);
            if (!saved) return;
            publishTaskIngress(saved);
            setTaskIngressError(null);
        } catch (caught) {
            let failure: unknown = caught;
            try {
                const outcome = await taskIngress.recover(
                    caught,
                    incoming.uid!
                );
                if (outcome === 'committed') {
                    setTaskIngressError(null);
                    return;
                }
                if (outcome === 'conflict')
                    failure = new Error(
                        'Task changed. Fresh task, planner context, and Eisenhower list loaded; review it and choose again.'
                    );
            } catch (reloadError) {
                failure = reloadError;
            }
            setTaskIngressError(
                failure instanceof Error
                    ? failure.message
                    : 'TASK_UPDATE_FAILED'
            );
            if (propagate) throw failure;
        }
    };

    const handleTaskCompletionToggle = (updatedTask: Task) => {
        setTasks((prev) =>
            prev.map((t) => (t.id === updatedTask.id ? updatedTask : t))
        );
    };

    const moveTaskToQuadrant = async (task: Task, targetKey: string) => {
        const { important: targetImportant, urgent: targetUrgent } =
            QUADRANT_AXES[targetKey];

        // Priority: bump to MEDIUM if moving to important and currently LOW; demote to LOW otherwise
        const currentPriority =
            typeof task.priority === 'number' ? task.priority : 0;
        const newPriority = targetImportant ? Math.max(currentPriority, 1) : 0;

        // Tags: add or remove the 'urgent' tag
        const otherTags = (task.tags || []).filter(
            (tag) => tag.name.toLowerCase() !== URGENT_TAG
        );
        const newTags = targetUrgent
            ? [...otherTags, { name: URGENT_TAG }]
            : otherTags;

        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { subtasks: _subtasks, ...taskWithoutSubtasks } = task;
        const updatedTask: Task = {
            ...taskWithoutSubtasks,
            name: task.original_name || task.name,
            priority: newPriority,
            tags: newTags,
        };

        await handleTaskUpdate(updatedTask, false);
    };

    // ── Drag handlers ──────────────────────────────────────────────────────────

    const onDragStart = (e: React.DragEvent, task: Task) => {
        setDraggingTaskId(task.id ?? null);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(task.id));
    };

    const onDragEnd = () => {
        setDraggingTaskId(null);
        setDragOverQuadrant(null);
        dragEnterCounters.current = {};
    };

    const onCellDragEnter = (e: React.DragEvent, key: string) => {
        e.preventDefault();
        dragEnterCounters.current[key] =
            (dragEnterCounters.current[key] ?? 0) + 1;
        setDragOverQuadrant(key);
    };

    const onCellDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
    };

    const onCellDragLeave = (e: React.DragEvent, key: string) => {
        dragEnterCounters.current[key] =
            (dragEnterCounters.current[key] ?? 1) - 1;
        if (dragEnterCounters.current[key] <= 0) {
            dragEnterCounters.current[key] = 0;
            setDragOverQuadrant((prev) => (prev === key ? null : prev));
        }
    };

    const onCellDrop = async (e: React.DragEvent, targetKey: string) => {
        e.preventDefault();
        dragEnterCounters.current[targetKey] = 0;
        setDragOverQuadrant(null);

        if (draggingTaskId === null) return;
        const task = tasks.find((t) => t.id === draggingTaskId);
        if (!task) return;

        // Find the source quadrant - skip if dropping onto same quadrant
        const sourceKey = quadrants.find((q) =>
            q.tasks.some((t) => t.id === draggingTaskId)
        )?.key;
        if (sourceKey === targetKey) return;

        await moveTaskToQuadrant(task, targetKey);
        setDraggingTaskId(null);
    };

    // ── Config ─────────────────────────────────────────────────────────────────

    const quadrantConfig: Record<string, string> = {
        do_now: t('tasks.eisenhower.doNow', 'Do Now'),
        schedule: t('tasks.eisenhower.schedule', 'Schedule'),
        delegate: t('tasks.eisenhower.delegate', 'Delegate'),
        eliminate: t('tasks.eisenhower.eliminate', 'Eliminate'),
    };
    const axisLabelStyle: React.CSSProperties = {
        writingMode: 'vertical-rl',
        transform: 'rotate(180deg)',
        whiteSpace: 'nowrap',
    };

    // ── Cell renderer ──────────────────────────────────────────────────────────

    const renderCell = ({ key, tasks: cellTasks }: Quadrant) => {
        const cfg = quadrantConfig[key];
        const isCollapsed = collapsed.has(key);
        const isDragOver = dragOverQuadrant === key;
        const isDraggingActive = draggingTaskId !== null;

        return (
            <div
                key={key}
                className="lp-quadrant"
                data-quadrant={key}
                data-hover={isDragOver}
                onDragEnter={(e) => onCellDragEnter(e, key)}
                onDragOver={onCellDragOver}
                onDragLeave={(e) => onCellDragLeave(e, key)}
                onDrop={(e) => onCellDrop(e, key)}
            >
                {/* Drop target overlay */}
                {isDragOver && (
                    <div className="absolute inset-0 border-2 border-dashed border-gray-400 dark:border-gray-500 rounded-none pointer-events-none z-10" />
                )}

                <button
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleCollapsed(key)}
                    className="flex items-center justify-between px-4 py-3 text-left w-full flex-shrink-0"
                >
                    <div className="flex items-center gap-2">
                        {isCollapsed ? (
                            <ChevronRightIcon className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        ) : (
                            <ChevronDownIcon className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        )}
                        <span className="lp-quadrant-name">
                            {cfg}
                            <small>
                                {key === 'do_now' || key === 'schedule'
                                    ? t(
                                          'tasks.eisenhower.important',
                                          'Important'
                                      )
                                    : t(
                                          'tasks.eisenhower.notImportant',
                                          'Not Important'
                                      )}{' '}
                                ·{' '}
                                {key === 'do_now' || key === 'delegate'
                                    ? t('tasks.eisenhower.urgent', 'Urgent')
                                    : t(
                                          'tasks.eisenhower.notUrgent',
                                          'Not Urgent'
                                      )}
                            </small>
                        </span>
                    </div>
                    <span className="lp-quadrant-count">
                        {cellTasks.length}
                    </span>
                </button>

                {!isCollapsed && (
                    <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-1.5 min-h-0">
                        {cellTasks.length === 0 ? (
                            <p
                                className={`text-xs py-4 text-center ${isDraggingActive ? 'text-gray-400 dark:text-gray-500' : 'text-gray-400 dark:text-gray-600'}`}
                            >
                                {isDraggingActive
                                    ? t(
                                          'tasks.eisenhower.dropHere',
                                          'Drop here'
                                      )
                                    : t(
                                          'tasks.noTasksAvailable',
                                          'No tasks available.'
                                      )}
                            </p>
                        ) : (
                            cellTasks.map((task) => (
                                <div
                                    key={task.id}
                                    draggable
                                    onDragStart={(e) => onDragStart(e, task)}
                                    onDragEnd={onDragEnd}
                                    className={`relative hover:z-[10000] focus-within:z-[10000] cursor-grab active:cursor-grabbing transition-opacity duration-150 ${draggingTaskId === task.id ? 'opacity-40' : 'opacity-100'}`}
                                >
                                    <TaskItem
                                        stateDisabled={taskIngress.disabled}
                                        stateReloadUid={taskIngress.reloadUid}
                                        onStateReload={taskIngress.reload}
                                        task={task}
                                        onTaskUpdate={handleTaskUpdate}
                                        onTaskCommitted={handleTaskCommitted}
                                        onTaskCompletionToggle={
                                            handleTaskCompletionToggle
                                        }
                                        projects={projects}
                                        hideProjectName={false}
                                        onToggleToday={undefined}
                                    />
                                </div>
                            ))
                        )}
                    </div>
                )}
            </div>
        );
    };

    // ── Render ─────────────────────────────────────────────────────────────────

    return (
        <div className="lp-section lp-matrix">
            {taskIngressError && <p role="alert">{taskIngressError}</p>}
            {/* Page header */}
            <div className="flex items-center justify-between mb-6 flex-shrink-0">
                <div>
                    <h2 className="text-2xl font-light text-gray-900 dark:text-gray-100">
                        {t('sidebar.eisenhower', 'Eisenhower Matrix')}
                    </h2>
                    <p className="lp-matrix-hint">
                        {t(
                            'tasks.eisenhower.urgentHint',
                            "Tag tasks with 'urgent' to mark them as urgent"
                        )}
                    </p>
                </div>
            </div>

            {loading && (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                    {t('common.loading', 'Loading...')}
                </p>
            )}
            {error && <p className="text-sm text-red-500">{error}</p>}

            {!loading && !error && (
                <div className="lp-matrix-body">
                    {/* Column axis labels */}
                    <div className="grid grid-cols-[36px_minmax(0,1fr)_minmax(0,1fr)] mb-1 flex-shrink-0">
                        <div />
                        <div className="text-center text-xs font-semibold text-gray-500 dark:text-gray-400 pb-1 tracking-wide uppercase">
                            {t('tasks.eisenhower.urgent', 'Urgent')}
                        </div>
                        <div className="text-center text-xs font-semibold text-gray-500 dark:text-gray-400 pb-1 tracking-wide uppercase">
                            {t('tasks.eisenhower.notUrgent', 'Not Urgent')}
                        </div>
                    </div>

                    {/* Matrix */}
                    <div className="lp-matrix-grid">
                        {/* Row 1 axis label */}
                        <div className="flex items-center justify-center bg-white dark:bg-gray-900 border-r border-b border-gray-200 dark:border-gray-700 min-h-0">
                            <span
                                style={axisLabelStyle}
                                className="text-xs font-semibold text-gray-500 dark:text-gray-400 tracking-wide uppercase"
                            >
                                {t('tasks.eisenhower.important', 'Important')}
                            </span>
                        </div>

                        {renderCell(quadrants[0])}
                        {renderCell(quadrants[1])}

                        {/* Row 2 axis label */}
                        <div className="flex items-center justify-center bg-white dark:bg-gray-900 border-r border-gray-200 dark:border-gray-700 min-h-0">
                            <span
                                style={axisLabelStyle}
                                className="text-xs font-semibold text-gray-500 dark:text-gray-400 tracking-wide uppercase"
                            >
                                {t(
                                    'tasks.eisenhower.notImportant',
                                    'Not Important'
                                )}
                            </span>
                        </div>

                        {renderCell(quadrants[2])}
                        {renderCell(quadrants[3])}
                    </div>
                </div>
            )}
        </div>
    );
};

export default EisenhowerMatrix;

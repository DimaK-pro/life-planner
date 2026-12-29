import { withLinkedTasks } from '../utils/taskTree';
import {
    PlanCheck,
    TaskViews,
    libraryRows,
    initial,
    taskView,
    fits,
    BlockJournal,
} from './Planner/TaskViews';
import { nextBlocks } from '../utils/plannerFocus';
import DueReminders from './Task/DueReminders';
import { reminderTaskIds } from '../utils/dueReminders';
import { getCurrentUser } from '../utils/userUtils';
import { usePlannerMutationContext } from '../hooks/usePlannerMutationContext';
import { useTaskIngressOwnerRecovery } from '../hooks/useTaskIngressOwnerRecovery';
import React, { useEffect, useState, useRef, useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import TaskList from './Task/TaskList';
import { plannerText } from '../utils/plannerTranslation';
import { usePullRefresh } from './Planner/PullToRefresh';
import { useTaskWeek } from './Task/useTaskWeek';
import {
    useOwnerDayRollover,
    useScheduleBoundaryClock,
} from './Task/TodaySchedule';
import { PlusIcon } from '@heroicons/react/24/outline';
import GroupedTaskList from './Task/GroupedTaskList';
import NewTask, { type NewTaskScheduleDraft } from './Task/NewTask';
import { Task } from '../entities/Task';
import { getTitleAndIcon } from './Task/getTitleAndIcon';
import { getDescription } from './Task/getDescription';
import {
    createTask,
    mergeTaskCreatePublication,
    TaskCreatePreviewCancelled,
    GroupedTasks,
    commitTaskIngress,
    fetchTaskByUid,
} from '../utils/tasksService';
import { useStore, useTaskProjection } from '../store/useStore';
import { publishTaskEstimateRows } from './Task/TaskEstimateCard';
import { useToast } from './Shared/ToastContext';
import { SortOption } from './Shared/SortFilterButton';
import IconSortDropdown from './Shared/IconSortDropdown';
import { TagIcon, XMarkIcon } from '@heroicons/react/24/solid';
import {
    QueueListIcon,
    InformationCircleIcon,
    MagnifyingGlassIcon,
    CheckIcon,
} from '@heroicons/react/24/outline';
import { getApiPath } from '../config/paths';
import { isTaskActive } from '../constants/taskStatus';

const capitalize = (str: string) => str.charAt(0).toUpperCase() + str.slice(1);

const getSearchPlaceholder = (language: string): string => {
    const placeholders: Record<string, string> = {
        en: 'Search tasks...',
        ru: 'Поиск задач…',
        el: 'Αναζήτηση εργασιών...',
        es: 'Buscar tareas...',
        de: 'Aufgaben suchen...',
        jp: 'タスクを検索...',
        ua: 'Пошук завдань...',
    };

    return placeholders[language] || 'Search tasks...';
};

const Tasks: React.FC = () => {
    const { t, i18n } = useTranslation();
    const { showSuccessToast } = useToast();

    const [tasks, setTasks, publishTasks] = useTaskProjection<Task[]>([]);
    const projects = useStore((state: any) => state.projectsStore.projects);
    const [groupedTasks, setGroupedTasks, publishGroupedTasks] =
        useTaskProjection<GroupedTasks | null>(null);
    const [upcomingProjects, setUpcomingProjects] = useState<any[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
    const [orderBy, setOrderBy] = useState<string>('created_at:desc');
    const [taskSearchQuery, setTaskSearchQuery] = useState<string>('');
    const [isInfoExpanded, setIsInfoExpanded] = useState(false);
    const [isSearchExpanded, setIsSearchExpanded] = useState(false);
    const [showCompleted, setShowCompleted] = useState(false);
    const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
    const [groupBy, setGroupBy] = useState<'none' | 'project'>('none');

    const [offset, setOffset] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [totalCount, setTotalCount] = useState(0);
    const DEFAULT_LIMIT = 20;
    const [limit, setLimit] = useState(DEFAULT_LIMIT);

    const dropdownRef = useRef<HTMLDivElement>(null);
    const location = useLocation();
    const navigate = useNavigate();

    const query = new URLSearchParams(location.search);
    const isUpcomingView =
        query.get('type') === 'upcoming' || location.pathname === '/upcoming';
    const status = query.get('status');
    const tag = query.get('tag');
    const [adding, setAdding] = useState(false);
    const library =
        !isUpcomingView &&
        !tag &&
        !query.get('type') &&
        !query.get('project') &&
        (!status || status === 'active');
    const requested = query.get('plan') || 'focus';
    const choice = taskView(requested);
    const [selected, select] = useState({
        ...initial,
        due: requested === 'due',
    });
    const [historyWeek, setHistoryWeek] = useState(0);
    const selection = {
        ...selected,
        view: choice,
    };
    const inDay = query.get('range') === 'day' && choice !== 'journal';
    const scheduleFilter = library;
    const wholeList = library;
    // Switching among filters on the same loaded rows must not remount the
    // new-task editor or refetch the whole collection.
    const listParams = new URLSearchParams(location.search);
    listParams.delete('plan');
    listParams.delete('range');
    const listUrl = location.pathname + '?' + listParams.toString();
    const setChoice = (next: typeof choice) => {
        if (choice === next) return;
        const params = new URLSearchParams(location.search);
        params.set('plan', next);
        navigate(
            { pathname: location.pathname, search: params.toString() },
            { replace: true }
        );
    };

    useEffect(() => {
        if (status === 'completed') {
            setShowCompleted(true);
        } else if (status === 'active') {
            setShowCompleted(false);
        } else if (status === null) {
            setShowCompleted(true);
        }
    }, [status, isUpcomingView]);

    if (location.pathname === '/upcoming' && !query.get('type')) {
        query.set('type', 'upcoming');
    }

    const { title: stateTitle } = location.state || {};

    const title =
        stateTitle ||
        getTitleAndIcon(query, projects, t, location.pathname).title;

    useEffect(() => {
        const savedOrderBy =
            localStorage.getItem('order_by') || 'created_at:desc';
        setOrderBy(savedOrderBy);
        const savedGroupBy =
            (localStorage.getItem('tasks_group_by') as 'none' | 'project') ||
            'none';
        setGroupBy(savedGroupBy);

        const params = new URLSearchParams(location.search);
        if (!params.get('order_by')) {
            params.set('order_by', savedOrderBy);
            navigate(
                {
                    pathname: location.pathname,
                    search: `?${params.toString()}`,
                },
                { replace: true }
            );
        }
    }, [location.pathname]);

    useEffect(() => {
        if (isUpcomingView) {
            setTaskSearchQuery('');
            setIsSearchExpanded(false);
        }
    }, [isUpcomingView]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(event.target as Node)
            ) {
                setDropdownOpen(false);
            }
        };
        if (dropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [dropdownOpen]);

    const fetchData = async (
        resetPagination = true,
        options?: {
            limitOverride?: number;
            forceOffset?: number;
            disableHasMore?: boolean;
            disablePagination?: boolean;
            throwOnFailure?: boolean;
            expectedOwnerUid?: string;
        }
    ) => {
        const expectedOwnerUid =
            options?.expectedOwnerUid ?? getCurrentUser()?.uid ?? null;
        const sameOwner = () =>
            (getCurrentUser()?.uid ?? null) === expectedOwnerUid;
        const assertOwner = () => {
            if (!sameOwner()) throw new Error('TASK_INGRESS_OWNER_CHANGED');
        };
        assertOwner();
        setLoading(resetPagination);
        setError(null);
        try {
            const tagId = query.get('tag');
            const type = query.get('type');

            const allTasksUrl = new URLSearchParams(query.toString());
            allTasksUrl.delete('plan');
            allTasksUrl.delete('range');
            if (library) {
                allTasksUrl.set('include_subtasks', 'true');
                allTasksUrl.delete('status');
            }
            allTasksUrl.set('client_side_filtering', 'true');

            if (type === 'upcoming') {
                allTasksUrl.set('type', 'upcoming');
                allTasksUrl.set('groupBy', 'day');
                allTasksUrl.set('maxDays', '7');
                allTasksUrl.set('isMobile', isMobile.toString());
                allTasksUrl.set('include_subtasks', 'true');
            }

            if (type === 'today') {
                allTasksUrl.set('include_subtasks', 'true');
            }

            if (!options?.disablePagination && type !== 'upcoming') {
                const currentOffset =
                    options?.forceOffset !== undefined
                        ? options.forceOffset
                        : resetPagination
                          ? 0
                          : offset;
                const limitToUse = options?.limitOverride ?? limit;
                allTasksUrl.set('limit', limitToUse.toString());
                allTasksUrl.set('offset', currentOffset.toString());
            }

            const searchParams = allTasksUrl.toString();

            const tasksResponse = await fetch(
                getApiPath(
                    `tasks?${searchParams}${tagId ? `&tag=${tagId}` : ''}`
                )
            );

            assertOwner();
            if (tasksResponse.ok) {
                const tasksData = await tasksResponse.json();
                assertOwner();

                if (resetPagination) {
                    setTasks(tasksData.tasks || []);
                    setGroupedTasks(tasksData.groupedTasks || null);
                    setUpcomingProjects(tasksData.projects || []);
                    if (!options?.disablePagination) {
                        const limitToUse = options?.limitOverride ?? limit;
                        setOffset(limitToUse);
                    }
                } else {
                    setTasks((prev) => [...prev, ...(tasksData.tasks || [])]);
                    if (tasksData.groupedTasks) {
                        setGroupedTasks((prev) => {
                            if (!prev) return tasksData.groupedTasks;
                            return {
                                ...prev,
                                ...tasksData.groupedTasks,
                            };
                        });
                    }
                    if (tasksData.projects) {
                        setUpcomingProjects((prev) => [
                            ...prev,
                            ...(tasksData.projects || []),
                        ]);
                    }
                    if (!options?.disablePagination) {
                        const limitToUse = options?.limitOverride ?? limit;
                        setOffset((prev) => prev + limitToUse);
                    }
                }

                setHasMore(
                    options?.disableHasMore ||
                        options?.disablePagination ||
                        type === 'upcoming'
                        ? false
                        : tasksData.pagination?.hasMore || false
                );
                if (tasksData.pagination) {
                    setTotalCount(tasksData.pagination.total);
                } else if (options?.disablePagination || type === 'upcoming') {
                    setTotalCount(tasksData.tasks?.length || 0);
                }
            } else {
                throw new Error('Failed to fetch tasks.');
            }
        } catch (error) {
            if (sameOwner()) setError((error as Error).message);
            if (options?.throwOnFailure) throw error;
        } finally {
            if (sameOwner()) {
                setLoading(false);
                setIsLoadingMore(false);
            }
        }
    };

    const loadMore = async (all: boolean) => {
        if (isLoadingMore) return;
        if (!hasMore && !all) return;
        setIsLoadingMore(true);
        const shouldDisablePagination =
            !isUpcomingView && groupBy === 'project';
        if (all || shouldDisablePagination) {
            const newLimit = totalCount > 0 ? totalCount : 10000;
            await fetchData(true, {
                limitOverride: newLimit,
                forceOffset: 0,
                disableHasMore: true,
                disablePagination: true,
            });
            setLimit(DEFAULT_LIMIT);
            setHasMore(false);
        } else {
            await fetchData(false);
        }
        if (all) {
            setHasMore(false);
        }
    };

    useEffect(() => {
        const shouldDisablePagination =
            isUpcomingView || groupBy === 'project' || wholeList;
        fetchData(
            true,
            shouldDisablePagination
                ? {
                      disablePagination: true,
                      disableHasMore: true,
                      limitOverride: 10000,
                      forceOffset: 0,
                  }
                : undefined
        );
    }, [
        listUrl,
        isUpcomingView && isMobile,
        groupBy,
        isUpcomingView,
        wholeList,
    ]);

    useEffect(() => {
        const handleResize = () => {
            const newIsMobile = window.innerWidth < 768;
            if (newIsMobile !== isMobile) {
                setIsMobile(newIsMobile);
            }
        };

        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [isMobile]);

    useEffect(() => {
        const handleTaskCreated = (event: CustomEvent) => {
            const newTask = event.detail;
            if (newTask) {
                setTasks((prevTasks) => [newTask, ...prevTasks]);
                setTotalCount((prevCount) => prevCount + 1);
            }
        };

        window.addEventListener(
            'taskCreated',
            handleTaskCreated as EventListener
        );
        return () => {
            window.removeEventListener(
                'taskCreated',
                handleTaskCreated as EventListener
            );
        };
    }, []);

    const handleRemoveTag = () => {
        const params = new URLSearchParams(location.search);
        params.delete('tag');
        navigate({
            pathname: location.pathname,
            search: `?${params.toString()}`,
        });
    };

    const handleTaskCreate = async (taskData: Partial<Task>) => {
        try {
            const newTask = await createTask(taskData as Task);
            setTasks((prevTasks) => {
                const next = mergeTaskCreatePublication(prevTasks, newTask);
                if (next.length > prevTasks.length)
                    setTotalCount((prevCount) => prevCount + 1);
                return next;
            });

            const taskLink = (
                <span>
                    {t('task.created', 'Task')}{' '}
                    <a
                        href={`/task/${newTask.uid}`}
                        className="text-green-200 underline hover:text-green-100"
                    >
                        {newTask.name}
                    </a>{' '}
                    {t('task.createdSuccessfully', 'created successfully!')}
                </span>
            );
            showSuccessToast(taskLink);
            // The new task can immediately be selected as a parent.
            await reloadPlannerContext().catch(() => undefined);
        } catch (error) {
            if (error instanceof TaskCreatePreviewCancelled) throw error;
            console.error('Error creating task:', error);
            throw error;
        }
    };

    const handleTaskCommitted = (
        updatedTask: Task,
        expectedRevision: number
    ) => {
        publishTasks((current) => {
            let found = current.some((row) => row.uid === updatedTask.uid);
            const nextTasks = found
                ? publishTaskEstimateRows(
                      current,
                      updatedTask.uid!,
                      expectedRevision,
                      updatedTask
                  )
                : current;
            publishGroupedTasks((currentGroups) => {
                const nextGroups = currentGroups
                    ? Object.fromEntries(
                          Object.entries(currentGroups).map(([name, rows]) => {
                              if (
                                  !rows.some(
                                      (row) => row.uid === updatedTask.uid
                                  )
                              )
                                  return [name, rows];
                              found = true;
                              return [
                                  name,
                                  publishTaskEstimateRows(
                                      rows,
                                      updatedTask.uid!,
                                      expectedRevision,
                                      updatedTask
                                  ),
                              ];
                          })
                      )
                    : currentGroups;
                if (!found) throw new Error('TASK_CLIENT_CAS_FAILED');
                return nextGroups;
            });
            return nextTasks;
        });
    };

    const {
        reload: reloadPlannerContext,
        context: dayContext,
        loading: contextLoading,
    } = usePlannerMutationContext(undefined, inDay);
    const week = useTaskWeek(
        dayContext,
        library && !inDay,
        choice === 'journal' ? historyWeek : 0
    );
    useOwnerDayRollover(dayContext?.settings.timezone ?? null, async () => {
        await reloadPlannerContext();
    });
    const clock = useScheduleBoundaryClock(
        week.context?.settings.timezone || 'UTC',
        week.context?.blocks ?? []
    );
    const rowPlan = useMemo(
        () => ({
            context: week.context,
            now: clock.getTime(),
            schedule: nextBlocks(week.context?.blocks ?? [], clock.getTime()),
            minutes: selection.minutes,
            view: choice,
            refresh: reloadPlannerContext,
        }),
        [week.context, clock, selection.minutes, choice, reloadPlannerContext]
    );
    const listRows = useMemo(
        () => (library ? withLinkedTasks(tasks, week.context) : tasks),
        [tasks, library, week.context]
    );
    const visibleTasks = useMemo(() => {
        let filteredTasks: Task[] = listRows;

        if (status === 'completed') {
            filteredTasks = filteredTasks.filter((task: Task) => {
                const isCompleted =
                    task.status === 'done' ||
                    task.status === 'archived' ||
                    task.status === 2 ||
                    task.status === 3;
                return isCompleted;
            });
        } else if (status === 'active' && !library) {
            filteredTasks = filteredTasks.filter((task: Task) =>
                isTaskActive(task.status)
            );
        }

        if (taskSearchQuery.trim() && !isUpcomingView) {
            const queryLower = taskSearchQuery.trim().toLowerCase();
            filteredTasks = filteredTasks.filter(
                (task: Task) =>
                    task.name.toLowerCase().includes(queryLower) ||
                    task.original_name?.toLowerCase().includes(queryLower) ||
                    task.note?.toLowerCase().includes(queryLower)
            );
        }

        return filteredTasks;
    }, [
        listRows,
        library,
        showCompleted,
        status,
        taskSearchQuery,
        isUpcomingView,
    ]);

    const showReminders =
        library &&
        choice === 'focus' &&
        !selection.minutes &&
        !taskSearchQuery.trim();
    const managed = showReminders
        ? reminderTaskIds(dayContext)
        : new Set<string>();
    const reminders = dayContext
        ? {
              ...dayContext,
              due_reminders: (dayContext.due_reminders ?? []).filter((r) =>
                  dayContext.tasks.some(
                      (t) =>
                          t.uid === r.task_uid && fits(dayContext, t, selection)
                  )
              ),
          }
        : null;
    const deadlines = showReminders
        ? (reminders?.due_reminders?.length ?? 0)
        : 0;
    const displayTasks = library
        ? week.context
            ? libraryRows(
                  visibleTasks.filter((t) => !t.uid || !managed.has(t.uid)),
                  week.context,
                  rowPlan.now,
                  selection
              )
            : []
        : visibleTasks;
    const ready = !scheduleFilter || !!week.context;
    const planLoaded = !(contextLoading || week.loading);
    const scopeLabel =
        week.context?.from !== week.context?.to ? 'This week' : 'Today';
    const filteredCount = displayTasks.length + deadlines;
    const taskCount = hasMore
        ? Math.max(totalCount, tasks.length)
        : listRows.filter(
              (task) =>
                  !task.archived_at && (!status || isTaskActive(task.status))
          ).length;

    const publishTaskIngress = (fresh: Task) =>
        setTasks((current) =>
            current.map((row) =>
                row.uid === fresh.uid
                    ? {
                          ...row,
                          ...fresh,
                          subtasks: fresh.subtasks ?? row.subtasks ?? [],
                      }
                    : row
            )
        );
    const reloadVisibleTaskList = (expectedOwnerUid?: string) =>
        fetchData(
            true,
            isUpcomingView || groupBy === 'project' || wholeList
                ? {
                      disablePagination: true,
                      disableHasMore: true,
                      limitOverride: 10000,
                      forceOffset: 0,
                      throwOnFailure: true,
                      expectedOwnerUid,
                  }
                : { throwOnFailure: true, expectedOwnerUid }
        );
    const taskIngress = useTaskIngressOwnerRecovery({
        fetchTask: fetchTaskByUid,
        reloadPlannerContext,
        reloadList: reloadVisibleTaskList,
        publish: publishTaskIngress,
    });
    usePullRefresh(
        loading || adding || taskIngress.disabled
            ? null
            : () => Promise.all([reloadVisibleTaskList(), reloadPlannerContext()])
    );
    const handleTaskUpdate = async (incoming: Task) => {
        if (taskIngress.disabled)
            throw new Error('TASK_INGRESS_RELOAD_REQUIRED');
        const displayed = listRows.find((row) => row.uid === incoming.uid);
        if (!displayed) throw new Error('DISPLAYED_TASK_REQUIRED');
        try {
            const saved = await commitTaskIngress(displayed, incoming);
            if (!saved) return;
            publishTaskIngress(saved);
            setError(null);
            if (library) await reloadPlannerContext().catch(() => undefined);
        } catch (caught) {
            let outcome;
            try {
                outcome = await taskIngress.recover(caught, incoming.uid!);
            } catch (reloadError) {
                setError(
                    reloadError instanceof Error
                        ? reloadError.message
                        : 'TASK_RELOAD_FAILED'
                );
                throw reloadError;
            }
            if (outcome === 'committed') {
                setError(null);
                return;
            }
            if (outcome === 'conflict') {
                const retry = new Error(
                    'Task changed. Fresh task, planner context, and list loaded; review it and choose again.'
                );
                setError(retry.message);
                throw retry;
            }
            setError(
                caught instanceof Error ? caught.message : 'TASK_UPDATE_FAILED'
            );
            throw caught;
        }
    };

    const handleTaskCompletionToggle = (updatedTask: Task) => {
        setTasks((prevTasks) =>
            prevTasks.map((task) =>
                task.id === updatedTask.id ? updatedTask : task
            )
        );

        if (groupedTasks) {
            setGroupedTasks((prevGroupedTasks) => {
                if (!prevGroupedTasks) return null;

                const newGroupedTasks: GroupedTasks = {};
                Object.entries(prevGroupedTasks).forEach(
                    ([groupName, tasks]) => {
                        newGroupedTasks[groupName] = tasks.map((task) =>
                            task.id === updatedTask.id ? updatedTask : task
                        );
                    }
                );
                return newGroupedTasks;
            });
        }
    };

    const handleSortChange = (order: string) => {
        setOrderBy(order);
        localStorage.setItem('order_by', order);
        const params = new URLSearchParams(location.search);
        params.set('order_by', order);
        navigate(
            {
                pathname: location.pathname,
                search: `?${params.toString()}`,
            },
            { replace: true }
        );
        setDropdownOpen(false);
    };

    const sortOptions: SortOption[] = [
        { value: 'due_date:asc', label: t('sort.due_date', 'Due Date') },
        { value: 'name:asc', label: t('sort.name', 'Name') },
        { value: 'priority:desc', label: t('sort.priority', 'Priority') },
        { value: 'status:desc', label: t('sort.status', 'Status') },
        { value: 'created_at:desc', label: t('sort.created_at', 'Created At') },
        ...(status === 'done'
            ? [
                  {
                      value: 'completed_at:desc',
                      label: t('sort.completed_at', 'Completed At'),
                  },
              ]
            : []),
    ];

    const description = getDescription(query, projects, t, location.pathname);

    const isNewTaskAllowed = () => {
        const type = query.get('type');
        return status !== 'done' && type !== 'upcoming';
    };

    return (
        <div className={library ? 'lp-library' : 'lp-section lp-upcoming'}>
            <div className="w-full max-w-7xl mx-auto">
                {/* Title row with info button and filters dropdown on the right */}
                <div
                    className={`flex items-center justify-between gap-2 min-w-0 ${
                        isUpcomingView
                            ? 'mb-4 sm:mb-6'
                            : library
                              ? 'lp-page-head'
                              : 'mb-8'
                    }`}
                >
                    <div className="flex items-center flex-1 min-w-0 gap-2">
                        {library ? (
                            <div>
                                <h1>{plannerText('Tasks')}</h1>
                                <div
                                    className="lp-library-info"
                                    aria-live="polite"
                                >
                                    {!loading &&
                                        ready &&
                                        choice === 'journal' &&
                                        'История блоков и задач'}
                                    {!loading &&
                                        ready &&
                                        choice !== 'journal' && (
                                            <>
                                                {plannerText('Showing')}{' '}
                                                {filteredCount}{' '}
                                                {plannerText('of')} {taskCount}
                                                {scheduleFilter &&
                                                    choice !== 'backlog' &&
                                                    ' · ' +
                                                        plannerText(scopeLabel)}
                                            </>
                                        )}
                                </div>
                            </div>
                        ) : (
                            <h2
                                className={`${isUpcomingView ? 'text-lg sm:text-xl' : 'text-2xl'} font-light truncate`}
                            >
                                {title}
                            </h2>
                        )}
                        {tag && (
                            <div className="ml-4 flex items-center space-x-2">
                                <button
                                    className="flex items-center space-x-1 px-2 py-1 bg-gray-100 dark:bg-gray-700 rounded-lg cursor-pointer hover:bg-gray-200 dark:hover:bg-gray-600"
                                    onClick={handleRemoveTag}
                                >
                                    <TagIcon className="h-4 w-4 text-gray-500 dark:text-gray-300" />
                                    <span className="text-xs text-gray-700 dark:text-gray-300">
                                        {capitalize(tag)}
                                    </span>
                                    <XMarkIcon className="h-4 w-4 text-gray-500 dark:text-gray-300 hover:text-red-500" />
                                </button>
                            </div>
                        )}
                    </div>
                    {/* Info expand/collapse button, search button, show completed toggle, and sort dropdown */}
                    <div
                        className={`flex items-center gap-2 flex-shrink-0 ${
                            isUpcomingView
                                ? 'md:fixed md:right-4 md:top-20 md:px-3 md:py-2 md:z-20'
                                : library
                                  ? 'lp-tools'
                                  : ''
                        }`}
                    >
                        {library && isNewTaskAllowed() && (
                            <button
                                type="button"
                                aria-expanded={adding}
                                aria-label={plannerText('New task')}
                                title={plannerText('New task')}
                                onClick={() => setAdding(!adding)}
                            >
                                {adding ? <XMarkIcon /> : <PlusIcon />}
                            </button>
                        )}
                        <button
                            onClick={() => setIsInfoExpanded((v) => !v)}
                            className={`flex items-center hover:bg-blue-100/50 dark:hover:bg-blue-800/20 transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-inset rounded-lg${isInfoExpanded ? ' bg-blue-50/70 dark:bg-blue-900/20' : ''} p-2`}
                            aria-expanded={isInfoExpanded}
                            aria-label={
                                isInfoExpanded
                                    ? plannerText('Collapse info panel')
                                    : plannerText('Show tasks information')
                            }
                            title={
                                isInfoExpanded
                                    ? plannerText('Hide info')
                                    : plannerText('About Tasks')
                            }
                        >
                            <InformationCircleIcon className="h-5 w-5 text-blue-500" />
                            <span className="sr-only">
                                {isInfoExpanded
                                    ? plannerText('Hide info')
                                    : plannerText('About Tasks')}
                            </span>
                        </button>
                        {!isUpcomingView && (
                            <button
                                onClick={() => setIsSearchExpanded((v) => !v)}
                                className={`flex items-center transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-inset rounded-lg p-2 ${
                                    isSearchExpanded
                                        ? 'bg-blue-50/70 dark:bg-blue-900/20'
                                        : 'bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700'
                                }`}
                                aria-expanded={isSearchExpanded}
                                aria-label={
                                    isSearchExpanded
                                        ? plannerText('Collapse search panel')
                                        : plannerText('Show search input')
                                }
                                title={
                                    isSearchExpanded
                                        ? plannerText('Hide search')
                                        : plannerText('Search Tasks')
                                }
                            >
                                <MagnifyingGlassIcon className="h-5 w-5 text-gray-600 dark:text-gray-200" />
                                <span className="sr-only">
                                    {isSearchExpanded
                                        ? plannerText('Hide search')
                                        : plannerText('Search Tasks')}
                                </span>
                            </button>
                        )}
                        <IconSortDropdown
                            options={sortOptions}
                            value={orderBy}
                            onChange={handleSortChange}
                            ariaLabel={t('tasks.sortTasks', 'Sort tasks')}
                            title={t('tasks.sortTasks', 'Sort tasks')}
                            dropdownLabel={t('tasks.sortBy', 'Sort by')}
                            align="right"
                            footerContent={
                                <div className="space-y-3">
                                    {!isUpcomingView && (
                                        <div>
                                            <div className="px-3 py-2 text-xs font-bold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700">
                                                {t('tasks.groupBy', 'Group by')}
                                            </div>
                                            <div className="py-1">
                                                {(
                                                    ['none', 'project'] as const
                                                ).map((val) => (
                                                    <button
                                                        key={val}
                                                        onClick={() => {
                                                            setGroupBy(val);
                                                            localStorage.setItem(
                                                                'tasks_group_by',
                                                                val
                                                            );
                                                        }}
                                                        className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between ${
                                                            groupBy === val
                                                                ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
                                                                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                                                        }`}
                                                    >
                                                        <span>
                                                            {val === 'project'
                                                                ? t(
                                                                      'tasks.groupByProject',
                                                                      'Project'
                                                                  )
                                                                : t(
                                                                      'tasks.grouping.none',
                                                                      'None'
                                                                  )}
                                                        </span>
                                                        {groupBy === val && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    <div>
                                        <div className="px-3 py-2 text-xs font-bold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/50 border-t border-b border-gray-200 dark:border-gray-700">
                                            {t('tasks.show', 'Show')}
                                        </div>
                                        <div className="py-1 space-y-1">
                                            {[
                                                {
                                                    key: 'active',
                                                    label: t(
                                                        'tasks.open',
                                                        'Open'
                                                    ),
                                                },
                                                {
                                                    key: 'all',
                                                    label: t(
                                                        'tasks.all',
                                                        'All'
                                                    ),
                                                },
                                                {
                                                    key: 'completed',
                                                    label: t(
                                                        'tasks.completed',
                                                        'Completed'
                                                    ),
                                                },
                                            ].map((opt) => {
                                                const isActive =
                                                    (opt.key === 'all' &&
                                                        status === null) ||
                                                    (opt.key === 'completed' &&
                                                        status ===
                                                            'completed') ||
                                                    (opt.key === 'active' &&
                                                        status === 'active');
                                                return (
                                                    <button
                                                        key={opt.key}
                                                        type="button"
                                                        onClick={() => {
                                                            if (
                                                                opt.key ===
                                                                'completed'
                                                            ) {
                                                                const params =
                                                                    new URLSearchParams(
                                                                        location.search
                                                                    );
                                                                params.set(
                                                                    'status',
                                                                    'completed'
                                                                );
                                                                navigate(
                                                                    {
                                                                        pathname:
                                                                            location.pathname,
                                                                        search: `?${params.toString()}`,
                                                                    },
                                                                    {
                                                                        replace: true,
                                                                    }
                                                                );
                                                            } else if (
                                                                opt.key ===
                                                                'all'
                                                            ) {
                                                                const params =
                                                                    new URLSearchParams(
                                                                        location.search
                                                                    );
                                                                params.delete(
                                                                    'status'
                                                                );
                                                                navigate(
                                                                    {
                                                                        pathname:
                                                                            location.pathname,
                                                                        search: `?${params.toString()}`,
                                                                    },
                                                                    {
                                                                        replace: true,
                                                                    }
                                                                );
                                                            } else {
                                                                const params =
                                                                    new URLSearchParams(
                                                                        location.search
                                                                    );
                                                                params.set(
                                                                    'status',
                                                                    'active'
                                                                );
                                                                navigate(
                                                                    {
                                                                        pathname:
                                                                            location.pathname,
                                                                        search: `?${params.toString()}`,
                                                                    },
                                                                    {
                                                                        replace: true,
                                                                    }
                                                                );
                                                            }
                                                        }}
                                                        className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between ${
                                                            isActive
                                                                ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
                                                                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                                                        }`}
                                                    >
                                                        <span>{opt.label}</span>
                                                        {isActive && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                    <div>
                                        <div className="px-3 py-2 text-xs font-bold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/50 border-t border-b border-gray-200 dark:border-gray-700">
                                            {t('tasks.direction', 'Direction')}
                                        </div>
                                        <div className="py-1">
                                            {[
                                                {
                                                    key: 'asc',
                                                    label: t(
                                                        'tasks.ascending',
                                                        'Ascending'
                                                    ),
                                                },
                                                {
                                                    key: 'desc',
                                                    label: t(
                                                        'tasks.descending',
                                                        'Descending'
                                                    ),
                                                },
                                            ].map((dir) => {
                                                const currentDirection =
                                                    orderBy.split(':')[1] ||
                                                    'asc';
                                                const isActive =
                                                    currentDirection ===
                                                    dir.key;
                                                return (
                                                    <button
                                                        key={dir.key}
                                                        onClick={() => {
                                                            const [field] =
                                                                orderBy.split(
                                                                    ':'
                                                                );
                                                            const newOrderBy = `${field}:${dir.key}`;
                                                            handleSortChange(
                                                                newOrderBy
                                                            );
                                                        }}
                                                        className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between ${
                                                            isActive
                                                                ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
                                                                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                                                        }`}
                                                    >
                                                        <span>{dir.label}</span>
                                                        {isActive && (
                                                            <CheckIcon className="h-4 w-4" />
                                                        )}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                </div>
                            }
                        />
                    </div>
                </div>

                {/* Info/description section with large info icon, collapsible */}
                <div
                    className={`transition-all duration-300 ease-in-out ${
                        isInfoExpanded
                            ? 'max-h-96 opacity-100 mb-6'
                            : 'max-h-0 opacity-0 mb-0'
                    } overflow-hidden`}
                >
                    <div className="bg-blue-50/50 dark:bg-blue-900/10 border border-blue-100 dark:border-blue-800/30 rounded-lg px-6 py-5 flex items-start gap-4">
                        <div className="flex-shrink-0">
                            <InformationCircleIcon className="h-12 w-12 text-blue-400 opacity-20" />
                        </div>
                        <div className="flex-1">
                            <p className="text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
                                {description}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Search input section, collapsible - hidden in upcoming view */}
                {!isUpcomingView && (
                    <div
                        className={`transition-all duration-300 ease-in-out ${
                            isSearchExpanded
                                ? 'max-h-24 opacity-100 mb-4'
                                : 'max-h-0 opacity-0 mb-0'
                        } overflow-hidden`}
                    >
                        <div className="flex items-center bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 rounded-md shadow-sm px-4 py-3">
                            <MagnifyingGlassIcon className="h-5 w-5 text-gray-600 dark:text-gray-400 mr-2" />
                            <input
                                type="text"
                                placeholder={getSearchPlaceholder(
                                    i18n.language
                                )}
                                disabled={!isSearchExpanded}
                                value={taskSearchQuery}
                                onChange={(e) => {
                                    if (
                                        library &&
                                        choice !== 'journal' &&
                                        !taskSearchQuery.trim() &&
                                        e.target.value.trim()
                                    )
                                        setChoice('backlog');
                                    setTaskSearchQuery(e.target.value);
                                }}
                                className="w-full bg-transparent border-none focus:ring-0 focus:outline-none dark:text-white"
                            />
                        </div>
                    </div>
                )}

                {library && (
                    <TaskViews
                        value={selection}
                        onChange={(v) => {
                            select(v);
                            setChoice(v.view);
                            setHistoryWeek(0);
                        }}
                    />
                )}
                {library &&
                    choice === 'focus' &&
                    week.context &&
                    !taskSearchQuery.trim() &&
                    selection.group === 'all' &&
                    !selection.minutes &&
                    !selection.due && (
                        <PlanCheck context={week.context} now={clock} />
                    )}
                {/* Preserve the draft during list refresh, resize and filter changes. */}
                {isNewTaskAllowed() && (
                    <div
                        className={library ? 'lp-new' : 'mb-6'}
                        hidden={library && !adding}
                    >
                        <NewTask
                            key={getCurrentUser()?.uid}
                            allowRecurrence
                            context={dayContext}
                            onTaskCreate={async (
                                taskName: string,
                                schedule?: NewTaskScheduleDraft
                            ) =>
                                await handleTaskCreate({
                                    name: taskName,
                                    status: 'not_started',
                                    ...(schedule ?? {}),
                                })
                            }
                        />
                    </div>
                )}

                {loading || (!ready && !planLoaded) ? (
                    <p>{t('common.loading', 'Loading...')}</p>
                ) : error ? (
                    <p className="text-red-500">{error}</p>
                ) : (
                    <>
                        {library && choice === 'journal' && week.context && (
                            <BlockJournal
                                context={week.context}
                                value={selection}
                                refresh={reloadPlannerContext}
                                search={taskSearchQuery}
                                week={historyWeek}
                                shift={setHistoryWeek}
                            />
                        )}
                        {showReminders && reminders && (
                            <DueReminders
                                context={reminders}
                                disabled={taskIngress.disabled}
                                onReload={() =>
                                    Promise.all([
                                        reloadPlannerContext(),
                                        reloadVisibleTaskList(),
                                    ])
                                }
                            />
                        )}
                        {!ready ? (
                            <div className="lp-empty">
                                {plannerText('Schedule unavailable')}
                                <button
                                    type="button"
                                    className="lp-quiet"
                                    onClick={() =>
                                        void reloadPlannerContext().catch(
                                            () => undefined
                                        )
                                    }
                                >
                                    {plannerText('Reload planner context')}
                                </button>
                            </div>
                        ) : displayTasks.length > 0 ||
                          hasMore ||
                          (groupedTasks &&
                              Object.keys(groupedTasks).length > 0) ? (
                            <>
                                {query.get('type') === 'upcoming' ? (
                                    <>
                                        <GroupedTaskList
                                            stateDisabled={taskIngress.disabled}
                                            stateReloadUid={
                                                taskIngress.reloadUid
                                            }
                                            onStateReload={taskIngress.reload}
                                            tasks={displayTasks}
                                            groupedTasks={groupedTasks}
                                            groupBy="none"
                                            onTaskCreate={handleTaskCreate}
                                            onTaskUpdate={handleTaskUpdate}
                                            onTaskCommitted={
                                                handleTaskCommitted
                                            }
                                            onTaskCompletionToggle={
                                                handleTaskCompletionToggle
                                            }
                                            projects={projects}
                                            hideProjectName={false}
                                            onToggleToday={undefined}
                                            showCompletedTasks={
                                                library
                                                    ? choice === 'journal'
                                                    : showCompleted
                                            }
                                            searchQuery={taskSearchQuery}
                                        />
                                        {upcomingProjects.length > 0 && (
                                            <div className="mt-8">
                                                <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200 mb-4">
                                                    {t(
                                                        'projects.upcomingProjects',
                                                        'Upcoming Projects'
                                                    )}
                                                </h3>
                                                <div className="space-y-2">
                                                    {upcomingProjects.map(
                                                        (project) => (
                                                            <div
                                                                key={
                                                                    project.uid
                                                                }
                                                                className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-4 hover:shadow-md transition-shadow"
                                                            >
                                                                <div className="flex items-center justify-between">
                                                                    <a
                                                                        href={`/project/${project.uid}-${project.name
                                                                            .toLowerCase()
                                                                            .replace(
                                                                                /[^a-z0-9]+/g,
                                                                                '-'
                                                                            )
                                                                            .replace(
                                                                                /^-|-$/g,
                                                                                ''
                                                                            )}`}
                                                                        className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                                                                    >
                                                                        {
                                                                            project.name
                                                                        }
                                                                    </a>
                                                                    <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                                                                        <span>
                                                                            {t(
                                                                                'common.due',
                                                                                'Due'
                                                                            )}

                                                                            :{' '}
                                                                        </span>
                                                                        <span className="font-medium">
                                                                            {new Date(
                                                                                project.due_date_at
                                                                            ).toLocaleDateString()}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        )
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </>
                                ) : groupBy === 'project' && !library ? (
                                    <GroupedTaskList
                                        stateDisabled={taskIngress.disabled}
                                        stateReloadUid={taskIngress.reloadUid}
                                        onStateReload={taskIngress.reload}
                                        tasks={displayTasks}
                                        groupedTasks={null}
                                        groupBy={groupBy}
                                        onTaskCreate={handleTaskCreate}
                                        onTaskUpdate={handleTaskUpdate}
                                        onTaskCommitted={handleTaskCommitted}
                                        onTaskCompletionToggle={
                                            handleTaskCompletionToggle
                                        }
                                        projects={projects}
                                        hideProjectName={false}
                                        onToggleToday={undefined}
                                        showCompletedTasks={
                                            library
                                                ? choice === 'journal'
                                                : showCompleted
                                        }
                                        searchQuery={taskSearchQuery}
                                    />
                                ) : (
                                    <TaskList
                                        rowPlan={
                                            library
                                                ? {
                                                      ...rowPlan,
                                                      groupProjects:
                                                          groupBy === 'project',
                                                  }
                                                : undefined
                                        }
                                        stateDisabled={taskIngress.disabled}
                                        stateReloadUid={taskIngress.reloadUid}
                                        onStateReload={taskIngress.reload}
                                        tasks={displayTasks}
                                        onTaskCreate={handleTaskCreate}
                                        onTaskUpdate={handleTaskUpdate}
                                        onTaskCommitted={handleTaskCommitted}
                                        onTaskCompletionToggle={
                                            handleTaskCompletionToggle
                                        }
                                        projects={projects}
                                        onToggleToday={undefined}
                                        showCompletedTasks={
                                            library
                                                ? choice === 'journal'
                                                : showCompleted
                                        }
                                    />
                                )}
                                {/* Load more button - hide in upcoming view */}
                                {!isUpcomingView && hasMore && (
                                    <div className="flex justify-center pt-4 gap-3">
                                        <button
                                            onClick={() => loadMore(false)}
                                            disabled={isLoadingMore}
                                            className="inline-flex items-center px-5 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                        >
                                            {isLoadingMore ? (
                                                <>
                                                    <svg
                                                        className="animate-spin -ml-1 mr-2 h-4 w-4 text-gray-500"
                                                        xmlns="http://www.w3.org/2000/svg"
                                                        fill="none"
                                                        viewBox="0 0 24 24"
                                                    >
                                                        <circle
                                                            className="opacity-25"
                                                            cx="12"
                                                            cy="12"
                                                            r="10"
                                                            stroke="currentColor"
                                                            strokeWidth="4"
                                                        ></circle>
                                                        <path
                                                            className="opacity-75"
                                                            fill="currentColor"
                                                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                                                        ></path>
                                                    </svg>
                                                    {t(
                                                        'common.loading',
                                                        'Loading...'
                                                    )}
                                                </>
                                            ) : (
                                                <>
                                                    <QueueListIcon className="h-4 w-4 mr-2" />
                                                    {t(
                                                        'common.loadMore',
                                                        'Load More'
                                                    )}
                                                </>
                                            )}
                                        </button>
                                        <button
                                            onClick={() => loadMore(true)}
                                            disabled={isLoadingMore}
                                            className="inline-flex items-center px-5 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm hover:bg-gray-50 dark:hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                        >
                                            {t('common.showAll', 'Show All')}
                                        </button>
                                    </div>
                                )}

                                {/* Pagination info - hide in upcoming view */}
                                {!isUpcomingView &&
                                    !library &&
                                    tasks.length > 0 && (
                                        <div className="text-center text-sm text-gray-500 dark:text-gray-400 pt-2 pb-4">
                                            {t(
                                                'tasks.showingItems',
                                                'Showing {{current}} of {{total}} tasks',
                                                {
                                                    current: tasks.length,
                                                    total: totalCount,
                                                }
                                            )}
                                        </div>
                                    )}
                            </>
                        ) : library ? (
                            deadlines ? null : (
                                <p className="lp-empty">
                                    {plannerText('No tasks here yet')}
                                </p>
                            )
                        ) : (
                            <div className="flex justify-center items-center mt-4">
                                <div className="w-full max-w bg-black/2 dark:bg-gray-900/25 rounded-l px-10 py-24 flex flex-col items-center opacity-95">
                                    <InformationCircleIcon className="h-20 w-20 text-gray-400 opacity-30 mb-6" />
                                    <p className="text-2xl font-light text-center text-gray-600 dark:text-gray-300 mb-2">
                                        {t(
                                            'tasks.noTasksAvailable',
                                            'No tasks available.'
                                        )}
                                    </p>
                                    <p className="text-base text-center text-gray-400 dark:text-gray-400">
                                        {t(
                                            'tasks.blankSlateHint',
                                            'Start by creating a new task or changing your filters.'
                                        )}
                                    </p>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default Tasks;

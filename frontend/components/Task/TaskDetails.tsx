import { Relations } from '../Planner/FocusActions';
import { plannerText } from '../../utils/plannerTranslation';
import { plannerTaskParentCandidates } from './TaskDetails/TaskParentCard';
import TaskLifecycleActions from './TaskLifecycleActions';
import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { Task, PriorityType } from '../../entities/Task';
import type { Goal } from '../../entities/Goal';
import { Project } from '../../entities/Project';
import { Area } from '../../entities/Area';
import {
    fetchTaskByUid,
    fetchSubtasks,
    fetchTasks,
    reconcileTaskIngressRows,
    mergeTaskCreatePublication,
} from '../../utils/tasksService';
import { fetchAttachments } from '../../utils/attachmentsService';
import { useStore } from '../../store/useStore';
import { useToast } from '../Shared/ToastContext';
import LoadingScreen from '../Shared/LoadingScreen';
import TaskTimeline from './TaskTimeline';
import {
    TaskDetailsHeader,
    TaskContentCard,
    TaskParentCard,
    TaskEditDraftPanel,
    TaskProjectCard,
    TaskAreaCard,
    TaskTagsCard,
    TaskSubtasksCard,
    TaskRecurrenceCard,
    TaskDueDateCard,
    TaskDeferUntilCard,
    TaskAttachmentsCard,
    TaskGoalCard,
} from './TaskDetails/';
import ReminderFields from './ReminderFields';
import { reminderTag, taskHasReminder } from '../../utils/dueReminders';
import DueReminders from './DueReminders';
import {
    prepareTaskRecurrence,
    applyPreparedTaskState,
    mergePlannerSubtaskView,
    plannerAdapterDepsForOwner,
    plannerPriority,
    prepareTaskState,
    reconcilePlannerSubtaskDrafts,
    type PlannerSubtaskDraft,
    type PlannerTaskUpdatePatch,
} from '../../utils/taskPlannerAdapter';
import {
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    type PlannerOperation,
    type PreparedPlannerAttempt,
} from '../../utils/plannerService';
import {
    materializeTaskEffect,
    terminalEffect,
} from '../../utils/plannerEffectMapper';
import {
    afterScopeCommit,
    assertScopeOwner,
} from '../../utils/scopePlannerAdapter';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    usePreparedScopeRouteOwner,
} from '../Planner/PreparedScopeRequestHost';
import type { LifePlannerTaskState } from '../../constants/taskStatus';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { getTaskGraphAttemptSnapshot } from '../../utils/taskGraphAttemptRegistry';
import { useTaskGraphAttemptSnapshot } from '../Planner/TaskGraphAttemptHost';
import {
    isPreparedTaskStateActive,
    requestPreparedTaskState,
    TaskStateAttemptReloaded,
    usePreparedTaskStateActivity,
} from '../Planner/PreparedTaskStateHost';
import TaskEstimateCard, {
    readTaskEstimate,
    publishTaskEstimateRows,
} from './TaskEstimateCard';
import { getCurrentUser } from '../../utils/userUtils';
import { TaskPreviewCancelled } from '../../utils/taskMutationErrors';
import { toLifePlannerState } from '../../constants/taskStatus';
import { isTaskOverdueInTodayPlan, isTaskPastDue } from '../../utils/dateUtils';

const TaskDetails: React.FC = () => {
    const { context: plannerContext, reload: reloadPlannerContext } =
        usePlannerMutationContext(undefined, true);
    const taskGraphSnapshot = useTaskGraphAttemptSnapshot(
            getCurrentUser()?.uid ?? null
        ),
        taskStateActive = usePreparedTaskStateActivity();
    const { uid } = useParams<{ uid: string }>();
    const navigate = useNavigate();
    const location = useLocation();
    const { t } = useTranslation();
    const isNewTask = location.state?.isNew === true;
    const hasFetchedRef = useRef<string | null>(null);
    const { showErrorToast } = useToast();
    const ownerUid = getCurrentUser()?.uid ?? '';
    const routeMounted = useRef(true),
        routeIdentity = useRef('');
    routeIdentity.current = JSON.stringify([ownerUid, uid]);
    const estimateActivation = useRef(false),
        recurrenceActivation = useRef(false);
    const scopeRequestLocked = usePreparedScopeRequestLocked();
    useEffect(() => {
        routeMounted.current = true;
        return () => {
            routeMounted.current = false;
        };
    }, []);

    // Clear navigation state so refresh/back doesn't re-trigger edit mode
    useEffect(() => {
        if (isNewTask) {
            navigate(location.pathname, { replace: true, state: {} });
        }
    }, [isNewTask, navigate, location.pathname]);

    const projectsStore = useStore((state: any) => state.projectsStore);
    const tagsStore = useStore((state: any) => state.tagsStore);
    const tasksStore = useStore((state: any) => state.tasksStore);
    const areasStore = useStore((state: any) => state.areasStore);
    const goalsStore = useStore((state: any) => state.goalsStore);
    const task = useStore((state: any) =>
        state.tasksStore.tasks.find((t: Task) => t.uid === uid)
    );

    const canonicalSubtasks = task?.subtasks || [];
    const assertTaskDraftEditable = () => {
        if (!ownerUid || getCurrentUser()?.uid !== ownerUid)
            throw new Error('TASK_OWNER_CHANGED');
        const exact = getTaskGraphAttemptSnapshot(ownerUid),
            entry = exact.entries.find((row) => row.parentUid === task?.uid),
            terminal = exact.terminals.find(
                (row) => row.parentUid === task?.uid
            );
        if (
            scopeRequestLocked ||
            isPreparedTaskStateActive() ||
            terminal ||
            (entry && entry.phase !== 'ready')
        )
            throw new Error('TASK_GRAPH_DRAFT_LOCKED');
    };
    const [taskDraft, setTaskDraft] = useState<PlannerTaskUpdatePatch>({}),
        [subtaskDrafts, setSubtaskDrafts] = useState<PlannerSubtaskDraft[]>([]),
        [taskStateNeedsReload, setTaskStateNeedsReload] = useState(false),
        taskDraftRef = useRef<PlannerTaskUpdatePatch>({}),
        subtaskDraftsRef = useRef<PlannerSubtaskDraft[]>([]);
    const clearTaskGraphDrafts = useCallback(() => {
            taskDraftRef.current = {};
            subtaskDraftsRef.current = [];
            setTaskDraft({});
            setSubtaskDrafts([]);
        }, []),
        stageTaskPatch = (patch: PlannerTaskUpdatePatch) => {
            assertTaskDraftEditable();
            const next = { ...taskDraftRef.current, ...patch };
            taskDraftRef.current = next;
            setTaskDraft(next);
        };
    useEffect(() => {
        clearTaskGraphDrafts();
        setTaskStateNeedsReload(false);
    }, [clearTaskGraphDrafts, task?.uid]);
    const visibleSubtasks = mergePlannerSubtaskView(
            canonicalSubtasks,
            subtaskDrafts
        ),
        graphEntry = task?.uid
            ? taskGraphSnapshot.entries.find(
                  (row) => row.parentUid === task.uid
              )
            : undefined,
        graphTerminal = task?.uid
            ? taskGraphSnapshot.terminals.find(
                  (row) => row.parentUid === task.uid
              )
            : undefined,
        localGraphPending =
            Object.keys(taskDraft).length + subtaskDrafts.length,
        graphWorkActive =
            localGraphPending > 0 ||
            Boolean(graphEntry || graphTerminal) ||
            scopeRequestLocked;
    const stagedGoal = Object.prototype.hasOwnProperty.call(
        taskDraft,
        'goal_uid'
    )
        ? goalsStore.goals.find((row: Goal) => row.uid === taskDraft.goal_uid)
        : undefined;
    const visibleTags = React.useMemo(
        () =>
            (
                taskDraft.tag_names?.map((name) => ({ name })) ?? task?.tags
            )?.filter((tag) => !reminderTag(tag.name)),
        [taskDraft.tag_names, task?.tags]
    );
    const taskView: Task | null = task
        ? {
              ...task,
              ...taskDraft,
              subtasks: visibleSubtasks,
              parent_task: Object.prototype.hasOwnProperty.call(
                  taskDraft,
                  'parent_task_uid'
              )
                  ? taskDraft.parent_task_uid
                      ? {
                            id: 0,
                            uid: taskDraft.parent_task_uid,
                            name:
                                tasksStore.tasks.find(
                                    (row: Task) =>
                                        row.uid === taskDraft.parent_task_uid
                                )?.name ?? 'Parent',
                        }
                      : null
                  : task.parent_task,
              Project: Object.prototype.hasOwnProperty.call(
                  taskDraft,
                  'project_uid'
              )
                  ? projectsStore.projects.find(
                        (row: Project) => row.uid === taskDraft.project_uid
                    )
                  : task.Project,
              Area: Object.prototype.hasOwnProperty.call(taskDraft, 'area_uid')
                  ? areasStore.areas.find(
                        (row: Area) => row.uid === taskDraft.area_uid
                    )
                  : task.Area,
              goal_uid: Object.prototype.hasOwnProperty.call(
                  taskDraft,
                  'goal_uid'
              )
                  ? taskDraft.goal_uid
                  : task.goal_uid,
              goal_id: Object.prototype.hasOwnProperty.call(
                  taskDraft,
                  'goal_uid'
              )
                  ? (stagedGoal?.id ?? null)
                  : task.goal_id,
              tags: taskDraft.tag_names?.map((name) => ({ name })) ?? task.tags,
          }
        : task;
    const handleTitleUpdate = async (name: string) => {
        stageTaskPatch({ name });
    };
    const handleContentUpdate = async (note: string) => {
        stageTaskPatch({ note });
    };
    const handlePriorityUpdate = async (value: PriorityType | number) => {
        const priority = plannerPriority(value);
        if (priority === undefined) throw new Error('TASK_PRIORITY_REQUIRED');
        stageTaskPatch({ priority });
    };
    const handleSaveDueDate = async () => {
        stageTaskPatch({ due_date: editedDueDate || null });
        setIsEditingDueDate(false);
    };
    const handleSaveDeferUntil = async () => {
        stageTaskPatch({ defer_until: editedDeferUntil || null });
        setIsEditingDeferUntil(false);
    };
    const handleProjectSelection = async (project: Project) => {
        if (!project.uid) throw new Error('PROJECT_UID_REQUIRED');
        stageTaskPatch({ project_uid: project.uid });
    };
    const handleClearProject = async () => {
        stageTaskPatch({ project_uid: null });
    };
    const handleAreaSelection = async (area: Area) => {
        if (!area.uid) throw new Error('AREA_UID_REQUIRED');
        stageTaskPatch({ area_uid: area.uid });
    };
    const handleClearArea = async () => {
        stageTaskPatch({ area_uid: null });
    };
    const handleGoalSelection = async (goal: Goal) => {
        if (!goal.uid) throw new Error('GOAL_UID_REQUIRED');
        stageTaskPatch({ goal_uid: goal.uid });
    };
    const handleClearGoal = async () => {
        stageTaskPatch({ goal_uid: null });
    };
    const handleTagsUpdate = async (tag_names: string[]) => {
        const preserved = (taskView?.tags ?? [])
            .map((tag) => tag.name)
            .filter(reminderTag);
        stageTaskPatch({
            tag_names: [
                ...tag_names.filter((name) => !reminderTag(name)),
                ...preserved,
            ],
        });
    };
    const stageVisibleSubtasks = (build: (visible: Task[]) => Task[]) => {
        assertTaskDraftEditable();
        if (!task?.uid) throw new Error('TASK_REQUIRED');
        const next = reconcilePlannerSubtaskDrafts(
            task.uid,
            canonicalSubtasks,
            subtaskDraftsRef.current,
            build(
                mergePlannerSubtaskView(
                    canonicalSubtasks,
                    subtaskDraftsRef.current
                )
            )
        );
        subtaskDraftsRef.current = next;
        setSubtaskDrafts(next);
    };
    const handleSubtaskUpdate = async (child: Task) => {
        const childUid = child.uid;
        if (!childUid) throw new Error('SUBTASK_UID_REQUIRED');
        await handleSaveSubtasks(
            mergePlannerSubtaskView(
                canonicalSubtasks,
                subtaskDraftsRef.current
            ).map((row) => (row.uid === childUid ? { ...child } : row))
        );
    };
    const handleSaveSubtasks = async (next: Task[]) => {
        stageVisibleSubtasks(() => next.map((child) => ({ ...child })));
    };
    const handleQuickAddSubtask = (name: string) => {
        stageVisibleSubtasks((visible) => [
            ...visible,
            { name, status: 'not_started', completed_at: null } as Task,
        ]);
    };
    const publishTaskState = (updated: Task) => {
        const live = useStore.getState().tasksStore;
        live.setTasks(
            live.tasks.map((row: Task) =>
                row.uid === updated.uid ? updated : row
            )
        );
    };
    const reloadTaskState = async () => {
        if (!task?.uid) throw new Error('TASK_REQUIRED');
        const canonical = await fetchTaskByUid(task.uid);
        await reloadPlannerContext();
        publishTaskState(canonical);
        setTaskStateNeedsReload(false);
    };
    const handleStateUpdate = async (state: LifePlannerTaskState) => {
        if (!task?.uid || !ownerUid) throw new Error('TASK_OWNER_REQUIRED');
        const exact = getTaskGraphAttemptSnapshot(ownerUid);
        if (
            Object.keys(taskDraftRef.current).length ||
            subtaskDraftsRef.current.length ||
            exact.entries.some((row) => row.parentUid === task.uid) ||
            exact.terminals.some((row) => row.parentUid === task.uid) ||
            scopeRequestLocked ||
            isPreparedTaskStateActive()
        )
            throw new Error('TASK_GRAPH_OR_STATE_WORK_ACTIVE');
        const stateDeps = plannerAdapterDepsForOwner(ownerUid);
        try {
            const updated = await requestPreparedTaskState(
                task.uid,
                () => prepareTaskState(task, state, stateDeps),
                (prepared, choices) =>
                    applyPreparedTaskState(prepared, choices, stateDeps)
            );
            if (!updated) return;
            setTaskStateNeedsReload(false);
        } catch (caught) {
            if (caught instanceof TaskStateAttemptReloaded)
                throw new Error(
                    'Task changed. Fresh Task, planner context, and owning list loaded; choose the state again.'
                );
            throw caught;
        }
    };

    const assertMutationRoute = (targetUid: string, code: string) => {
        assertScopeOwner(ownerUid);
        if (
            !routeMounted.current ||
            routeIdentity.current !== JSON.stringify([ownerUid, targetUid])
        )
            throw new Error(code);
    };
    const readMutationTask = async (
        targetUid: string,
        minimumRevision: number
    ) => {
        const fresh = await fetchTaskByUid(targetUid, ownerUid);
        assertScopeOwner(ownerUid);
        if (
            fresh.uid !== targetUid ||
            !Number.isSafeInteger(fresh.planner_revision) ||
            fresh.planner_revision! < minimumRevision ||
            typeof fresh.etag !== 'string' ||
            !/^"task:[0-9a-f]{64}:([1-9]\d*)"$/.test(fresh.etag) ||
            fresh.etag.slice(fresh.etag.lastIndexOf(':') + 1, -1) !==
                String(fresh.planner_revision)
        )
            throw new Error('TASK_COMMITTED_RECONCILIATION_INVALID');
        return fresh;
    };
    const applyTaskField = async (
        current: Task,
        prepared: PreparedPlannerAttempt,
        choices: Record<string, 'keep' | 'cancel'>,
        type: 'task_update' | 'recurrence_change'
    ) => {
        const uid = current.uid!,
            revision = current.planner_revision!;
        const result = await applyPreparedPlannerAttempt(prepared, choices, {
            apply: plannerAdapterDepsForOwner(ownerUid).apply,
        });
        // A malformed success is still an unknown outcome; only a checked receipt
        // may enter read-only recovery for this exact committed target.
        if (result.request_id !== prepared.idempotencyKey)
            throw new Error('TASK_RECEIPT_REQUEST_MISMATCH');
        const effect = terminalEffect(result, 'task', uid, [type]);
        if (effect.after?.planner_revision !== revision + 1)
            throw new Error('TASK_RECEIPT_REVISION_MISMATCH');
        return afterScopeCommit(
            [uid],
            () =>
                materializeTaskEffect({
                    result,
                    uid,
                    types: [type],
                    expectedRevision: revision,
                    current: [current],
                    read: (target) => fetchTaskByUid(target, ownerUid),
                }),
            () => readMutationTask(uid, revision + 1)
        );
    };
    const reloadMutationOwners = async (targetUid: string, code: string) => {
        assertMutationRoute(targetUid, code);
        const baseline = [...useStore.getState().tasksStore.tasks];
        const fresh = await fetchTaskByUid(targetUid, ownerUid);
        assertMutationRoute(targetUid, code);
        await reloadPlannerContext();
        assertMutationRoute(targetUid, code);
        const authoritative = (await fetchTasks('', ownerUid)).tasks;
        assertMutationRoute(targetUid, code);
        const store = useStore.getState().tasksStore;
        store.setTasks(
            mergeTaskCreatePublication(
                reconcileTaskIngressRows(baseline, store.tasks, authoritative),
                fresh
            )
        );
    };
    const assertFieldEditable = () => {
        assertScopeOwner(ownerUid);
        const exact = getTaskGraphAttemptSnapshot(ownerUid);
        if (
            scopeRequestLocked ||
            taskStateNeedsReload ||
            Object.keys(taskDraftRef.current).length ||
            subtaskDraftsRef.current.length ||
            exact.entries.length ||
            exact.terminals.length ||
            isPreparedTaskStateActive()
        )
            throw new Error(
                'Finish the pending task changes before editing this field.'
            );
    };
    const saveEstimate = async (estimatedMinutes: number | null) => {
        assertFieldEditable();
        if (estimateActivation.current || recurrenceActivation.current) return;
        const current: Task = structuredClone(task),
            uid = current?.uid;
        if (
            !uid ||
            !Number.isSafeInteger(current.planner_revision) ||
            current.planner_revision! < 1
        )
            throw new Error('TASK_PRECONDITION_MISSING');
        estimateActivation.current = true;
        const deps = plannerAdapterDepsForOwner(ownerUid);
        try {
            const saved = await requestRouteOwnedPreparedScope({
                mounted: routeMounted,
                capturedOwnerUid: ownerUid,
                routeKey: `task-fields:${uid}`,
                factory: () =>
                    preparePlannerAttempt(
                        {
                            changes: [
                                {
                                    type: 'task_update',
                                    uid,
                                    expected_revision:
                                        current.planner_revision!,
                                    estimated_minutes: estimatedMinutes,
                                },
                            ],
                        },
                        {
                            preview: deps.preview,
                            newRequestId: deps.newRequestId,
                        }
                    ),
                apply: (prepared, choices) =>
                    applyTaskField(current, prepared, choices, 'task_update'),
                onCommitted: async (fresh) => {
                    assertMutationRoute(uid, 'TASK_ESTIMATE_ROUTE_CHANGED');
                    await reloadPlannerContext();
                    assertMutationRoute(uid, 'TASK_ESTIMATE_ROUTE_CHANGED');
                    const live = useStore.getState().tasksStore;
                    live.setTasks(
                        mergeTaskCreatePublication(live.tasks, fresh)
                    );
                },
                onStale: () =>
                    reloadMutationOwners(uid, 'TASK_ESTIMATE_ROUTE_CHANGED'),
            });
            if (!saved) throw new TaskPreviewCancelled();
        } finally {
            estimateActivation.current = false;
        }
    };
    const beginRecurrencePreview = async (operation: PlannerOperation) => {
        assertFieldEditable();
        if (estimateActivation.current || recurrenceActivation.current) return;
        const current: Task = structuredClone(task),
            uid = current?.uid;
        if (!uid) throw new Error('TASK_PRECONDITION_MISSING');
        recurrenceActivation.current = true;
        const deps = plannerAdapterDepsForOwner(ownerUid);
        try {
            const saved = await requestRouteOwnedPreparedScope({
                mounted: routeMounted,
                capturedOwnerUid: ownerUid,
                routeKey: `task-fields:${uid}`,
                factory: async () => {
                    const prepared = await prepareTaskRecurrence(
                        current,
                        structuredClone(operation),
                        deps
                    );
                    return Object.freeze({ ...prepared, context: undefined });
                },
                apply: (prepared, choices) =>
                    applyTaskField(
                        current,
                        prepared,
                        choices,
                        'recurrence_change'
                    ),
                onCommitted: async (fresh) => {
                    assertMutationRoute(uid, 'TASK_RECURRENCE_ROUTE_CHANGED');
                    await reloadPlannerContext();
                    assertMutationRoute(uid, 'TASK_RECURRENCE_ROUTE_CHANGED');
                    const live = useStore.getState().tasksStore;
                    live.setTasks(
                        mergeTaskCreatePublication(live.tasks, fresh)
                    );
                },
                onStale: () =>
                    reloadMutationOwners(uid, 'TASK_RECURRENCE_ROUTE_CHANGED'),
            });
            if (!saved) throw new TaskPreviewCancelled();
        } finally {
            recurrenceActivation.current = false;
        }
    };

    const [loading, setLoading] = useState(!task);
    const [error, setError] = useState<string | null>(null);
    const timelineRefreshKey = task?.planner_revision ?? 0;
    const [isOverdueBubbleVisible, setIsOverdueBubbleVisible] = useState(false);
    const [ancestorChain, setAncestorChain] = useState<
        Array<{ uid: string; name: string }>
    >([]);
    const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
    const actionsMenuRef = useRef<HTMLDivElement>(null);
    const lastKnownSubtaskCount = useRef<number>(0);
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                actionsMenuOpen &&
                actionsMenuRef.current &&
                !actionsMenuRef.current.contains(target)
            ) {
                setActionsMenuOpen(false);
            }

            if (isOverdueBubbleVisible) {
                const clickedOverdueToggle =
                    typeof e.composedPath === 'function'
                        ? e
                              .composedPath()
                              .some(
                                  (node) =>
                                      node instanceof HTMLElement &&
                                      node.hasAttribute('data-overdue-toggle')
                              )
                        : target instanceof HTMLElement &&
                          !!target.closest('[data-overdue-toggle]');

                if (!clickedOverdueToggle) {
                    setIsOverdueBubbleVisible(false);
                }
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [actionsMenuOpen, isOverdueBubbleVisible]);
    const [isEditingDueDate, setIsEditingDueDate] = useState(false);
    const [editedDueDate, setEditedDueDate] = useState<string>(
        task?.due_date || ''
    );
    const [isEditingDeferUntil, setIsEditingDeferUntil] = useState(false);
    const [editedDeferUntil, setEditedDeferUntil] = useState<string>(
        task?.defer_until || ''
    );
    const [activePill, setActivePill] = useState('overview');
    const [attachmentCount, setAttachmentCount] = useState(0);
    const [hasLoadedSubtasks, setHasLoadedSubtasks] = useState(false);

    useEffect(() => {
        setEditedDueDate(taskView?.due_date || '');
    }, [taskView?.due_date]);

    useEffect(() => {
        if (!tagsStore.hasLoaded && !tagsStore.isLoading) {
            tagsStore.loadTags();
        }
    }, [tagsStore]);

    useEffect(() => {
        if (!areasStore.hasLoaded && !areasStore.isLoading) {
            areasStore.loadAreas();
        }
    }, [areasStore]);

    useEffect(() => {
        if (!goalsStore.hasLoaded && !goalsStore.isLoading) {
            goalsStore.loadGoals();
        }
    }, [goalsStore]);

    const managedSeries = !!(
        task?.recurrence_type &&
        task.recurrence_type !== 'none' &&
        taskHasReminder(task)
    );
    const reminder = plannerContext?.due_reminders?.find(
        (row) => row.task_uid === task?.uid
    );
    const isOverdue = managedSeries
        ? !!(
              reminder &&
              plannerContext &&
              reminder.local_date < plannerContext.from
          )
        : task
          ? isTaskOverdueInTodayPlan(task)
          : false;
    const isPastDue = managedSeries
        ? isOverdue
        : task
          ? isTaskPastDue(task)
          : false;

    useEffect(() => {
        if (!isOverdue) {
            setIsOverdueBubbleVisible(false);
        }
    }, [isOverdue]);

    const handleOverdueIconClick = () => {
        if (!isOverdue) {
            return;
        }
        setIsOverdueBubbleVisible((prev) => !prev);
    };

    const handleDismissOverdueAlert = () => {
        setIsOverdueBubbleVisible(false);
    };

    const handleStartDueDateEdit = () => {
        setEditedDueDate(taskView?.due_date || '');
        setIsEditingDueDate(true);
    };

    const handleCancelDueDateEdit = () => {
        setIsEditingDueDate(false);
        setEditedDueDate(taskView?.due_date || '');
    };

    const handleStartDeferUntilEdit = () => {
        setEditedDeferUntil(taskView?.defer_until || '');
        setIsEditingDeferUntil(true);
    };

    const handleCancelDeferUntilEdit = () => {
        setIsEditingDeferUntil(false);
        setEditedDeferUntil(taskView?.defer_until || '');
    };

    useEffect(() => {
        let active = true;
        const identity = JSON.stringify([ownerUid, uid]);
        const isCurrent = () =>
            active &&
            routeMounted.current &&
            routeIdentity.current === identity &&
            getCurrentUser()?.uid === ownerUid;
        const fetchTaskData = async () => {
            if (!uid || !ownerUid) {
                setError('No task owner or uid provided');
                setLoading(false);
                return;
            }
            if (hasFetchedRef.current === identity) return;
            hasFetchedRef.current = identity;
            const before = useStore
                .getState()
                .tasksStore.tasks.find((row) => row.uid === uid);
            try {
                if (!before) setLoading(true);
                const fetchedTask = await readTaskEstimate(uid);
                if (!isCurrent()) return;
                if (fetchedTask.uid !== uid)
                    throw new Error('TASK_REFETCH_UID_MISMATCH');
                const store = useStore.getState().tasksStore;
                const current = store.tasks.find((row) => row.uid === uid);
                if (before?.planner_revision !== undefined) {
                    // A late native read must not roll back an accepted planner revision.
                    if (
                        current?.planner_revision !== before.planner_revision &&
                        (current?.planner_revision !==
                            fetchedTask.planner_revision ||
                            current?.etag !== fetchedTask.etag)
                    )
                        return;
                    store.setTasks(
                        publishTaskEstimateRows(
                            store.tasks,
                            uid,
                            before.planner_revision,
                            fetchedTask
                        )
                    );
                } else if (current === before) {
                    store.setTasks(
                        current
                            ? store.tasks.map((row) =>
                                  row.uid === uid ? fetchedTask : row
                              )
                            : [...store.tasks, fetchedTask]
                    );
                }
            } catch (fetchError) {
                if (!isCurrent()) return;
                if (
                    !before &&
                    !useStore
                        .getState()
                        .tasksStore.tasks.some((row) => row.uid === uid)
                )
                    setError('Task not found');
                console.error('Error fetching task:', fetchError);
            } finally {
                if (isCurrent()) setLoading(false);
            }
        };
        void fetchTaskData();
        return () => {
            active = false;
        };
    }, [uid, ownerUid]);

    useEffect(() => {
        const loadAttachmentCount = async () => {
            if (task?.uid) {
                try {
                    const attachments = await fetchAttachments(task.uid);
                    setAttachmentCount(attachments.length);
                } catch (error) {
                    console.error('Error loading attachment count:', error);
                }
            }
        };

        loadAttachmentCount();
    }, [task?.uid]);

    useEffect(() => {
        setHasLoadedSubtasks(false);
        lastKnownSubtaskCount.current = 0;
    }, [uid, ownerUid]);

    useEffect(() => {
        let active = true;
        const identity = JSON.stringify([ownerUid, uid]);
        const isCurrent = () =>
            active &&
            routeMounted.current &&
            routeIdentity.current === identity &&
            getCurrentUser()?.uid === ownerUid;
        const loadSubtasks = async () => {
            if (!task?.uid) return;
            const currentCount = task.subtasks?.length || 0;
            const subtasksDisappeared =
                lastKnownSubtaskCount.current > 0 && currentCount === 0;
            const needsInitialLoad = !hasLoadedSubtasks && currentCount === 0;
            if (needsInitialLoad || subtasksDisappeared) {
                const before = useStore
                    .getState()
                    .tasksStore.tasks.find((row) => row.uid === task.uid);
                if (!before) return;
                try {
                    const fetchedSubtasks = await fetchSubtasks(task.uid);
                    if (!isCurrent()) return;
                    const store = useStore.getState().tasksStore;
                    const current = store.tasks.find(
                        (row) => row.uid === task.uid
                    );
                    if (
                        !current ||
                        current.planner_revision !== before.planner_revision ||
                        current.etag !== before.etag
                    )
                        return;
                    const updated = { ...current, subtasks: fetchedSubtasks };
                    const rows =
                        before.planner_revision === undefined
                            ? store.tasks.map((row) =>
                                  row.uid === task.uid ? updated : row
                              )
                            : publishTaskEstimateRows(
                                  store.tasks,
                                  task.uid,
                                  before.planner_revision,
                                  updated
                              );
                    setHasLoadedSubtasks(true);
                    lastKnownSubtaskCount.current = fetchedSubtasks.length;
                    store.setTasks(rows);
                } catch (caught) {
                    if (!isCurrent()) return;
                    console.error('Error loading subtasks:', caught);
                    setHasLoadedSubtasks(true);
                }
            } else if (currentCount > 0) {
                lastKnownSubtaskCount.current = currentCount;
            }
        };
        void loadSubtasks();
        return () => {
            active = false;
        };
    }, [
        task?.uid,
        task?.subtasks,
        hasLoadedSubtasks,
        tasksStore,
        uid,
        ownerUid,
    ]);

    useEffect(() => {
        if (!task?.parent_task?.uid) {
            setAncestorChain([]);
            return;
        }

        let cancelled = false;

        const buildAncestorChain = async () => {
            const chain: Array<{ uid: string; name: string }> = [
                { uid: task.parent_task!.uid, name: task.parent_task!.name },
            ];

            let currentUid = task.parent_task!.uid;
            for (let i = 0; i < 5; i++) {
                try {
                    const fetched = await fetchTaskByUid(currentUid);
                    if (!fetched.parent_task?.uid) break;
                    chain.unshift({
                        uid: fetched.parent_task.uid,
                        name: fetched.parent_task.name,
                    });
                    currentUid = fetched.parent_task.uid;
                } catch {
                    break;
                }
            }

            if (!cancelled) setAncestorChain(chain);
        };

        buildAncestorChain();
        return () => {
            cancelled = true;
        };
    }, [task?.parent_task?.uid]);

    const handleCompletionToggle = async () => {
        if (!task?.uid) return;
        try {
            await handleStateUpdate(
                toLifePlannerState(task.status) === 'done' ? 'open' : 'done'
            );
        } catch (caught) {
            if (caught instanceof TaskPreviewCancelled) return;
            showErrorToast(
                caught instanceof Error
                    ? caught.message
                    : plannerText('Failed to update status')
            );
        }
    };

    const isCurrentLifecycleOwner = () =>
        routeMounted.current &&
        getCurrentUser()?.uid === ownerUid &&
        routeIdentity.current === JSON.stringify([ownerUid, uid]);
    const handleTaskCommitted = (updated: Task, expectedRevision: number) => {
        if (!isCurrentLifecycleOwner() || updated.uid !== uid)
            throw new Error('TASK_PUBLICATION_TARGET_UNAVAILABLE');
        const store = useStore.getState().tasksStore;
        if (!store.tasks.some((row) => row.uid === updated.uid)) {
            if (
                !Number.isSafeInteger(expectedRevision) ||
                expectedRevision < 1 ||
                !Number.isSafeInteger(updated.planner_revision) ||
                updated.planner_revision! < expectedRevision
            )
                throw new Error('TASK_CLIENT_CAS_FAILED');
            store.setTasks([...store.tasks, updated]);
        } else {
            store.setTasks(
                publishTaskEstimateRows(
                    store.tasks,
                    updated.uid!,
                    expectedRevision,
                    updated
                )
            );
        }
        // An explicit recovery can complete while the initial page read failed or is pending.
        setError(null);
        setLoading(false);
    };
    const handleTaskSettled = (updated: Task) => {
        if (
            isCurrentLifecycleOwner() &&
            updated.uid === uid &&
            updated.archived_at
        )
            navigate(location.state?.from || '/today');
    };
    usePreparedScopeRouteOwner<Task>({
        ownerUid,
        mounted: routeMounted,
        key: `task-fields:${uid ?? ''}`,
        matches: (prepared) =>
            prepared.changes.some(
                (change) =>
                    (change.type === 'task_update' && change.uid === uid) ||
                    (change.type === 'recurrence_change' &&
                        change.task_uid === uid &&
                        change.action === 'set')
            ),
        publish: (updated) => {
            assertMutationRoute(uid ?? '', 'TASK_FIELD_RECOVERY_ROUTE_CHANGED');
            if (
                updated.uid !== uid ||
                !Number.isSafeInteger(updated.planner_revision) ||
                updated.planner_revision! < 1 ||
                !new RegExp(
                    '^"task:[0-9a-f]{64}:' + updated.planner_revision + '"$'
                ).test(updated.etag ?? '')
            )
                throw new Error('TASK_FIELD_RECOVERY_INVALID');
            const store = useStore.getState().tasksStore;
            store.setTasks(mergeTaskCreatePublication(store.tasks, updated));
            setError(null);
            setLoading(false);
        },
        reload: async () => {
            await reloadMutationOwners(
                uid ?? '',
                'TASK_FIELD_RECOVERY_ROUTE_CHANGED'
            );
            setError(null);
            setLoading(false);
        },
    });
    const handleSubtaskCommitted = (
        updated: Task,
        expectedRevision: number
    ) => {
        if (!isCurrentLifecycleOwner())
            throw new Error('TASK_PUBLICATION_TARGET_UNAVAILABLE');
        const store = useStore.getState().tasksStore;
        const parent = store.tasks.find((row) => row.uid === uid);
        if (!parent) throw new Error('TASK_CLIENT_CAS_FAILED');
        const children = publishTaskEstimateRows(
            parent.subtasks || [],
            updated.uid!,
            expectedRevision,
            updated
        );
        const rows = store.tasks.some((row) => row.uid === updated.uid)
            ? publishTaskEstimateRows(
                  store.tasks,
                  updated.uid!,
                  expectedRevision,
                  updated
              )
            : store.tasks;
        store.setTasks(
            rows.map((row) =>
                row.uid === uid ? { ...row, subtasks: children } : row
            )
        );
    };

    const getProjectLink = (project: Project) => {
        if (project.uid) {
            const slug = project.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '');
            return `/project/${project.uid}-${slug}`;
        }
        return `/project/${project.id}`;
    };

    const getTagLink = (tag: any) => {
        if (tag.uid) {
            const slug = tag.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '');
            return `/tag/${tag.uid}-${slug}`;
        }
        return `/tag/${encodeURIComponent(tag.name)}`;
    };

    const getAreaLink = (area: Area) => {
        if (area.uid) {
            const slug = area.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '');
            return `/area/${area.uid}-${slug}`;
        }
        return `/area/${area.id}`;
    };

    const lifecycleRecovery = (
        <TaskLifecycleActions
            recoveryOnly
            task={
                task ?? {
                    uid: uid ?? '',
                    name: 'Task',
                    status: 'open',
                    completed_at: null,
                }
            }
            onCommitted={handleTaskCommitted}
            onSettled={handleTaskSettled}
        />
    );
    if (loading) {
        return (
            <>
                {lifecycleRecovery}
                <LoadingScreen />
            </>
        );
    }

    if (error || !task) {
        return (
            <>
                {lifecycleRecovery}
                <div className="flex justify-center px-4 lg:px-2">
                    <div className="w-full max-w-5xl">
                        <div className="min-h-[60vh] flex flex-col items-center justify-center text-center">
                            <ExclamationTriangleIcon className="h-24 w-24 text-gray-400 dark:text-gray-500 mx-auto mb-8" />
                            <h1 className="text-2xl font-medium text-gray-700 dark:text-gray-300 mb-4">
                                {error ||
                                    t(
                                        'task.notFound',
                                        plannerText('Task Not Found')
                                    )}
                            </h1>
                            <p className="text-lg text-gray-600 dark:text-gray-400 mb-8">
                                {t(
                                    'task.notFoundDescription',
                                    plannerText(
                                        'The task you are looking for does not exist or has been deleted.'
                                    )
                                )}
                            </p>
                            <button
                                onClick={() => navigate('/today')}
                                className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 transition-colors duration-200"
                            >
                                {t(
                                    'common.goToToday',
                                    plannerText('Go to Today')
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            </>
        );
    }

    const savePanel = task && plannerContext && (
        <TaskEditDraftPanel
            task={task}
            draft={taskDraft}
            subtasks={subtaskDrafts}
            ownerTimezone={plannerContext.settings.timezone}
            disabled={
                taskStateNeedsReload || taskStateActive || scopeRequestLocked
            }
            onDiscard={clearTaskGraphDrafts}
        />
    );
    return (
        <>
            {lifecycleRecovery}
            <div className="lp-detail lp-task-detail">
                <div className="w-full">
                    <TaskDetailsHeader
                        task={{
                            ...taskView!,
                            tags: visibleTags,
                        }}
                        occurrenceOnly={managedSeries}
                        onTitleUpdate={handleTitleUpdate}
                        onStateUpdate={handleStateUpdate}
                        stateDisabled={
                            taskStateNeedsReload ||
                            graphWorkActive ||
                            taskStateActive
                        }
                        onStateReload={
                            taskStateNeedsReload ? reloadTaskState : undefined
                        }
                        onPriorityUpdate={handlePriorityUpdate}
                        onTaskCommitted={handleTaskCommitted}
                        onTaskSettled={handleTaskSettled}
                        getProjectLink={getProjectLink}
                        getTagLink={getTagLink}
                        activePill={activePill}
                        onPillChange={setActivePill}
                        showOverdueIcon={isOverdue}
                        showPastDueBadge={isPastDue}
                        onOverdueIconClick={handleOverdueIconClick}
                        isOverdueAlertVisible={
                            isOverdue && isOverdueBubbleVisible
                        }
                        onDismissOverdueAlert={handleDismissOverdueAlert}
                        onQuickStatusToggle={
                            managedSeries ? undefined : handleCompletionToggle
                        }
                        attachmentCount={attachmentCount}
                        autoEditTitle={isNewTask}
                        ancestorChain={ancestorChain}
                    />

                    {plannerContext && task.uid && (
                        <Relations
                            context={plannerContext}
                            uid={task.uid}
                            kind="task"
                            refresh={reloadPlannerContext}
                        />
                    )}
                    {plannerContext && task.uid && (
                        <DueReminders
                            key={task.uid}
                            context={plannerContext}
                            taskUid={task.uid}
                            onReload={reloadTaskState}
                            disabled={
                                taskStateNeedsReload ||
                                graphWorkActive ||
                                taskStateActive
                            }
                        />
                    )}
                    <div className="mb-6 mt-6">
                        {activePill === 'overview' && (
                            <div className="lp-task-grid">
                                <div className="lp-task-body">
                                    <TaskContentCard
                                        content={taskView!.note || ''}
                                        onUpdate={handleContentUpdate}
                                    />
                                    <TaskEstimateCard
                                        key={JSON.stringify([
                                            ownerUid,
                                            task.uid,
                                        ])}
                                        estimatedMinutes={
                                            taskView!.estimated_minutes ?? null
                                        }
                                        disabled={
                                            taskView!.archived_at != null ||
                                            !taskView!.planner_revision ||
                                            scopeRequestLocked ||
                                            localGraphPending > 0 ||
                                            Boolean(
                                                graphEntry || graphTerminal
                                            ) ||
                                            taskStateActive ||
                                            taskStateNeedsReload
                                        }
                                        onSave={saveEstimate}
                                    />
                                    <TaskSubtasksCard
                                        subtasks={taskView!.subtasks ?? []}
                                        projects={projectsStore.projects}
                                        onSubtaskUpdate={handleSubtaskUpdate}
                                        onSubtaskCommitted={
                                            handleSubtaskCommitted
                                        }
                                        disabled={
                                            !!(
                                                taskView?.archived_at ||
                                                !plannerContext ||
                                                graphEntry ||
                                                graphTerminal ||
                                                taskStateActive ||
                                                taskStateNeedsReload ||
                                                scopeRequestLocked
                                            )
                                        }
                                        onQuickAdd={handleQuickAddSubtask}
                                    />
                                    {subtaskDrafts.length > 0 && savePanel}
                                    {plannerContext && (
                                        <TaskRecurrenceCard
                                            task={task}
                                            ownerTimezone={
                                                plannerContext.settings.timezone
                                            }
                                            disabled={
                                                taskStateNeedsReload ||
                                                graphWorkActive ||
                                                taskStateActive ||
                                                scopeRequestLocked
                                            }
                                            onPreview={beginRecurrencePreview}
                                        />
                                    )}
                                </div>

                                <div className="lp-task-properties">
                                    <TaskProjectCard
                                        task={taskView!}
                                        projects={projectsStore.projects}
                                        onProjectSelect={handleProjectSelection}
                                        onProjectClear={handleClearProject}
                                        getProjectLink={getProjectLink}
                                    />
                                    <TaskParentCard
                                        taskUid={task.uid!}
                                        parentTaskUid={
                                            taskView?.parent_task?.uid ?? null
                                        }
                                        candidates={plannerTaskParentCandidates(
                                            plannerContext?.tasks ?? [],
                                            tasksStore.tasks
                                        )}
                                        onChange={(parent_task_uid) =>
                                            stageTaskPatch({ parent_task_uid })
                                        }
                                    />

                                    <TaskAreaCard
                                        task={taskView!}
                                        areas={areasStore.areas}
                                        onAreaSelect={handleAreaSelection}
                                        onAreaClear={handleClearArea}
                                        getAreaLink={getAreaLink}
                                    />

                                    <TaskGoalCard
                                        task={taskView!}
                                        goals={goalsStore.goals}
                                        onGoalSelect={handleGoalSelection}
                                        onGoalClear={handleClearGoal}
                                    />

                                    {taskView?.due_date &&
                                        !taskView.completion_based && (
                                            <ReminderFields
                                                key={task.uid}
                                                recurring={managedSeries}
                                                value={(
                                                    taskView.tags ?? []
                                                ).map((tag) => tag.name)}
                                                onChange={(tag_names) =>
                                                    stageTaskPatch({
                                                        tag_names,
                                                    })
                                                }
                                                disabled={Boolean(
                                                    taskView.archived_at ||
                                                        !plannerContext ||
                                                        taskStateActive ||
                                                        taskStateNeedsReload ||
                                                        scopeRequestLocked ||
                                                        graphEntry ||
                                                        graphTerminal
                                                )}
                                            />
                                        )}
                                    <TaskTagsCard
                                        task={{
                                            ...taskView!,
                                            tags: visibleTags,
                                        }}
                                        availableTags={tagsStore.tags.filter(
                                            (tag: { name: string }) =>
                                                !reminderTag(tag.name)
                                        )}
                                        hasLoadedTags={tagsStore.hasLoaded}
                                        isLoadingTags={tagsStore.isLoading}
                                        onUpdate={handleTagsUpdate}
                                        onLoadTags={() => tagsStore.loadTags()}
                                        getTagLink={getTagLink}
                                    />

                                    <TaskDueDateCard
                                        task={taskView!}
                                        isEditing={isEditingDueDate}
                                        editedDueDate={editedDueDate}
                                        onChangeDate={setEditedDueDate}
                                        onStartEdit={handleStartDueDateEdit}
                                        onSave={handleSaveDueDate}
                                        onCancel={handleCancelDueDateEdit}
                                    />

                                    <TaskDeferUntilCard
                                        task={taskView!}
                                        isEditing={isEditingDeferUntil}
                                        editedDeferUntil={editedDeferUntil}
                                        onChangeDateTime={setEditedDeferUntil}
                                        onStartEdit={handleStartDeferUntilEdit}
                                        onSave={handleSaveDeferUntil}
                                        onCancel={handleCancelDeferUntilEdit}
                                    />
                                    {!subtaskDrafts.length && savePanel}
                                </div>
                            </div>
                        )}

                        {activePill === 'attachments' && (
                            <div className="grid grid-cols-1">
                                <TaskAttachmentsCard
                                    taskUid={task.uid}
                                    onAttachmentsCountChange={
                                        setAttachmentCount
                                    }
                                />
                            </div>
                        )}

                        {activePill === 'activity' && (
                            <div className="rounded-lg shadow-sm bg-white dark:bg-gray-900 border-2 border-gray-50 dark:border-gray-800 p-6">
                                <TaskTimeline
                                    taskUid={task.uid}
                                    refreshKey={timelineRefreshKey}
                                />
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </>
    );
};

export default TaskDetails;

import { useScheduleBoundaryClock } from '../Task/TodaySchedule';
import { useTaskWeek } from '../Task/useTaskWeek';
import {
    flattenTasks,
    matchesProjectStatus,
    withLinkedTasks,
} from '../../utils/taskTree';
import { Relations } from '../Planner/FocusActions';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    assertScopeOwner,
    ScopeRouteOwnerUnavailable,
} from '../../utils/scopePlannerAdapter';
import { useTaskIngressOwnerRecovery } from '../../hooks/useTaskIngressOwnerRecovery';
import React, {
    useEffect,
    useMemo,
    useRef,
    useState,
    useLayoutEffect,
} from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    MagnifyingGlassIcon,
    EllipsisHorizontalCircleIcon,
    ClipboardDocumentListIcon,
    PlayIcon,
    ClockIcon,
    CheckCircleIcon,
    XCircleIcon,
    ChartBarIcon,
    CheckIcon,
    SparklesIcon,
} from '@heroicons/react/24/outline';
import { useToast } from '../Shared/ToastContext';
import ProjectAIInsights, {
    ProjectAIInsightsHandle,
} from '../AI/ProjectAIInsights';
import ProjectModal from './ProjectModal';
import ConfirmDialog from '../Shared/ConfirmDialog';
import NoteModal from '../Note/NoteModal';
import { useStore, useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from '../Task/TaskEstimateCard';
import { Project } from '../../entities/Project';
import { Task } from '../../entities/Task';
import { Note } from '../../entities/Note';
import {
    updateProject,
    ScopePreviewCancelled,
    upsertProjectsByUid,
} from '../../utils/projectsService';
import {
    createTask,
    mergeTaskCreatePublication,
    commitTaskIngress,
    fetchTaskByUid,
} from '../../utils/tasksService';
import {
    updateNote,
    deleteNote as apiDeleteNote,
} from '../../utils/notesService';
import { createNote } from '../../utils/notesService';
import IconSortDropdown from '../Shared/IconSortDropdown';
import LoadingSpinner from '../Shared/LoadingSpinner';
import { usePersistedModal } from '../../hooks/usePersistedModal';
import { getApiPath } from '../../config/paths';
import ProjectInsightsPanel from './ProjectInsightsPanel';
import ProjectBanner from './ProjectBanner';
import ProjectShareModal from './ProjectShareModal';
import ProjectTasksSection from './ProjectTasksSection';
import type { NewTaskScheduleDraft } from '../Task/NewTask';
import ProjectNotesSection from './ProjectNotesSection';
import { useProjectMetrics } from './useProjectMetrics';

import ScopeLifecycleActions, {
    type ScopeLifecycleScope,
} from '../Scope/ScopeLifecycleActions';
import { scopeLifecycleLabels } from '../Scope/ScopeBlockerList';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import type {
    PlannerContextEnvelope,
    PlannerProjectScope,
} from '../../entities/PlannerContext';
import { getCurrentUser } from '../../utils/userUtils';
import { getDefaultHeaders } from '../../utils/authUtils';
import { PlannerHttpError } from '../../utils/plannerService';
import { extractUidFromSlug } from '../../utils/slugUtils';

const readScopeDetailJson = async (path: string) => {
    const response = await fetch(getApiPath(path), {
        credentials: 'include',
        headers: getDefaultHeaders(),
    });
    if (!response.ok)
        throw new PlannerHttpError(
            response.status,
            'SCOPE_REFETCH_FAILED',
            plannerText('Failed to load scope details.')
        );
    return response.json();
};

const ProjectDetails: React.FC = () => {
    usePlannerLanguage();

    const UI_OPTIONS_KEY = 'ui_app_options';

    const { uidSlug } = useParams<{ uidSlug: string }>();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const projectOwner = getCurrentUser();
    const projectOwnerUid = projectOwner?.uid ?? null;
    const projectOwnerTimezone = projectOwner?.timezone ?? null;
    const projectMutationMounted = useRef(true);
    useEffect(() => {
        projectMutationMounted.current = true;
        return () => {
            projectMutationMounted.current = false;
        };
    }, []);
    const captureProjectMutation = () => {
        const ownerUid = projectOwnerUid,
            timezone = projectOwnerTimezone,
            path = window.location.pathname;
        const baseline = useStore.getState().projectsStore.projects;
        const assertCurrent = () => {
            if (
                !projectMutationMounted.current ||
                window.location.pathname !== path
            )
                throw new ScopeRouteOwnerUnavailable();
            if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
            assertScopeOwner(ownerUid);
            if (getCurrentUser()?.timezone !== timezone)
                throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
        };
        assertCurrent();
        const publish = (rows: Project | Project[]) => {
            assertCurrent();
            const store = useStore.getState().projectsStore;
            const next = upsertProjectsByUid(store.projects, rows, baseline);
            store.setProjects(next);
            return next;
        };
        return { ownerUid: ownerUid!, assertCurrent, publish };
    };

    const { showSuccessToast } = useToast();
    const { areasStore, userSettingsStore } = useStore();
    const areas = areasStore.areas;
    const [allProjects, setAllProjects, publishAllProjects] = useTaskProjection<
        Project[]
    >([]);
    const [project, setProject, publishProject] =
        useTaskProjection<Project | null>(null);
    const [nativeTasks, setTasks, publishTasks] = useTaskProjection<Task[]>([]);
    const [notes, setNotes] = useState<Note[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);
    const [isConfirmDialogOpen, setIsConfirmDialogOpen] = useState(false);
    const [noteToDelete, setNoteToDelete] = useState<Note | null>(null);
    const [selectedNote, setSelectedNote] = useState<Note | null>(null);
    const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);
    const [activeTab, setActiveTab] = useState<'tasks' | 'notes'>('tasks');
    const [taskStatusFilter, setTaskStatusFilter] = useState<
        'all' | 'active' | 'completed'
    >(() => {
        const saved = localStorage.getItem('project_task_status_filter');
        return (saved as 'all' | 'active' | 'completed') || 'active';
    });
    const [showMetrics, setShowMetrics] = useState(true);
    const [showAutoSuggestForm, setShowAutoSuggestForm] = useState(false);
    const [autoSuggestEnabled, setAutoSuggestEnabled] = useState(false);
    const hasCheckedAutoSuggest = useRef(false);
    const [orderBy, setOrderBy] = useState<string>('status:inProgressFirst');
    const [taskSearchQuery, setTaskSearchQuery] = useState('');
    const [isSearchExpanded, setIsSearchExpanded] = useState(false);
    const [aiInsightsActive, setAiInsightsActive] = useState(false);
    const aiInsightsRef = useRef<ProjectAIInsightsHandle>(null);
    const {
        isOpen: isModalOpen,
        openModal,
        closeModal,
    } = usePersistedModal(project?.id);
    const [isShareModalOpen, setIsShareModalOpen] = useState(false);
    const sortOptions = useMemo(
        () => [
            {
                value: 'status:inProgressFirst',
                label: t('sort.status', 'Status'),
            },
            {
                value: 'created_at:desc',
                label: t('sort.created_at', 'Created At'),
            },
            { value: 'due_date:asc', label: t('sort.due_date', 'Due Date') },
            { value: 'priority:desc', label: t('sort.priority', 'Priority') },
        ],
        [t]
    );

    const owner = getCurrentUser();
    const routeUid =
        uidSlug?.match(
            /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-|$)/i
        )?.[1] ?? extractUidFromSlug(uidSlug ?? '');
    const scopeIdentity = JSON.stringify([
        owner?.uid,
        owner?.timezone,
        uidSlug,
    ]);
    const currentIdentity = useRef(scopeIdentity),
        pageMounted = useRef(true),
        nativeGeneration = useRef(0),
        publicationGeneration = useRef(0),
        nativeIdentity = useRef<string | null>(null);
    currentIdentity.current = scopeIdentity;
    useLayoutEffect(() => {
        pageMounted.current = true;
        return () => {
            pageMounted.current = false;
            nativeGeneration.current++;
        };
    }, []);
    const plannerState = usePlannerMutationContext(
        nativeIdentity.current === scopeIdentity && project?.uid
            ? {
                  type: 'project',
                  uid: project.uid,
                  archived: Boolean(project.archived_at),
              }
            : null
    );
    const [verifiedContext, setVerifiedContext] = useState<{
        identity: string;
        base: PlannerContextEnvelope | null;
        context: PlannerContextEnvelope;
    } | null>(null);
    const plannerContext =
        !plannerState.loading &&
        !plannerState.needsReload &&
        plannerState.context
            ? verifiedContext?.identity === scopeIdentity &&
              verifiedContext.base === plannerState.context
                ? verifiedContext.context
                : plannerState.context
            : null;
    const tasks = useMemo(
        () => withLinkedTasks(nativeTasks, plannerContext, project?.uid),
        [nativeTasks, plannerContext, project?.uid]
    );
    const liveContext = useRef(plannerContext);
    liveContext.current = plannerContext;
    const lifecycleScope =
        plannerContext?.projects.find((row) => row.uid === project?.uid) ??
        null;
    const lifecycleLabels = plannerContext
        ? scopeLifecycleLabels(plannerContext)
        : {};
    const assertScopeSession = () => {
        if (
            !pageMounted.current ||
            currentIdentity.current !== scopeIdentity ||
            !owner?.uid ||
            getCurrentUser()?.uid !== owner.uid ||
            getCurrentUser()?.timezone !== owner.timezone
        )
            throw new Error('SCOPE_PUBLICATION_SESSION_CHANGED');
    };
    const handleScopeCommitted = (
        scope: ScopeLifecycleScope,
        expectedEtag: string,
        canonicalContext: PlannerContextEnvelope
    ) => {
        assertScopeSession();
        const updated = canonicalContext.projects.find(
            (row) => row.uid === scope.uid
        );
        if (
            !updated ||
            updated.scope_etag !== scope.scope_etag ||
            scope.uid !== routeUid ||
            canonicalContext.settings.timezone !== owner?.timezone
        )
            throw new Error('SCOPE_PUBLICATION_CONTEXT_INVALID');
        const visible = liveContext.current?.projects.find(
            (row) => row.uid === scope.uid
        );
        if (
            visible &&
            visible.scope_etag !== expectedEtag &&
            visible.scope_etag !== scope.scope_etag
        )
            throw new Error('SCOPE_CLIENT_CAS_FAILED');
        publishProject((current) => {
            assertScopeSession();
            if (
                current &&
                (current.uid !== scope.uid ||
                    (current.scope_etag &&
                        current.scope_etag !== expectedEtag &&
                        current.scope_etag !== scope.scope_etag))
            )
                throw new Error('SCOPE_CLIENT_CAS_FAILED');
            const store = useStore.getState().projectsStore;
            const targets = store.projects.filter(
                (row) => row.uid === scope.uid
            );
            if (
                targets.length > 1 ||
                targets.some(
                    (row) =>
                        row.scope_etag &&
                        row.scope_etag !== expectedEtag &&
                        row.scope_etag !== scope.scope_etag
                )
            )
                throw new Error('SCOPE_CLIENT_CAS_FAILED');
            if (
                store.currentProject?.uid === scope.uid &&
                store.currentProject.scope_etag &&
                store.currentProject.scope_etag !== expectedEtag &&
                store.currentProject.scope_etag !== scope.scope_etag
            )
                throw new Error('SCOPE_CLIENT_CAS_FAILED');
            const canonical = updated as PlannerProjectScope;
            const merge = (row: Project | null): Project => ({
                ...row,
                ...canonical,
                description: canonical.description ?? undefined,
                color: canonical.color ?? undefined,
                status: canonical.status as Project['status'],
            });
            const next = merge(
                current ??
                    (store.currentProject?.uid === scope.uid
                        ? store.currentProject
                        : null) ??
                    targets[0] ??
                    null
            );
            publishAllProjects((rows) => {
                const matching = rows.filter((row) => row.uid === scope.uid);
                if (
                    matching.length > 1 ||
                    matching.some(
                        (row) =>
                            row.scope_etag &&
                            row.scope_etag !== expectedEtag &&
                            row.scope_etag !== scope.scope_etag
                    )
                )
                    throw new Error('SCOPE_CLIENT_CAS_FAILED');
                const nextRows = canonical.archived_at
                    ? rows.filter((row) => row.uid !== scope.uid)
                    : matching.length
                      ? rows.map((row) =>
                            row.uid === scope.uid ? merge(row) : row
                        )
                      : [...rows, next];
                store.setProjects(
                    canonical.archived_at
                        ? store.projects.filter((row) => row.uid !== scope.uid)
                        : targets.length
                          ? store.projects.map((row) =>
                                row.uid === scope.uid ? merge(row) : row
                            )
                          : [...store.projects, next]
                );
                if (store.currentProject?.uid === scope.uid)
                    store.setCurrentProject(merge(store.currentProject));
                return nextRows;
            });
            nativeIdentity.current = scopeIdentity;
            nativeGeneration.current++;
            publicationGeneration.current++;
            setVerifiedContext({
                identity: scopeIdentity,
                base: plannerState.context,
                context: canonicalContext,
            });
            setError(false);
            setLoading(false);
            return next;
        });
    };
    const handleScopeStale = async () => {
        assertScopeSession();
        const expected =
            liveContext.current?.projects.find(
                (row) => row.uid === project?.uid
            )?.scope_etag ?? project?.scope_etag;
        const generation = nativeGeneration.current;
        const context = await plannerState.reload();
        assertScopeSession();
        if (nativeGeneration.current !== generation)
            throw new Error('SCOPE_RELOAD_SUPERSEDED');
        const scope = context.projects.find((row) => row.uid === project?.uid);
        if (!scope) throw new Error('SCOPE_RELOAD_TARGET_UNAVAILABLE');
        // An initial failed context has no trusted previous ETag. The fresh
        // read can initialize an unversioned native row; publication still
        // rejects any independently versioned cache row that differs.
        handleScopeCommitted(scope, expected ?? scope.scope_etag, context);
    };
    const handleScopeSettled = (scope: ScopeLifecycleScope) => {
        assertScopeSession();
        if (scope.archived_at) navigate('/projects');
        else navigate(0);
    };
    const lifecycleRecovery = (
        <ScopeLifecycleActions
            recoveryOnly
            scopeType="project"
            uid={routeUid}
            scopeEtag={lifecycleScope?.scope_etag ?? ''}
            archivedAt={lifecycleScope?.archived_at ?? null}
            labels={lifecycleLabels}
            onCommitted={handleScopeCommitted}
            onSettled={handleScopeSettled}
            onStale={handleScopeStale}
        />
    );
    const lifecycleControls = lifecycleScope ? (
        <ScopeLifecycleActions
            scopeType="project"
            uid={lifecycleScope.uid}
            scopeEtag={lifecycleScope.scope_etag}
            archivedAt={lifecycleScope.archived_at}
            labels={lifecycleLabels}
            onCommitted={handleScopeCommitted}
            onSettled={handleScopeSettled}
            onStale={handleScopeStale}
        />
    ) : plannerState.error ? (
        <div role="alert" className="mb-4 text-sm text-[var(--apricotText)]">
            <p>{plannerState.error}</p>
            <button
                type="button"
                onClick={() => void handleScopeStale().catch(() => undefined)}
            >
                {plannerText('Reload planner context')}
            </button>
        </div>
    ) : null;

    useEffect(() => {
        const store = useStore.getState().areasStore;
        if (store.hasLoaded || store.isLoading) return;
        const before = store.areas;
        const ownerUid = owner?.uid,
            timezone = owner?.timezone;
        const sameOwner = () =>
            getCurrentUser()?.uid === ownerUid &&
            getCurrentUser()?.timezone === timezone;
        store.setLoading(true);
        void readScopeDetailJson('areas')
            .then((data) => {
                if (!sameOwner()) return;
                const rows = data;
                if (!Array.isArray(rows)) throw new Error('SCOPE_LIST_INVALID');
                useStore.setState((state) => ({
                    areasStore: {
                        ...state.areasStore,
                        areas:
                            state.areasStore.areas === before
                                ? rows
                                : state.areasStore.areas,
                        hasLoaded:
                            state.areasStore.areas === before
                                ? true
                                : state.areasStore.hasLoaded,
                        isLoading: false,
                        isError: false,
                    },
                }));
            })
            .catch(() => {
                if (sameOwner())
                    useStore.setState((state) => ({
                        areasStore: {
                            ...state.areasStore,
                            isLoading: false,
                            isError: true,
                            hasLoaded: true,
                        },
                    }));
            });
    }, [areasStore, scopeIdentity]);

    useEffect(() => {
        if (hasCheckedAutoSuggest.current) return;
        hasCheckedAutoSuggest.current = true;
        const identity = scopeIdentity;
        void readScopeDetailJson('profile')
            .then((profile) => {
                if (pageMounted.current && currentIdentity.current === identity)
                    setAutoSuggestEnabled(
                        profile.features?.auto_suggest_next_actions_enabled ??
                            true
                    );
            })
            .catch(() => {
                if (pageMounted.current && currentIdentity.current === identity)
                    setAutoSuggestEnabled(true);
            });
    }, [scopeIdentity]);

    useEffect(() => {
        // Load persisted UI options (local or remote)
        const load = async () => {
            let localShow: boolean | undefined;
            try {
                const stored = localStorage.getItem(UI_OPTIONS_KEY);
                if (stored) {
                    const parsed = JSON.parse(stored);
                    if (typeof parsed.showMetrics === 'boolean') {
                        localShow = parsed.showMetrics;
                        setShowMetrics(parsed.showMetrics);
                    }
                }
            } catch {
                // ignore parse errors
            }

            try {
                const response = await fetch(getApiPath('profile'), {
                    credentials: 'include',
                });
                if (response.ok) {
                    const profile = await response.json();
                    if (
                        profile.ui_settings &&
                        typeof profile.ui_settings.project?.details
                            ?.showMetrics === 'boolean'
                    ) {
                        setShowMetrics(
                            profile.ui_settings.project.details.showMetrics
                        );
                        localStorage.setItem(
                            UI_OPTIONS_KEY,
                            JSON.stringify({
                                showMetrics:
                                    profile.ui_settings.project.details
                                        .showMetrics,
                            })
                        );
                    } else if (localShow === undefined) {
                        setShowMetrics(true);
                    }
                } else if (localShow === undefined) {
                    setShowMetrics(true);
                }
            } catch {
                if (localShow === undefined) setShowMetrics(true);
            }
        };
        load();
    }, [getApiPath]);

    const persistUiSettings = async (nextShowMetrics: boolean) => {
        try {
            localStorage.setItem(
                UI_OPTIONS_KEY,
                JSON.stringify({ showMetrics: nextShowMetrics })
            );
        } catch {
            // ignore storage errors
        }

        try {
            await fetch(getApiPath('profile/ui-settings'), {
                method: 'PUT',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    project: {
                        details: {
                            showMetrics: nextShowMetrics,
                        },
                    },
                }),
            });
        } catch {
            // ignore network errors
        }
    };

    const toggleMetrics = () => {
        setShowMetrics((prev) => {
            const next = !prev;
            persistUiSettings(next);
            return next;
        });
    };

    useEffect(() => {
        if (allProjects.length !== 0) return;
        const identity = scopeIdentity,
            generation = publicationGeneration.current;
        void readScopeDetailJson('projects')
            .then((data) => {
                if (
                    !pageMounted.current ||
                    currentIdentity.current !== identity ||
                    publicationGeneration.current !== generation
                )
                    return;
                const rows = data.projects ?? data;
                if (!Array.isArray(rows)) throw new Error('SCOPE_LIST_INVALID');
                setAllProjects(rows);
            })
            .catch(() => undefined);
    }, [allProjects.length, scopeIdentity]);

    useEffect(() => {
        const storedSort = localStorage.getItem('project_order_by');
        const defaultSort = 'status:inProgressFirst';
        if (!storedSort || storedSort === 'created_at:desc') {
            setOrderBy(defaultSort);
            localStorage.setItem('project_order_by', defaultSort);
        } else {
            setOrderBy(storedSort);
        }
    }, []);

    useEffect(() => {
        const generation = ++nativeGeneration.current;
        const identity = scopeIdentity;
        const isCurrent = () =>
            pageMounted.current &&
            currentIdentity.current === identity &&
            nativeGeneration.current === generation &&
            getCurrentUser()?.uid === owner?.uid &&
            getCurrentUser()?.timezone === owner?.timezone;
        nativeIdentity.current = null;
        setProject(null);
        if (!uidSlug) {
            setError(true);
            setLoading(false);
            return;
        }
        setLoading(true);
        setError(false);
        const loadProjectData = async () => {
            try {
                const projectData = (await readScopeDetailJson(
                    `project/${encodeURIComponent(uidSlug)}`
                )) as Project;
                if (!isCurrent()) return;
                if (projectData.uid !== routeUid)
                    throw new Error('SCOPE_REFETCH_UID_MISMATCH');
                nativeIdentity.current = identity;
                setProject(projectData);
                setTasks(
                    flattenTasks(projectData.tasks || projectData.Tasks || [])
                );
                const savedSort = localStorage.getItem('project_order_by');
                if (!savedSort && projectData.task_sort_order)
                    setOrderBy(projectData.task_sort_order);
                const fetchedNotes =
                    projectData.notes || projectData.Notes || [];
                setNotes(
                    fetchedNotes.map((note) =>
                        note.Tags && !note.tags
                            ? { ...note, tags: note.Tags }
                            : note
                    )
                );
            } catch {
                if (isCurrent()) setError(true);
            } finally {
                if (isCurrent()) setLoading(false);
            }
        };
        void loadProjectData();
        return () => {
            if (nativeGeneration.current === generation)
                nativeGeneration.current++;
        };
    }, [uidSlug, scopeIdentity]);

    useEffect(() => {
        if (
            project &&
            tasks.length === 0 &&
            !loading &&
            taskStatusFilter === 'active' &&
            autoSuggestEnabled
        ) {
            setShowAutoSuggestForm(true);
        } else {
            setShowAutoSuggestForm(false);
        }
    }, [project, tasks.length, loading, taskStatusFilter, autoSuggestEnabled]);

    const handleTaskCreate = async (
        taskName: string,
        schedule?: NewTaskScheduleDraft
    ) => {
        if (!project)
            throw new Error(
                plannerText('Cannot create task: Project is missing')
            );
        const newTask = await createTask({
            name: taskName,
            ...schedule,
            status: 0,
            project_uid: project.uid,
            completed_at: null,
        });
        setTasks((current) =>
            mergeTaskCreatePublication(current, newTask, 'back')
        );
        const taskLink = (
            <span>
                {t('task.created', 'Task')}{' '}
                <a
                    href={`/task/${newTask.uid}`}
                    className="text-inherit underline"
                >
                    {newTask.name}
                </a>{' '}
                {t('task.createdSuccessfully', 'created successfully!')}
            </span>
        );
        showSuccessToast(taskLink);
        await plannerState.reload().catch(() => undefined);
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

    const reloadProjectTaskList = async (
        expectedOwnerUid = getCurrentUser()?.uid
    ) => {
        const assertOwner = () => {
            if (getCurrentUser()?.uid !== expectedOwnerUid)
                throw new Error('TASK_INGRESS_OWNER_CHANGED');
        };
        assertOwner();
        if (!uidSlug) throw new Error('PROJECT_ROUTE_REQUIRED');
        const row = await readScopeDetailJson(
            `project/${encodeURIComponent(uidSlug)}`
        );
        assertOwner();
        setProject(row);
        setTasks(flattenTasks(row.tasks || row.Tasks || []));
    };
    const reloadPlannerContext = plannerState.reload;
    const publishTaskIngress = (fresh: Task) => {
        if (
            !fresh.parent_task_uid &&
            !fresh.parent_task_id &&
            (fresh.project_id ?? null) !== (project?.id ?? null)
        )
            setTasks((current) =>
                current.filter((row) => row.uid !== fresh.uid)
            );
        else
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
    };
    const taskIngress = useTaskIngressOwnerRecovery({
        fetchTask: fetchTaskByUid,
        reloadPlannerContext,
        reloadList: reloadProjectTaskList,
        publish: publishTaskIngress,
    });
    const handleTaskUpdate = async (incoming: Task) => {
        if (taskIngress.disabled)
            throw new Error('TASK_INGRESS_RELOAD_REQUIRED');
        const displayed = tasks.find((row) => row.uid === incoming.uid);
        if (!displayed) throw new Error('DISPLAYED_TASK_REQUIRED');
        try {
            const saved = await commitTaskIngress(displayed, incoming);
            if (!saved) return;
            publishTaskIngress(saved);
            await reloadPlannerContext().catch(() => undefined);
        } catch (caught) {
            const outcome = await taskIngress.recover(caught, incoming.uid!);
            if (outcome === 'committed') return;
            if (outcome === 'conflict')
                throw new Error(
                    plannerText(
                        'Task changed. Fresh task, planner context, and Project list loaded; review it and choose again.'
                    )
                );
            throw caught;
        }
    };

    const handleTaskCompletionToggle = (updatedTask: Task) => {
        if (!updatedTask.id) return;
        setTasks((prev) =>
            prev.map((task) =>
                task.id === updatedTask.id
                    ? {
                          ...task,
                          ...updatedTask,
                          subtasks: updatedTask.subtasks || task.subtasks || [],
                      }
                    : task
            )
        );
    };
    const handleSaveProject = async (
        current: Project | null,
        updatedProject: Project,
        onStale: (caught: unknown) => Promise<void>
    ): Promise<Project | null> => {
        if (!updatedProject.uid || !current) return null;
        const mutation = captureProjectMutation();
        try {
            return await updateProject(
                current,
                updatedProject,
                onStale,
                async (saved) => {
                    const rows = mutation.publish(saved),
                        published = rows.find((row) => row.uid === saved.uid);
                    setProject((previous) =>
                        previous?.uid === saved.uid &&
                        previous.scope_etag === project?.scope_etag
                            ? (published ?? previous)
                            : previous
                    );
                }
            );
        } catch (error) {
            if (error instanceof ScopePreviewCancelled) return null;
            throw error;
        }
    };

    const handleCreateNextAction = async (
        projectUid: string,
        actionDescription: string
    ) => {
        const newTask = await createTask({
            name: actionDescription,
            status: 0,
            project_uid: projectUid,
            priority: 0,
            completed_at: null,
        });
        setTasks((current) =>
            mergeTaskCreatePublication(current, newTask, 'back')
        );
        setShowAutoSuggestForm(false);
        const taskLink = (
            <span>
                {t('task.created', 'Task')}{' '}
                <a
                    href={`/task/${newTask.uid}`}
                    className="text-inherit underline"
                >
                    {newTask.name}
                </a>{' '}
                {t('task.createdSuccessfully', 'created successfully!')}
            </span>
        );
        showSuccessToast(taskLink);
    };

    const handleSkipNextAction = () => setShowAutoSuggestForm(false);

    const handleTaskStatusFilterChange = (
        status: 'all' | 'active' | 'completed'
    ) => {
        setTaskStatusFilter(status);
        localStorage.setItem('project_task_status_filter', status);
    };

    const handleSortChange = (newOrderBy: string) => {
        setOrderBy(newOrderBy);
        localStorage.setItem('project_order_by', newOrderBy);
    };

    const handleEditNote = async (note: Note) => {
        try {
            const response = await fetch(getApiPath(`note/${note.uid}`), {
                credentials: 'include',
                headers: { Accept: 'application/json' },
            });
            if (response.ok) {
                const fullNote = await response.json();
                setSelectedNote(fullNote);
            } else {
                setSelectedNote(note);
            }
        } catch (error) {
            console.error('Error fetching note details:', error);
            setSelectedNote(note);
        }
        setIsNoteModalOpen(true);
    };

    const handleDeleteNote = async (noteIdentifier: string) => {
        await apiDeleteNote(noteIdentifier);
        setNotes(
            notes.filter((n) => {
                const currentIdentifier =
                    n.uid ?? (n.id !== undefined ? String(n.id) : undefined);
                return currentIdentifier !== noteIdentifier;
            })
        );
        const globalNotes = useStore.getState().notesStore.notes;
        useStore.getState().notesStore.setNotes(
            globalNotes.filter((note) => {
                const currentIdentifier =
                    note.uid ??
                    (note.id !== undefined ? String(note.id) : undefined);
                return currentIdentifier !== noteIdentifier;
            })
        );
        setNoteToDelete(null);
        setIsConfirmDialogOpen(false);
    };

    const handleSaveNote = async (noteData: Note) => {
        try {
            let savedNote: Note;
            const noteIdentifier =
                noteData.uid ??
                (noteData.id !== undefined ? String(noteData.id) : null);
            let isUpdate = false;
            if (noteIdentifier) {
                savedNote = await updateNote(noteIdentifier, noteData);
                isUpdate = true;
            } else {
                savedNote = await createNote(noteData);
            }
            if ((savedNote as any).Tags && !(savedNote as any).tags) {
                (savedNote as any).tags = (savedNote as any).Tags;
            }
            const savedNoteProjectId = savedNote.project_id ?? null;
            const currentProjectId = project?.id ?? null;
            if (savedNote.id && savedNoteProjectId !== currentProjectId) {
                setNotes(notes.filter((n) => n.id !== savedNote.id));
                const globalNotes = useStore.getState().notesStore.notes;
                useStore
                    .getState()
                    .notesStore.setNotes(
                        globalNotes.map((note) =>
                            note.uid === savedNote.uid ? savedNote : note
                        )
                    );
            } else if (isUpdate) {
                const savedIdentifier =
                    savedNote.uid ??
                    (savedNote.id !== undefined ? String(savedNote.id) : null);
                setNotes(
                    notes.map((n) => {
                        const currentIdentifier =
                            n.uid ??
                            (n.id !== undefined ? String(n.id) : undefined);
                        return currentIdentifier === savedIdentifier
                            ? savedNote
                            : n;
                    })
                );
                const globalNotes = useStore.getState().notesStore.notes;
                useStore
                    .getState()
                    .notesStore.setNotes(
                        globalNotes.map((note) =>
                            note.uid === savedNote.uid ? savedNote : note
                        )
                    );
            } else {
                setNotes([savedNote, ...notes]);
                const globalNotes = useStore.getState().notesStore.notes;
                useStore
                    .getState()
                    .notesStore.setNotes([savedNote, ...globalNotes]);
            }
            setIsNoteModalOpen(false);
            setSelectedNote(null);
        } catch {
            // silent
        }
    };

    const displayTasks = useMemo(() => {
        let filteredTasks = tasks.filter((t) =>
            matchesProjectStatus(t, taskStatusFilter)
        );
        if (taskSearchQuery.trim()) {
            const query = taskSearchQuery.toLowerCase();
            filteredTasks = filteredTasks.filter(
                (task) =>
                    task.name.toLowerCase().includes(query) ||
                    task.original_name?.toLowerCase().includes(query) ||
                    task.note?.toLowerCase().includes(query)
            );
        }
        const getStatusRank = (status: Task['status']) => {
            if (status === 'in_progress' || status === 1) return 0;
            if (status === 'open' || status === 'not_started' || status === 0)
                return 1;
            if (status === 'waiting' || status === 4) return 2;
            if (status === 'done' || status === 2) return 3;
            if (status === 'archived' || status === 3) return 4;
            return 5;
        };
        return [...filteredTasks].sort((a, b) => {
            if (orderBy === 'status:inProgressFirst') {
                const rankA = getStatusRank(a.status);
                const rankB = getStatusRank(b.status);
                if (rankA !== rankB) return rankA - rankB;
                const dueA = a.due_date
                    ? new Date(a.due_date).getTime()
                    : Number.MAX_SAFE_INTEGER;
                const dueB = b.due_date
                    ? new Date(b.due_date).getTime()
                    : Number.MAX_SAFE_INTEGER;
                if (dueA !== dueB) return dueA - dueB;
                return (a.id || 0) - (b.id || 0);
            }
            const [field, direction] = orderBy.split(':');
            const isAsc = direction === 'asc';
            const compare = (valueA: any, valueB: any) => {
                if (valueA < valueB) return isAsc ? -1 : 1;
                if (valueA > valueB) return isAsc ? 1 : -1;
                return 0;
            };
            switch (field) {
                case 'name':
                    return compare(
                        a.name?.toLowerCase() || '',
                        b.name?.toLowerCase() || ''
                    );
                case 'due_date':
                    return compare(
                        a.due_date ? new Date(a.due_date).getTime() : 0,
                        b.due_date ? new Date(b.due_date).getTime() : 0
                    );
                case 'priority': {
                    const priorityMap = { high: 2, medium: 1, low: 0 };
                    const valueA =
                        typeof a.priority === 'string'
                            ? priorityMap[a.priority] || 0
                            : a.priority || 0;
                    const valueB =
                        typeof b.priority === 'string'
                            ? priorityMap[b.priority] || 0
                            : b.priority || 0;
                    return compare(valueA, valueB);
                }
                case 'status':
                    return compare(
                        typeof a.status === 'string' ? a.status : a.status || 0,
                        typeof b.status === 'string' ? b.status : b.status || 0
                    );
                case 'created_at':
                default:
                    return compare(
                        a.created_at ? new Date(a.created_at).getTime() : 0,
                        b.created_at ? new Date(b.created_at).getTime() : 0
                    );
            }
        });
    }, [tasks, taskStatusFilter, orderBy, taskSearchQuery]);

    const week = useTaskWeek(
        plannerContext,
        activeTab === 'tasks' &&
            !project?.archived_at &&
            tasks.some((t) => matchesProjectStatus(t, 'active'))
    );
    const taskContext = week.context ?? plannerContext;
    const timezone = taskContext?.settings.timezone || owner?.timezone || 'UTC';
    const now = useScheduleBoundaryClock(
        timezone,
        taskContext?.blocks ?? []
    ).getTime();
    const metrics = useProjectMetrics(tasks, timezone, now, taskContext);
    const { taskStats } = metrics;

    const getStatusIcon = (status: string) => {
        switch (status) {
            case 'not_started':
                return (
                    <EllipsisHorizontalCircleIcon className="h-3 w-3 text-gray-500 flex-shrink-0 mt-0.5" />
                );
            case 'planned':
                return (
                    <ClipboardDocumentListIcon className="h-3 w-3 text-blue-500 flex-shrink-0 mt-0.5" />
                );
            case 'in_progress':
                return (
                    <PlayIcon className="h-3 w-3 text-[var(--accent)] flex-shrink-0 mt-0.5" />
                );
            case 'waiting':
                return (
                    <ClockIcon className="h-3 w-3 text-[var(--apricotText)] flex-shrink-0 mt-0.5" />
                );
            case 'done':
                return (
                    <CheckCircleIcon className="h-3 w-3 text-[var(--accent)] flex-shrink-0 mt-0.5" />
                );
            case 'cancelled':
                return (
                    <XCircleIcon className="h-3 w-3 text-[var(--muted)] flex-shrink-0 mt-0.5" />
                );
            default:
                return (
                    <EllipsisHorizontalCircleIcon className="h-3 w-3 text-white/70 flex-shrink-0 mt-0.5" />
                );
        }
    };

    if (loading)
        return (
            <>
                {lifecycleRecovery}
                <LoadingSpinner message="Loading project details..." />
            </>
        );
    if (error)
        return (
            <>
                {lifecycleRecovery}
                <div className="flex items-center justify-center h-screen bg-gray-100 dark:bg-gray-900">
                    <div className="text-[var(--apricotText)] text-lg">
                        {plannerText('Failed to load project details.')}
                    </div>
                </div>
            </>
        );
    if (!project)
        return (
            <>
                {lifecycleRecovery}
                <div className="flex items-center justify-center h-screen bg-gray-100 dark:bg-gray-900">
                    <div className="text-[var(--apricotText)] text-lg">
                        {plannerText('Project not found.')}
                    </div>
                </div>
            </>
        );

    const renderStatusFilter = () => (
        <div className="space-y-3">
            <div>
                <div className="px-3 py-2 text-xs font-bold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/50 border-t border-b border-gray-200 dark:border-gray-700">
                    {t('tasks.show', 'Show')}
                </div>
                <div className="py-1 space-y-1">
                    {[
                        { key: 'active', label: t('tasks.open', 'Open') },
                        { key: 'all', label: t('tasks.all', 'All') },
                        {
                            key: 'completed',
                            label: t('tasks.completed', 'Completed'),
                        },
                    ].map((opt) => {
                        const isActive = taskStatusFilter === opt.key;
                        return (
                            <button
                                key={opt.key}
                                type="button"
                                onClick={() =>
                                    handleTaskStatusFilterChange(
                                        opt.key as
                                            | 'all'
                                            | 'active'
                                            | 'completed'
                                    )
                                }
                                className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between ${
                                    isActive
                                        ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
                                        : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                                }`}
                            >
                                <span>{opt.label}</span>
                                {isActive && <CheckIcon className="h-4 w-4" />}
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
                            label: t('tasks.ascending', 'Ascending'),
                        },
                        {
                            key: 'desc',
                            label: t('tasks.descending', 'Descending'),
                        },
                    ].map((dir) => {
                        const currentDirection = orderBy.split(':')[1] || 'asc';
                        const isActive = currentDirection === dir.key;
                        return (
                            <button
                                key={dir.key}
                                onClick={() => {
                                    const [field] = orderBy.split(':');
                                    const newOrderBy = `${field}:${dir.key}`;
                                    handleSortChange(newOrderBy);
                                }}
                                className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between ${
                                    isActive
                                        ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400'
                                        : 'text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                                }`}
                            >
                                <span>{dir.label}</span>
                                {isActive && <CheckIcon className="h-4 w-4" />}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );

    const detailContent = (
        <div className="lp-detail lp-project-detail">
            {lifecycleControls}
            <ProjectBanner
                project={project}
                areas={areas}
                t={t}
                getStatusIcon={getStatusIcon}
                onEditClick={openModal}
                onShareClick={() => setIsShareModalOpen(true)}
            />

            <div className="w-full">
                <div className="w-full">
                    <div className="mb-4">
                        <div className="lp-detail-tools">
                            <div className="lp-switch lp-detail-tabs">
                                <button
                                    aria-pressed={activeTab === 'tasks'}
                                    onClick={() => setActiveTab('tasks')}
                                    className={`flex items-center space-x-1 sm:space-x-2 text-xs sm:text-sm font-medium transition-colors ${
                                        activeTab === 'tasks'
                                            ? 'text-gray-900 dark:text-gray-100'
                                            : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                                    }`}
                                >
                                    <span>{t('sidebar.tasks', 'Tasks')}</span>
                                    {displayTasks.length > 0 && (
                                        <span className="ml-1 sm:ml-2 px-1.5 sm:px-2 py-0.5 text-xs bg-gray-200 dark:bg-gray-600 rounded-full">
                                            {displayTasks.length}
                                        </span>
                                    )}
                                </button>
                                <button
                                    aria-pressed={activeTab === 'notes'}
                                    onClick={() => setActiveTab('notes')}
                                    className={`flex items-center space-x-1 sm:space-x-2 text-xs sm:text-sm font-medium transition-colors ${
                                        activeTab === 'notes'
                                            ? 'text-gray-900 dark:text-gray-100'
                                            : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                                    }`}
                                >
                                    <span>{t('sidebar.notes', 'Notes')}</span>
                                    {notes.length > 0 && (
                                        <span className="ml-1 sm:ml-2 px-1.5 sm:px-2 py-0.5 text-xs bg-gray-200 dark:bg-gray-600 rounded-full">
                                            {notes.length}
                                        </span>
                                    )}
                                </button>
                            </div>

                            {activeTab === 'tasks' && (
                                <div className="flex items-center justify-end gap-2 sm:gap-4">
                                    <button
                                        onClick={toggleMetrics}
                                        className={`flex items-center transition-all duration-300 focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset rounded-lg p-1.5 sm:p-2 ${
                                            showMetrics
                                                ? 'bg-blue-100 dark:bg-blue-900/30 shadow-sm'
                                                : 'bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700'
                                        }`}
                                        aria-pressed={showMetrics}
                                        aria-label={
                                            showMetrics
                                                ? t(
                                                      'projects.hideMetrics',
                                                      'Hide metrics'
                                                  )
                                                : t(
                                                      'projects.showMetrics',
                                                      'Show metrics'
                                                  )
                                        }
                                        title={
                                            showMetrics
                                                ? t(
                                                      'projects.hideMetrics',
                                                      'Hide metrics'
                                                  )
                                                : t(
                                                      'projects.showMetrics',
                                                      'Show metrics'
                                                  )
                                        }
                                    >
                                        <ChartBarIcon
                                            className={`h-4 w-4 sm:h-5 sm:w-5 ${
                                                showMetrics
                                                    ? 'text-blue-600 dark:text-blue-200'
                                                    : 'text-gray-600 dark:text-gray-200'
                                            }`}
                                        />
                                    </button>
                                    {userSettingsStore?.aiAssistantEnabled && (
                                        <button
                                            onClick={() =>
                                                aiInsightsRef.current?.activate()
                                            }
                                            className={`flex items-center transition-all duration-300 focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset rounded-lg p-1.5 sm:p-2 ${
                                                aiInsightsActive
                                                    ? 'bg-blue-100 dark:bg-blue-900/40'
                                                    : 'bg-gray-100 dark:bg-gray-800 hover:bg-blue-50 dark:hover:bg-blue-900/30'
                                            }`}
                                            aria-pressed={aiInsightsActive}
                                            aria-label={t(
                                                'aiAssistant.projectInsightsTitle',
                                                'AI Insights'
                                            )}
                                            title={t(
                                                'aiAssistant.projectInsightsTitle',
                                                'AI Insights'
                                            )}
                                        >
                                            <SparklesIcon
                                                className={`h-4 w-4 sm:h-5 sm:w-5 ${
                                                    aiInsightsActive
                                                        ? 'text-blue-600 dark:text-blue-300'
                                                        : 'text-gray-600 dark:text-gray-200'
                                                }`}
                                            />
                                        </button>
                                    )}
                                    <button
                                        onClick={() =>
                                            setIsSearchExpanded((v) => !v)
                                        }
                                        className={`flex items-center transition-all duration-300 focus:outline-none focus:ring-0 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset rounded-lg p-1.5 sm:p-2 ${
                                            isSearchExpanded
                                                ? 'bg-blue-50/70 dark:bg-blue-900/20'
                                                : 'bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700'
                                        }`}
                                        aria-expanded={isSearchExpanded}
                                        aria-label={
                                            isSearchExpanded
                                                ? plannerText(
                                                      'Collapse search panel'
                                                  )
                                                : plannerText(
                                                      'Show search input'
                                                  )
                                        }
                                    >
                                        <MagnifyingGlassIcon className="h-4 w-4 sm:h-5 sm:w-5 text-gray-600 dark:text-gray-200" />
                                    </button>
                                    <IconSortDropdown
                                        options={sortOptions}
                                        value={orderBy}
                                        onChange={handleSortChange}
                                        ariaLabel={t(
                                            'projects.sortTasks',
                                            'Sort tasks'
                                        )}
                                        title={t(
                                            'projects.sortTasks',
                                            'Sort tasks'
                                        )}
                                        dropdownLabel={t(
                                            'tasks.sortBy',
                                            'Sort by'
                                        )}
                                        footerContent={renderStatusFilter()}
                                    />
                                </div>
                            )}
                        </div>
                    </div>

                    {activeTab === 'tasks' && (
                        <>
                            <div className="mb-2">
                                {plannerContext && project.uid && (
                                    <Relations
                                        kind="project"
                                        context={plannerContext}
                                        uid={project.uid}
                                        refresh={plannerState.reload}
                                    />
                                )}
                                {userSettingsStore?.aiAssistantEnabled && (
                                    <ProjectAIInsights
                                        ref={aiInsightsRef}
                                        project={project}
                                        taskStats={taskStats}
                                        onActiveChange={setAiInsightsActive}
                                    />
                                )}
                            </div>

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
                                        placeholder={t(
                                            'tasks.searchPlaceholder',
                                            'Search tasks...'
                                        )}
                                        value={taskSearchQuery}
                                        onChange={(e) =>
                                            setTaskSearchQuery(e.target.value)
                                        }
                                        className="w-full bg-transparent border-none focus:ring-0 focus:outline-none dark:text-white"
                                    />
                                </div>
                            </div>

                            <div className="lp-project-layout grid grid-cols-1 xl:grid-cols-3 gap-6 items-start transition-all duration-300">
                                <div
                                    className={`flex min-w-0 justify-center transition-all duration-300 relative z-10 ${
                                        showMetrics
                                            ? 'xl:col-span-2 translate-x-0'
                                            : 'xl:col-span-3 translate-x-0'
                                    }`}
                                >
                                    <div className="w-full max-w-5xl">
                                        <ProjectTasksSection
                                            key={project.uid}
                                            refresh={reloadPlannerContext}
                                            taskContext={taskContext}
                                            now={now}
                                            stateDisabled={taskIngress.disabled}
                                            stateReloadUid={
                                                taskIngress.reloadUid
                                            }
                                            onStateReload={taskIngress.reload}
                                            project={project}
                                            displayTasks={displayTasks}
                                            showAutoSuggestForm={
                                                showAutoSuggestForm
                                            }
                                            onAddNextAction={
                                                handleCreateNextAction
                                            }
                                            onDismissNextAction={
                                                handleSkipNextAction
                                            }
                                            onTaskCreate={handleTaskCreate}
                                            plannerContext={plannerContext}
                                            plannerReady={
                                                plannerContext !== null
                                            }
                                            onTaskUpdate={handleTaskUpdate}
                                            onTaskCommitted={
                                                handleTaskCommitted
                                            }
                                            onTaskCompletionToggle={
                                                handleTaskCompletionToggle
                                            }
                                            onToggleToday={undefined}
                                            allProjects={allProjects}
                                            showCompleted={
                                                taskStatusFilter !== 'active'
                                            }
                                            taskSearchQuery={taskSearchQuery}
                                            t={t}
                                        />
                                    </div>
                                </div>

                                <div className="xl:col-span-1">
                                    <div
                                        className={`transition-all duration-300 ease-in-out ${
                                            showMetrics
                                                ? 'opacity-100 translate-x-0'
                                                : 'hidden'
                                        }`}
                                        style={{ overflow: 'hidden' }}
                                        aria-hidden={!showMetrics}
                                    >
                                        <ProjectInsightsPanel
                                            {...metrics}
                                            context={taskContext}
                                        />
                                    </div>
                                </div>
                            </div>
                        </>
                    )}

                    {activeTab === 'notes' && project && (
                        <ProjectNotesSection
                            project={project}
                            notes={notes}
                            t={t}
                            onCreateNote={() => {
                                setSelectedNote({
                                    title: '',
                                    content: '',
                                    tags: [],
                                    project: {
                                        id: project.id!,
                                        name: project.name,
                                        uid: project.uid,
                                    },
                                    project_uid: project.uid,
                                });
                                setIsNoteModalOpen(true);
                            }}
                            onEditNote={handleEditNote}
                            onDeleteNote={(note) => {
                                setNoteToDelete(note);
                                setIsConfirmDialogOpen(true);
                            }}
                        />
                    )}

                    <ProjectModal
                        isOpen={isModalOpen}
                        onClose={closeModal}
                        onSave={handleSaveProject}
                        project={project}
                        areas={areas}
                    />

                    {isShareModalOpen && (
                        <ProjectShareModal
                            isOpen={isShareModalOpen}
                            onClose={() => setIsShareModalOpen(false)}
                            project={project}
                        />
                    )}

                    <NoteModal
                        isOpen={isNoteModalOpen}
                        onClose={() => {
                            setIsNoteModalOpen(false);
                            setSelectedNote(null);
                        }}
                        onSave={handleSaveNote}
                        note={selectedNote}
                        projects={allProjects}
                    />

                    {isConfirmDialogOpen && noteToDelete && (
                        <ConfirmDialog
                            title={t('modals.deleteNote.title')}
                            message={`Are you sure you want to delete the note "${noteToDelete.title}"?`}
                            onConfirm={() => {
                                const identifier =
                                    noteToDelete?.uid ??
                                    (noteToDelete?.id !== undefined
                                        ? String(noteToDelete.id)
                                        : null);
                                if (identifier) handleDeleteNote(identifier);
                            }}
                            onCancel={() => {
                                setIsConfirmDialogOpen(false);
                                setNoteToDelete(null);
                            }}
                        />
                    )}
                </div>
            </div>
        </div>
    );
    return (
        <>
            {lifecycleRecovery}
            {detailContent}
        </>
    );
};

export default ProjectDetails;

import { ParentPath } from '../Task/ParentPath';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, {
    useEffect,
    useState,
    useCallback,
    useLayoutEffect,
    useRef,
} from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PencilIcon, FlagIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useStore, useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from '../Task/TaskEstimateCard';
import { Area } from '../../entities/Area';
import { Goal } from '../../entities/Goal';
import { Project } from '../../entities/Project';
import { Task } from '../../entities/Task';
import {
    updateArea,
    upsertAreasByUid,
    type AreaSaveDraft,
} from '../../utils/areasService';
import AreaModal from './AreaModal';
import TaskList from '../Task/TaskList';
import { createGoalUrl } from '../../utils/slugUtils';

import ScopeLifecycleActions, {
    type ScopeLifecycleScope,
} from '../Scope/ScopeLifecycleActions';
import { scopeLifecycleLabels } from '../Scope/ScopeBlockerList';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import type {
    PlannerContextEnvelope,
    PlannerAreaScope,
} from '../../entities/PlannerContext';
import { getCurrentUser } from '../../utils/userUtils';
import { getDefaultHeaders } from '../../utils/authUtils';
import { PlannerHttpError } from '../../utils/plannerService';
import { getApiPath } from '../../config/paths';
import { extractUidFromSlug } from '../../utils/slugUtils';
import {
    ScopePreviewCancelled,
    withMountedScopeOwner,
} from '../../utils/scopePlannerAdapter';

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

const STATUS_COLORS: Record<string, string> = {
    active: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300',
    achieved:
        'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
    paused: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300',
    dropped: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-400',
};

const AreaDetails: React.FC = () => {
    usePlannerLanguage();

    const areaRouteMounted = useRef(true);
    useEffect(() => {
        areaRouteMounted.current = true;
        return () => {
            areaRouteMounted.current = false;
        };
    }, []);
    const { t } = useTranslation();
    const { uidSlug } = useParams<{ uidSlug: string }>();
    const navigate = useNavigate();

    const areasStore = useStore((state: any) => state.areasStore);
    const projectsStore = useStore((state: any) => state.projectsStore);
    const tasksStore = useStore((state: any) => state.tasksStore);
    const goalsStore = useStore((state: any) => state.goalsStore);

    const [area, setArea, publishArea] = useTaskProjection<Area | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isError, setIsError] = useState(false);
    const [areaTasks, setAreaTasks, publishAreaTasks] = useTaskProjection<
        Task[]
    >([]);
    const [loadingTasks, setLoadingTasks] = useState(false);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [areaMutationError, setAreaMutationError] = useState<string | null>(
        null
    );

    const owner = getCurrentUser();
    const areaUid = extractUidFromSlug(uidSlug ?? '');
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
        nativeIdentity.current === scopeIdentity && area?.uid
            ? {
                  type: 'area',
                  uid: area.uid,
                  archived: Boolean(area.archived_at),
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
    const reloadPlannerContext = async () => plannerState.reload();
    const mutationArea = area?.uid
        ? (plannerContext?.areas.find((row) => row.uid === area.uid) as
              | Area
              | undefined)
        : undefined;
    const mutationGoals = (plannerContext?.goals ?? []) as Goal[];
    const [editMutationSnapshot, setEditMutationSnapshot] = useState<{
        area: Area;
        goals: Goal[];
    } | null>(null);
    const editModalWasOpen = useRef(false),
        editMutationCasRef = useRef<{ area: Area; goals: Goal[] } | null>(null);
    useEffect(() => {
        if (!isEditModalOpen) {
            editModalWasOpen.current = false;
            editMutationCasRef.current = null;
            setEditMutationSnapshot(null);
            return;
        }
        if (editModalWasOpen.current || !mutationArea) return;
        const snapshot = {
            area: structuredClone(mutationArea),
            goals: structuredClone(mutationGoals),
        };
        editMutationCasRef.current = snapshot;
        setEditMutationSnapshot(snapshot);
        editModalWasOpen.current = true;
    }, [isEditModalOpen, mutationArea, mutationGoals]);
    const reconcileEditArea = async () => {
        if (!owner?.uid) throw new Error('SCOPE_OWNER_REQUIRED');
        await withMountedScopeOwner(owner.uid, areaRouteMounted, async () => {
            const next = await plannerState.reload(),
                previous = editMutationCasRef.current;
            if (!previous) throw new Error('DISPLAYED_AREA_SNAPSHOT_REQUIRED');
            const canonical = next.areas.find(
                (row) => row.uid === previous.area.uid
            ) as Area | undefined;
            if (!canonical?.scope_etag) throw new Error('AREA_REFETCH_MISSING');
            editMutationCasRef.current = {
                area: structuredClone(canonical),
                goals: structuredClone(next.goals as Goal[]),
            };
        });
    };
    const liveContext = useRef(plannerContext);
    liveContext.current = plannerContext;
    const lifecycleScope =
        plannerContext?.areas.find((row) => row.uid === area?.uid) ?? null;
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
        const updated = canonicalContext.areas.find(
            (row) => row.uid === scope.uid
        );
        if (
            !updated ||
            updated.scope_etag !== scope.scope_etag ||
            scope.uid !== areaUid ||
            canonicalContext.settings.timezone !== owner?.timezone
        )
            throw new Error('SCOPE_PUBLICATION_CONTEXT_INVALID');
        const visible = liveContext.current?.areas.find(
            (row) => row.uid === scope.uid
        );
        if (
            visible &&
            visible.scope_etag !== expectedEtag &&
            visible.scope_etag !== scope.scope_etag
        )
            throw new Error('SCOPE_CLIENT_CAS_FAILED');
        publishArea((current) => {
            assertScopeSession();
            if (
                current &&
                (current.uid !== scope.uid ||
                    (current.scope_etag &&
                        current.scope_etag !== expectedEtag &&
                        current.scope_etag !== scope.scope_etag))
            )
                throw new Error('SCOPE_CLIENT_CAS_FAILED');
            const store = useStore.getState().areasStore;
            const targets = store.areas.filter((row) => row.uid === scope.uid);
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
            const canonical = updated as PlannerAreaScope;
            const merge = (row: Area | null): Area => ({
                ...row,
                ...canonical,
                description: canonical.description ?? undefined,
                color: canonical.color ?? undefined,
            });
            const next = merge(current ?? targets[0] ?? null);
            store.setAreas(
                canonical.archived_at
                    ? store.areas.filter((row) => row.uid !== scope.uid)
                    : targets.length
                      ? store.areas.map((row) =>
                            row.uid === scope.uid ? merge(row) : row
                        )
                      : [...store.areas, next]
            );
            nativeIdentity.current = scopeIdentity;
            nativeGeneration.current++;
            publicationGeneration.current++;
            setVerifiedContext({
                identity: scopeIdentity,
                base: plannerState.context,
                context: canonicalContext,
            });
            setIsError(false);
            setIsLoading(false);
            setLoadingTasks(false);
            return next;
        });
    };
    const handleScopeStale = async () => {
        assertScopeSession();
        const expected =
            liveContext.current?.areas.find((row) => row.uid === area?.uid)
                ?.scope_etag ?? area?.scope_etag;
        const generation = nativeGeneration.current;
        const context = await plannerState.reload();
        assertScopeSession();
        if (nativeGeneration.current !== generation)
            throw new Error('SCOPE_RELOAD_SUPERSEDED');
        const scope = context.areas.find((row) => row.uid === area?.uid);
        if (!scope) throw new Error('SCOPE_RELOAD_TARGET_UNAVAILABLE');
        // An initial failed context has no trusted previous ETag. The fresh
        // read can initialize an unversioned native row; publication still
        // rejects any independently versioned cache row that differs.
        handleScopeCommitted(scope, expected ?? scope.scope_etag, context);
    };
    const handleScopeSettled = (scope: ScopeLifecycleScope) => {
        assertScopeSession();
        if (scope.archived_at) navigate('/areas');
        else navigate(0);
    };
    const lifecycleRecovery = (
        <ScopeLifecycleActions
            recoveryOnly
            scopeType="area"
            uid={areaUid}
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
            scopeType="area"
            uid={lifecycleScope.uid}
            scopeEtag={lifecycleScope.scope_etag}
            archivedAt={lifecycleScope.archived_at}
            labels={lifecycleLabels}
            onCommitted={handleScopeCommitted}
            onSettled={handleScopeSettled}
            onStale={handleScopeStale}
        />
    ) : plannerState.error ? (
        <div role="alert" className="mb-4 text-sm text-red-600">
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
        const store = useStore.getState().projectsStore;
        if (store.hasLoaded || store.isLoading) return;
        const before = store.projects;
        const ownerUid = owner?.uid,
            timezone = owner?.timezone;
        const sameOwner = () =>
            getCurrentUser()?.uid === ownerUid &&
            getCurrentUser()?.timezone === timezone;
        store.setLoading(true);
        void readScopeDetailJson('projects')
            .then((data) => {
                if (!sameOwner()) return;
                const rows = data.projects ?? data;
                if (!Array.isArray(rows)) throw new Error('SCOPE_LIST_INVALID');
                useStore.setState((state) => ({
                    projectsStore: {
                        ...state.projectsStore,
                        projects:
                            state.projectsStore.projects === before
                                ? rows
                                : state.projectsStore.projects,
                        hasLoaded:
                            state.projectsStore.projects === before
                                ? true
                                : state.projectsStore.hasLoaded,
                        isLoading: false,
                        isError: false,
                    },
                }));
            })
            .catch(() => {
                if (sameOwner())
                    useStore.setState((state) => ({
                        projectsStore: {
                            ...state.projectsStore,
                            isLoading: false,
                            isError: true,
                            hasLoaded: true,
                        },
                    }));
            });
    }, [projectsStore, scopeIdentity]);

    useEffect(() => {
        const store = useStore.getState().goalsStore;
        if (store.hasLoaded || store.isLoading) return;
        const before = store.goals;
        const ownerUid = owner?.uid,
            timezone = owner?.timezone;
        const sameOwner = () =>
            getCurrentUser()?.uid === ownerUid &&
            getCurrentUser()?.timezone === timezone;
        store.setLoading(true);
        void readScopeDetailJson('goals')
            .then((data) => {
                if (!sameOwner()) return;
                const rows = data.goals;
                if (!Array.isArray(rows)) throw new Error('SCOPE_LIST_INVALID');
                useStore.setState((state) => ({
                    goalsStore: {
                        ...state.goalsStore,
                        goals:
                            state.goalsStore.goals === before
                                ? rows
                                : state.goalsStore.goals,
                        hasLoaded:
                            state.goalsStore.goals === before
                                ? true
                                : state.goalsStore.hasLoaded,
                        isLoading: false,
                        isError: false,
                    },
                }));
            })
            .catch(() => {
                if (sameOwner())
                    useStore.setState((state) => ({
                        goalsStore: {
                            ...state.goalsStore,
                            isLoading: false,
                            isError: true,
                            hasLoaded: true,
                        },
                    }));
            });
    }, [goalsStore, scopeIdentity]);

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
        setArea(null);
        if (!areaUid) {
            setIsError(true);
            setIsLoading(false);
            return;
        }
        setIsLoading(true);
        setIsError(false);
        const load = async () => {
            try {
                const data = (await readScopeDetailJson(
                    `areas/${encodeURIComponent(areaUid)}`
                )) as Area;
                if (!isCurrent()) return;
                if (data.uid !== areaUid)
                    throw new Error('SCOPE_REFETCH_UID_MISMATCH');
                nativeIdentity.current = identity;
                setArea(data);
            } catch {
                if (isCurrent()) setIsError(true);
            } finally {
                if (isCurrent()) setIsLoading(false);
            }
        };
        void load();
        return () => {
            if (nativeGeneration.current === generation)
                nativeGeneration.current++;
        };
    }, [areaUid, scopeIdentity]);

    const loadAreaTasks = useCallback(async () => {
        if (!area?.uid) return;
        const identity = scopeIdentity,
            generation = publicationGeneration.current;
        const isCurrent = () =>
            pageMounted.current &&
            currentIdentity.current === identity &&
            publicationGeneration.current === generation;
        setLoadingTasks(true);
        try {
            const result = await readScopeDetailJson(
                `tasks?area_uid=${encodeURIComponent(area.uid)}&type=all&status=all`
            );
            if (isCurrent()) setAreaTasks(result.tasks || []);
        } catch {
            if (isCurrent()) setAreaTasks([]);
        } finally {
            if (isCurrent()) setLoadingTasks(false);
        }
    }, [area?.uid, scopeIdentity]);

    useEffect(() => {
        if (area?.uid) loadAreaTasks();
    }, [area?.uid, loadAreaTasks]);

    const areaProjects = projectsStore.projects.filter((p: Project) => {
        const projectArea = p.area || (p as any).Area;
        return projectArea?.uid === areaUid;
    });

    const areaGoals: Goal[] = mutationGoals.filter(
        (goal) => goal.area_uid === areaUid
    );

    const handleRemoveGoalFromArea = async (goal: Goal) => {
        if (!goal.uid || !area || !mutationArea) return;
        try {
            setAreaMutationError(null);
            await updateArea(
                mutationArea,
                {
                    name: area.name,
                    description: area.description,
                    color: area.color,
                    selectedGoalUids: areaGoals.flatMap((row) =>
                        row.uid && row.uid !== goal.uid ? [row.uid] : []
                    ),
                },
                mutationGoals,
                areaRouteMounted,
                async () => {
                    if (!owner?.uid) throw new Error('SCOPE_OWNER_REQUIRED');
                    await withMountedScopeOwner(
                        owner.uid,
                        areaRouteMounted,
                        reloadPlannerContext
                    );
                },
                async (saved) => {
                    setArea(saved);
                    areasStore.setAreas(
                        upsertAreasByUid(areasStore.areas, saved)
                    );
                    await reloadPlannerContext();
                }
            );
        } catch (caught) {
            if (caught instanceof ScopePreviewCancelled) return;
            setAreaMutationError(
                caught instanceof Error
                    ? caught.message
                    : plannerText('Unable to update Area goals')
            );
        }
    };

    const handleTaskCommitted = (
        updatedTask: Task,
        expectedRevision: number
    ) => {
        publishAreaTasks((current) => {
            const next = publishTaskEstimateRows(
                current,
                updatedTask.uid!,
                expectedRevision,
                updatedTask
            );
            const store = useStore.getState().tasksStore;
            if (store.tasks.some((row) => row.uid === updatedTask.uid)) {
                store.setTasks(
                    publishTaskEstimateRows(
                        store.tasks,
                        updatedTask.uid!,
                        expectedRevision,
                        updatedTask
                    )
                );
            }
            return next;
        });
    };

    const handleTaskUpdate = async (updatedTask: Task) => {
        setAreaTasks((prev) =>
            prev.map((t) => (t.uid === updatedTask.uid ? updatedTask : t))
        );
        tasksStore.setTasks(
            tasksStore.tasks.map((t: Task) =>
                t.uid === updatedTask.uid ? updatedTask : t
            )
        );
    };

    const handleAreaSave = async (areaData: AreaSaveDraft) => {
        const attempt = editMutationCasRef.current;
        if (!attempt) return;
        const result = await updateArea(
            attempt.area,
            areaData,
            attempt.goals,
            areaRouteMounted,
            reconcileEditArea,
            async (saved) => {
                setArea(saved);
                areasStore.setAreas(upsertAreasByUid(areasStore.areas, saved));
                await reloadPlannerContext();
            }
        );
        setIsEditModalOpen(false);
        const slug = result.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '');
        navigate(`/area/${result.uid}-${slug}`, { replace: true });
    };

    if (isLoading) {
        return (
            <>
                {lifecycleRecovery}
                <div className="flex items-center justify-center h-64 text-gray-500 dark:text-gray-400">
                    {t('areas.loading', 'Loading…')}
                </div>
            </>
        );
    }

    if (isError || !area) {
        return (
            <>
                {lifecycleRecovery}
                <div className="flex items-center justify-center h-64 text-red-500">
                    {t('areas.notFound', 'Area not found')}
                </div>
            </>
        );
    }

    const activeTasks = areaTasks.filter(
        (t) =>
            t.status !== 'done' &&
            t.status !== 2 &&
            t.status !== 'archived' &&
            t.status !== 3
    );
    const completedTasks = areaTasks.filter(
        (t) => t.status === 'done' || t.status === 2
    );

    const directTaskUids = new Set(areaTasks.map((task) => task.uid));
    const inheritedTasks = loadingTasks
        ? []
        : (plannerContext?.tasks ?? []).filter(
              (task) =>
                  task.area_uid === area.uid &&
                  task.archived_at === null &&
                  task.state !== 'cancelled' &&
                  !directTaskUids.has(task.uid)
          );

    const detailContent = (
        <div className="lp-detail lp-area-detail">
            {lifecycleControls}
            {areaMutationError && (
                <p role="alert" className="mb-4 text-sm text-red-600">
                    {areaMutationError}
                </p>
            )}
            {/* Area Header */}
            <div className="lp-detail-summary">
                <div
                    className={`p-6 ${area.color ? '' : 'bg-gray-50 dark:bg-gray-900 rounded-xl'}`}
                >
                    <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                            <p
                                className={`text-xs font-medium uppercase tracking-widest mb-1 ${
                                    area.color
                                        ? 'text-white/60'
                                        : 'text-gray-400 dark:text-gray-500'
                                }`}
                            >
                                {plannerText('Area')}
                            </p>
                            <h1
                                className={`text-3xl font-light uppercase tracking-wide ${
                                    area.color
                                        ? 'text-white'
                                        : 'text-gray-900 dark:text-gray-100'
                                }`}
                            >
                                {area.name}
                            </h1>
                            {area.description && (
                                <p
                                    className={`mt-2 text-sm ${area.color ? 'text-white/80' : 'text-gray-600 dark:text-gray-400'}`}
                                >
                                    {area.description}
                                </p>
                            )}
                            <div
                                className={`mt-3 flex gap-4 text-xs ${area.color ? 'text-white/70' : 'text-gray-500 dark:text-gray-400'}`}
                            >
                                <span>
                                    {areaProjects.length}{' '}
                                    {t(
                                        'areas.projects',
                                        plannerText('projects')
                                    )}
                                </span>
                                <span>
                                    {areaGoals.length}{' '}
                                    {t('areas.goals', plannerText('goals'))}
                                </span>
                                <span>
                                    {areaTasks.length}{' '}
                                    {t('areas.tasks', 'tasks')}
                                </span>
                            </div>
                        </div>
                        <button
                            onClick={() => setIsEditModalOpen(true)}
                            className={`p-2 rounded-lg transition-colors flex-shrink-0 ${
                                area.color
                                    ? 'text-white/80 hover:text-white hover:bg-white/10'
                                    : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'
                            }`}
                            title={t('areas.edit', 'Edit area')}
                        >
                            <PencilIcon className="h-5 w-5" />
                        </button>
                    </div>
                </div>
            </div>

            <div className="lp-scope-grid">
                <div>
                    {/* Goals section */}
                    <div className="mb-10">
                        <h2 className="text-lg font-light text-gray-700 dark:text-gray-300 mb-4">
                            {t('goals.title', 'Goals')} ({areaGoals.length})
                        </h2>

                        {areaGoals.length === 0 ? (
                            <p className="text-sm text-gray-400 dark:text-gray-500">
                                {t(
                                    'goals.noGoalsInArea',
                                    'No goals linked to this area.'
                                )}
                            </p>
                        ) : (
                            <div className="flex flex-col gap-2">
                                {areaGoals.map((goal) => {
                                    const goalUrl = goal.uid
                                        ? createGoalUrl({
                                              uid: goal.uid,
                                              title: goal.title,
                                          })
                                        : '/goals';
                                    return (
                                        <div
                                            key={goal.uid}
                                            className="flex items-center gap-2 group"
                                        >
                                            <Link
                                                to={goalUrl}
                                                className={`flex-1 flex items-center gap-3 px-3 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 hover:bg-white dark:hover:bg-gray-800 transition-colors ${goal.color ? 'border-l-4' : ''}`}
                                                style={
                                                    goal.color
                                                        ? {
                                                              borderLeftColor:
                                                                  goal.color,
                                                          }
                                                        : {}
                                                }
                                            >
                                                <FlagIcon className="h-4 w-4 text-blue-500 flex-shrink-0" />
                                                <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate flex-1">
                                                    {goal.title}
                                                </span>
                                                {goal.why && (
                                                    <span className="text-xs text-gray-400 dark:text-gray-500 truncate hidden sm:block max-w-xs">
                                                        {goal.why}
                                                    </span>
                                                )}
                                                <span
                                                    className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium flex-shrink-0 ${STATUS_COLORS[goal.status] ?? ''}`}
                                                >
                                                    {t(
                                                        `goals.status.${goal.status}`,
                                                        goal.status
                                                    )}
                                                </span>
                                            </Link>
                                            <button
                                                onClick={() =>
                                                    handleRemoveGoalFromArea(
                                                        goal
                                                    )
                                                }
                                                className="opacity-0 group-hover:opacity-100 transition-opacity p-1.5 text-gray-400 hover:text-red-500 dark:text-gray-500 dark:hover:text-red-400 rounded"
                                                title={t(
                                                    'goals.removeFromArea',
                                                    'Remove from area'
                                                )}
                                            >
                                                <XMarkIcon className="h-4 w-4" />
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
                <div className="lp-scope-tasks">
                    <h2 className="text-lg font-light text-gray-700 dark:text-gray-300 mb-4">
                        {t('areas.tasksInArea', 'Tasks')}
                    </h2>
                    {inheritedTasks.length > 0 && (
                        <div className="mb-4">
                            <h3 className="mb-2 text-sm font-medium">
                                {plannerText('Tasks from projects and goals')}
                            </h3>
                            <ul className="space-y-1">
                                {inheritedTasks.map((task) => (
                                    <li key={task.uid}>
                                        <Link
                                            className="text-sm underline"
                                            to={`/task/${encodeURIComponent(task.uid)}`}
                                        >
                                            <ParentPath
                                                context={plannerContext}
                                                uid={task.uid}
                                            />
                                            {task.name}
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {loadingTasks ? (
                        <div className="text-sm text-gray-400 dark:text-gray-500">
                            {t('loading.tasks', 'Loading tasks…')}
                        </div>
                    ) : activeTasks.length === 0 &&
                      completedTasks.length === 0 ? (
                        inheritedTasks.length === 0 && (
                            <p className="text-sm text-gray-400 dark:text-gray-500">
                                {t(
                                    'areas.noTasks',
                                    'No tasks directly in this area'
                                )}
                            </p>
                        )
                    ) : (
                        <div className="space-y-6">
                            {activeTasks.length > 0 && (
                                <TaskList
                                    hierarchyContext={plannerContext}
                                    tasks={activeTasks}
                                    projects={projectsStore.projects}
                                    onTaskUpdate={handleTaskUpdate}
                                    onTaskCommitted={handleTaskCommitted}
                                />
                            )}
                            {completedTasks.length > 0 && (
                                <div>
                                    <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-3">
                                        {t('tasks.completed', 'Completed')} (
                                        {completedTasks.length})
                                    </h3>
                                    <TaskList
                                        hierarchyContext={plannerContext}
                                        tasks={completedTasks}
                                        projects={projectsStore.projects}
                                        onTaskUpdate={handleTaskUpdate}
                                        onTaskCommitted={handleTaskCommitted}
                                        showCompletedTasks={true}
                                    />
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
            {isEditModalOpen && editMutationSnapshot && (
                <AreaModal
                    isOpen={isEditModalOpen}
                    area={editMutationSnapshot.area}
                    goals={editMutationSnapshot.goals}
                    onSave={handleAreaSave}
                    onClose={() => setIsEditModalOpen(false)}
                />
            )}
        </div>
    );
    return (
        <>
            {lifecycleRecovery}
            {detailContent}
        </>
    );
};

export default AreaDetails;

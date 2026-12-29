import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useState, useLayoutEffect, useRef } from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    PencilSquareIcon,
    FlagIcon,
    XMarkIcon,
} from '@heroicons/react/24/outline';
import { Goal, GoalHorizon, GoalStatus } from '../../entities/Goal';
import { Task } from '../../entities/Task';
import { Project } from '../../entities/Project';
import {
    fetchPlannerGoalByUid,
    createGoal,
    updateGoal,
} from '../../utils/goalsService';
import {
    extractUidFromSlug,
    createProjectUrl,
    createGoalUrl,
} from '../../utils/slugUtils';
import TaskList from '../Task/TaskList';
import { useStore, useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from '../Task/TaskEstimateCard';
import { useToast } from '../Shared/ToastContext';
import ColorPicker from '../Shared/ColorPicker';
import {
    ScopePreviewCancelled,
    withMountedScopeOwner,
    type StrategyHorizonYears,
} from '../../utils/scopePlannerAdapter';
import { usePreparedScopeRequestLocked } from '../Planner/PreparedScopeRequestHost';

import ScopeLifecycleActions, {
    type ScopeLifecycleScope,
} from '../Scope/ScopeLifecycleActions';
import { scopeLifecycleLabels } from '../Scope/ScopeBlockerList';
import { usePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import type {
    PlannerContextEnvelope,
    PlannerGoalScope,
} from '../../entities/PlannerContext';
import { getCurrentUser } from '../../utils/userUtils';
import { getDefaultHeaders } from '../../utils/authUtils';
import { PlannerHttpError } from '../../utils/plannerService';
import { getApiPath } from '../../config/paths';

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

const TASK_STATUS_DONE = [2, 3, 'done', 'archived'];

const defaultFormData = (): Partial<Goal> => ({
    title: '',
    why: '',
    horizon: 'season' as GoalHorizon,
    strategy_horizon_years: null,
    status: 'active' as GoalStatus,
    target_date: '',
    area_uid: null,
    color: '',
});

const GoalDetails: React.FC = () => {
    usePlannerLanguage();

    const { t } = useTranslation();
    const { uidSlug } = useParams<{ uidSlug: string }>();
    const navigate = useNavigate();
    const location = useLocation();
    const { showSuccessToast, showErrorToast } = useToast();

    const isNew = uidSlug === 'new';
    const prefilledAreaUid = isNew
        ? ((location.state as any)?.area_uid ?? null)
        : null;

    const [goal, setGoal, publishGoal] = useTaskProjection<Goal | null>(null);
    const [loading, setLoading] = useState(!isNew);
    const [error, setError] = useState<string | null>(null);
    const [isEditing, setIsEditing] = useState(isNew);
    const [formData, setFormData] = useState<Partial<Goal>>({
        ...defaultFormData(),
        area_uid: prefilledAreaUid,
    });
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);

    const projects: Project[] = useStore(
        (state: any) => state.projectsStore.projects
    );
    const nativeHorizonBeforeStrategy = useRef<GoalHorizon>('season'),
        goalMutationRef = useRef<Goal | null>(null),
        goalRouteMounted = useRef(true),
        scopeRequestLocked = usePreparedScopeRequestLocked();
    useEffect(() => {
        goalRouteMounted.current = true;
        return () => {
            goalRouteMounted.current = false;
        };
    }, []);
    useEffect(() => {
        if (!goal?.uid) {
            goalMutationRef.current = null;
            return;
        }
        if (goalMutationRef.current?.uid !== goal.uid && goal.scope_etag)
            goalMutationRef.current = structuredClone(goal);
    }, [goal?.uid, goal?.scope_etag]);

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
        isNew
            ? undefined
            : nativeIdentity.current === scopeIdentity && goal?.uid
              ? {
                    type: 'goal',
                    uid: goal.uid,
                    archived: Boolean(goal.archived_at),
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
    const areas = plannerContext?.areas ?? [];
    const reloadPlannerContext = async () => plannerState.reload();
    const reconcileGoalOwner = async () => {
        if (!owner?.uid) throw new Error('SCOPE_OWNER_REQUIRED');
        await withMountedScopeOwner(owner.uid, goalRouteMounted, async () => {
            if (isNew) {
                await reloadPlannerContext();
                return;
            }
            const context = await reloadPlannerContext(),
                fresh = context.goals.find((row) => row.uid === goal?.uid);
            if (!fresh?.scope_etag) throw new Error('GOAL_REFETCH_MISSING');
            goalMutationRef.current = structuredClone(fresh) as Goal;
        });
    };
    const liveContext = useRef(plannerContext);
    liveContext.current = plannerContext;
    const lifecycleScope =
        plannerContext?.goals.find((row) => row.uid === goal?.uid) ?? null;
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
        const updated = canonicalContext.goals.find(
            (row) => row.uid === scope.uid
        );
        if (
            !updated ||
            updated.scope_etag !== scope.scope_etag ||
            scope.uid !== routeUid ||
            canonicalContext.settings.timezone !== owner?.timezone
        )
            throw new Error('SCOPE_PUBLICATION_CONTEXT_INVALID');
        const visible = liveContext.current?.goals.find(
            (row) => row.uid === scope.uid
        );
        if (
            visible &&
            visible.scope_etag !== expectedEtag &&
            visible.scope_etag !== scope.scope_etag
        )
            throw new Error('SCOPE_CLIENT_CAS_FAILED');
        publishGoal((current) => {
            assertScopeSession();
            if (
                current &&
                (current.uid !== scope.uid ||
                    (current.scope_etag &&
                        current.scope_etag !== expectedEtag &&
                        current.scope_etag !== scope.scope_etag))
            )
                throw new Error('SCOPE_CLIENT_CAS_FAILED');
            const store = useStore.getState().goalsStore;
            const targets = store.goals.filter((row) => row.uid === scope.uid);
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
            const canonical = updated as PlannerGoalScope;
            const merge = (row: Goal | null): Goal => ({
                ...row,
                ...canonical,
                color: canonical.color ?? undefined,
                status: canonical.status as GoalStatus,
            });
            const next = merge(current ?? targets[0] ?? null);
            store.setGoals(
                canonical.archived_at
                    ? store.goals.filter((row) => row.uid !== scope.uid)
                    : targets.length
                      ? store.goals.map((row) =>
                            row.uid === scope.uid ? merge(row) : row
                        )
                      : [...store.goals, next]
            );
            nativeIdentity.current = scopeIdentity;
            nativeGeneration.current++;
            publicationGeneration.current++;
            setVerifiedContext({
                identity: scopeIdentity,
                base: plannerState.context,
                context: canonicalContext,
            });
            setError(null);
            setLoading(false);
            return next;
        });
    };
    const handleScopeStale = async () => {
        assertScopeSession();
        const expected =
            liveContext.current?.goals.find((row) => row.uid === goal?.uid)
                ?.scope_etag ?? goal?.scope_etag;
        const generation = nativeGeneration.current;
        const context = await plannerState.reload();
        assertScopeSession();
        if (nativeGeneration.current !== generation)
            throw new Error('SCOPE_RELOAD_SUPERSEDED');
        const scope = context.goals.find((row) => row.uid === goal?.uid);
        if (!scope) throw new Error('SCOPE_RELOAD_TARGET_UNAVAILABLE');
        // An initial failed context has no trusted previous ETag. The fresh
        // read can initialize an unversioned native row; publication still
        // rejects any independently versioned cache row that differs.
        handleScopeCommitted(scope, expected ?? scope.scope_etag, context);
    };
    const handleScopeSettled = (scope: ScopeLifecycleScope) => {
        assertScopeSession();
        if (scope.archived_at) navigate('/goals');
        else navigate(0);
    };
    const lifecycleRecovery = (
        <ScopeLifecycleActions
            recoveryOnly
            scopeType="goal"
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
            scopeType="goal"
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
                onClick={() =>
                    void (
                        isNew ? reloadPlannerContext() : handleScopeStale()
                    ).catch(() => undefined)
                }
            >
                {plannerText('Reload planner context')}
            </button>
        </div>
    ) : null;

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
        setGoal(null);
        if (isNew) {
            setLoading(false);
            setError(null);
            return;
        }
        if (!routeUid) {
            setError(t('goals.notFound', 'Goal not found'));
            setLoading(false);
            return;
        }
        setLoading(true);
        setError(null);
        const load = async () => {
            try {
                const [nativeGoal, plannerGoal] = await Promise.all([
                    readScopeDetailJson(
                        `goals/${encodeURIComponent(routeUid)}`
                    ).then((data) => data.goal as Goal),
                    fetchPlannerGoalByUid(routeUid),
                ]);
                if (!isCurrent()) return;
                const data = { ...nativeGoal, ...plannerGoal } as Goal;
                if (data?.uid !== routeUid)
                    throw new Error('SCOPE_REFETCH_UID_MISMATCH');
                nativeIdentity.current = identity;
                setGoal(data);
                setFormData({
                    title: data.title,
                    why: data.why ?? '',
                    horizon: data.horizon,
                    strategy_horizon_years: data.strategy_horizon_years ?? null,
                    status: data.status,
                    target_date: data.target_date ?? '',
                    area_uid: data.area_uid ?? null,
                    color: data.color ?? '',
                });
            } catch (caught) {
                if (isCurrent())
                    setError(
                        caught instanceof Error
                            ? caught.message
                            : plannerText('Failed to load goal details.')
                    );
            } finally {
                if (isCurrent()) setLoading(false);
            }
        };
        void load();
        return () => {
            if (nativeGeneration.current === generation)
                nativeGeneration.current++;
        };
    }, [uidSlug, scopeIdentity, isNew, t]);

    const handleChange = (
        e: React.ChangeEvent<
            HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
        >
    ) => {
        const { name, value } = e.target;
        setFormData((prev) => {
            if (name === 'strategy_horizon_years') {
                const next =
                    value === ''
                        ? null
                        : (Number(value) as StrategyHorizonYears);
                if (next !== null && prev.strategy_horizon_years == null)
                    nativeHorizonBeforeStrategy.current =
                        prev.horizon ?? 'season';
                return {
                    ...prev,
                    strategy_horizon_years: next,
                    horizon:
                        next === null
                            ? nativeHorizonBeforeStrategy.current
                            : 'year',
                };
            }
            return {
                ...prev,
                [name]: name === 'area_uid' ? value || null : value,
            };
        });
    };

    const handleSubmit = async () => {
        if (scopeRequestLocked || (isNew && !plannerContext)) return;
        if (!formData.title?.trim()) {
            setFormError(
                t('errors.goalTitleRequired', 'Goal title is required')
            );
            return;
        }
        setIsSubmitting(true);
        setFormError(null);
        try {
            if (isNew) {
                assertScopeSession();
                if (
                    formData.area_uid &&
                    !plannerContext?.areas.some(
                        (area) =>
                            area.uid === formData.area_uid &&
                            area.archived_at === null
                    )
                )
                    throw new Error('GOAL_AREA_CONTEXT_MISMATCH');
            }
            const payload = {
                ...formData,
                target_date: formData.target_date || null,
                area_uid: formData.area_uid || null,
            };
            if (isNew) {
                const result = await createGoal(
                    payload as any,
                    goalRouteMounted,
                    reconcileGoalOwner,
                    async (result) => {
                        assertScopeSession();
                        const store = useStore.getState().goalsStore;
                        const targets = store.goals.filter(
                            (row) => row.uid === result.goal.uid
                        );
                        if (
                            targets.length > 1 ||
                            targets.some(
                                (row) =>
                                    row.scope_etag !== result.goal.scope_etag
                            )
                        )
                            throw new Error('SCOPE_CLIENT_CAS_FAILED');
                        store.setGoals(
                            targets.length
                                ? store.goals.map((row) =>
                                      row.uid === result.goal.uid
                                          ? result.goal
                                          : row
                                  )
                                : [...store.goals, result.goal]
                        );
                        await reloadPlannerContext();
                        assertScopeSession();
                    }
                );
                assertScopeSession();
                showSuccessToast(t('success.goalCreated', 'Goal created!'));
                setIsEditing(false);
                navigate(
                    createGoalUrl({
                        uid: result.goal.uid!,
                        title: result.goal.title,
                    }),
                    { replace: true }
                );
            } else {
                const current =
                    goalMutationRef.current ??
                    (goal?.scope_etag ? structuredClone(goal) : null);
                if (!current) throw new Error('DISPLAYED_GOAL_ETAG_REQUIRED');
                await updateGoal(
                    current,
                    payload,
                    goalRouteMounted,
                    reconcileGoalOwner,
                    async (result) => {
                        const rows = useStore.getState().goalsStore.goals,
                            seen = rows.some(
                                (row) => row.uid === result.goal.uid
                            );
                        useStore
                            .getState()
                            .goalsStore.setGoals(
                                seen
                                    ? rows.map((row) =>
                                          row.uid === result.goal.uid
                                              ? result.goal
                                              : row
                                      )
                                    : [...rows, result.goal]
                            );
                        goalMutationRef.current = structuredClone(result.goal);
                        setGoal(result.goal);
                        await reloadPlannerContext();
                    }
                );
                setIsEditing(false);
                showSuccessToast(t('success.goalUpdated', 'Goal updated!'));
            }
        } catch (err) {
            if (err instanceof ScopePreviewCancelled) return;
            setFormError((err as Error).message);
            showErrorToast(
                t('errors.failedToSaveGoal', 'Failed to save goal.')
            );
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCancelEdit = () => {
        if (scopeRequestLocked) return;
        if (isNew) {
            navigate('/goals');
            return;
        }
        setIsEditing(false);
        setFormError(null);
        if (goal) {
            setFormData({
                title: goal.title,
                why: goal.why ?? '',
                horizon: goal.horizon,
                strategy_horizon_years: goal.strategy_horizon_years ?? null,
                status: goal.status,
                target_date: goal.target_date ?? '',
                area_uid: goal.area_uid ?? null,
                color: goal.color ?? '',
            });
        }
    };

    const handleTaskCommitted = (
        updatedTask: Task,
        expectedRevision: number
    ) => {
        publishGoal((current) => {
            if (!current) throw new Error('TASK_CLIENT_CAS_FAILED');
            return {
                ...current,
                Tasks: publishTaskEstimateRows(
                    current.Tasks ?? [],
                    updatedTask.uid!,
                    expectedRevision,
                    updatedTask
                ),
            };
        });
    };

    const handleTaskUpdate = async (updatedTask: Task) => {
        setGoal((prev) => {
            if (!prev) return prev;
            return {
                ...prev,
                Tasks: (prev.Tasks ?? []).map((t: any) =>
                    (t.uid ?? t.id) === (updatedTask.uid ?? updatedTask.id)
                        ? updatedTask
                        : t
                ),
            };
        });
    };

    if (loading) {
        return (
            <>
                {lifecycleRecovery}
                <div className="flex items-center justify-center h-64 text-gray-500 dark:text-gray-400">
                    {t('common.loading', 'Loading...')}
                </div>
            </>
        );
    }

    if (error || (!isNew && !goal)) {
        return (
            <>
                {lifecycleRecovery}
                <div className="text-red-500 p-4">
                    {error ?? t('goals.notFound', 'Goal not found')}
                </div>
            </>
        );
    }

    const tasks: Task[] = (goal?.Tasks ?? []) as Task[];
    const goalProjects: Project[] = (goal?.Projects ?? []) as Project[];
    const activeTasks = tasks.filter(
        (t) => !TASK_STATUS_DONE.includes(t.status as any)
    );
    const completedTasks = tasks.filter((t) =>
        TASK_STATUS_DONE.includes(t.status as any)
    );

    const effectiveColor = goal?.color || goal?.Area?.color;
    const hasColor = !!effectiveColor;
    const showForm = isEditing || isNew;

    const detailContent = (
        <div className="lp-detail lp-goal-detail">
            {lifecycleControls}
            {/* Header banner */}
            <div className="lp-detail-summary">
                <div
                    className={`p-6 ${!hasColor || showForm ? 'bg-gray-50 dark:bg-gray-900 rounded-xl' : ''}`}
                >
                    {showForm ? (
                        /* Edit / Create form inline */
                        <fieldset
                            disabled={scopeRequestLocked}
                            aria-label={plannerText('Goal mutation')}
                            className="flex flex-col gap-4"
                        >
                            <legend className="sr-only">
                                {plannerText('Goal mutation')}
                            </legend>
                            <div className="flex items-center gap-2 mb-1">
                                <FlagIcon className="h-4 w-4 text-blue-500" />
                                <p className="text-xs font-medium uppercase tracking-widest text-gray-400 dark:text-gray-500">
                                    {isNew
                                        ? t('goals.newGoal', 'New Goal')
                                        : t('goals.editGoal', 'Edit Goal')}
                                </p>
                            </div>

                            <input
                                autoFocus
                                type="text"
                                aria-label={plannerText('Goal title')}
                                name="title"
                                value={formData.title ?? ''}
                                onChange={handleChange}
                                className="w-full text-3xl font-light bg-transparent text-gray-900 dark:text-gray-100 border-b border-gray-300 dark:border-gray-600 focus:outline-none focus:border-blue-500 pb-1"
                                placeholder={t(
                                    'forms.goalTitlePlaceholder',
                                    'Goal title'
                                )}
                            />

                            <div>
                                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 uppercase tracking-wider">
                                    {t('forms.goalWhy', 'Why')}
                                </label>
                                <textarea
                                    name="why"
                                    value={formData.why ?? ''}
                                    onChange={handleChange}
                                    rows={3}
                                    className="block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-sm py-2 px-3 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 resize-none"
                                    placeholder={t(
                                        'forms.goalWhyPlaceholder',
                                        'What will achieving this enable?'
                                    )}
                                />
                            </div>

                            <div>
                                <label htmlFor="strategy-horizon">
                                    {plannerText('Strategy horizon')}
                                </label>
                                <select
                                    id="strategy-horizon"
                                    name="strategy_horizon_years"
                                    value={
                                        formData.strategy_horizon_years ?? ''
                                    }
                                    onChange={handleChange}
                                >
                                    <option value="">
                                        {plannerText('Horizon not confirmed')}
                                    </option>
                                    <option value="1">
                                        {plannerText('1 year')}
                                    </option>
                                    <option value="3">
                                        {plannerText('3 years')}
                                    </option>
                                    <option value="5">
                                        {plannerText('5 years')}
                                    </option>
                                </select>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 uppercase tracking-wider">
                                        {t('forms.goalHorizon', 'Horizon')}
                                    </label>
                                    <select
                                        name="horizon"
                                        aria-label={plannerText(
                                            'Native horizon'
                                        )}
                                        disabled={
                                            formData.strategy_horizon_years !=
                                            null
                                        }
                                        value={formData.horizon ?? 'season'}
                                        onChange={handleChange}
                                        className="block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-sm py-2 px-3 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500"
                                    >
                                        <option value="season">
                                            {t(
                                                'goals.horizon.season',
                                                'Season'
                                            )}
                                        </option>
                                        <option value="year">
                                            {t('goals.horizon.year', 'Year')}
                                        </option>
                                    </select>
                                </div>
                                {!isNew && (
                                    <div>
                                        <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 uppercase tracking-wider">
                                            {t('forms.goalStatus', 'Status')}
                                        </label>
                                        <select
                                            name="status"
                                            value={formData.status ?? 'active'}
                                            onChange={handleChange}
                                            className="block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-sm py-2 px-3 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500"
                                        >
                                            <option value="active">
                                                {t(
                                                    'goals.status.active',
                                                    'Active'
                                                )}
                                            </option>
                                            <option value="achieved">
                                                {t(
                                                    'goals.status.achieved',
                                                    'Achieved'
                                                )}
                                            </option>
                                            <option value="paused">
                                                {t(
                                                    'goals.status.paused',
                                                    'Paused'
                                                )}
                                            </option>
                                            <option value="dropped">
                                                {t(
                                                    'goals.status.dropped',
                                                    'Dropped'
                                                )}
                                            </option>
                                        </select>
                                    </div>
                                )}
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 uppercase tracking-wider">
                                    {t('forms.goalTargetDate', 'Target Date')}
                                </label>
                                <input
                                    type="date"
                                    name="target_date"
                                    value={formData.target_date ?? ''}
                                    onChange={handleChange}
                                    className="block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-sm py-2 px-3 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 uppercase tracking-wider">
                                    {t('forms.color', 'Color')}
                                </label>
                                <ColorPicker
                                    value={formData.color || ''}
                                    onChange={(color) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            color: color || '',
                                        }))
                                    }
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1 uppercase tracking-wider">
                                    {t('forms.goalArea', 'Area')} (
                                    {t(
                                        'common.optional',
                                        plannerText('optional')
                                    )}
                                    )
                                </label>
                                <select
                                    name="area_uid"
                                    aria-label={t('forms.goalArea', 'Area')}
                                    disabled={isNew && !plannerContext}
                                    value={formData.area_uid ?? ''}
                                    onChange={handleChange}
                                    className="block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-sm py-2 px-3 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500"
                                >
                                    <option value="">
                                        {t('forms.noArea', 'No area')}
                                    </option>
                                    {areas.map((area: any) => (
                                        <option key={area.uid} value={area.uid}>
                                            {area.name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {formError && (
                                <div className="text-red-500 text-sm">
                                    {formError}
                                </div>
                            )}

                            <div className="flex items-center gap-3 pt-2">
                                <button
                                    onClick={handleSubmit}
                                    disabled={
                                        isSubmitting ||
                                        scopeRequestLocked ||
                                        (isNew && !plannerContext)
                                    }
                                    className={`px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-sm ${isSubmitting ? 'opacity-50 cursor-not-allowed' : ''}`}
                                >
                                    {isSubmitting
                                        ? t('modals.submitting', 'Saving...')
                                        : isNew
                                          ? t(
                                                'modals.createGoal',
                                                'Create Goal'
                                            )
                                          : t(
                                                'modals.updateGoal',
                                                'Update Goal'
                                            )}
                                </button>
                                <button
                                    onClick={handleCancelEdit}
                                    className="flex items-center gap-1 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                                >
                                    <XMarkIcon className="h-4 w-4" />
                                    {t('common.cancel', 'Cancel')}
                                </button>
                            </div>
                        </fieldset>
                    ) : (
                        /* View mode */
                        <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 flex-1">
                                {/* Breadcrumb: Area → Goal */}
                                <div className="flex items-center gap-1.5 mb-3">
                                    {goal!.Area ? (
                                        <>
                                            <Link
                                                to={`/area/${goal!.Area.uid}-${goal!.Area.name
                                                    .toLowerCase()
                                                    .replace(/[^a-z0-9]+/g, '-')
                                                    .replace(/^-|-$/g, '')}`}
                                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium transition-opacity hover:opacity-80 ${
                                                    hasColor
                                                        ? 'bg-white/20 text-white'
                                                        : ''
                                                }`}
                                                style={
                                                    !hasColor &&
                                                    goal!.Area.color
                                                        ? {
                                                              backgroundColor:
                                                                  goal!.Area
                                                                      .color +
                                                                  '33',
                                                              color: goal!.Area
                                                                  .color,
                                                          }
                                                        : {}
                                                }
                                            >
                                                {!hasColor &&
                                                    !goal!.Area.color && (
                                                        <span className="w-2 h-2 rounded-full bg-gray-400 dark:bg-gray-500" />
                                                    )}
                                                {goal!.Area.name}
                                            </Link>
                                            <span
                                                className={`text-xs ${hasColor ? 'text-white/40' : 'text-gray-300 dark:text-gray-600'}`}
                                            >
                                                /
                                            </span>
                                        </>
                                    ) : null}
                                    <div className="flex items-center gap-1.5">
                                        <FlagIcon
                                            className={`h-3.5 w-3.5 ${hasColor ? 'text-white/70' : 'text-blue-500'}`}
                                        />
                                        <p
                                            className={`text-xs font-medium uppercase tracking-widest ${hasColor ? 'text-white/60' : 'text-gray-400 dark:text-gray-500'}`}
                                        >
                                            {t('goals.singular', 'Goal')}
                                        </p>
                                    </div>
                                </div>

                                <h1
                                    className={`text-3xl font-light ${hasColor ? 'text-white' : 'text-gray-900 dark:text-gray-100'}`}
                                >
                                    {goal!.title}
                                </h1>
                                {goal!.why && (
                                    <p
                                        className={`mt-2 text-sm italic ${hasColor ? 'text-white/80' : 'text-gray-500 dark:text-gray-400'}`}
                                    >
                                        {goal!.why}
                                    </p>
                                )}
                                <div
                                    className={`mt-3 flex gap-4 text-xs ${hasColor ? 'text-white/70' : 'text-gray-500 dark:text-gray-400'}`}
                                >
                                    <span>
                                        {t(
                                            `goals.status.${goal!.status}`,
                                            goal!.status
                                        )}
                                    </span>
                                    <span>
                                        {t(
                                            `goals.horizon.${goal!.horizon}`,
                                            goal!.horizon === 'year'
                                                ? plannerText('Year')
                                                : plannerText('Season')
                                        )}
                                    </span>
                                    {goal!.strategy_horizon_years && (
                                        <span>
                                            {goal!.strategy_horizon_years}{' '}
                                            {plannerText('years')}
                                        </span>
                                    )}
                                    {goal!.target_date && (
                                        <span>
                                            {t('goals.targetDate', 'Target')}:{' '}
                                            {new Date(
                                                goal!.target_date
                                            ).toLocaleDateString()}
                                        </span>
                                    )}
                                </div>
                                <div
                                    className={`mt-3 flex gap-4 text-xs ${hasColor ? 'text-white/70' : 'text-gray-500 dark:text-gray-400'}`}
                                >
                                    <span>
                                        {tasks.length}{' '}
                                        {t('tasks.title', 'tasks')}
                                    </span>
                                    <span>
                                        {goalProjects.length}{' '}
                                        {t('projects.title', 'projects')}
                                    </span>
                                </div>
                            </div>
                            <div className="flex items-center gap-1 flex-shrink-0">
                                <button
                                    onClick={() => setIsEditing(true)}
                                    className={`p-2 rounded-lg transition-colors ${
                                        hasColor
                                            ? 'text-white/80 hover:text-white hover:bg-white/10'
                                            : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'
                                    }`}
                                    title={t('common.edit', 'Edit')}
                                >
                                    <PencilSquareIcon className="h-5 w-5" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Projects + Tasks sections (only in view mode) */}
            {!isNew && !isEditing && goal && (
                <div className="lp-scope-grid">
                    {/* Projects section */}
                    <div>
                        <h3 className="text-lg font-light text-gray-700 dark:text-gray-300 mb-4">
                            {t('projects.title', 'Projects')} (
                            {goalProjects.length})
                        </h3>
                        {goalProjects.length === 0 ? (
                            <p className="text-sm text-gray-400 dark:text-gray-500">
                                {t(
                                    'goals.noProjects',
                                    'No projects linked to this goal.'
                                )}
                            </p>
                        ) : (
                            <div className="flex flex-col gap-2">
                                {goalProjects.map((project) => (
                                    <Link
                                        key={project.uid ?? project.id}
                                        to={
                                            project.uid
                                                ? createProjectUrl({
                                                      uid: project.uid,
                                                      name: project.name,
                                                  })
                                                : '/projects'
                                        }
                                        className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 hover:bg-white dark:hover:bg-gray-800 transition-colors group border-l-4"
                                        style={{
                                            borderLeftColor:
                                                (project as any).color ||
                                                '#6366f1',
                                        }}
                                    >
                                        <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate flex-1 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                                            {project.name}
                                        </span>
                                        {project.status && (
                                            <span className="text-xs text-gray-400 dark:text-gray-500 flex-shrink-0">
                                                {project.status.replace(
                                                    '_',
                                                    ' '
                                                )}
                                            </span>
                                        )}
                                    </Link>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Tasks section */}
                    <div className="lp-scope-tasks">
                        <h3 className="text-lg font-light text-gray-700 dark:text-gray-300 mb-4">
                            {t('tasks.title', 'Tasks')} ({tasks.length})
                        </h3>
                        {tasks.length === 0 ? (
                            <p className="text-sm text-gray-400 dark:text-gray-500">
                                {t(
                                    'goals.noTasks',
                                    'No tasks assigned to this goal.'
                                )}
                            </p>
                        ) : (
                            <div className="space-y-6">
                                {activeTasks.length > 0 && (
                                    <TaskList
                                        hierarchyContext={plannerContext}
                                        tasks={activeTasks}
                                        projects={projects}
                                        onTaskUpdate={handleTaskUpdate}
                                        onTaskCommitted={handleTaskCommitted}
                                    />
                                )}
                                {completedTasks.length > 0 && (
                                    <div>
                                        <h4 className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-3">
                                            {t('tasks.completed', 'Completed')}{' '}
                                            ({completedTasks.length})
                                        </h4>
                                        <TaskList
                                            hierarchyContext={plannerContext}
                                            tasks={completedTasks}
                                            projects={projects}
                                            onTaskUpdate={handleTaskUpdate}
                                            onTaskCommitted={
                                                handleTaskCommitted
                                            }
                                            showCompletedTasks={true}
                                        />
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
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

export default GoalDetails;

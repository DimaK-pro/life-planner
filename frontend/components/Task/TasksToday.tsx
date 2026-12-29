import { usePullRefresh } from '../Planner/PullToRefresh';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useNavigate, useInRouterContext, useLocation } from 'react-router-dom';
import DueReminders from './DueReminders';
import { reminderTaskIds } from '../../utils/dueReminders';
import { TodayQueue } from './TodayAgenda';
import {
    PlannerRow,
    dateLabel,
    taskSchedule,
    filterPlannerTasks,
} from './PlannerRows';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { updateTask } from '../../utils/tasksService';
import { fetchProjects } from '../../utils/projectsService';
import type { Task } from '../../entities/Task';
import type { Project } from '../../entities/Project';
import { useStore, useTaskProjection } from '../../store/useStore';
import { publishTaskEstimateRows } from './TaskEstimateCard';
import {
    toLifePlannerState,
    visibleLifePlannerState,
} from '../../constants/taskStatus';
import { sortTasksByPriorityDueDateProject } from '../../utils/taskSortUtils';
import { runOptimisticTaskMutation } from '../../utils/optimisticTaskMutation';
import TaskList from './TaskList';
import TodayPlan from './TodayPlan';
import TodaySchedule, { useOwnerDayRollover } from './TodaySchedule';
import NextTaskSuggestion from './NextTaskSuggestion';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { getPlannerContext } from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import { ownerLocalDate } from '../../utils/ownerTime';
import LifePlannerSetupPanel from '../Onboarding/LifePlannerSetupPanel';
import { hydratePlannerContextSettings } from '../../utils/plannerSettings';
import { validatePlannerMutationContext } from '../../hooks/usePlannerMutationContext';
import { getApiPath } from '../../config/paths';
import { getDefaultHeaders } from '../../utils/authUtils';
import { PlannerHttpError } from '../../utils/plannerService';
interface TodayLists {
    plan: Task[];
    due: Task[];
    overdue: Task[];
    suggested: Task[];
    completed: Task[];
}
const empty = (): TodayLists => ({
    plan: [],
    due: [],
    overdue: [],
    suggested: [],
    completed: [],
});
const canonical = (task: Task): Task => ({
    ...task,
    status: toLifePlannerState(task.status),
});
export const normalizeTodayBoundary = (
    result: any
): { tasks: Task[]; lists: TodayLists } => {
    const legacy = [
            ...(result.tasks_in_progress ?? []),
            ...(result.tasks_today_plan ?? []),
        ].map(canonical),
        sections = {
            plan: legacy,
            due: (result.tasks_due_today ?? []).map(canonical),
            overdue: (result.tasks_overdue ?? []).map(canonical),
            suggested: (result.suggested_tasks ?? []).map(canonical),
            completed: (result.tasks_completed_today ?? []).map(canonical),
        };
    const byUid = new Map<string, Task>();
    [
        ...(result.tasks ?? []).map(canonical),
        ...Object.values(sections).flat(),
    ].forEach((task) => {
        if (task.uid) byUid.set(task.uid, task);
    });
    return { tasks: [...byUid.values()], lists: sections };
};
const replace = (lists: TodayLists, value: Task) => {
    const next = structuredClone(lists),
        remove = (rows: Task[]) =>
            rows.filter((task) => task.uid !== value.uid);
    for (const key of Object.keys(next) as Array<keyof TodayLists>)
        next[key] = remove(next[key]);
    const state = visibleLifePlannerState(value);
    if (state === 'done') next.completed.push(value);
    else if (state === 'open' || state === 'waiting') next.plan.push(value);
    return next;
};
// Restore only this attempt's target at its original position in each collection.
// Concurrent rows, removals, and later canonical revisions remain owned by their publisher.
const restoreTodayTarget = (
    current: Task[],
    before: Task[],
    uid: string
): Task[] => {
    const original = before.find((row) => row.uid === uid),
        next = current.filter((row) => row.uid !== uid);
    if (!original) return next;
    const index = before.findIndex((row) => row.uid === uid),
        following = before
            .slice(index + 1)
            .find((row) => next.some((candidate) => candidate.uid === row.uid)),
        previous = [...before.slice(0, index)]
            .reverse()
            .find((row) => next.some((candidate) => candidate.uid === row.uid));
    const position = following
        ? next.findIndex((row) => row.uid === following.uid)
        : previous
          ? next.findIndex((row) => row.uid === previous.uid) + 1
          : Math.min(index, next.length);
    next.splice(position, 0, original);
    return next;
};
// A read started before a committed publication cannot replace its row or membership.
const reconcileTodayLoad = (
    baseline: Task[],
    current: Task[],
    authoritative: { tasks: Task[]; lists: TodayLists },
    baselineLists: TodayLists,
    currentLists: TodayLists
): { tasks: Task[]; lists: TodayLists } => {
    const before = new Map(
            baseline.filter((row) => row.uid).map((row) => [row.uid!, row])
        ),
        live = new Map(
            current.filter((row) => row.uid).map((row) => [row.uid!, row])
        ),
        protectedUids = new Set<string>();
    const membership = (groups: TodayLists) => {
            const result = new Map<string, string[]>();
            for (const key of Object.keys(groups) as Array<keyof TodayLists>)
                for (const row of groups[key])
                    if (row.uid)
                        result.set(row.uid, [
                            ...(result.get(row.uid) ?? []),
                            key,
                        ]);
            return result;
        },
        beforeMembership = membership(baselineLists),
        currentMembership = membership(currentLists);
    const tasks = authoritative.tasks
        .filter((row) => !row.uid || !before.has(row.uid) || live.has(row.uid))
        .map((row) => {
            const existing = row.uid ? live.get(row.uid) : undefined;
            if (!existing) return row;
            const revision = existing.planner_revision ?? -1,
                readRevision = row.planner_revision ?? -1,
                changedGroups =
                    JSON.stringify(beforeMembership.get(row.uid!) ?? []) !==
                    JSON.stringify(currentMembership.get(row.uid!) ?? []);
            if (
                revision > readRevision ||
                ((existing !== before.get(row.uid!) || changedGroups) &&
                    revision === readRevision)
            ) {
                protectedUids.add(row.uid!);
                return existing;
            }
            return row;
        });
    const present = new Set(tasks.flatMap((row) => (row.uid ? [row.uid] : [])));
    for (const row of current)
        if (
            row.uid &&
            !present.has(row.uid) &&
            (before.get(row.uid) !== row ||
                JSON.stringify(beforeMembership.get(row.uid) ?? []) !==
                    JSON.stringify(currentMembership.get(row.uid) ?? []))
        ) {
            tasks.push(row);
            present.add(row.uid);
            protectedUids.add(row.uid);
        }
    const winners = new Map(
            tasks.filter((row) => row.uid).map((row) => [row.uid!, row])
        ),
        lists = empty(),
        placed = new Set<string>(),
        allowed = (key: keyof TodayLists, row: Task) => {
            const state = visibleLifePlannerState(row);
            return key === 'completed'
                ? state === 'done'
                : state === 'open' || state === 'waiting';
        };
    for (const key of Object.keys(lists) as Array<keyof TodayLists>) {
        lists[key] = authoritative.lists[key].flatMap((row) => {
            const winner = row.uid ? winners.get(row.uid) : undefined;
            return winner &&
                !protectedUids.has(row.uid!) &&
                allowed(key, winner)
                ? [winner]
                : [];
        });
        const canonicalCurrent = currentLists[key].flatMap((row) => {
            const winner = row.uid ? winners.get(row.uid) : undefined;
            return winner && allowed(key, winner) ? [winner] : [];
        });
        for (const row of canonicalCurrent)
            if (row.uid && protectedUids.has(row.uid)) {
                lists[key] = restoreTodayTarget(
                    lists[key],
                    canonicalCurrent,
                    row.uid
                );
                placed.add(row.uid);
            }
    }
    for (const uid of protectedUids) {
        if (
            placed.has(uid) ||
            (!beforeMembership.has(uid) &&
                !currentMembership.has(uid) &&
                !Object.values(authoritative.lists).some((rows) =>
                    rows.some((row) => row.uid === uid)
                ))
        )
            continue;
        const row = winners.get(uid)!;
        const state = visibleLifePlannerState(row);
        if (state === 'done') lists.completed.push(row);
        else if (state === 'open' || state === 'waiting') lists.plan.push(row);
    }
    return { tasks, lists };
};
function OptionalSetup({
    context,
    onComplete,
}: {
    context: PlannerContextEnvelope;
    onComplete: () => Promise<PlannerContextEnvelope>;
}) {
    const { search } = useLocation(),
        navigate = useNavigate();
    if (new URLSearchParams(search).get('setup') !== '1') return null;
    const close = () => navigate('/today', { replace: true });
    return (
        <section className="mb-6">
            <button type="button" className="lp-quiet" onClick={close}>
                <XMarkIcon />
                {plannerText('Close settings')}
            </button>
            <LifePlannerSetupPanel
                context={context}
                onComplete={onComplete}
                onSaved={close}
            />
        </section>
    );
}
const TasksToday: React.FC = () => {
    usePlannerLanguage();

    const routed = useInRouterContext();
    const navigate = useNavigate(),
        [lists, setProjectedLists, publishProjectedLists] =
            useTaskProjection<TodayLists>(empty),
        [projects, setProjects] = useState<Project[]>([]),
        [loading, setLoading] = useState(true),
        [error, setError] = useState<string | null>(null),
        [needsReload, setNeedsReload] = useState(false),
        mounted = useRef(true),
        generation = useRef(0),
        hasLoaded = useRef(false);
    const storeTasks = useStore((state) => state.tasksStore.tasks);
    const [plannerContext, setPlannerContext] =
            useState<PlannerContextEnvelope | null>(null),
        [plannerContextError, setPlannerContextError] = useState<string | null>(
            null
        ),
        [plannerContextLoading, setPlannerContextLoading] = useState(false),
        [plannerContextNeedsReload, setPlannerContextNeedsReload] =
            useState(false);
    const plannerContextOwnerUid = useRef<string | null>(
            getCurrentUser()?.uid ?? null
        ),
        plannerContextMounted = useRef(true),
        plannerContextGeneration = useRef(0),
        plannerContextFlight = useRef<{
            key: string;
            promise: Promise<PlannerContextEnvelope>;
        } | null>(null),
        nativeTodayTimezone = useRef(getCurrentUser()?.timezone ?? null);
    const listsRef = useRef(lists),
        mutationClaim = useRef<symbol | null>(null),
        [mutationActive, setMutationActive] = useState(false);
    const setLists = useCallback(
            (update: React.SetStateAction<TodayLists>) =>
                setProjectedLists((current) => {
                    const next =
                        typeof update === 'function' ? update(current) : update;
                    listsRef.current = next;
                    return next;
                }),
            [setProjectedLists]
        ),
        publishLists = useCallback(
            (project: (current: TodayLists) => TodayLists) =>
                publishProjectedLists((current) => {
                    const next = project(current);
                    listsRef.current = next;
                    return next;
                }),
            [publishProjectedLists]
        );

    const reloadPlannerContext =
        useCallback((): Promise<PlannerContextEnvelope> => {
            const owner = getCurrentUser(),
                ownerUid = owner?.uid ?? '',
                key = JSON.stringify([ownerUid, owner?.timezone]);
            if (plannerContextFlight.current?.key === key)
                return plannerContextFlight.current.promise;
            const request = ++plannerContextGeneration.current;
            let complete!: (value: PlannerContextEnvelope) => void,
                fail!: (caught: unknown) => void;
            const promise = new Promise<PlannerContextEnvelope>(
                    (resolve, reject) => {
                        complete = resolve;
                        fail = reject;
                    }
                ),
                flight = { key, promise };
            plannerContextFlight.current = flight;
            const sameOwner = () =>
                plannerContextOwnerUid.current === ownerUid &&
                getCurrentUser()?.uid === ownerUid &&
                getCurrentUser()?.timezone === owner?.timezone;
            void (async () => {
                try {
                    if (!owner?.uid || !owner.timezone)
                        throw new Error('OWNER_TIMEZONE_MISSING');
                    if (plannerContextOwnerUid.current === null)
                        plannerContextOwnerUid.current = ownerUid;
                    if (!sameOwner())
                        throw new Error('PLANNER_CONTEXT_OWNER_CHANGED');
                    if (plannerContextMounted.current) {
                        setPlannerContext(null);
                        setPlannerContextLoading(true);
                        setPlannerContextError(null);
                    }
                    const ownerDay = ownerLocalDate(new Date(), owner.timezone),
                        next = await getPlannerContext({
                            from: ownerDay,
                            to: ownerDay,
                            includeArchived: false,
                        });
                    if (!sameOwner())
                        throw new Error('PLANNER_CONTEXT_OWNER_CHANGED');
                    if (
                        !plannerContextMounted.current ||
                        request !== plannerContextGeneration.current
                    )
                        throw new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED');
                    const hydrated = {
                        ...next,
                        settings: hydratePlannerContextSettings(next.settings),
                    };
                    validatePlannerMutationContext(
                        hydrated,
                        undefined,
                        ownerDay,
                        owner.timezone
                    );
                    if (!/^[0-9a-f]{64}$/.test(hydrated.settings.etag))
                        throw new Error('PLANNER_SETTINGS_CAS_INVALID');
                    if (
                        hydrated.agreement !== null &&
                        (!hydrated.agreement ||
                            typeof hydrated.agreement.uid !== 'string' ||
                            !hydrated.agreement.uid ||
                            typeof hydrated.agreement.content !== 'string' ||
                            !/^[0-9a-f]{64}$/.test(hydrated.agreement.etag) ||
                            hydrated.settings.life_planner
                                .agreements_note_uid !== hydrated.agreement.uid)
                    )
                        throw new Error('PLANNER_AGREEMENT_CONTEXT_INVALID');
                    if (
                        hydrated.agreement === null &&
                        hydrated.settings.life_planner.agreements_note_uid !==
                            null
                    )
                        throw new Error('PLANNER_AGREEMENT_CONTEXT_INVALID');
                    if (
                        plannerContextMounted.current &&
                        request === plannerContextGeneration.current &&
                        sameOwner()
                    ) {
                        setPlannerContext(hydrated);
                        setPlannerContextNeedsReload(false);
                    }
                    complete(hydrated);
                } catch (caught) {
                    if (
                        plannerContextMounted.current &&
                        request === plannerContextGeneration.current
                    ) {
                        setPlannerContext(null);
                        setPlannerContextError(
                            sameOwner() || !owner?.uid
                                ? caught instanceof Error
                                    ? caught.message
                                    : 'Unable to load Life Planner'
                                : 'Planner session changed. Reload the planner context.'
                        );
                        setPlannerContextNeedsReload(true);
                    }
                    fail(caught);
                } finally {
                    if (plannerContextFlight.current === flight)
                        plannerContextFlight.current = null;
                    if (
                        plannerContextMounted.current &&
                        request === plannerContextGeneration.current
                    )
                        setPlannerContextLoading(false);
                }
            })();
            return promise;
        }, []);
    const fetchTodayTasks = async () => {
        const response = await fetch(
            getApiPath(
                'tasks?type=today&limit=10000&offset=0&include_lists=true&include_subtasks=true'
            ),
            { credentials: 'include', headers: getDefaultHeaders() }
        );
        if (!response.ok)
            throw new PlannerHttpError(
                response.status,
                'TODAY_READ_FAILED',
                'Unable to load today tasks.'
            );
        const value = await response.json();
        if (!Array.isArray(value.tasks)) throw new Error('TODAY_TASKS_INVALID');
        return value;
    };
    const load = useCallback(async () => {
        const token = ++generation.current,
            loadOwner = getCurrentUser(),
            baseline = [...useStore.getState().tasksStore.tasks],
            baselineLists = listsRef.current;
        nativeTodayTimezone.current = loadOwner?.timezone ?? null;
        const sameLoadOwner = () =>
            getCurrentUser()?.uid === loadOwner?.uid &&
            getCurrentUser()?.timezone === loadOwner?.timezone;
        if (mounted.current && !hasLoaded.current) setLoading(true);
        try {
            const [result, nextProjects] = await Promise.all([
                fetchTodayTasks(),
                fetchProjects(),
                reloadPlannerContext(),
            ]);
            const normalized = normalizeTodayBoundary(result);
            if (
                mounted.current &&
                generation.current === token &&
                sameLoadOwner()
            ) {
                const reconciled = reconcileTodayLoad(
                    baseline,
                    useStore.getState().tasksStore.tasks,
                    normalized,
                    baselineLists,
                    listsRef.current
                );
                normalized.tasks = reconciled.tasks;
                normalized.lists = reconciled.lists;
                useStore.getState().tasksStore.setTasks(normalized.tasks);
                setLists(normalized.lists);
                setProjects(nextProjects);
                hasLoaded.current = true;
                setError(null);
                setNeedsReload(false);
            }
        } catch (caught) {
            if (
                mounted.current &&
                generation.current === token &&
                sameLoadOwner()
            ) {
                setError(
                    caught instanceof Error
                        ? caught.message
                        : 'TODAY_LOAD_FAILED'
                );
                setNeedsReload(true);
            }
            throw caught;
        } finally {
            if (mounted.current && generation.current === token)
                setLoading(false);
        }
    }, [reloadPlannerContext]);
    usePullRefresh(loading || mutationActive || plannerContextLoading ? null : load);
    useEffect(() => {
        mounted.current = true;
        void load().catch(() => undefined);
        return () => {
            mounted.current = false;
            generation.current++;
        };
    }, [load]);
    useEffect(() => {
        plannerContextMounted.current = true;
        return () => {
            plannerContextMounted.current = false;
            plannerContextGeneration.current++;
            plannerContextFlight.current = null;
        };
    }, []);
    useOwnerDayRollover(
        plannerContext?.settings.timezone ?? null,
        async () => {
            await reloadPlannerContext();
        },
        undefined,
        (caught) => {
            if (getCurrentUser()?.uid === plannerContextOwnerUid.current)
                setPlannerContextError(
                    caught instanceof Error
                        ? caught.message
                        : 'Unable to reload owner day'
                );
        }
    );
    useEffect(() => {
        const zone = plannerContext?.settings.timezone;
        if (zone && zone !== nativeTodayTimezone.current) {
            nativeTodayTimezone.current = zone;
            void load().catch(() => undefined);
        }
    }, [plannerContext?.settings.timezone, load]);
    const handleTaskCommitted = (value: Task, expectedRevision: number) => {
        if (!mounted.current)
            throw new Error('TASK_PUBLICATION_TARGET_UNAVAILABLE');
        const store = useStore.getState().tasksStore;
        const rows = publishTaskEstimateRows(
            store.tasks,
            value.uid!,
            expectedRevision,
            value
        );
        publishLists((current) => replace(current, value));
        store.setTasks(rows);
    };
    const handleUpdate = async (optimistic: Task) => {
        if (needsReload) throw new Error('TODAY_RELOAD_REQUIRED');
        const displayed = storeTasks.find(
            (task) => task.uid === optimistic.uid
        );
        if (!displayed) throw new Error('DISPLAYED_TASK_REQUIRED');
        if (mutationClaim.current) throw new Error('TODAY_MUTATION_ACTIVE');
        const claim = Symbol('Today mutation');
        mutationClaim.current = claim;
        setMutationActive(true);
        const token = generation.current,
            owner = getCurrentUser(),
            snapshot = { lists, tasks: useStore.getState().tasksStore.tasks },
            optimisticValue = canonical(optimistic);
        let recoveryToken = token;
        const sameOwner = () =>
                getCurrentUser()?.uid === owner?.uid &&
                getCurrentUser()?.timezone === owner?.timezone,
            isCurrent = () =>
                mounted.current && generation.current === token && sameOwner(),
            setAttemptNeedsReload = (value: boolean) => {
                if (
                    mounted.current &&
                    generation.current === recoveryToken &&
                    sameOwner()
                )
                    setNeedsReload(value);
            };
        const publish = (value: Task) => {
            if (!sameOwner()) return;
            const store = useStore.getState().tasksStore,
                current = store.tasks.find((row) => row.uid === displayed.uid);
            if (value === displayed) {
                const unchanged =
                    current &&
                    (current === optimisticValue ||
                        JSON.stringify(current) ===
                            JSON.stringify(optimisticValue));
                if (!unchanged) {
                    if (isCurrent() && current)
                        setLists((rows) => replace(rows, current));
                    return;
                }
                // The retained module attempt can settle Back after its original route is gone.
                // Restore only its exact shared optimistic row; local UI still belongs to its generation.
                store.setTasks(
                    restoreTodayTarget(
                        store.tasks,
                        snapshot.tasks,
                        displayed.uid!
                    )
                );
                if (isCurrent())
                    setLists(
                        (rows) =>
                            Object.fromEntries(
                                (
                                    Object.keys(snapshot.lists) as Array<
                                        keyof TodayLists
                                    >
                                ).map((key) => [
                                    key,
                                    restoreTodayTarget(
                                        rows[key],
                                        snapshot.lists[key],
                                        displayed.uid!
                                    ),
                                ])
                            ) as unknown as TodayLists
                    );
                return;
            }
            if (
                !isCurrent() ||
                !current ||
                (current.planner_revision ?? -1) >
                    (value.planner_revision ?? -1)
            )
                return;
            store.setTasks(
                store.tasks.map((row) => (row.uid === value.uid ? value : row))
            );
            setLists((rows) => replace(rows, value));
        };
        try {
            await runOptimisticTaskMutation({
                displayed,
                optimistic: optimisticValue,
                publish,
                commit: async () =>
                    canonical(
                        await updateTask(optimistic.uid!, optimistic, displayed)
                    ),
                rehydrate: async () => {
                    if (isCurrent()) {
                        setNeedsReload(true);
                        const recovery = load();
                        recoveryToken = generation.current;
                        await recovery;
                    }
                },
                setNeedsReload: setAttemptNeedsReload,
            });
        } catch (caught) {
            if (
                mounted.current &&
                generation.current === recoveryToken &&
                sameOwner()
            )
                setError(
                    caught instanceof Error
                        ? caught.message
                        : 'Unable to change task state'
                );
            throw caught;
        } finally {
            if (mutationClaim.current === claim) {
                mutationClaim.current = null;
                if (mounted.current) setMutationActive(false);
            }
        }
    };
    const managed = useMemo(
        () => reminderTaskIds(plannerContext),
        [plannerContext]
    );
    const ordinary = (task: Task) => !task.uid || !managed.has(task.uid);
    const sorted = (rows: Task[]) =>
        sortTasksByPriorityDueDateProject(
            rows.filter(
                (task) =>
                    visibleLifePlannerState(task) !== null && ordinary(task)
            )
        );
    const plan = useMemo(() => sorted(lists.plan), [lists.plan, managed]),
        due = useMemo(() => sorted(lists.due), [lists.due, managed]),
        overdue = useMemo(
            () => sorted(lists.overdue),
            [lists.overdue, managed]
        ),
        suggested = useMemo(
            () => sorted(lists.suggested),
            [lists.suggested, managed]
        ),
        completed = useMemo(
            () => sorted(lists.completed),
            [lists.completed, managed]
        );
    const sameRouteOwner =
            plannerContextOwnerUid.current === getCurrentUser()?.uid,
        visiblePlannerContext =
            sameRouteOwner &&
            plannerContext?.settings.timezone === getCurrentUser()?.timezone
                ? plannerContext
                : null;
    const now = Date.now();
    const rowPlan = {
        context: visiblePlannerContext,
        now,
        schedule: taskSchedule(visiblePlannerContext?.blocks ?? [], now),
    };
    const freeTasks = filterPlannerTasks(
        storeTasks.filter(ordinary),
        'free',
        rowPlan.schedule,
        now
    );
    // With no scheduled blocks the detailed Today lists are expanded.
    // Avoid showing those same tasks twice in the right column.
    const displayed = new Set(
        visiblePlannerContext?.blocks.length
            ? []
            : [...plan, ...due, ...overdue, ...suggested].map(
                  (task) => task.uid
              )
    );
    const visibleFree = freeTasks.filter((task) => !displayed.has(task.uid));
    const queue = visibleFree.length ? (
        visibleFree
            .slice(0, 4)
            .map((task) => (
                <PlannerRow
                    key={task.uid}
                    task={task}
                    plan={rowPlan}
                    onTaskUpdate={handleUpdate}
                />
            ))
    ) : freeTasks.length ? null : (
        <p className="lp-empty">{plannerText('All tasks scheduled')}</p>
    );
    const setupRecovery = (
        <LifePlannerSetupPanel
            recoveryOnly
            context={visiblePlannerContext}
            onComplete={reloadPlannerContext}
        />
    );
    if (!sameRouteOwner)
        return (
            <>
                {setupRecovery}
                <p role="alert">
                    {plannerText(
                        'Planner owner session changed. Reopen Today.'
                    )}
                </p>
            </>
        );
    if (loading && !needsReload)
        return (
            <>
                {setupRecovery}
                <p role="status">{plannerText('Loading today…')}</p>
            </>
        );
    return (
        <>
            {setupRecovery}
            <main className="lp-today mx-auto w-full max-w-7xl px-4 pb-8 pt-4 sm:px-6 lg:px-8">
                <header className="lp-page-head">
                    <h1 className="mb-6 text-2xl font-light text-gray-900 dark:text-gray-100">
                        {plannerText('Today')}
                    </h1>
                    {visiblePlannerContext && (
                        <p>{dateLabel(visiblePlannerContext.from, true)}</p>
                    )}
                </header>
                {plannerContextError && (
                    <p
                        role="alert"
                        className="mb-4 text-sm text-red-600 dark:text-red-400"
                    >
                        {plannerText(plannerContextError)}
                    </p>
                )}
                {plannerContextNeedsReload && (
                    <button
                        type="button"
                        className="mb-4 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                        disabled={plannerContextLoading}
                        onClick={() =>
                            void reloadPlannerContext().catch(() => undefined)
                        }
                    >
                        {plannerText('Reload planner context')}
                    </button>
                )}
                {routed &&
                    visiblePlannerContext &&
                    !plannerContextNeedsReload && (
                        <OptionalSetup
                            context={visiblePlannerContext}
                            onComplete={reloadPlannerContext}
                        />
                    )}
                {error && (
                    <p
                        role="alert"
                        className="mb-4 text-sm text-red-600 dark:text-red-400"
                    >
                        {plannerText(error)}
                    </p>
                )}
                {needsReload && (
                    <button
                        type="button"
                        className="mb-4 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 transition-colors hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                        disabled={loading}
                        onClick={() =>
                            void load().catch(() => setNeedsReload(true))
                        }
                    >
                        {plannerText('Reload Today')}
                    </button>
                )}
                <TodayQueue.Provider
                    value={{ total: freeTasks.length, rows: queue }}
                >
                    <fieldset
                        className="min-w-0 space-y-6"
                        disabled={
                            needsReload ||
                            plannerContextNeedsReload ||
                            mutationActive
                        }
                    >
                        <legend className="sr-only">
                            {plannerText('Today task actions')}
                        </legend>
                        {visiblePlannerContext &&
                            !plannerContextNeedsReload && (
                                <TodaySchedule
                                    context={visiblePlannerContext}
                                    localDate={visiblePlannerContext.from}
                                    onReload={async () => {
                                        await reloadPlannerContext();
                                    }}
                                />
                            )}
                        {visiblePlannerContext &&
                            !plannerContextNeedsReload && (
                                <DueReminders
                                    context={visiblePlannerContext}
                                    onReload={load}
                                    disabled={mutationActive || needsReload}
                                />
                            )}
                        <details
                            className="lp-today-extra"
                            open={
                                !visiblePlannerContext ||
                                visiblePlannerContext.blocks.length === 0
                            }
                        >
                            <summary>{plannerText('More for today')}</summary>
                            <NextTaskSuggestion
                                metrics={{
                                    today_plan_tasks: plan,
                                    tasks_due_today: due,
                                    suggested_tasks: suggested,
                                }}
                                projects={projects}
                                onOpenTask={(task) =>
                                    navigate('/task/' + task.uid)
                                }
                            />
                            <section
                                aria-label={plannerText('Today plan')}
                                className="min-w-0 space-y-3"
                            >
                                <h2 className="text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                                    {plannerText('Today plan')}
                                </h2>
                                <TodayPlan
                                    rowPlan={rowPlan}
                                    todayPlanTasks={plan}
                                    projects={projects}
                                    onTaskUpdate={handleUpdate}
                                    onTaskCommitted={handleTaskCommitted}
                                />
                            </section>
                            {[
                                [plannerText('Overdue'), overdue],
                                [plannerText('Due today'), due],
                                [plannerText('Suggested'), suggested],
                                ['Completed today', completed],
                            ].map(([title, rows]) => (
                                <section
                                    key={plannerText(title as string)}
                                    aria-label={plannerText(title as string)}
                                    className="min-w-0 space-y-3"
                                >
                                    <h2 className="text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                                        {plannerText(title as string)}
                                    </h2>
                                    <TaskList
                                        rowPlan={rowPlan}
                                        tasks={rows as Task[]}
                                        projects={projects}
                                        onTaskUpdate={handleUpdate}
                                        onTaskCommitted={handleTaskCommitted}
                                        showCompletedTasks={
                                            title === 'Completed today'
                                        }
                                    />
                                </section>
                            ))}
                        </details>
                    </fieldset>
                </TodayQueue.Provider>
            </main>
        </>
    );
};
export default TasksToday;

import { parentName } from '../utils/taskTree';
import { plannerText, usePlannerLanguage } from '../utils/plannerTranslation';
import { usePullRefresh } from './Planner/PullToRefresh';
import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
    ChevronLeftIcon,
    ChevronRightIcon,
    PlusIcon,
    EyeSlashIcon,
} from '@heroicons/react/24/outline';
import { formatInTimeZone } from 'date-fns-tz';
import { de, el, enUS, es, ja, uk, ru } from 'date-fns/locale';
import type { PlannerContextEnvelope } from '../entities/PlannerContext';
import {
    getPlannerContext,
    plannerImpactLabels,
} from '../utils/plannerService';
import { getCurrentUser, setCurrentUser } from '../utils/userUtils';
import {
    addOwnerLocalDays,
    addOwnerLocalMonths,
    ownerCalendarRange,
    ownerLocalDate,
    type FirstDayOfWeek,
} from '../utils/ownerTime';
import CalendarMonthView, { monthGridDays } from './Calendar/CalendarMonthView';
import CalendarWeekView from './Calendar/CalendarWeekView';
import CalendarDayView from './Calendar/CalendarDayView';
import { calendarEvents, type PlannerCalendarEvent } from './Calendar/types';
import { balanceRows } from './Calendar/BalanceSummary';
import {
    getBlockCreateAttemptSnapshot,
    subscribeBlockCreateAttempts,
} from '../utils/blockCreateAttemptRegistry';
import BlockEditor, {
    NewBlockEditor,
    type MoveDraft,
} from './Calendar/BlockEditor';
import { useScheduleBoundaryClock } from './Task/TodaySchedule';

import {
    localInputValue,
    minuteLabel,
    type OpenSlot,
    type ProposeMove,
} from './Calendar/calendarDisplay';
import { freeWindows } from '../utils/plannerVisuals';
import './Calendar/Calendar.css';

const clearCreation = (params: URLSearchParams) => {
    params.delete('minutes');
    params.delete('start');
    params.delete('task');
    return params;
};
const localeFor = (language: string) =>
    language === 'ru'
        ? ru
        : language === 'el'
          ? el
          : language === 'es'
            ? es
            : language === 'jp'
              ? ja
              : language === 'ua'
                ? uk
                : language === 'de'
                  ? de
                  : enUS;
const nominalDate = (value: string) => {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day, 12));
};
const dateKey = (date: Date) =>
    `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
const validDate = (value: string | null): value is string =>
    !!value &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    dateKey(nominalDate(value)) === value;
const firstDay = (value: unknown): FirstDayOfWeek =>
    Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 6
        ? (value as FirstDayOfWeek)
        : 1;

const Calendar: React.FC = () => {
    usePlannerLanguage();

    const { t, i18n } = useTranslation(),
        [searchParams] = useSearchParams(),
        navigate = useNavigate(),
        cachedOwner = getCurrentUser() as
            | (ReturnType<typeof getCurrentUser> & {
                  first_day_of_week?: FirstDayOfWeek;
              })
            | null,
        cachedOwnerUid = cachedOwner?.uid ?? null,
        cachedTimezone = cachedOwner?.timezone ?? null,
        queryDate = searchParams.get('date'),
        queryView = searchParams.get('view'),
        validQueryDate = validDate(queryDate),
        routeView: 'month' | 'week' | 'day' =
            queryView === 'week' || queryView === 'day' || queryView === 'month'
                ? queryView
                : 'month';
    const [view, setView] = useState<'month' | 'week' | 'day'>(routeView);
    const [ownerTimezone, setOwnerTimezone] = useState<string | null>(
            cachedTimezone
        ),
        [ownerFirstDay, setOwnerFirstDay] = useState<FirstDayOfWeek>(
            firstDay(cachedOwner?.first_day_of_week)
        ),
        anchor = validQueryDate
            ? queryDate
            : ownerTimezone
              ? ownerLocalDate(new Date(), ownerTimezone)
              : '1970-01-01';
    const [context, setContext] = useState<PlannerContextEnvelope | null>(null),
        [contextOwnerUid, setContextOwnerUid] = useState<string | null>(null),
        [isLoadingTasks, setIsLoadingTasks] = useState(false),
        [error, setError] = useState<string | null>(null),
        loadSequence = useRef(0),
        mounted = useRef(true),
        selectedTrigger = useRef<HTMLElement | null>(null),
        [showCancelled, setShowCancelled] = useState(false),
        [creating, setCreating] = useState<string | null>(null),
        locale = localeFor(
            (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0]
        ),
        currentDate = nominalDate(anchor);
    const choosingTask =
        !!creating || (searchParams.has('start') && !searchParams.has('block'));
    const [moveDraft, setMoveDraft] = useState<MoveDraft | null>(null);
    const boundaryNow = useScheduleBoundaryClock(
        context?.settings.timezone ?? ownerTimezone ?? 'UTC',
        context?.blocks ?? []
    );
    const blockCreateOwnerUid = cachedOwnerUid,
        subscribeBlockCreate = useCallback(
            (listener: () => void) =>
                blockCreateOwnerUid
                    ? subscribeBlockCreateAttempts(
                          blockCreateOwnerUid,
                          listener
                      )
                    : () => undefined,
            [blockCreateOwnerUid]
        ),
        readBlockCreate = useCallback(
            () => getBlockCreateAttemptSnapshot(blockCreateOwnerUid),
            [blockCreateOwnerUid]
        ),
        blockCreateSnapshot = useSyncExternalStore(
            subscribeBlockCreate,
            readBlockCreate,
            readBlockCreate
        );
    useEffect(() => {
        const retainedDate = blockCreateSnapshot.entry?.draft.startLocal.slice(
            0,
            10
        );
        if (retainedDate) setCreating((current) => current ?? retainedDate);
    }, [blockCreateSnapshot.entry?.attemptId]);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            loadSequence.current++;
        };
    }, []);
    useEffect(() => {
        setView(routeView);
    }, [routeView]);
    useEffect(() => {
        if (!ownerTimezone) return;
        if (
            validQueryDate &&
            (queryView === 'month' ||
                queryView === 'week' ||
                queryView === 'day')
        )
            return;
        const next = new URLSearchParams(searchParams);
        next.set('date', anchor);
        next.set('view', routeView);
        navigate({ search: `?${next.toString()}` }, { replace: true });
    }, [
        anchor,
        navigate,
        ownerTimezone,
        queryView,
        routeView,
        searchParams,
        validQueryDate,
    ]);
    const loadContext = useCallback(
        async (
            propagateFailure = false
        ): Promise<PlannerContextEnvelope | null> => {
            const sequence = ++loadSequence.current,
                ownerUid = cachedOwnerUid,
                sameOwner = () =>
                    ownerUid !== null && getCurrentUser()?.uid === ownerUid;
            if (!sameOwner()) {
                if (mounted.current && sequence === loadSequence.current) {
                    setContext(null);
                    setContextOwnerUid(null);
                }
                const changed = new Error(
                    ownerUid
                        ? 'CALENDAR_OWNER_CHANGED'
                        : 'CALENDAR_OWNER_REQUIRED'
                );
                if (propagateFailure) throw changed;
                return null;
            }
            setIsLoadingTasks(true);
            setError(null);
            try {
                if (!ownerTimezone) throw new Error('OWNER_TIMEZONE_MISSING');
                const grid =
                        view === 'month'
                            ? monthGridDays(anchor, ownerFirstDay)
                            : null,
                    calendarRange = grid
                        ? { from: grid[0], to: grid[grid.length - 1] }
                        : ownerCalendarRange(view, anchor, ownerFirstDay),
                    range = choosingTask
                        ? { ...calendarRange, withBacklog: true }
                        : calendarRange,
                    next = await getPlannerContext(
                        { ...range, includeArchived: false },
                        ownerUid
                    );
                if (!sameOwner()) throw new Error('CALENDAR_OWNER_CHANGED');
                const nextFirstDay = firstDay(
                    next.settings.first_day_of_week ?? ownerFirstDay
                );
                if (
                    next.settings.timezone !== ownerTimezone ||
                    nextFirstDay !== ownerFirstDay
                ) {
                    const cached = getCurrentUser();
                    if (cached?.uid === ownerUid)
                        setCurrentUser({
                            ...cached,
                            timezone: next.settings.timezone,
                            first_day_of_week: nextFirstDay,
                        } as typeof cached);
                    if (
                        mounted.current &&
                        sequence === loadSequence.current &&
                        sameOwner()
                    ) {
                        setOwnerTimezone(next.settings.timezone);
                        setOwnerFirstDay(nextFirstDay);
                    }
                    return null;
                }
                if (
                    mounted.current &&
                    sequence === loadSequence.current &&
                    sameOwner()
                ) {
                    setContext(next);
                    setContextOwnerUid(ownerUid);
                }
                return next;
            } catch (caught) {
                if (mounted.current && sequence === loadSequence.current) {
                    if (!sameOwner()) {
                        setContext(null);
                        setContextOwnerUid(null);
                    } else
                        setError(
                            caught instanceof Error
                                ? caught.message
                                : plannerText('Unable to load calendar')
                        );
                }
                if (propagateFailure) throw caught;
                return null;
            } finally {
                if (mounted.current && sequence === loadSequence.current)
                    setIsLoadingTasks(false);
            }
        },
        [
            anchor,
            cachedOwnerUid,
            ownerFirstDay,
            ownerTimezone,
            view,
            choosingTask,
        ]
    );
    usePullRefresh(
        isLoadingTasks || choosingTask || moveDraft ? null : () => loadContext(true)
    );
    useEffect(() => {
        if (view !== routeView) return;
        void loadContext();
        return () => {
            loadSequence.current += 1;
        };
    }, [loadContext, routeView, view]);
    const activeOwnerUid = getCurrentUser()?.uid ?? null,
        visibleContext = contextOwnerUid === activeOwnerUid ? context : null,
        events = useMemo(
            () =>
                visibleContext
                    ? calendarEvents(visibleContext, showCancelled)
                    : [],
            [showCancelled, visibleContext]
        ),
        weekBalance = useMemo(() => {
            if (view !== 'week' || !visibleContext) return null;
            const range = ownerCalendarRange('week', anchor, ownerFirstDay);
            const sealed = visibleContext.balance.weeks.find(
                (row) =>
                    row.week_start_local_date === range.from &&
                    row.week_end_local_date === range.to
            );
            return sealed
                ? balanceRows(
                      sealed,
                      visibleContext.areas,
                      visibleContext.goals,
                      visibleContext.settings.life_planner.area_balance_targets,
                      visibleContext.settings.life_planner.goal_cadences
                  )
                : null;
        }, [anchor, ownerFirstDay, view, visibleContext]),
        allEvents = useMemo(
            () => (visibleContext ? calendarEvents(visibleContext, true) : []),
            [visibleContext]
        ),
        requestedBlock = searchParams.get('block'),
        validBlock =
            requestedBlock === null ||
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                requestedBlock
            ),
        selectedEvent =
            requestedBlock && validBlock
                ? (allEvents.find((event) => event.id === requestedBlock) ??
                  null)
                : null,
        deepLinkError = !validBlock
            ? 'INVALID_BLOCK_DEEP_LINK'
            : requestedBlock && visibleContext && !selectedEvent
              ? 'BLOCK_DEEP_LINK_NOT_IN_RANGE'
              : null,
        balanceError =
            visibleContext && view === 'week' && weekBalance === null
                ? 'SEALED_BALANCE_WEEK_MISSING'
                : null;
    const choose = (
        event: PlannerCalendarEvent,
        move: MoveDraft | null = null
    ) => {
        if (!event.interactive) return;
        selectedTrigger.current =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
        const next = new URLSearchParams(searchParams);
        clearCreation(next);
        setMoveDraft(move);
        next.set('block', event.id);
        navigate({ search: `?${next.toString()}` });
    };
    const proposeMove: ProposeMove = (event, date, minute) => {
        if (event.block?.lock_policy !== 'flexible') return;
        const duration = Math.round(
            (event.end.valueOf() - event.start.valueOf()) / 60000
        );
        choose(event, {
            uid: event.id,
            version: event.block.version,
            start: localInputValue(date, minute),
            end: localInputValue(date, minute + duration),
        });
    };
    const closeSelected = () => {
        setMoveDraft(null);
        const next = new URLSearchParams(searchParams);
        next.delete('block');
        navigate({ search: `?${next.toString()}` });
        requestAnimationFrame(() => selectedTrigger.current?.focus());
    };
    const commitLocation = (
        nextAnchor: string,
        nextView: 'month' | 'week' | 'day',
        clearBlock = false
    ) => {
        setView(nextView);
        const next = new URLSearchParams(searchParams);
        clearCreation(next);
        next.set('date', nextAnchor);
        next.set('view', nextView);
        if (clearBlock) next.delete('block');
        navigate({ search: `?${next.toString()}` });
    };
    const selectedBlock = selectedEvent?.block
            ? (visibleContext?.blocks.find(
                  (block) => block.uid === selectedEvent.block!.uid
              ) ?? null)
            : null,
        openCreate: OpenSlot = (date, start = 540, _end, taskUid) => {
            if (
                blockCreateSnapshot.entry ||
                !blockCreateOwnerUid ||
                getCurrentUser()?.uid !== blockCreateOwnerUid ||
                !visibleContext
            )
                return;
            const localDate = dateKey(date);
            const next = clearCreation(new URLSearchParams(searchParams));
            next.delete('block');
            next.set('date', localDate);
            next.set('view', 'day');
            next.set('start', minuteLabel(start));
            if (taskUid) next.set('task', taskUid);
            setView('day');
            navigate({ search: '?' + next.toString() });
        },
        reloadCreatedBlock = useCallback(
            async (uid: string, startLocalDate: string) => {
                const ownerUid = blockCreateOwnerUid,
                    assertRouteOwner = () => {
                        if (!ownerUid || getCurrentUser()?.uid !== ownerUid)
                            throw new Error('CALENDAR_OWNER_CHANGED');
                        if (!mounted.current)
                            throw new Error('CALENDAR_ROUTE_DETACHED');
                    };
                assertRouteOwner();
                let fresh: PlannerContextEnvelope | null;
                if (
                    visibleContext &&
                    startLocalDate >= visibleContext.from &&
                    startLocalDate <= visibleContext.to
                ) {
                    fresh = await loadContext(true);
                    assertRouteOwner();
                    if (!fresh)
                        throw new Error('CALENDAR_CONTEXT_RELOAD_INCOMPLETE');
                } else {
                    if (!ownerTimezone)
                        throw new Error('OWNER_TIMEZONE_MISSING');
                    fresh = await getPlannerContext(
                        {
                            from: startLocalDate,
                            to: startLocalDate,
                            includeArchived: false,
                        },
                        ownerUid
                    );
                    assertRouteOwner();
                    if (fresh.settings.timezone !== ownerTimezone)
                        throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
                    assertRouteOwner();
                    setContext(fresh);
                    setContextOwnerUid(ownerUid);
                }
                assertRouteOwner();
                if (anchor !== startLocalDate || view !== 'day') {
                    setView('day');
                    const next = new URLSearchParams(searchParams);
                    clearCreation(next);
                    next.set('date', startLocalDate);
                    next.set('view', 'day');
                    next.delete('block');
                    navigate({ search: `?${next.toString()}` });
                }
                assertRouteOwner();
                return fresh.blocks.find((block) => block.uid === uid) ?? null;
            },
            [
                anchor,
                blockCreateOwnerUid,
                loadContext,
                navigate,
                ownerTimezone,
                searchParams,
                view,
                visibleContext,
            ]
        ),
        requestedStart = searchParams.get('start'),
        slotTime =
            routeView === 'day' &&
            validQueryDate &&
            !requestedBlock &&
            requestedStart &&
            /^([01]\d|2[0-3]):[0-5]\d$/.test(requestedStart)
                ? requestedStart
                : null,
        slotTask = slotTime ? searchParams.get('task') : null,
        slotMinute = slotTime
            ? Number(slotTime.slice(0, 2)) * 60 + Number(slotTime.slice(3))
            : 0,
        slotWindow =
            slotTime && visibleContext
                ? freeWindows(visibleContext, anchor).find(
                      (w) => w.start <= slotMinute && w.end > slotMinute
                  )
                : undefined,
        estimate = slotTask
            ? visibleContext?.tasks.find((t) => t.uid === slotTask)
                  ?.estimated_minutes
            : null,
        slotLength = Math.min(
            Number.isInteger(Number(searchParams.get('minutes'))) &&
                Number(searchParams.get('minutes')) >= 5
                ? Math.min(Number(searchParams.get('minutes')), 1440)
                : estimate && estimate > 0
                  ? estimate
                  : 30,
            slotWindow ? slotWindow.end - slotMinute : 1440 - slotMinute
        ),
        creationDate =
            creating ??
            blockCreateSnapshot.entry?.draft.startLocal.slice(0, 10) ??
            (slotTime &&
            visibleContext &&
            visibleContext.from <= anchor &&
            visibleContext.to >= anchor
                ? anchor
                : null);
    const navigateView = (direction: 'prev' | 'next') => {
        const amount = direction === 'prev' ? -1 : 1,
            next =
                view === 'month'
                    ? addOwnerLocalMonths(anchor, amount)
                    : addOwnerLocalDays(
                          anchor,
                          view === 'week' ? 7 * amount : amount
                      );
        commitLocation(next, view, true);
    };
    const period = ownerCalendarRange('week', anchor, ownerFirstDay);
    const heading = (d: Date, format: string) =>
        formatInTimeZone(d, 'UTC', format, { locale });
    const title =
        view === 'week'
            ? plannerText('Week')
            : heading(currentDate, view === 'day' ? 'd MMMM' : 'LLLL yyyy');
    const subtitle =
        view === 'week'
            ? heading(nominalDate(period.from), 'd MMMM') +
              ' — ' +
              heading(nominalDate(period.to), 'd MMMM')
            : view === 'day'
              ? heading(currentDate, 'EEEE · yyyy')
              : null;
    return (
        <div className="lp-calendar">
            <div className="lp-calendar-viewport">
                <header className="lp-cal-header">
                    <div className="lp-cal-heading">
                        <h1>{title}</h1>
                        {subtitle && <p>{subtitle}</p>}
                    </div>
                    <div className="lp-cal-turn">
                        <button
                            type="button"
                            aria-label={plannerText('Previous period')}
                            onClick={() => navigateView('prev')}
                        >
                            <ChevronLeftIcon />
                        </button>
                        <button
                            type="button"
                            onClick={() =>
                                ownerTimezone &&
                                commitLocation(
                                    ownerLocalDate(new Date(), ownerTimezone),
                                    view,
                                    true
                                )
                            }
                        >
                            {t('calendar.today')}
                        </button>
                        <button
                            type="button"
                            aria-label={plannerText('Next period')}
                            onClick={() => navigateView('next')}
                        >
                            <ChevronRightIcon />
                        </button>
                    </div>
                    <div className="lp-switch lp-cal-switch">
                        {(['day', 'week', 'month'] as const).map((option) => (
                            <button
                                type="button"
                                key={option}
                                aria-pressed={option === view}
                                onClick={() =>
                                    commitLocation(anchor, option, true)
                                }
                            >
                                {plannerText(
                                    {
                                        month: 'Month',
                                        week: 'Week',
                                        day: 'Day',
                                    }[option]
                                )}
                            </button>
                        ))}
                    </div>
                    <label
                        className="lp-cal-cancelled"
                        title={plannerText('Show cancelled')}
                    >
                        <input
                            type="checkbox"
                            className="sr-only"
                            aria-label={plannerText('Show cancelled')}
                            checked={showCancelled}
                            onChange={(event) =>
                                setShowCancelled(event.target.checked)
                            }
                        />
                        <EyeSlashIcon />
                    </label>
                    <button
                        type="button"
                        className="lp-cal-add"
                        aria-label={plannerText('Add block')}
                        title={plannerText('Add block')}
                        disabled={
                            Boolean(blockCreateSnapshot.entry) ||
                            !visibleContext ||
                            !blockCreateOwnerUid ||
                            activeOwnerUid !== blockCreateOwnerUid
                        }
                        onClick={() => {
                            if (!blockCreateSnapshot.entry) setCreating(anchor);
                        }}
                    >
                        <PlusIcon />
                    </button>
                </header>
                {isLoadingTasks && (
                    <p role="status">{t('calendar.loadingTasks')}</p>
                )}
                {(error || deepLinkError || balanceError) && (
                    <p role="alert">{error ?? deepLinkError ?? balanceError}</p>
                )}
                <div className="lp-cal-content">
                    {view === 'month' && (
                        <CalendarMonthView
                            currentDate={currentDate}
                            events={events}
                            paymentDeadlines={visibleContext?.payment_deadlines}
                            timezone={
                                visibleContext?.settings.timezone ??
                                ownerTimezone ??
                                'UTC'
                            }
                            firstDayOfWeek={ownerFirstDay}
                            context={visibleContext}
                            now={boundaryNow}
                            onDateClick={(date) =>
                                commitLocation(dateKey(date), 'day', true)
                            }
                            onEventClick={(event) =>
                                choose(event as PlannerCalendarEvent)
                            }
                        />
                    )}{' '}
                    {view === 'week' && (
                        <CalendarWeekView
                            context={visibleContext}
                            now={boundaryNow}
                            onMove={proposeMove}
                            currentDate={currentDate}
                            events={events}
                            paymentDeadlines={visibleContext?.payment_deadlines}
                            virtualContainers={
                                visibleContext?.virtual_containers ?? []
                            }
                            timezone={
                                visibleContext?.settings.timezone ??
                                ownerTimezone ??
                                'UTC'
                            }
                            firstDayOfWeek={ownerFirstDay}
                            balance={weekBalance}
                            onDateClick={(date) =>
                                commitLocation(dateKey(date), 'day', true)
                            }
                            onEventClick={(event) =>
                                choose(event as PlannerCalendarEvent)
                            }
                            onTimeSlotClick={openCreate}
                        />
                    )}{' '}
                    {view === 'day' && (
                        <CalendarDayView
                            onRefresh={() => loadContext(true)}
                            context={visibleContext}
                            now={boundaryNow}
                            onMove={proposeMove}
                            firstDayOfWeek={ownerFirstDay}
                            onDateClick={(date) =>
                                commitLocation(dateKey(date), 'day', true)
                            }
                            currentDate={currentDate}
                            events={events}
                            paymentDeadlines={visibleContext?.payment_deadlines}
                            virtualContainers={
                                visibleContext?.virtual_containers ?? []
                            }
                            timezone={
                                visibleContext?.settings.timezone ??
                                ownerTimezone ??
                                'UTC'
                            }
                            onEventClick={(event) =>
                                choose(event as PlannerCalendarEvent)
                            }
                            onTimeSlotClick={openCreate}
                        />
                    )}
                </div>
            </div>
            {selectedBlock && visibleContext && (
                <BlockEditor
                    block={selectedBlock}
                    parentName={parentName(
                        visibleContext,
                        selectedBlock.task_uid
                    )}
                    initialMove={moveDraft}
                    ownerTimezone={visibleContext.settings.timezone}
                    impactLabels={plannerImpactLabels(visibleContext)}
                    now={boundaryNow}
                    onReload={() => loadContext(true)}
                    onClose={closeSelected}
                />
            )}
            {creationDate &&
                visibleContext &&
                (!visibleContext.backlog_paged ||
                    !!visibleContext.availableBacklog) &&
                blockCreateOwnerUid &&
                activeOwnerUid === blockCreateOwnerUid && (
                    <NewBlockEditor
                        ownerUid={blockCreateOwnerUid}
                        initialDate={creationDate}
                        initialStartLocal={
                            slotTime
                                ? localInputValue(anchor, slotMinute)
                                : undefined
                        }
                        initialEndLocal={
                            slotTime
                                ? localInputValue(
                                      anchor,
                                      slotMinute + slotLength
                                  )
                                : undefined
                        }
                        initialTaskUid={slotTask}
                        ownerTimezone={visibleContext.settings.timezone}
                        context={{
                            from: visibleContext.from,
                            to: visibleContext.to,
                            context_etag: visibleContext.context_etag,
                        }}
                        impactLabels={plannerImpactLabels(visibleContext)}
                        tasks={visibleContext.tasks.filter(
                            (task) =>
                                (task.state === 'open' ||
                                    task.state === 'waiting') &&
                                task.archived_at === null &&
                                task.scheduling_eligible
                        )}
                        onReload={reloadCreatedBlock}
                        onExistingBlock={(block) => {
                            const next = new URLSearchParams(searchParams);
                            clearCreation(next);
                            next.set(
                                'date',
                                ownerLocalDate(
                                    new Date(block.start_at),
                                    visibleContext.settings.timezone
                                )
                            );
                            next.set('view', 'day');
                            next.set('block', block.uid);
                            setView('day');
                            navigate({ search: `?${next.toString()}` });
                        }}
                        onClose={() => {
                            setCreating(null);
                            if (!searchParams.has('start')) return;
                            const next = clearCreation(
                                new URLSearchParams(searchParams)
                            );
                            // Reload may have navigated to the saved date while
                            // this callback still holds the original slot URL.
                            const saved = blockCreateSnapshot.entry;
                            if (saved?.phase === 'committed-reload') {
                                next.set(
                                    'date',
                                    saved.draft.startLocal.slice(0, 10)
                                );
                                next.set('view', 'day');
                            }
                            navigate(
                                { search: '?' + next.toString() },
                                { replace: true }
                            );
                        }}
                    />
                )}
        </div>
    );
};
export default Calendar;

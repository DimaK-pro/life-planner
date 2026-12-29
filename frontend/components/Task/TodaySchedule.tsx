import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import {
    CheckIcon,
    XMarkIcon,
    QuestionMarkCircleIcon,
    BellIcon,
    BellSlashIcon,
    NoSymbolIcon,
    ArrowPathIcon,
    CalendarDaysIcon,
} from '@heroicons/react/24/outline';
import { Link } from 'react-router-dom';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
} from '../../utils/plannerService';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    type ScopeStaleReconciler,
} from '../Planner/PreparedScopeRequestHost';
import { TodayAgenda } from './TodayAgenda';
import {
    notificationOperation,
    outcomeOperation,
    stateOperation,
} from '../Calendar/BlockEditor';
import {
    ownerDateRangeInstants,
    ownerLocalDate,
    ownerNextDateBoundaryDelay,
    ownerNextScheduleBoundaryDelay,
} from '../../utils/ownerTime';
import { getCurrentUser } from '../../utils/userUtils';
export interface TodayScheduleProps {
    context: PlannerContextEnvelope;
    localDate: string;
    now?: Date;
    onReload(): Promise<void>;
}
const systemClock = () => new Date();
export function useOwnerDayRollover(
    timezone: string | null,
    onRollover: () => void | Promise<void>,
    clock: () => Date = systemClock,
    onError: (error: unknown) => void = () => undefined
): void {
    const last = useRef<string | null>(
            timezone ? ownerLocalDate(clock(), timezone) : null
        ),
        callback = useRef(onRollover),
        errorCallback = useRef(onError);
    callback.current = onRollover;
    errorCallback.current = onError;
    useEffect(() => {
        if (!timezone) return;
        let cancelled = false,
            timer: ReturnType<typeof setTimeout> | null = null;
        last.current = ownerLocalDate(clock(), timezone);
        const arm = () => {
            if (cancelled) return;
            const now = clock();
            timer = setTimeout(
                () => {
                    if (cancelled) return;
                    const date = ownerLocalDate(clock(), timezone),
                        changed = date !== last.current;
                    if (changed) last.current = date;
                    void Promise.resolve(
                        changed ? callback.current() : undefined
                    )
                        .catch((caught) => {
                            if (!cancelled) errorCallback.current(caught);
                        })
                        .finally(() => {
                            if (!cancelled) arm();
                        });
                },
                ownerNextDateBoundaryDelay(now, timezone) + 50
            );
        };
        arm();
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    }, [timezone, clock]);
}
export function useScheduleBoundaryClock(
    timezone: string,
    blocks: readonly ScheduleBlock[],
    fixedNow?: Date
): Date {
    const [value, setValue] = useState(() => fixedNow ?? new Date()),
        boundaryKey = blocks
            .flatMap((block) => [block.start_at, block.end_at])
            .sort()
            .join('|');
    useEffect(() => {
        if (fixedNow) {
            setValue(fixedNow);
            return;
        }
        let cancelled = false,
            timer: ReturnType<typeof setTimeout> | null = null;
        const instants = boundaryKey ? boundaryKey.split('|') : [];
        const arm = () => {
            if (cancelled) return;
            const current = new Date(),
                delay = ownerNextScheduleBoundaryDelay(
                    current,
                    timezone,
                    instants
                );
            timer = setTimeout(
                () => {
                    if (cancelled) return;
                    setValue(new Date());
                    arm();
                },
                Math.min(delay, 60000 - (current.getTime() % 60000)) + 25
            );
        };
        setValue(new Date());
        arm();
        return () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        };
    }, [boundaryKey, fixedNow, timezone]);
    return value;
}
export const todayBlocks = (
    context: PlannerContextEnvelope,
    localDate: string
) => {
    const { startAt, endAt } = ownerDateRangeInstants(
            localDate,
            localDate,
            context.settings.timezone
        ),
        start = Date.parse(startAt),
        end = Date.parse(endAt);
    return context.blocks
        .filter(
            (block) =>
                Date.parse(block.start_at) < end &&
                Date.parse(block.end_at) > start
        )
        .sort((a, b) =>
            a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : 0
        );
};
const time = (instant: string, timezone: string) =>
    new Intl.DateTimeFormat(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: timezone,
    }).format(new Date(instant));
const scheduleControlClass =
    'inline-flex h-11 min-w-0 flex-1 items-center justify-center rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50 dark:border-gray-600 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-white';
const TodaySchedule: React.FC<TodayScheduleProps> = ({
    context,
    localDate,
    now,
    onReload,
}) => {
    usePlannerLanguage();

    const clockNow = useScheduleBoundaryClock(
        context.settings.timezone,
        context.blocks,
        now
    );
    const [busy, setBusy] = useState(false),
        requestLocked = usePreparedScopeRequestLocked();
    const [error, setError] = useState<string | null>(null),
        mounted = useRef(true),
        operationBusy = useRef(false),
        dispatchStarted = useRef(false);
    const scopes = new Map<string, string>([
        ...context.projects.map((row) => [row.uid, row.name] as const),
        ...context.areas.map((row) => [row.uid, row.name] as const),
        ...context.goals.map((row) => [row.uid, row.title] as const),
    ]);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        operationBusy.current = false;
        setBusy(false);
        setError(null);
    }, [context.context_etag, localDate]);
    const ensureRouteOwner = (ownerUid: string) => {
            if (!mounted.current)
                throw new Error('TODAY_SCHEDULE_ROUTE_DETACHED');
            if (getCurrentUser()?.uid !== ownerUid)
                throw new Error('TODAY_SCHEDULE_OWNER_CHANGED');
        },
        reloadRoute = async (ownerUid: string) => {
            ensureRouteOwner(ownerUid);
            await onReload();
            ensureRouteOwner(ownerUid);
        };
    const begin = async (next: PlannerOperation) => {
        if (operationBusy.current || requestLocked) return;
        operationBusy.current = true;
        dispatchStarted.current = false;
        const ownerUid = getCurrentUser()?.uid;
        if (!ownerUid) {
            operationBusy.current = false;
            if (mounted.current) setError('TODAY_SCHEDULE_OWNER_REQUIRED');
            return;
        }
        if (mounted.current) {
            setBusy(true);
            setError(null);
        }
        const targetUid =
            'uid' in next && typeof next.uid === 'string' ? next.uid : '';
        const stale: ScopeStaleReconciler = async () => {
            await reloadRoute(ownerUid);
            ensureRouteOwner(ownerUid);
            setError(
                dispatchStarted.current
                    ? plannerText('Schedule changed. Fresh values loaded.')
                    : plannerText(
                          'Schedule changed. Fresh values loaded; preview again.'
                      )
            );
        };
        try {
            await requestRouteOwnedPreparedScope({
                capturedOwnerUid: ownerUid,
                mounted,
                factory: () => {
                    ensureRouteOwner(ownerUid);
                    return preparePlannerAttempt(
                        { changes: [next] },
                        {
                            preview: (request) =>
                                previewPlannerChanges(request, ownerUid),
                            newRequestId: () => crypto.randomUUID(),
                        }
                    );
                },
                apply: (prepared, choices) => {
                    dispatchStarted.current = true;
                    return applyPreparedPlannerAttempt(prepared, choices, {
                        apply: (request) =>
                            applyPlannerChanges(request, ownerUid),
                    });
                },
                onCommitted: async () => {
                    await reloadRoute(ownerUid);
                    ensureRouteOwner(ownerUid);
                },
                onStale: stale,
                targetUids: () => (targetUid ? [targetUid] : []),
            });
        } catch (caught) {
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to correct schedule')
                );
        } finally {
            operationBusy.current = false;
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setBusy(false);
        }
    };
    const trace = (block: ScheduleBlock) => {
        if (!block.task) return '';
        return [
            block.task.project_uid ? scopes.get(block.task.project_uid) : null,
            block.task.area_uid ? scopes.get(block.task.area_uid) : null,
            block.task.goal_uid ? scopes.get(block.task.goal_uid) : null,
        ]
            .filter((value): value is string => Boolean(value))
            .join(' · ');
    };
    const provenance = (block: ScheduleBlock) => {
        if (!block.task) return '';
        return (
            [
                [
                    plannerText('Project'),
                    block.task.project_inherited_from_task_uid,
                ],
                [plannerText('Area'), block.task.area_inherited_from_task_uid],
                [plannerText('Goal'), block.task.goal_inherited_from_task_uid],
            ] as const
        )
            .filter(([, source]) => source && source !== block.task!.uid)
            .map(
                ([label, source]) =>
                    `${label}: ${plannerText('Inherited from')} ${context.tasks.find((task) => task.uid === source)?.name ?? plannerText('Task')}`
            )
            .join(' · ');
    };
    return (
        <section
            aria-labelledby="today-schedule"
            data-testid="today-schedule-clock"
            data-now={clockNow.toISOString()}
            className="space-y-4"
        >
            <h2
                id="today-schedule"
                className="sr-only text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400"
            >
                {plannerText('Today schedule')}
            </h2>
            <TodayAgenda
                refresh={onReload}
                context={context}
                localDate={localDate}
                blocks={todayBlocks(context, localDate)}
                now={clockNow}
                actions={(block, label) => (
                    <div className="lp-event-details">
                        <time>
                            {time(block.start_at, context.settings.timezone)}–
                            {time(block.end_at, context.settings.timezone)}
                        </time>
                        {trace(block) && (
                            <p className="mt-1 break-words text-xs leading-relaxed text-gray-500 dark:text-gray-400">
                                {trace(block)}
                            </p>
                        )}
                        {provenance(block) && (
                            <p className="break-words text-xs text-gray-500 dark:text-gray-400">
                                {provenance(block)}
                            </p>
                        )}
                        <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                            {block.state === 'cancelled'
                                ? plannerText('Cancelled')
                                : block.outcome === 'done'
                                  ? plannerText('Done')
                                  : block.outcome === 'not_done'
                                    ? plannerText('Not done')
                                    : plannerText('Unconfirmed')}
                        </p>
                        <div className="mt-3 flex items-center gap-2 border-t border-gray-100 pt-2 dark:border-gray-700">
                            {block.state === 'scheduled' &&
                                Date.parse(block.start_at) <=
                                    clockNow.getTime() && (
                                    <>
                                        <button
                                            type="button"
                                            className={scheduleControlClass}
                                            disabled={busy || requestLocked}
                                            onClick={() =>
                                                void begin(
                                                    outcomeOperation(
                                                        block,
                                                        'done'
                                                    )
                                                )
                                            }
                                            aria-label={`${plannerText('Done')}: ${label}`}
                                            title={plannerText('Done')}
                                        >
                                            <CheckIcon
                                                className="h-5 w-5"
                                                aria-hidden="true"
                                            />
                                        </button>
                                        <button
                                            type="button"
                                            className={scheduleControlClass}
                                            disabled={busy || requestLocked}
                                            onClick={() =>
                                                void begin(
                                                    outcomeOperation(
                                                        block,
                                                        'not_done'
                                                    )
                                                )
                                            }
                                            aria-label={`${plannerText('Not done')}: ${label}`}
                                            title={plannerText('Not done')}
                                        >
                                            <XMarkIcon
                                                className="h-5 w-5"
                                                aria-hidden="true"
                                            />
                                        </button>
                                        <button
                                            type="button"
                                            className={scheduleControlClass}
                                            disabled={busy || requestLocked}
                                            onClick={() =>
                                                void begin(
                                                    outcomeOperation(
                                                        block,
                                                        null
                                                    )
                                                )
                                            }
                                            aria-label={`${plannerText('Unconfirmed')}: ${label}`}
                                            title={plannerText('Unconfirmed')}
                                        >
                                            <QuestionMarkCircleIcon
                                                className="h-5 w-5"
                                                aria-hidden="true"
                                            />
                                        </button>
                                    </>
                                )}
                            <button
                                type="button"
                                className={scheduleControlClass}
                                disabled={busy || requestLocked}
                                aria-label={
                                    block.notification_mode === 'muted'
                                        ? plannerText('Unmute')
                                        : plannerText('Mute')
                                }
                                title={
                                    block.notification_mode === 'muted'
                                        ? plannerText('Unmute')
                                        : plannerText('Mute')
                                }
                                onClick={() =>
                                    void begin(notificationOperation(block))
                                }
                            >
                                {block.notification_mode === 'muted' ? (
                                    <BellIcon
                                        className="h-5 w-5"
                                        aria-hidden="true"
                                    />
                                ) : (
                                    <BellSlashIcon
                                        className="h-5 w-5"
                                        aria-hidden="true"
                                    />
                                )}
                            </button>
                            {block.lock_policy !== 'locked' && (
                                <button
                                    type="button"
                                    className={scheduleControlClass}
                                    disabled={busy || requestLocked}
                                    aria-label={
                                        block.state === 'cancelled'
                                            ? plannerText('Restore')
                                            : plannerText('Cancel')
                                    }
                                    title={
                                        block.state === 'cancelled'
                                            ? plannerText('Restore')
                                            : plannerText('Cancel')
                                    }
                                    onClick={() =>
                                        void begin(stateOperation(block))
                                    }
                                >
                                    {block.state === 'cancelled' ? (
                                        <ArrowPathIcon
                                            className="h-5 w-5"
                                            aria-hidden="true"
                                        />
                                    ) : (
                                        <NoSymbolIcon
                                            className="h-5 w-5"
                                            aria-hidden="true"
                                        />
                                    )}
                                </button>
                            )}
                            <Link
                                className={scheduleControlClass}
                                aria-label={plannerText('Open in Calendar')}
                                title={plannerText('Open in Calendar')}
                                to={`/calendar?view=day&date=${localDate}&block=${block.uid}`}
                            >
                                <CalendarDaysIcon
                                    className="h-5 w-5"
                                    aria-hidden="true"
                                />
                            </Link>
                        </div>
                    </div>
                )}
            />
            {error && (
                <p
                    role="alert"
                    className="text-sm text-red-600 dark:text-red-400"
                >
                    {error}
                </p>
            )}
        </section>
    );
};
export default TodaySchedule;

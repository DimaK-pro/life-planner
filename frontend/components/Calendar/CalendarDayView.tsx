import { ParentPath } from '../Task/ParentPath';
import { BlockTick } from '../Planner/FocusActions';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    PlusIcon,
    ChevronRightIcon,
    ClockIcon,
} from '@heroicons/react/24/outline';
import type {
    PaymentDeadline,
    VirtualContainer,
} from '../../entities/PlannerContext';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    ownerMinuteOfDay,
    ownerLocalDate,
    type FirstDayOfWeek,
} from '../../utils/ownerTime';
import { shortTitle, calendarTone } from '../../utils/plannerVisuals';
import PaymentDeadlines from './PaymentDeadlines';
import LockBadge from './LockBadge';
import {
    calendarEventSegments,
    calendarSegmentTestId,
    type PlannerCalendarEvent,
    type PlannerCalendarSegment,
} from './types';
import {
    dateKey,
    WeekStrip,
    minuteLabel,
    minuteDuration,
    eventTone,
    eventDraggable,
    eventLive,
    eventVisual,
    localized,
    segmentInfo,
    segmentTime,
    calendarWindows,
    toneIcons,
    type DisplayOptions,
    type OpenSlot,
} from './calendarDisplay';

const HOUR = 108;
const offset = (minute: number) => (minute * HOUR) / 60;
export interface CalendarDayViewProps extends DisplayOptions {
    onRefresh?: () => Promise<unknown>;
    currentDate: Date;
    events: PlannerCalendarEvent[];
    paymentDeadlines?: PaymentDeadline[];
    virtualContainers: VirtualContainer[];
    timezone: string;
    firstDayOfWeek?: FirstDayOfWeek;
    onEventClick(event: PlannerCalendarEvent): void;
    onTimeSlotClick: OpenSlot;
    onDateClick?(date: Date): void;
}
const CalendarDayView: React.FC<CalendarDayViewProps> = ({
    currentDate,
    events,
    paymentDeadlines,
    virtualContainers,
    timezone,
    firstDayOfWeek = 1,
    onEventClick,
    onRefresh,
    onTimeSlotClick,
    onDateClick,
    context,
    now = new Date(),
    onMove,
}) => {
    usePlannerLanguage();
    const date = dateKey(currentDate),
        rows = calendarEventSegments(events, date, date, timezone);
    const active = rows.filter((b) => b.block?.state !== 'cancelled'),
        cancelled = rows.filter((b) => b.block?.state === 'cancelled');
    const slots = calendarWindows(context, date, now).filter((w) => !w.past);
    const booked = new Set(active.map((b) => b.block?.task_uid));
    const tasks =
        context?.tasks.filter(
            (t) =>
                (t.state === 'waiting' || t.state === 'open') &&
                !t.archived_at &&
                t.scheduling_eligible &&
                !booked.has(t.uid) &&
                (!t.defer_until || t.defer_until.slice(0, 10) <= date)
        ) ?? [];
    const parts = [
        localized('Утро', 'Morning'),
        localized('День', 'Afternoon'),
        localized('Вечер', 'Evening'),
    ];
    const [part, setPart] = useState(0),
        [over, setOver] = useState<number | null>(null);
    const scroll = useRef<HTMLElement>(null),
        dragging = useRef<PlannerCalendarSegment | null>(null);
    const today = ownerLocalDate(now, timezone) === date,
        minute = ownerMinuteOfDay(now, timezone);
    const rangeStart = Math.min(
        420,
        ...slots.map((w) => w.start),
        ...active.map((b) => ownerMinuteOfDay(b.start, timezone))
    );
    const rangeEnd = Math.max(
        1320,
        ...slots.map((w) => w.end),
        ...active.map((b) =>
            ownerLocalDate(b.end, timezone) > date
                ? 1440
                : ownerMinuteOfDay(b.end, timezone)
        )
    );
    const percent = (minute: number) =>
        ((minute - rangeStart) * 100) / (rangeEnd - rangeStart) + '%';
    const jump = (hour: number) => {
        if (scroll.current)
            scroll.current.scrollTop = Math.max(0, hour * HOUR - 8);
        setPart(hour >= 17 ? 2 : hour >= 12 ? 1 : 0);
    };
    // Only reposition on entry and date changes. A clock refresh must never move a reading user.
    const ready = !!context && context.from <= date && context.to >= date;
    useEffect(() => {
        jump(
            today && minute >= 600
                ? Math.floor(minute / 60) - 1
                : Math.floor(rangeStart / 60)
        );
    }, [date, timezone, ready]);
    const renderBlock = (b: PlannerCalendarSegment) => {
        const start = ownerMinuteOfDay(b.start, timezone),
            duration = (b.end.valueOf() - b.start.valueOf()) / 60000;
        const tight = duration < 30,
            live = eventLive(b, now),
            tone = eventTone(b, context),
            Icon = toneIcons[tone],
            policy = b.block?.lock_policy;
        const info = segmentInfo(b, timezone, context),
            time = segmentTime(b, timezone),
            left = Math.ceil(
                (new Date(b.block?.end_at ?? b.end).getTime() - now.getTime()) /
                    60000
            );
        const state =
            b.block?.outcome === 'done'
                ? plannerText('Done')
                : b.block?.outcome === 'not_done'
                  ? plannerText('Not done')
                  : live
                    ? localized('Осталось ', 'Remaining ') +
                      minuteDuration(left)
                    : '';
        return (
            <React.Fragment key={b.segmentId}>
                <button
                    type="button"
                    data-testid={calendarSegmentTestId(b)}
                    data-start={b.start.toISOString()}
                    data-end={b.end.toISOString()}
                    data-custom={b.color || undefined}
                    title={info}
                    aria-label={
                        b.title +
                        (b.continuation
                            ? localized(' (продолжение)', ' (continued)')
                            : '')
                    }
                    aria-description={info}
                    className={[
                        'lp-day-block',
                        onRefresh && b.block ? 'lp-has-tick' : '',
                        tone,
                        live ? 'is-live' : '',
                        tight ? 'tight' : '',
                        b.block?.outcome === 'done' ? 'is-done' : '',
                    ].join(' ')}
                    style={
                        {
                            ...eventVisual(b),
                            top: offset(start),
                            height: Math.max(20, offset(duration)),
                            '--lp-lines': Math.max(
                                1,
                                Math.floor(
                                    (offset(duration) - 35 - (state ? 22 : 0)) /
                                        18
                                )
                            ),
                        } as React.CSSProperties
                    }
                    draggable={
                        !!onMove &&
                        eventDraggable(b) &&
                        !b.continuation &&
                        !b.continuesAfter
                    }
                    onDragStart={(e) => {
                        dragging.current = b;
                        e.dataTransfer.setData('text/plain', b.id);
                        e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => {
                        dragging.current = null;
                        setOver(null);
                    }}
                    aria-current={live ? 'time' : undefined}
                    disabled={!b.interactive}
                    onClick={() => onEventClick(b)}
                >
                    <span>
                        <Icon />
                        <b>
                            {b.continuation ? '… ' : ''}
                            {tight ? shortTitle(b.title) : b.title}
                            {b.continuesAfter ? ' …' : ''}
                        </b>
                    </span>
                    <small>
                        {time}
                        {policy && policy !== 'flexible' && (
                            <span className="lp-day-lock" aria-hidden="true">
                                {' '}
                                · <LockBadge policy={policy} />
                            </span>
                        )}
                    </small>
                    {state && duration >= 45 && <strong>{state}</strong>}
                </button>
                {b.interactive && onRefresh && b.block && (
                    <BlockTick
                        block={b.block}
                        tone={tone}
                        now={now}
                        refresh={onRefresh}
                        style={{
                            position: 'absolute',
                            insetInlineEnd: 2,
                            top: offset(start),
                            height: Math.min(
                                44,
                                Math.max(20, offset(duration))
                            ),
                        }}
                    />
                )}
            </React.Fragment>
        );
    };
    return (
        <>
            {onDateClick && (
                <WeekStrip
                    date={date}
                    first={firstDayOfWeek}
                    onDateClick={onDateClick}
                />
            )}
            <PaymentDeadlines deadlines={paymentDeadlines} date={date} />
            <div className="lp-day-layout">
                <div>
                    <div className="lp-day-parts lp-switch">
                        {parts.map((p, i) => (
                            <button
                                type="button"
                                key={p}
                                aria-pressed={i === part}
                                aria-label={
                                    p + ' · ' + minuteLabel((7 + i * 5) * 60)
                                }
                                onClick={() => jump(7 + i * 5)}
                            >
                                {p}
                                <small>{minuteLabel((7 + i * 5) * 60)}</small>
                            </button>
                        ))}
                    </div>
                    <section
                        className="lp-hours"
                        ref={scroll}
                        aria-label={plannerText('Day') + ' ' + date}
                        tabIndex={0}
                        onScroll={(e) => {
                            const h = (e.currentTarget.scrollTop + 12) / HOUR;
                            setPart(h >= 17 ? 2 : h >= 12 ? 1 : 0);
                        }}
                    >
                        <div
                            style={{ height: HOUR * 24, position: 'relative' }}
                        >
                            {Array.from({ length: 24 }, (_, hour) => (
                                <button
                                    type="button"
                                    key={hour}
                                    className="lp-hour"
                                    aria-label={
                                        plannerText('Create at') +
                                        ' ' +
                                        minuteLabel(hour * 60)
                                    }
                                    style={{ height: HOUR, top: hour * HOUR }}
                                    onClick={() =>
                                        onTimeSlotClick(currentDate, hour * 60)
                                    }
                                >
                                    <span>
                                        {minuteLabel(hour * 60)}
                                        {parts[(hour - 7) / 5] && (
                                            <b>{parts[(hour - 7) / 5]}</b>
                                        )}
                                    </span>
                                </button>
                            ))}
                            <div className="lp-time-track">
                                {virtualContainers
                                    .filter((x) => x.local_date === date)
                                    .map((r, i) => (
                                        <div
                                            className="lp-rhythm"
                                            key={
                                                r.start_at + r.primary_area_uid
                                            }
                                            data-testid={
                                                'virtual-container-' + i
                                            }
                                            aria-disabled="true"
                                            style={{
                                                top: offset(
                                                    ownerMinuteOfDay(
                                                        new Date(r.start_at),
                                                        timezone
                                                    )
                                                ),
                                                height: Math.max(
                                                    20,
                                                    offset(
                                                        (Date.parse(r.end_at) -
                                                            Date.parse(
                                                                r.start_at
                                                            )) /
                                                            60000
                                                    )
                                                ),
                                            }}
                                        >
                                            {plannerText(
                                                'Rhythm · not scheduled'
                                            )}{' '}
                                            ·{' '}
                                            {
                                                context?.areas.find(
                                                    (a) =>
                                                        a.uid ===
                                                        r.primary_area_uid
                                                )?.name
                                            }
                                        </div>
                                    ))}
                                {slots.map((w) => (
                                    <button
                                        type="button"
                                        key={w.start}
                                        className={
                                            'lp-empty-slot' +
                                            (over === w.start
                                                ? ' receiving'
                                                : '')
                                        }
                                        title={
                                            minuteLabel(w.start) +
                                            '–' +
                                            minuteLabel(w.end)
                                        }
                                        style={{
                                            top: offset(w.start),
                                            height: offset(w.end - w.start),
                                        }}
                                        onClick={() =>
                                            onTimeSlotClick(
                                                currentDate,
                                                w.start,
                                                w.end
                                            )
                                        }
                                        onDragOver={(e) => {
                                            if (dragging.current) {
                                                e.preventDefault();
                                                setOver(w.start);
                                            }
                                        }}
                                        onDragLeave={() => setOver(null)}
                                        onDrop={(e) => {
                                            e.preventDefault();
                                            if (dragging.current)
                                                onMove?.(
                                                    dragging.current,
                                                    date,
                                                    w.start
                                                );
                                            setOver(null);
                                            dragging.current = null;
                                        }}
                                    >
                                        + {minuteDuration(w.end - w.start)}
                                    </button>
                                ))}
                                {active.map(renderBlock)}
                                {today && (
                                    <div
                                        className="lp-time-line"
                                        style={{ top: offset(minute) }}
                                    >
                                        <span>{minuteLabel(minute)}</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </section>
                    {cancelled.map((b) => (
                        <button
                            key={b.segmentId}
                            type="button"
                            data-testid={calendarSegmentTestId(b)}
                            className="lp-day-cancelled"
                            onClick={() => onEventClick(b)}
                        >
                            {segmentTime(b, timezone)} · {b.title} ·{' '}
                            {plannerText('Cancelled')}
                        </button>
                    ))}
                </div>
                {context && (
                    <aside className="lp-day-side">
                        <section>
                            <header>
                                <h3>{localized('Свободно', 'Free')}</h3>
                                <b>
                                    {minuteDuration(
                                        slots.reduce(
                                            (total, w) =>
                                                total + w.end - w.start,
                                            0
                                        )
                                    )}
                                </b>
                            </header>
                            <div className="lp-day-bar" aria-hidden="true">
                                {active.map((b) => (
                                    <i
                                        className={eventTone(b, context)}
                                        key={b.segmentId}
                                        style={{
                                            left: percent(
                                                ownerMinuteOfDay(
                                                    b.start,
                                                    timezone
                                                )
                                            ),
                                            right:
                                                'calc(100% - ' +
                                                percent(
                                                    ownerLocalDate(
                                                        b.end,
                                                        timezone
                                                    ) > date
                                                        ? 1440
                                                        : ownerMinuteOfDay(
                                                              b.end,
                                                              timezone
                                                          )
                                                ) +
                                                ')',
                                        }}
                                    />
                                ))}
                                {today &&
                                    minute >= rangeStart &&
                                    minute <= rangeEnd && (
                                        <em style={{ left: percent(minute) }} />
                                    )}
                            </div>
                            <div className="lp-day-bounds">
                                <span>{minuteLabel(rangeStart)}</span>
                                <span>{minuteLabel(rangeEnd)}</span>
                            </div>
                            {slots.map((w) => (
                                <button
                                    key={w.start}
                                    type="button"
                                    className="lp-day-slot"
                                    onClick={() =>
                                        onTimeSlotClick(
                                            currentDate,
                                            w.start,
                                            w.end
                                        )
                                    }
                                >
                                    <b>
                                        {minuteLabel(w.start)}–
                                        {minuteLabel(w.end)}
                                    </b>
                                    <small>
                                        {minuteDuration(w.end - w.start)}
                                    </small>
                                    <PlusIcon />
                                </button>
                            ))}
                            {!slots.length && (
                                <p>
                                    {localized(
                                        'Свободных окон нет',
                                        'No free time'
                                    )}
                                </p>
                            )}
                        </section>
                        <section>
                            <header>
                                <h3>
                                    {localized('Без времени', 'Unscheduled')}{' '}
                                    <small>{tasks.length}</small>
                                </h3>
                                <Link to="/tasks">
                                    {localized('Все', 'All')}
                                    <ChevronRightIcon />
                                </Link>
                            </header>
                            {tasks.slice(0, 4).map((task) => {
                                const tone = calendarTone(
                                        task.name,
                                        context.areas.find(
                                            (a) => a.uid === task.area_uid
                                        )?.name
                                    ),
                                    Icon = toneIcons[tone];
                                const gap =
                                    slots.find(
                                        (w) =>
                                            w.end - w.start >=
                                            (task.estimated_minutes ?? 30)
                                    ) ?? slots[0];
                                return (
                                    <button
                                        type="button"
                                        className={'lp-day-task ' + tone}
                                        key={task.uid}
                                        onClick={() =>
                                            onTimeSlotClick(
                                                currentDate,
                                                gap?.start ?? 540,
                                                gap?.end,
                                                task.uid
                                            )
                                        }
                                    >
                                        <Icon />
                                        <span>
                                            <ParentPath
                                                context={context}
                                                uid={task.uid}
                                            />
                                            {task.name}
                                            <small>
                                                {task.estimated_minutes
                                                    ? minuteDuration(
                                                          task.estimated_minutes
                                                      )
                                                    : localized(
                                                          'Без оценки',
                                                          'No estimate'
                                                      )}
                                            </small>
                                        </span>
                                        <ClockIcon />
                                    </button>
                                );
                            })}
                            {!tasks.length && (
                                <p>
                                    {localized(
                                        'Все задачи распределены',
                                        'All tasks scheduled'
                                    )}
                                </p>
                            )}
                        </section>
                    </aside>
                )}
            </div>
        </>
    );
};
export default CalendarDayView;

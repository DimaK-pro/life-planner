import React, { useEffect, useMemo, useState } from 'react';
import { EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
import { monthWorkload } from '../../utils/plannerVisuals';
import i18n from 'i18next';
import type { PaymentDeadline } from '../../entities/PlannerContext';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    addOwnerLocalDays,
    ownerCalendarRange,
    ownerLocalDate,
    type FirstDayOfWeek,
} from '../../utils/ownerTime';
import {
    dateKey,
    dateOf,
    eventLive,
    eventVisual,
    localized,
    minuteDuration,
    segmentTime,
    segmentInfo,
    type DisplayOptions,
} from './calendarDisplay';
import {
    calendarEventSegments,
    calendarSegmentTestId,
    type PlannerCalendarEvent,
    type PlannerCalendarSegment,
} from './types';
import PaymentDeadlines from './PaymentDeadlines';
import LockBadge from './LockBadge';

export interface CalendarMonthViewProps
    extends Pick<DisplayOptions, 'context' | 'now'> {
    currentDate: Date;
    events: PlannerCalendarEvent[];
    paymentDeadlines?: PaymentDeadline[];
    timezone: string;
    firstDayOfWeek?: FirstDayOfWeek;
    onDateClick?(date: Date): void;
    onEventClick?(event: PlannerCalendarEvent): void;
}

export function monthGridDays(
    anchor: string,
    firstDayOfWeek: FirstDayOfWeek = 1
): string[] {
    const month = ownerCalendarRange('month', anchor),
        start = ownerCalendarRange('week', month.from, firstDayOfWeek).from,
        end = ownerCalendarRange('week', month.to, firstDayOfWeek).to,
        days: string[] = [];
    for (let value = start; value <= end; value = addOwnerLocalDays(value, 1))
        days.push(value);
    return days;
}

function MonthItem({
    segment,
    timezone,
    now,
    onEventClick,
}: Pick<CalendarMonthViewProps, 'timezone' | 'onEventClick'> & {
    segment: PlannerCalendarSegment;
    now: Date;
}) {
    const info = segmentInfo(segment, timezone);
    const policy = segment.block?.lock_policy;
    const label =
        segment.title +
        (segment.continuation
            ? localized(' (продолжение)', ' (continued)')
            : '');
    return (
        <button
            type="button"
            className="lp-month-event"
            data-testid={calendarSegmentTestId(segment)}
            data-start={segment.start.toISOString()}
            data-end={segment.end.toISOString()}
            data-current={eventLive(segment, now)}
            data-custom={Boolean(segment.color)}
            data-cancelled={segment.block?.state === 'cancelled'}
            style={eventVisual(segment)}
            title={info}
            aria-label={label}
            aria-description={info}
            disabled={!onEventClick || !segment.interactive}
            onClick={() => onEventClick?.(segment)}
        >
            <span>{segmentTime(segment, timezone)}</span>
            <strong>{label}</strong>
            {policy && policy !== 'flexible' && (
                <span className="lp-month-policy">
                    <LockBadge policy={policy} />
                </span>
            )}
        </button>
    );
}

const CalendarMonthView: React.FC<CalendarMonthViewProps> = ({
    currentDate,
    events,
    paymentDeadlines,
    timezone,
    firstDayOfWeek = 1,
    context,
    now = new Date(),
    onDateClick,
    onEventClick,
}) => {
    usePlannerLanguage();
    const [expanded, setExpanded] = useState<string | null>(null);
    useEffect(() => {
        if (!expanded) return;
        const dismiss = (event: Event) => {
            if (
                event.target instanceof Element &&
                !event.target.closest('.lp-month-actions, [role="dialog"]')
            ) {
                setExpanded(null);
            }
        };
        document.addEventListener('pointerdown', dismiss);
        return () => document.removeEventListener('pointerdown', dismiss);
    }, [expanded]);
    const today = ownerLocalDate(now, timezone);
    const anchor = dateKey(currentDate);
    const days = useMemo(
        () => monthGridDays(anchor, firstDayOfWeek),
        [anchor, firstDayOfWeek]
    );
    const grouped = useMemo(() => {
        const byDay = new Map<string, PlannerCalendarSegment[]>();
        for (const segment of calendarEventSegments(
            events,
            days[0],
            days[days.length - 1],
            timezone
        )) {
            const rows = byDay.get(segment.localDate) ?? [];
            rows.push(segment);
            byDay.set(segment.localDate, rows);
        }
        return byDay;
    }, [days, events, timezone]);
    const weekday = new Intl.DateTimeFormat(i18n.language, {
        weekday: 'short',
        timeZone: 'UTC',
    });
    const fullDate = new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'full',
        timeZone: 'UTC',
    });
    return (
        <section
            className="lp-month"
            aria-label={plannerText('Calendar month')}
        >
            <div className="lp-month-labels" aria-hidden="true">
                {days.slice(0, 7).map((day) => (
                    <span key={day}>{weekday.format(dateOf(day))}</span>
                ))}
            </div>
            <div
                className="lp-month-grid"
                style={
                    {
                        '--lp-week-count': days.length / 7,
                    } as React.CSSProperties
                }
            >
                {days.map((day, index) => {
                    const d = dateOf(day);
                    const rows = grouped.get(day) ?? [];
                    const busy = rows.filter(
                        (row) => row.block?.state !== 'cancelled'
                    );
                    const load =
                        context && busy.length
                            ? monthWorkload(
                                  {
                                      settings: context.settings,
                                      blocks: busy.flatMap((row) =>
                                          row.block ? [row.block] : []
                                      ),
                                  },
                                  day
                              )
                            : null;
                    const description = [
                        localized('Запланировано дел', 'Scheduled items') +
                            ' · ' +
                            busy.length,
                        load?.available &&
                            localized('Занято', 'Booked') +
                                ' ' +
                                minuteDuration(load.occupied) +
                                localized(' из ', ' of ') +
                                minuteDuration(load.available),
                    ]
                        .filter(Boolean)
                        .join(' · ');
                    const open = expanded === day;
                    return (
                        <article
                            key={day}
                            data-date={day}
                            className="lp-month-day"
                            data-outside={
                                day.slice(0, 7) !== anchor.slice(0, 7)
                            }
                            data-weekend={
                                d.getUTCDay() === 0 || d.getUTCDay() === 6
                            }
                        >
                            <button
                                type="button"
                                className="lp-month-date"
                                aria-label={fullDate.format(d)}
                                aria-description={description}
                                title={
                                    load?.available ? description : undefined
                                }
                                aria-current={
                                    day === today ? 'date' : undefined
                                }
                                disabled={!onDateClick}
                                onClick={() => onDateClick?.(d)}
                            >
                                <span className="lp-month-number">
                                    {d.getUTCDate()}
                                </span>
                                <span
                                    className="lp-month-meter"
                                    aria-hidden="true"
                                >
                                    {Array.from(
                                        { length: load?.lines ?? 0 },
                                        (_, i) => (
                                            <i key={i} />
                                        )
                                    )}
                                </span>
                            </button>
                            <PaymentDeadlines
                                deadlines={paymentDeadlines}
                                date={day}
                            />
                            {rows.length > 0 && (
                                <div
                                    className="lp-month-actions"
                                    data-align-end={index % 7 >= 4}
                                    data-above={index >= days.length / 2}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Escape' && open) {
                                            e.currentTarget
                                                .querySelector('button')
                                                ?.focus();
                                            setExpanded(null);
                                        }
                                    }}
                                    onBlur={(e) => {
                                        const next = e.relatedTarget;
                                        if (
                                            next instanceof Element &&
                                            !e.currentTarget.contains(next) &&
                                            !next.closest('[role="dialog"]')
                                        )
                                            setExpanded(null);
                                    }}
                                >
                                    <button
                                        type="button"
                                        className="lp-month-more"
                                        aria-label={
                                            localized(
                                                'Дела за ',
                                                'Items for '
                                            ) + fullDate.format(d)
                                        }
                                        aria-expanded={open}
                                        aria-controls={'month-items-' + day}
                                        onClick={() =>
                                            setExpanded(open ? null : day)
                                        }
                                    >
                                        <EllipsisHorizontalIcon aria-hidden="true" />
                                    </button>
                                    <div
                                        className="lp-month-items"
                                        id={'month-items-' + day}
                                    >
                                        {rows.map((segment) => (
                                            <MonthItem
                                                key={segment.segmentId}
                                                segment={segment}
                                                timezone={timezone}
                                                now={now}
                                                onEventClick={onEventClick}
                                            />
                                        ))}
                                    </div>
                                </div>
                            )}
                        </article>
                    );
                })}
            </div>
        </section>
    );
};
export default CalendarMonthView;

import React, { useEffect, useRef, useState } from 'react';
import {
    ChevronRightIcon,
    PlusIcon,
    InformationCircleIcon,
} from '@heroicons/react/24/outline';
import i18n from 'i18next';
import type {
    PaymentDeadline,
    VirtualContainer,
} from '../../entities/PlannerContext';
import {
    ownerLocalDate,
    ownerMinuteOfDay,
    type FirstDayOfWeek,
} from '../../utils/ownerTime';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import { calendarToneLabels, shortTitle } from '../../utils/plannerVisuals';
import BalanceSummary, { type BalanceRow } from './BalanceSummary';
import PaymentDeadlines from './PaymentDeadlines';
import LockBadge from './LockBadge';
import {
    calendarEventSegments,
    calendarSegmentTestId,
    type PlannerCalendarEvent,
    type PlannerCalendarSegment,
} from './types';
import {
    dateOf,
    dateKey,
    daysOfWeek,
    minuteLabel,
    minuteDuration,
    eventTone,
    eventDraggable,
    eventLive,
    eventVisual,
    localized,
    segmentInfo,
    calendarWindows,
    toneIcons,
    calendarCells as weekCells,
    type CalendarCell as Cell,
    type DisplayOptions,
    type OpenSlot,
} from './calendarDisplay';

export interface CalendarWeekViewProps extends DisplayOptions {
    currentDate: Date;
    events: PlannerCalendarEvent[];
    paymentDeadlines?: PaymentDeadline[];
    virtualContainers?: VirtualContainer[];
    timezone: string;
    firstDayOfWeek?: FirstDayOfWeek;
    balance: BalanceRow[] | null;
    onEventClick?(event: PlannerCalendarEvent): void;
    onDateClick?(date: Date): void;
    onTimeSlotClick?: OpenSlot;
}

export { weekCells };
// Balance rows without stretching sparse days or changing reading order.
export function distributeCells<T>(cells: T[], cols: number): T[][] {
    if (!cells.length) return [];
    const count = Math.ceil(cells.length / cols),
        size = Math.floor(cells.length / count);
    let start = 0;
    return Array.from({ length: count }, (_, n) => {
        const finish = start + size + Number(n < cells.length % count);
        const row = cells.slice(start, finish);
        start = finish;
        return row;
    });
}

// At eight columns a phone fits about seven Cyrillic characters per line.
// Keep short words whole and offer a soft break inside a longer single label.
export function compactWeekLabel(title: string): string {
    const short = shortTitle(title);
    const words = short.split(' ');
    if (words.length <= 2 && words.every((word) => word.length <= 7))
        return short;
    const phrase = title
        .trim()
        .split(/[,;:!?]|\s+[·—–]\s+/u)[0]
        .split(/\s+/u);
    const verb = /ть(ся)?$/iu.test(phrase[0]);
    const object =
        verb &&
        phrase
            .slice(1)
            .filter(
                (word) =>
                    word.length >= 3 &&
                    !/(ую|ого|ому|уюся|ыми|ой|ая|ые|ый)$/iu.test(word)
            )
            .sort((a, b) => b.length - a.length)[0];
    const word = object
        ? object.charAt(0).toUpperCase() + object.slice(1)
        : words[0];
    if (word.length <= 7) return word;
    const mid = Math.floor(word.length / 2);
    const split = [mid, mid + 1, mid - 1, mid + 2, mid - 2].find(
        (i) => i >= 3 && i <= 6 && /[аеёиоуыэюя]/iu.test(word[i - 1])
    );
    return split ? word.slice(0, split) + '\u00ad' + word.slice(split) : word;
}

const CalendarWeekView: React.FC<CalendarWeekViewProps> = ({
    currentDate,
    events,
    paymentDeadlines,
    virtualContainers = [],
    timezone,
    firstDayOfWeek = 1,
    balance,
    context,
    now = new Date(),
    onDateClick,
    onTimeSlotClick,
    onEventClick,
    onMove,
}) => {
    usePlannerLanguage();
    const days = daysOfWeek(dateKey(currentDate), firstDayOfWeek),
        today = ownerLocalDate(now, timezone);
    const segments = calendarEventSegments(events, days[0], days[6], timezone);
    const [open, setOpen] = useState<string | null>(null),
        [expanded, setExpanded] = useState<string[]>([]),
        [cols, setCols] = useState(8),
        [compact, setCompact] = useState(false);
    const board = useRef<HTMLElement>(null),
        dragging = useRef<PlannerCalendarSegment | null>(null);
    const [over, setOver] = useState<string | null>(null);
    useEffect(() => {
        const el = board.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => {
            setCols(entry.contentRect.width < 336 ? 6 : 8);
            setCompact(entry.contentRect.width <= 485);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    const weekday = new Intl.DateTimeFormat(i18n.language, {
        weekday: 'short',
        timeZone: 'UTC',
    });
    const month = new Intl.DateTimeFormat(i18n.language, {
        month: 'short',
        timeZone: 'UTC',
    });
    const renderCell = (cell: Cell, date: string) => {
        const key = date + '-' + cell.minute;
        if ('gap' in cell) {
            const { gap } = cell;
            const desc =
                minuteLabel(gap.start) +
                '–' +
                minuteLabel(gap.end) +
                ' · ' +
                minuteDuration(gap.end - gap.start);
            return (
                <button
                    key={key}
                    type="button"
                    className={
                        'lp-week-gap' +
                        (over === key ? ' receiving' : '') +
                        (gap.active ? ' ongoing' : '')
                    }
                    disabled={gap.past || !onTimeSlotClick}
                    title={desc}
                    aria-label={
                        (gap.past
                            ? localized('Было окно', 'Past opening')
                            : localized('Свободно', 'Free')) +
                        ' · ' +
                        desc
                    }
                    onClick={() =>
                        onTimeSlotClick?.(dateOf(date), gap.start, gap.end)
                    }
                    onDragOver={(e) => {
                        if (!gap.past && dragging.current) {
                            e.preventDefault();
                            setOver(key);
                        }
                    }}
                    onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node))
                            setOver(null);
                    }}
                    onDrop={(e) => {
                        e.preventDefault();
                        setOver(null);
                        if (!gap.past && dragging.current)
                            onMove?.(dragging.current, date, gap.start);
                        dragging.current = null;
                    }}
                >
                    <span className="lp-week-time">
                        {minuteLabel(gap.start)}
                        {!gap.past && <PlusIcon />}
                    </span>
                    <span className="lp-week-free">
                        {gap.past
                            ? localized('Было окно', 'Past')
                            : localized('Свободно', 'Free')}
                    </span>
                    <span className="lp-week-mini">
                        {gap.past
                            ? localized('Было', 'Past')
                            : localized('Окно', 'Free')}
                    </span>
                    <span className="lp-week-len">
                        {minuteDuration(gap.end - gap.start, true)}
                    </span>
                </button>
            );
        }
        const b = cell.segment,
            policy = b.block?.lock_policy,
            live = eventLive(b, now);
        const label = compact ? compactWeekLabel(b.title) : shortTitle(b.title);
        const tone = eventTone(b, context),
            Icon = toneIcons[tone];
        const detail =
            segmentInfo(b, timezone, context) +
            ' · ' +
            plannerText(calendarToneLabels[tone]);
        return (
            <button
                type="button"
                key={b.segmentId}
                data-testid={calendarSegmentTestId(b)}
                data-start={b.start.toISOString()}
                data-end={b.end.toISOString()}
                data-custom={b.color || undefined}
                title={detail}
                aria-label={
                    b.title +
                    (b.continuation
                        ? localized(' (продолжение)', ' (continued)')
                        : '')
                }
                aria-description={detail}
                className={[
                    'lp-week-cell',
                    tone,
                    live ? 'is-live' : '',
                    b.block?.outcome === 'done' ? 'is-done' : '',
                    b.block?.state === 'cancelled' ? 'is-cancelled' : '',
                ].join(' ')}
                style={eventVisual(b)}
                aria-current={live ? 'time' : undefined}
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
                disabled={!onEventClick || !b.interactive}
                onClick={() => onEventClick?.(b)}
            >
                <span className="lp-week-time">
                    {minuteLabel(cell.minute)}
                    <Icon className="lp-week-type" />
                    {policy && policy !== 'flexible' && (
                        <span className="lp-week-lock" aria-hidden="true">
                            <LockBadge policy={policy} />
                        </span>
                    )}
                </span>
                <b
                    data-short={
                        (compact &&
                            label.length <= 7 &&
                            !b.continuation &&
                            !b.continuesAfter) ||
                        undefined
                    }
                >
                    {b.continuation ? '… ' : ''}
                    {label}
                    {b.continuesAfter ? ' …' : ''}
                </b>
            </button>
        );
    };
    return (
        <section
            ref={board}
            className="lp-week"
            aria-label={plannerText('Calendar week')}
        >
            {days.map((date) => {
                const d = dateOf(date),
                    windows = calendarWindows(context, date, now),
                    available = windows.filter((w) => !w.past);
                const freeMinutes = available.reduce(
                    (sum, w) => sum + w.end - w.start,
                    0
                );
                const rows = segments.filter((b) => b.localDate === date),
                    cells = weekCells(rows, windows, timezone);
                const limit = cols * 3,
                    spill = cells.length > limit && !expanded.includes(date);
                const tiles = cells
                    .slice(0, spill ? limit - 1 : undefined)
                    .map((cell) => renderCell(cell, date));
                if (spill)
                    tiles.push(
                        <button
                            key="more"
                            className="lp-week-more"
                            type="button"
                            onClick={() => setExpanded((old) => [...old, date])}
                        >
                            {localized('Ещё', 'More')}{' '}
                            {cells.length - limit + 1}
                        </button>
                    );
                const rhythms = virtualContainers.filter(
                    (x) => x.local_date === date
                );
                const label =
                    weekday.format(d) +
                    ', ' +
                    d.getUTCDate() +
                    ' ' +
                    month.format(d).replace(/\.$/, '');
                return (
                    <article className="lp-week-line" key={date}>
                        <div className="lp-week-label">
                            <button
                                type="button"
                                aria-current={
                                    date === today ? 'date' : undefined
                                }
                                className="lp-week-day"
                                disabled={!onDateClick}
                                onClick={() => onDateClick?.(d)}
                            >
                                <b>{label}</b>
                                <ChevronRightIcon />
                            </button>
                            <button
                                type="button"
                                className="lp-week-slots"
                                aria-expanded={open === date}
                                aria-label={
                                    localized('Свободные окна', 'Free time') +
                                    ' · ' +
                                    label
                                }
                                onClick={() =>
                                    setOpen(open === date ? null : date)
                                }
                            >
                                {freeMinutes
                                    ? minuteDuration(freeMinutes) +
                                      localized(' своб.', ' free')
                                    : localized('Нет окон', 'No gaps')}
                                <PlusIcon />
                            </button>
                        </div>
                        <div
                            className="lp-week-lane"
                            style={
                                { '--lp-cells': cols } as React.CSSProperties
                            }
                        >
                            {distributeCells(tiles, cols).map((parts, n) => (
                                <div className="lp-week-row" key={n}>
                                    {parts}
                                </div>
                            ))}
                            <PaymentDeadlines
                                deadlines={paymentDeadlines}
                                date={date}
                            />
                            {rhythms.map((r, j) => (
                                <small
                                    key={r.start_at + r.primary_area_uid}
                                    data-testid={'virtual-container-' + j}
                                    aria-disabled="true"
                                    className="lp-rhythm"
                                >
                                    {minuteLabel(
                                        ownerMinuteOfDay(
                                            new Date(r.start_at),
                                            timezone
                                        )
                                    )}
                                    –
                                    {minuteLabel(
                                        ownerMinuteOfDay(
                                            new Date(r.end_at),
                                            timezone
                                        )
                                    )}{' '}
                                    · {plannerText('Rhythm · not scheduled')} ·{' '}
                                    {
                                        context?.areas.find(
                                            (a) => a.uid === r.primary_area_uid
                                        )?.name
                                    }
                                </small>
                            ))}
                            {open === date && (
                                <div className="lp-week-options">
                                    {available.map((w) => (
                                        <button
                                            type="button"
                                            key={w.start}
                                            onClick={() =>
                                                onTimeSlotClick?.(
                                                    d,
                                                    w.start,
                                                    w.end
                                                )
                                            }
                                        >
                                            {minuteLabel(w.start)}–
                                            {minuteLabel(w.end)} ·{' '}
                                            {minuteDuration(w.end - w.start)}
                                            <PlusIcon />
                                        </button>
                                    ))}
                                    <button
                                        type="button"
                                        disabled={!onTimeSlotClick}
                                        aria-label={
                                            localized(
                                                'Добавить на ',
                                                'Create on '
                                            ) + date
                                        }
                                        onClick={() => onTimeSlotClick?.(d)}
                                    >
                                        {localized(
                                            'Другое время',
                                            'Other time'
                                        )}
                                        <PlusIcon />
                                    </button>
                                </div>
                            )}
                        </div>
                    </article>
                );
            })}
            <footer className="lp-week-foot">
                <div>
                    {Object.entries(calendarToneLabels).map(([tone, key]) => {
                        const title = plannerText(key);
                        const Icon = toneIcons[tone];
                        return (
                            <span key={tone} className={tone} title={title}>
                                <Icon />
                                {title}
                            </span>
                        );
                    })}
                </div>
                <details>
                    <summary>
                        <InformationCircleIcon />
                        {localized('Как читать', 'How to read')}
                    </summary>
                    <p>
                        {localized(
                            'Дела идут слева направо по рядам. Вверху указано начало. Нажми на дело, чтобы открыть его целиком. Пустые окна показывают свободное время. Чем насыщеннее синий, тем ближе дело к работе. Плюс у даты откроет все окна, включая вечер.',
                            'Read left to right. Select a task to see its end time. Empty cells are free windows. Work has the strongest blue. The plus next to the date shows all free time, including after the last block.'
                        )}
                    </p>
                </details>
            </footer>
            {balance && balance.length > 0 && (
                <details className="lp-week-balance">
                    <summary>{plannerText('Planning balance')}</summary>
                    <BalanceSummary rows={balance} />
                </details>
            )}
        </section>
    );
};
export default CalendarWeekView;

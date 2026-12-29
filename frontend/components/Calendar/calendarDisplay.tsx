import { parentName } from '../../utils/taskTree';
import React from 'react';
import i18n from 'i18next';
import {
    BoltIcon,
    BriefcaseIcon,
    FolderIcon,
    HeartIcon,
    HomeIcon,
    MoonIcon,
    SunIcon,
} from '@heroicons/react/24/outline';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import { calendarTone, freeWindows } from '../../utils/plannerVisuals';
import {
    addOwnerLocalDays,
    ownerLocalDate,
    ownerMinuteOfDay,
    ownerCalendarRange,
    type FirstDayOfWeek,
} from '../../utils/ownerTime';
import {
    calendarEventColors,
    type PlannerCalendarEvent,
    type PlannerCalendarSegment,
} from './types';
import { plannerText } from '../../utils/plannerTranslation';

export const localized = (ru: string, en: string) =>
    i18n.language?.startsWith('ru') ? ru : en;
export const dateOf = (key: string) => new Date(key + 'T12:00:00Z');
export const dateKey = (date: Date) => date.toISOString().slice(0, 10);
export const minuteLabel = (minute: number) =>
    String(Math.floor(minute / 60)).padStart(2, '0') +
    ':' +
    String(minute % 60).padStart(2, '0');
export const localInputValue = (date: string, minute: number) =>
    addOwnerLocalDays(date, Math.floor(minute / 1440)) +
    'T' +
    minuteLabel(minute % 1440);
export const minuteDuration = (minutes: number, compact = false) => {
    const hours = Math.floor(minutes / 60),
        rest = minutes % 60;
    const join = compact ? '' : ' ';
    return [
        hours ? hours + join + localized('ч', 'h') : '',
        rest || !hours
            ? rest + join + localized(compact ? 'м' : 'мин', 'm')
            : '',
    ]
        .filter(Boolean)
        .join(' ');
};
export const daysOfWeek = (date: string, first: FirstDayOfWeek) => {
    const { from } = ownerCalendarRange('week', date, first);
    return Array.from({ length: 7 }, (_, i) => addOwnerLocalDays(from, i));
};
export type CalendarSlot = { start: number; end: number };
export type OpenSlot = (
    date: Date,
    start?: number,
    end?: number,
    taskUid?: string
) => void;
export type ProposeMove = (
    event: PlannerCalendarEvent,
    date: string,
    minute: number
) => void;
export interface DisplayOptions {
    context?: PlannerContextEnvelope | null;
    now?: Date;
    onMove?: ProposeMove;
}
export function eventTone(
    item: PlannerCalendarEvent,
    context?: PlannerContextEnvelope | null
) {
    const area = context?.areas.find((a) => a.uid === item.primaryAreaUid);
    return calendarTone(item.title, area?.name, item.block?.kind);
}
export const toneIcons = {
    food: SunIcon,
    rest: MoonIcon,
    personal: FolderIcon,
    work: BriefcaseIcon,
    move: BoltIcon,
    home: HomeIcon,
    family: HeartIcon,
};
export const eventLive = (b: PlannerCalendarEvent, now: Date) =>
    b.block?.state !== 'cancelled' && b.start <= now && b.end > now;
export const eventDraggable = (b: PlannerCalendarEvent) =>
    b.interactive &&
    b.block?.state === 'scheduled' &&
    b.block.lock_policy === 'flexible';
export function eventVisual(b: PlannerCalendarEvent): React.CSSProperties {
    // Preserve explicit custom colours; the calendar theme styles native categories.
    return b.color
        ? calendarEventColors(b.color)
        : { backgroundColor: '#d2e8f1', color: '#1b4255' };
}
export function segmentTime(b: PlannerCalendarSegment, tz: string) {
    return (
        minuteLabel(ownerMinuteOfDay(b.start, tz)) +
        '–' +
        minuteLabel(
            ownerLocalDate(b.end, tz) > b.localDate
                ? 1440
                : ownerMinuteOfDay(b.end, tz)
        )
    );
}
export function segmentInfo(
    b: PlannerCalendarSegment,
    tz: string,
    context?: PlannerContextEnvelope | null
) {
    const policy = b.block?.lock_policy;
    const status =
        b.block?.state === 'cancelled'
            ? plannerText('Cancelled')
            : b.block?.outcome === 'done'
              ? plannerText('Done')
              : b.block?.outcome === 'not_done'
                ? plannerText('Not done')
                : '';
    return [
        segmentTime(b, tz),
        b.title,
        parentName(context, b.block?.task_uid),
        policy
            ? plannerText(
                  policy === 'locked'
                      ? 'Locked'
                      : policy === 'protected'
                        ? 'Protected'
                        : 'Flexible'
              )
            : '',
        status,
    ]
        .filter(Boolean)
        .join(' · ');
}

export function calendarWindows(
    context: PlannerContextEnvelope | null | undefined,
    date: string,
    now: Date
) {
    if (!context || context.from > date || context.to < date) return [];
    const tz = context.settings.timezone,
        today = ownerLocalDate(now, tz);
    const minute =
        date < today ? 1440 : date === today ? ownerMinuteOfDay(now, tz) : -1;
    return freeWindows(context, date)
        .map(({ start, end }) => ({
            start: end <= minute ? start : Math.max(start, minute),
            end,
            past: end <= minute,
            active: start <= minute && minute < end,
        }))
        .filter((s) => s.end > s.start);
}
export type CalendarWindow = ReturnType<typeof calendarWindows>[number];

// Week uses a chronological sequence of tasks and gaps. Each opening
// gets one position before or between scheduled events, never after the last.
export type CalendarCell =
    | { minute: number; segment: PlannerCalendarSegment }
    | { minute: number; gap: CalendarWindow };
export function calendarCells(
    rows: PlannerCalendarSegment[],
    windows: CalendarWindow[],
    tz: string
): CalendarCell[] {
    const occupied = rows.filter((b) => b.block?.state !== 'cancelled');
    const last = occupied.reduce(
        (end, b) =>
            Math.max(
                end,
                ownerLocalDate(b.end, tz) > b.localDate
                    ? 1440
                    : ownerMinuteOfDay(b.end, tz)
            ),
        0
    );
    const cells: CalendarCell[] = rows.map((segment) => ({
        minute: ownerMinuteOfDay(segment.start, tz),
        segment,
    }));
    for (const gap of windows) {
        if (!occupied.length || gap.end <= last)
            cells.push({ minute: gap.start, gap });
    }
    return cells.sort((a, b) => a.minute - b.minute);
}

export function WeekStrip({
    date,
    first,
    onDateClick,
}: {
    date: string;
    first: FirstDayOfWeek;
    onDateClick: (date: Date) => void;
}) {
    const day = new Intl.DateTimeFormat(i18n.language, {
        timeZone: 'UTC',
        weekday: 'short',
    });
    const label = new Intl.DateTimeFormat(i18n.language, {
        timeZone: 'UTC',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
    });
    return (
        <div className="lp-date-strip">
            {daysOfWeek(date, first).map((key) => {
                const d = dateOf(key);
                return (
                    <button
                        key={key}
                        type="button"
                        aria-pressed={key === date}
                        aria-label={label.format(d)}
                        onClick={() => onDateClick(d)}
                    >
                        <span>{day.format(d)}</span>
                        <b>{d.getUTCDate()}</b>
                    </button>
                );
            })}
        </div>
    );
}

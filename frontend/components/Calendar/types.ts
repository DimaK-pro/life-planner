import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import {
    addOwnerLocalDays,
    ownerDateRangeInstants,
    ownerMinuteOfDay,
} from '../../utils/ownerTime';

export interface PlannerCalendarEvent {
    id: string;
    title: string;
    start: Date;
    end: Date;
    type: 'event';
    startMinuteOfHour: number;
    source: 'block' | 'virtual-container';
    interactive: boolean;
    block?: ScheduleBlock;
    primaryAreaUid?: string | null;
    primaryGoalUid?: string | null;
    color?: string;
}

export function calendarEvents(
    context: PlannerContextEnvelope,
    includeCancelled = false
): PlannerCalendarEvent[] {
    return context.blocks
        .filter((block) => includeCancelled || block.state !== 'cancelled')
        .map((block) => ({
            id: block.uid,
            title:
                block.task?.name ?? (block.kind === 'rest' ? 'Rest' : 'Fixed event'),
            start: new Date(block.start_at),
            end: new Date(block.end_at),
            type: 'event' as const,
            startMinuteOfHour:
                ownerMinuteOfDay(
                    new Date(block.start_at),
                    context.settings.timezone
                ) % 60,
            source: 'block' as const,
            interactive: true,
            block,
            primaryAreaUid: block.task?.area_uid ?? null,
            primaryGoalUid: block.task?.goal_uid ?? null,
        }))
        .sort(
            (a, b) =>
                a.start.getTime() - b.start.getTime() ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        );
}

export const HOUR_HEIGHT_PX = 72;
// Native palette/custom hex colors keep small event and policy text readable.
export const calendarEventColors = (color?: string) => {
    const backgroundColor = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color ?? '')
        ? color!
        : '#2563eb';
    const hex = backgroundColor.slice(1);
    const channels = (
        hex.length === 3
            ? hex
                  .split('')
                  .map((value) => value + value)
                  .join('')
            : hex
    )
        .match(/../g)!
        .map((value) => parseInt(value, 16) / 255)
        .map((value) =>
            value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
        );
    const luminance =
        channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    return {
        backgroundColor,
        color:
            1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05
                ? '#ffffff'
                : '#000000',
    };
};
export const eventGeometry = (
    event: PlannerCalendarEvent,
    ownerMinute: number
) => ({
    top: (ownerMinute / 60) * HOUR_HEIGHT_PX,
    height: Math.max(
        20,
        ((event.end.getTime() - event.start.getTime()) / 60000 / 60) *
            HOUR_HEIGHT_PX
    ),
});
export interface PlannerCalendarSegment extends PlannerCalendarEvent {
    segmentId: string;
    localDate: string;
    continuation: boolean;
    continuesAfter: boolean;
}
export function calendarEventSegments(
    events: readonly PlannerCalendarEvent[],
    from: string,
    to: string,
    timezone: string
): PlannerCalendarSegment[] {
    if (from > to) throw new Error('INVALID_CALENDAR_SEGMENT_RANGE');
    const result: PlannerCalendarSegment[] = [];
    for (
        let localDate = from;
        localDate <= to;
        localDate = addOwnerLocalDays(localDate, 1)
    ) {
        const day = ownerDateRangeInstants(localDate, localDate, timezone),
            dayStart = new Date(day.startAt).getTime(),
            dayEnd = new Date(day.endAt).getTime();
        for (const event of events) {
            const sourceStart = event.start.getTime(),
                sourceEnd = event.end.getTime(),
                start = Math.max(sourceStart, dayStart),
                end = Math.min(sourceEnd, dayEnd);
            if (end <= start) continue;
            result.push({
                ...event,
                start: new Date(start),
                end: new Date(end),
                segmentId: `${event.id}:${localDate}`,
                localDate,
                continuation: sourceStart < dayStart,
                continuesAfter: sourceEnd > dayEnd,
            });
        }
    }
    return result.sort(
        (left, right) =>
            left.start.getTime() - right.start.getTime() ||
            (left.segmentId < right.segmentId
                ? -1
                : left.segmentId > right.segmentId
                  ? 1
                  : 0)
    );
}
export const calendarSegmentTestId = (segment: PlannerCalendarSegment) =>
    `calendar-event-${segment.id}${segment.continuation ? `-${segment.localDate}` : ''}`;

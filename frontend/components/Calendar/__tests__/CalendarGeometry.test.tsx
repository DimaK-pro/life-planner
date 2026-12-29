import React from 'react';
import { render, screen, within } from '@testing-library/react';
import CalendarWeekView from '../CalendarWeekView';
import CalendarMonthView, { monthGridDays } from '../CalendarMonthView';
import CalendarDayView from '../CalendarDayView';
import AreaRhythmLayer from '../AreaRhythmLayer';
import BalanceSummary, { balanceRows } from '../BalanceSummary';
import type { PlannerCalendarEvent } from '../types';
import type { VirtualContainer } from '../../../entities/PlannerContext';

const BLOCK_UID = '00000000-0000-4000-8000-000000001701';
const AREA_UID = '00000000-0000-4000-8000-000000001702';
const GOAL_UID = '00000000-0000-4000-8000-000000001703';
const TASK_UID = '00000000-0000-4000-8000-000000001704';
const BLOCK_TASK = {
    uid: TASK_UID,
    name: 'Focus',
    state: 'open' as const,
    archived_at: null,
    project_uid: null,
    project_inherited_from_task_uid: null,
    goal_uid: GOAL_UID,
    goal_inherited_from_task_uid: TASK_UID,
    area_uid: AREA_UID,
    area_inherited_from_task_uid: TASK_UID,
};
const calendarEvent = (
    id: string,
    start: string,
    end: string
): PlannerCalendarEvent => ({
    id,
    title: 'Focus',
    start: new Date(start),
    end: new Date(end),
    type: 'event',
    startMinuteOfHour: 30,
    source: 'block',
    interactive: true,
    primaryAreaUid: AREA_UID,
    primaryGoalUid: GOAL_UID,
    block: {
        uid: id,
        task_uid: TASK_UID,
        task: BLOCK_TASK,
        kind: 'fixed_event',
        start_at: start,
        end_at: end,
        state: 'scheduled',
        lock_policy: 'protected',
        notification_mode: 'default',
        outcome: null,
        version: 1,
    },
});
const virtualContainer = (): VirtualContainer => ({
    type: 'virtual_rhythm',
    local_date: '2026-09-01',
    start_at: '2026-09-01T06:00:00Z',
    end_at: '2026-09-01T08:00:00Z',
    primary_area_uid: AREA_UID,
});

const lockedEvent = (id: string, policy: 'protected' | 'locked') => ({
    ...calendarEvent(
        id,
        '2026-09-01T22:30:00.000Z',
        '2026-09-02T01:15:00.000Z'
    ),
    block: {
        ...calendarEvent(
            id,
            '2026-09-01T22:30:00.000Z',
            '2026-09-02T01:15:00.000Z'
        ).block!,
        lock_policy: policy,
    },
});

it.each(['day', 'week', 'month'] as const)(
    'keeps small policy text at AA contrast in %s with native and custom colors',
    (view) => {
        const events = [undefined, '#ffffff', '#000000'].map(
            (color, index) => ({
                ...calendarEvent(
                    `contrast-${index}`,
                    '2026-09-01T06:30:00.000Z',
                    '2026-09-01T07:15:00.000Z'
                ),
                color,
            })
        );
        const props = {
            currentDate: new Date('2026-09-01T12:00:00Z'),
            events,
            virtualContainers: [],
            timezone: 'UTC',
            balance: null,
            onEventClick: jest.fn(),
            onTimeSlotClick: jest.fn(),
        };
        render(
            view === 'day' ? (
                <CalendarDayView {...props} />
            ) : view === 'week' ? (
                <CalendarWeekView {...props} />
            ) : (
                <CalendarMonthView {...props} />
            )
        );
        const luminance = (color: string) => {
            const rgb = color
                .match(/\d+/g)!
                .slice(0, 3)
                .map(Number)
                .map((value) => {
                    const channel = value / 255;
                    return channel <= 0.04045
                        ? channel / 12.92
                        : ((channel + 0.055) / 1.055) ** 2.4;
                });
            return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
        };
        for (let index = 0; index < events.length; index++) {
            const block = screen.getByTestId(
                `calendar-event-contrast-${index}`
            );
            const style = getComputedStyle(block),
                background = luminance(style.backgroundColor),
                foreground = luminance(
                    block.classList.contains('text-white')
                        ? 'rgb(255,255,255)'
                        : style.color
                );
            expect(
                (Math.max(background, foreground) + 0.05) /
                    (Math.min(background, foreground) + 0.05)
            ).toBeGreaterThanOrEqual(4.5);
            expect(within(block).getByText('Protected')).toBeVisible();
        }
    }
);

it('renders protected and locked text with their icons in every calendar view, including continuations', () => {
    const protectedEvent = calendarEvent(
            BLOCK_UID,
            '2026-09-01T06:30:00.000Z',
            '2026-09-01T07:15:00.000Z'
        ),
        locked = lockedEvent('00000000-0000-4000-8000-000000001705', 'locked'),
        events = [protectedEvent, locked],
        expectPolicyChrome = () => {
            const protectedBlock = screen.getByTestId(
                    `calendar-event-${BLOCK_UID}`
                ),
                lockedBlock = screen.getByTestId(
                    'calendar-event-00000000-0000-4000-8000-000000001705'
                );
            expect(protectedBlock).toHaveAccessibleName('Focus');
            expect(lockedBlock).toHaveAccessibleName('Focus');
            expect(within(protectedBlock).getByText('Protected')).toBeVisible();
            expect(within(lockedBlock).getByText('Locked')).toBeVisible();
            expect(protectedBlock.querySelector('svg')).not.toBeNull();
            expect(lockedBlock.querySelector('svg')).not.toBeNull();
        };

    const week = render(
        <CalendarWeekView
            currentDate={new Date('2026-09-01T12:00:00Z')}
            events={events}
            virtualContainers={[]}
            timezone="UTC"
            balance={null}
        />
    );
    expectPolicyChrome();
    expect(
        within(
            screen.getByTestId(
                'calendar-event-00000000-0000-4000-8000-000000001705-2026-09-02'
            )
        ).getByText('Locked')
    ).toBeVisible();
    week.unmount();

    const day = render(
        <CalendarDayView
            currentDate={new Date('2026-09-01T12:00:00Z')}
            events={events}
            virtualContainers={[]}
            timezone="UTC"
            onEventClick={jest.fn()}
            onTimeSlotClick={jest.fn()}
        />
    );
    expectPolicyChrome();
    day.unmount();

    render(
        <CalendarMonthView
            currentDate={new Date('2026-09-01T12:00:00Z')}
            events={events}
            timezone="UTC"
            onEventClick={jest.fn()}
        />
    );
    expectPolicyChrome();
    expect(
        within(
            screen.getByTestId(
                'calendar-event-00000000-0000-4000-8000-000000001705-2026-09-02'
            )
        ).getByText('Locked')
    ).toBeVisible();
});

it('positions 06:30–07:15 in the full owner-day grid at 702px/81px', () => {
    render(
        <CalendarDayView
            currentDate={new Date('2026-09-01T12:00:00Z')}
            events={[
                calendarEvent(
                    BLOCK_UID,
                    '2026-09-01T06:30:00Z',
                    '2026-09-01T07:15:00Z'
                ),
            ]}
            virtualContainers={[]}
            timezone="UTC"
            onEventClick={jest.fn()}
            onTimeSlotClick={jest.fn()}
        />
    );
    expect(screen.getByTestId(`calendar-event-${BLOCK_UID}`)).toHaveStyle({
        top: '702px',
        height: '81px',
    });
});
it('uses owner-zone membership and DST-aware instant duration even when the browser zone differs', () => {
    render(
        <CalendarDayView
            currentDate={new Date('2026-11-01T12:00:00Z')}
            events={[
                calendarEvent(
                    BLOCK_UID,
                    '2026-11-01T05:30:00.000Z',
                    '2026-11-01T06:30:00.000Z'
                ),
            ]}
            virtualContainers={[]}
            timezone="America/New_York"
            onEventClick={jest.fn()}
            onTimeSlotClick={jest.fn()}
        />
    );
    expect(screen.getByTestId(`calendar-event-${BLOCK_UID}`)).toHaveStyle({
        top: '162px',
        height: '108px',
    });
});
it('gives virtual containers no block semantics', () => {
    render(
        <AreaRhythmLayer
            containers={[virtualContainer()]}
            timezone="Europe/Moscow"
        />
    );
    const node = screen.getByTestId('virtual-container-0');
    expect(node).toHaveAttribute('aria-disabled', 'true');
    expect(node).not.toHaveAttribute('draggable', 'true');
    expect(within(node).queryByRole('checkbox')).not.toBeInTheDocument();
});
it('uses sealed planned minutes and distinct owner-local session dates', () => {
    const week = {
        week_start_local_date: '2026-08-31',
        week_end_local_date: '2026-09-06',
        areas: {
            [AREA_UID]: {
                planned_minutes: 45,
                session_local_dates: ['2026-09-01', '2026-09-01'],
            },
        },
        goals: {
            [GOAL_UID]: {
                planned_minutes: 45,
                session_local_dates: ['2026-09-01', '2026-09-02'],
            },
        },
    };
    const rows = balanceRows(
        week,
        [
            {
                uid: AREA_UID,
                name: 'Work',
                description: null,
                color: null,
                scope_etag: 'a'.repeat(64),
                archived_at: null,
            },
        ],
        [
            {
                uid: GOAL_UID,
                title: 'Launch',
                why: null,
                horizon: 'year',
                strategy_horizon_years: 3,
                target_date: null,
                area_uid: AREA_UID,
                color: null,
                status: 'active',
                scope_etag: 'b'.repeat(64),
                archived_at: null,
            },
        ],
        {
            [AREA_UID]: {
                min_minutes_per_week: 30,
                target_min_minutes_per_week: 90,
            },
        },
        { [GOAL_UID]: { min_sessions_per_week: 2 } }
    );
    expect(rows).toEqual([
        {
            uid: AREA_UID,
            label: 'Work',
            kind: 'area',
            plannedMinutes: 45,
            minMinutes: 30,
            targetMinutes: 90,
        },
        {
            uid: GOAL_UID,
            label: 'Launch',
            kind: 'goal',
            plannedMinutes: 45,
            minMinutes: null,
            targetMinutes: null,
            minSessions: 2,
            plannedSessions: 2,
        },
    ]);
    render(<BalanceSummary rows={rows} />);
    expect(screen.getAllByText(/45 min planned/)).toHaveLength(2);
    expect(screen.queryByText(/actual time/i)).not.toBeInTheDocument();
});
it('keeps zero-minute Area targets and Goal cadences visible', () => {
    const areas = [
            {
                uid: AREA_UID,
                name: 'Work',
                description: null,
                color: null,
                scope_etag: 'a'.repeat(64),
                archived_at: null,
            },
        ],
        goals = [
            {
                uid: GOAL_UID,
                title: 'Launch',
                why: null,
                horizon: 'year' as const,
                strategy_horizon_years: 3 as const,
                target_date: null,
                area_uid: AREA_UID,
                color: null,
                status: 'active',
                scope_etag: 'b'.repeat(64),
                archived_at: null,
            },
        ],
        week = {
            week_start_local_date: '2026-08-31',
            week_end_local_date: '2026-09-06',
            areas: {},
            goals: {},
        };
    const rows = balanceRows(
        week,
        areas,
        goals,
        { [AREA_UID]: { target_min_minutes_per_week: 90 } },
        {
            [GOAL_UID]: {
                min_sessions_per_week: 2,
                target_minutes_per_week: 120,
            },
        }
    );
    expect(rows).toEqual([
        {
            uid: AREA_UID,
            label: 'Work',
            kind: 'area',
            plannedMinutes: 0,
            minMinutes: null,
            targetMinutes: 90,
        },
        {
            uid: GOAL_UID,
            label: 'Launch',
            kind: 'goal',
            plannedMinutes: 0,
            minMinutes: null,
            targetMinutes: 120,
            minSessions: 2,
            plannedSessions: 0,
        },
    ]);
    render(<BalanceSummary rows={rows} />);
    expect(
        screen.getByText(/0 min planned · 90 min target · 90 min below target/)
    ).toBeVisible();
    expect(
        screen.getByText(/0 sessions planned · 2 sessions minimum/)
    ).toBeVisible();
});
it('rejects a sealed session date outside its sealed week', () => {
    expect(() =>
        balanceRows(
            {
                week_start_local_date: '2026-08-31',
                week_end_local_date: '2026-09-06',
                areas: {
                    [AREA_UID]: {
                        planned_minutes: 30,
                        session_local_dates: ['2026-09-07'],
                    },
                },
                goals: {},
            },
            [
                {
                    uid: AREA_UID,
                    name: 'Work',
                    description: null,
                    color: null,
                    scope_etag: 'a'.repeat(64),
                    archived_at: null,
                },
            ],
            [],
            {},
            {}
        )
    ).toThrow('BALANCE_SESSION_OUTSIDE_WEEK');
});
it.each([
    [1, '2026-08-31', '2026-10-04'],
    [0, '2026-08-30', '2026-10-03'],
    [6, '2026-08-29', '2026-10-02'],
] as const)(
    'builds owner-local Month grid for first day %s',
    (firstDay, first, last) => {
        const days = monthGridDays('2026-09-01', firstDay);
        expect(days[0]).toBe(first);
        expect(days[days.length - 1]).toBe(last);
        expect(new Set(days).size).toBe(days.length);
    }
);
it('defensively renders a persisted overnight block across the viewport midnight', () => {
    render(
        <CalendarWeekView
            currentDate={new Date('2026-09-01T12:00:00Z')}
            events={[
                calendarEvent(
                    BLOCK_UID,
                    '2026-09-01T22:30:00.000Z',
                    '2026-09-02T01:15:00.000Z'
                ),
            ]}
            virtualContainers={[]}
            timezone="UTC"
            firstDayOfWeek={1}
            balance={null}
        />
    );
    const start = screen.getByTestId(`calendar-event-${BLOCK_UID}`);
    const continuation = screen.getByTestId(
        `calendar-event-${BLOCK_UID}-2026-09-02`
    );
    expect(start).toHaveAttribute('data-start', '2026-09-01T22:30:00.000Z');
    expect(start).toHaveAttribute('data-end', '2026-09-02T00:00:00.000Z');
    expect(continuation).toHaveAttribute(
        'data-start',
        '2026-09-02T00:00:00.000Z'
    );
    expect(continuation).toHaveAttribute(
        'data-end',
        '2026-09-02T01:15:00.000Z'
    );
    expect(start).toHaveTextContent('22:30');
    expect(continuation).toHaveTextContent('00:00');
});

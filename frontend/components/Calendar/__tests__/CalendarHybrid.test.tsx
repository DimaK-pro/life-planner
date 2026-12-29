import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Calendar from '../../Calendar';
import CalendarMonthView from '../CalendarMonthView';
import CalendarWeekView, {
    compactWeekLabel,
    distributeCells,
    weekCells,
} from '../CalendarWeekView';
import { calendarWindows } from '../calendarDisplay';
import { calendarEvents, calendarEventSegments } from '../types';
import {
    getPlannerContext,
    previewPlannerChanges,
    applyPlannerChanges,
} from '../../../utils/plannerService';
import type { PlannerContextEnvelope } from '../../../entities/PlannerContext';

jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    getPlannerContext: jest.fn(),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
}));
jest.mock('../../../utils/userUtils', () => ({
    getCurrentUser: () => ({
        uid: 'owner',
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    }),
    setCurrentUser: jest.fn(),
}));

const today = '2026-09-01';
const timezone = 'Europe/Moscow';
const now = new Date(today + 'T07:15:00Z');
const fixture = () => {
    const tasks = ['First task', 'Second task', 'Short task'].map(
        (name, index) => ({
            name,
            uid: 'task-' + index,
            state: 'open',
            archived_at: null,
            scheduling_eligible: true,
            estimated_minutes: 45,
        })
    );
    return {
        contract_version: 1,
        from: '2026-08-31',
        to: '2026-09-06',
        context_etag: 'e'.repeat(64),
        tasks,
        blocks: [
            ['05:00', '06:00'],
            ['07:00', '07:30'],
            ['07:45', '08:00'],
        ].map(([start, end], i) => ({
            uid: '00000000-0000-4000-8000-00000000000' + i,
            task_uid: tasks[i].uid,
            task: tasks[i],
            start_at: today + 'T' + start + ':00Z',
            end_at: today + 'T' + end + ':00Z',
            state: 'scheduled',
            kind: 'task',
            lock_policy: 'flexible',
            outcome: null,
            version: 1,
        })),
        virtual_containers: [],
        areas: [],
        goals: [],
        projects: [],
        settings: {
            timezone,
            first_day_of_week: 1,
            life_planner: {
                weekly_availability: { tue: [['07:30', '22:00']] },
                today_override: null,
                area_balance_targets: {},
                goal_cadences: {},
            },
        },
        balance: { weeks: [] },
        warnings: [],
    } as unknown as PlannerContextEnvelope;
};

it('shows only occupied time in the month, preserving access to tasks and deadlines', () => {
    const context = fixture();
    const onDateClick = jest.fn();
    const onEventClick = jest.fn();
    const { container } = render(
        <MemoryRouter>
            <CalendarMonthView
                currentDate={now}
                timezone={timezone}
                context={context}
                events={calendarEvents(context)}
                now={now}
                onDateClick={onDateClick}
                onEventClick={onEventClick}
                paymentDeadlines={[
                    {
                        task_uid: 'deadline',
                        area_uid: null,
                        local_date: today,
                        paid: false,
                        recurring: false,
                        title: 'Subscription',
                    },
                ]}
            />
        </MemoryRouter>
    );
    const date = container.querySelector('[data-date="2026-09-01"]')!;
    // Three events spanning 105 of 870 minutes, including the past one.
    expect(date.querySelectorAll('.lp-month-meter i')).toHaveLength(1);
    expect(date.querySelector('.lp-month-date')).toHaveTextContent(/^1$/);
    expect(date.querySelector('.lp-month-date')).toHaveAttribute(
        'aria-description',
        expect.stringContaining('1 h 45 m')
    );
    expect(screen.getByRole('link', { name: /Subscription/ })).toHaveAttribute(
        'href',
        '/task/deadline'
    );
    const more = date.querySelector('.lp-month-more')!;
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const current = screen.getByRole('button', { name: 'Second task' });
    expect(current).toHaveAttribute('data-current', 'true');
    expect(current).toHaveAttribute(
        'title',
        expect.stringContaining('10:00–10:30')
    );
    fireEvent.click(current);
    expect(onEventClick).toHaveBeenCalledWith(
        expect.objectContaining({ id: context.blocks[1].uid })
    );
    fireEvent.keyDown(current, { key: 'Escape' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveFocus();
    expect(
        container.querySelector('[data-date="2026-09-02"] .lp-month-meter')
    ).toBeEmptyDOMElement();
    fireEvent.click(date.querySelector('.lp-month-date')!);
    expect(onDateClick).toHaveBeenCalledWith(new Date(today + 'T12:00:00Z'));
});

it('does not require or display a weekly balance report in the month', async () => {
    (getPlannerContext as jest.Mock).mockResolvedValue(fixture());
    render(
        <MemoryRouter initialEntries={['/calendar?view=month&date=' + today]}>
            <Calendar />
        </MemoryRouter>
    );
    await screen.findByRole('button', { name: 'Second task' });
    expect(
        screen.queryByText(/SEALED_BALANCE_WEEK_MISSING|Time balance/)
    ).toBeNull();
});

it('keeps short names intact and suggests a soft break for long mobile labels', () => {
    expect(compactWeekLabel('Зарядка')).toBe('Зарядка');
    expect(compactWeekLabel('Оплата счетов')).toBe('Оплата счетов');
    const label = compactWeekLabel('Проверить публикацию');
    expect(label).toContain('\u00ad');
    expect(label.replace('\u00ad', '')).toBe('Публикацию');
});
it('keeps 14 equal cells in two ordered rows at phone width', () => {
    const items = Array.from({ length: 14 }, (_, index) => index);
    const rows = distributeCells(items, 8);
    expect(rows.map((row) => row.length)).toEqual([7, 7]);
    expect(rows.flat()).toEqual(items);
});
it('preserves elapsed openings and the last short task, with no trailing free cell', () => {
    const context = fixture(),
        events = calendarEvents(context);
    const windows = calendarWindows(context, today, now);
    const ordered = weekCells(
        calendarEventSegments(events, today, today, timezone),
        windows,
        timezone
    );
    expect(ordered.map((cell) => cell.minute)).toEqual([
        450, 480, 540, 600, 630, 645,
    ]);
    const onTimeSlotClick = jest.fn(),
        onEventClick = jest.fn();
    render(
        <CalendarWeekView
            context={context}
            now={now}
            currentDate={now}
            events={events}
            timezone={timezone}
            onTimeSlotClick={onTimeSlotClick}
            onEventClick={onEventClick}
            balance={null}
        />
    );
    expect(
        screen.getByRole('button', { name: /Past opening · 07:30/ })
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Second task' })).toHaveAttribute(
        'aria-current',
        'time'
    );
    fireEvent.click(screen.getByRole('button', { name: /Free · 10:30/ }));
    expect(onTimeSlotClick).toHaveBeenCalledWith(
        new Date(today + 'T12:00:00Z'),
        630,
        645
    );
    fireEvent.click(screen.getByRole('button', { name: 'Short task' }));
    expect(onEventClick).toHaveBeenCalledWith(
        expect.objectContaining({ id: context.blocks[2].uid })
    );
});
it('prefills a local task slot, clips to the window and closes without scheduling', async () => {
    (getPlannerContext as jest.Mock).mockResolvedValue(fixture());
    render(
        <MemoryRouter
            initialEntries={[
                '/calendar?view=day&date=' + today + '&start=10:30&task=task-2',
            ]}
        >
            <Calendar />
        </MemoryRouter>
    );
    const dialog = await screen.findByRole('dialog', {
        name: 'Add schedule block',
    });
    expect(within(dialog).getByLabelText('Task')).toHaveValue('task-2');
    expect(within(dialog).getByLabelText('Start')).toHaveValue(
        today + 'T10:30'
    );
    expect(within(dialog).getByLabelText('End')).toHaveValue(today + 'T10:45');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(previewPlannerChanges).not.toHaveBeenCalled();
    expect(applyPlannerChanges).not.toHaveBeenCalled();
});
it('drops a flexible block into a gap as an editable move without writing', async () => {
    jest.useFakeTimers().setSystemTime(now);
    try {
        const context = fixture();
        context.blocks[0].lock_policy = 'protected';
        (getPlannerContext as jest.Mock).mockResolvedValue(context);
        render(
            <MemoryRouter
                initialEntries={['/calendar?view=week&date=' + today]}
            >
                <Calendar />
            </MemoryRouter>
        );
        const target = await screen.findByRole('button', {
            name: /Free · 10:30/,
        });
        expect(
            screen.getByRole('button', { name: 'First task' })
        ).toHaveAttribute('draggable', 'false');
        const short = screen.getByRole('button', { name: 'Short task' });
        const dataTransfer = { setData: jest.fn() };
        fireEvent.dragStart(short, { dataTransfer });
        fireEvent.dragOver(target, { dataTransfer });
        fireEvent.drop(target, { dataTransfer });
        const dialog = await screen.findByRole('dialog', {
            name: 'Edit schedule block',
        });
        expect(within(dialog).getByLabelText('Start')).toHaveValue(
            today + 'T10:30'
        );
        expect(within(dialog).getByLabelText('End')).toHaveValue(
            today + 'T10:45'
        );
        expect(previewPlannerChanges).not.toHaveBeenCalled();
        expect(applyPlannerChanges).not.toHaveBeenCalled();
    } finally {
        jest.useRealTimers();
    }
});

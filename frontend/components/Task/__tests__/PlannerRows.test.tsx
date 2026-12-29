import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { PlannerRow, filterPlannerTasks, taskSchedule } from '../PlannerRows';
import { TodayAgenda, TodayQueue } from '../TodayAgenda';
import type { Task } from '../../../entities/Task';
import type { ScheduleBlock } from '../../../entities/ScheduleBlock';
import type { PlannerContextEnvelope } from '../../../entities/PlannerContext';

const now = new Date('2026-09-01T10:15:00Z');
const task = (uid: string): Task => ({
    uid,
    name: uid,
    status: 'open',
    completed_at: null,
});
const slot = (
    uid: string,
    task: string,
    start: string,
    end: string
): ScheduleBlock =>
    ({
        uid,
        task_uid: task,
        task: { uid: task, name: task },
        state: 'scheduled',
        kind: 'task',
        lock_policy: 'flexible',
        start_at: '2026-09-01T' + start + ':00Z',
        end_at: '2026-09-01T' + end + ':00Z',
    }) as ScheduleBlock;
const first = slot('first', 'A', '09:00', '10:00'),
    current = slot('current', 'A', '10:00', '11:00'),
    next = slot('next', 'B', '13:00', '14:00'),
    cancelled = {
        ...slot('cancelled', 'C', '12:00', '13:00'),
        state: 'cancelled' as const,
    };
const blocks = [first, current, next, cancelled];
const context = {
    blocks,
    settings: {
        timezone: 'UTC',
        life_planner: { weekly_availability: { tue: [['09:00', '15:00']] } },
    },
    areas: [],
} as unknown as PlannerContextEnvelope;
const Where = () => {
    const location = useLocation();
    return <output>{location.pathname + location.search}</output>;
};

it('labels unscheduled and weekly tasks without treating cancelled time as busy', () => {
    const tasks = [
        task('B'),
        task('C'),
        task('A'),
        { ...task('D'), status: 'done' as const },
    ];
    const schedule = taskSchedule(blocks, now.getTime());
    expect(schedule.get('A')).toBe(current);
    expect(
        filterPlannerTasks(tasks, 'scheduled', schedule, now.getTime()).map(
            (t) => t.name
        )
    ).toEqual(['A', 'B']);
    expect(
        filterPlannerTasks(tasks, 'free', schedule, now.getTime()).map(
            (t) => t.name
        )
    ).toEqual(['C']);
    expect(
        filterPlannerTasks(tasks, 'all', schedule, now.getTime())
    ).toHaveLength(4);
});
it('renders one active card and opens a free slot draft without applying any change', async () => {
    const user = userEvent.setup();
    const actions = jest.fn(() => <div>Details</div>);
    render(
        <MemoryRouter>
            <TodayQueue.Provider value={{ total: 4, rows: <span>Queue</span> }}>
                <TodayAgenda
                    blocks={blocks}
                    context={context}
                    localDate="2026-09-01"
                    now={now}
                    actions={actions}
                />
            </TodayQueue.Provider>
            <Where />
        </MemoryRouter>
    );
    expect(actions).not.toHaveBeenCalled();
    const live = screen.getByRole('button', { name: /Now.*10:00–11:00/ });
    expect(live).toHaveTextContent('45 min');
    expect(live).toHaveTextContent('Part 2 of 2');
    await user.click(live);
    expect(actions).toHaveBeenLastCalledWith(current, 'A');
    const rail = screen.getByRole('complementary');
    const gap = within(rail).getByRole('button', { name: /11:00–13:00/ });
    expect(gap).toHaveTextContent('2 h');
    await user.click(gap);
    expect(screen.getByRole('status')).toHaveTextContent(
        '/calendar?view=day&date=2026-09-01&start=11:00'
    );
});
it('routes a quick completion through the existing update callback without sending a partial subtask list', async () => {
    const user = userEvent.setup();
    const update = jest.fn().mockResolvedValue(undefined);
    const original = {
        ...task('A'),
        planner_revision: 13,
        subtasks: [task('B')],
    };
    render(
        <MemoryRouter>
            <PlannerRow
                task={original}
                plan={{
                    context,
                    schedule: taskSchedule(blocks, now.getTime()),
                    now: now.getTime(),
                }}
                onTaskUpdate={update}
            />
        </MemoryRouter>
    );
    expect(update).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Complete task/ }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toMatchObject({
        uid: 'A',
        planner_revision: 13,
        status: 'done',
    });
    expect(update.mock.calls[0][0]).not.toHaveProperty('subtasks');
    expect(original.status).toBe('open');
});

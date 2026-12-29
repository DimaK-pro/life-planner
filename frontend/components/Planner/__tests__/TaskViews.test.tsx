import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BlockTick } from '../FocusActions';
import {
    BlockJournal,
    PlanCheck,
    initial,
    libraryRows,
    TaskViews,
    taskView,
} from '../TaskViews';
import type { PlannerContextEnvelope as Context } from '../../../entities/PlannerContext';
import type { Task } from '../../../entities/Task';
import {
    focusInfo,
    keepLinks,
    links,
    prose,
    member,
    recordLinks,
    serves,
    startLink,
} from '../../../utils/plannerFocus';
import {
    previewPlannerChanges,
    applyPlannerChanges,
} from '../../../utils/plannerService';
jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
}));
jest.mock('../../../utils/userUtils', () => ({
    getCurrentUser: () => ({ uid: 'owner', timezone: 'Europe/Moscow' }),
}));
jest.mock('../PreparedScopeRequestHost', () => ({
    usePreparedScopeRequestLocked: () => false,
}));
const now = new Date('2026-09-01T07:15:00Z');
const fixture = () => {
    const tasks = ['Outline', 'Polish', 'Practice', 'Family'].map(
        (name, i) => ({
            uid: 'task-' + i,
            name,
            priority: i === 0 ? 2 : 1,
            project_uid: 'p',
            goal_uid: 'a',
            state: 'open',
            scheduling_eligible: true,
            estimated_minutes: i === 0 ? 180 : 15,
        })
    );
    const block = {
        uid: '00000000-0000-4000-8000-000000000000',
        task_uid: 'task-3',
        task: tasks[3],
        state: 'scheduled',
        start_at: '2026-08-31T08:00:00Z',
        end_at: '2026-08-31T08:30:00Z',
        version: 3,
        lock_policy: 'flexible',
        outcome: null,
    };
    const content = recordLinks('Terms', {
        projectGoals: { p: ['b'] },
        taskProjects: { 'task-0': ['p2'] },
        after: { 'task-1': ['task-0'] },
        group: { 'task-0': 'work', 'task-2': 'self', 'task-3': 'people' },
        pinned: [],
        daily: [],
    });
    return {
        from: '2026-08-31',
        to: '2026-09-06',
        settings: { timezone: 'Europe/Moscow' },
        areas: [],
        projects: [
            { uid: 'p', goal_uid: 'a' },
            { uid: 'p2', goal_uid: 'c' },
        ],
        goals: [],
        tasks,
        agreement: { content },
        blocks: [block],
    } as unknown as Context;
};
const preview = previewPlannerChanges as jest.Mock,
    apply = applyPlannerChanges as jest.Mock;
beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(globalThis, 'structuredClone', {
        value: (v: unknown) => JSON.parse(JSON.stringify(v)),
        configurable: true,
    });
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
        value: () => '10000000-0000-4000-8000-000000000000',
        configurable: true,
    });
});
it('keeps prose, primary relations and extra goals across agreement edits', () => {
    const c = fixture(),
        t = c.tasks[0];
    c.agreement!.content = keepLinks(c.agreement!.content, 'Updated');
    expect(prose(c.agreement!.content)).toBe('Updated');
    expect(member(c, t, 'p2')).toBe(true);
    expect(['a', 'b', 'c', 'd'].map((g) => serves(c, t, g))).toEqual([
        true,
        true,
        true,
        false,
    ]);
    expect(links(c, true).daily).toEqual([]);
});
it('refuses to replace a damaged links section', () => {
    const c = fixture();
    c.agreement!.content += 'bad';
    expect(() => links(c, true)).toThrow();
});
it('keeps prerequisites out of suggested windows until the task itself is done', () => {
    const c = fixture(),
        ms = now.valueOf();
    c.blocks[0].task_uid = 'task-0';
    c.blocks[0].outcome = 'done';
    expect(focusInfo(c, c.tasks[1], ms).blocked).toBe(true);
    const rows = c.tasks.map((t) => ({
        name: t.name,
        uid: t.uid,
        status: 'not_started',
    })) as Task[];
    expect(
        libraryRows(rows, c, ms, { ...initial, minutes: 30 }).map((t) => t.name)
    ).toEqual(['Outline']);
    c.tasks[0].state = 'done';
    expect(focusInfo(c, c.tasks[1], ms).blocked).toBe(false);
});
it('does not infer missed work or repeat a miss after a later completed session', () => {
    const c = fixture(),
        info = () => focusInfo(c, c.tasks[3], now.valueOf());
    expect(info().unknown).toBe(true);
    expect(info().score).toBe(0);
    c.blocks[0].outcome = 'not_done';
    expect(info().score).toBeGreaterThan(0);
    c.blocks.unshift({
        ...c.blocks[0],
        uid: 'b2',
        outcome: 'done',
        end_at: '2026-08-31T09:30:00Z',
    });
    expect(info().score).toBe(0);
});
it('proposes time after a protected slot in owner time without moving it', () => {
    const c = fixture();
    Object.assign(c.blocks[0], {
        lock_policy: 'protected',
        start_at: '2026-09-01T07:00:00Z',
        end_at: '2026-09-01T08:00:00Z',
    });
    const s = new URL(startLink(c, c.tasks[0], now, 30), 'http://localhost')
        .searchParams;
    expect([s.get('date'), s.get('start'), s.get('minutes')]).toEqual([
        '2026-09-01',
        '11:00',
        '30',
    ]);
});
it('leisure mode excludes work and previous unmarked obligations', () => {
    render(
        <MemoryRouter>
            <PlanCheck context={fixture()} now={now} />
        </MemoryRouter>
    );
    fireEvent.click(screen.getByText(/Сверить план/));
    fireEvent.click(screen.getByText('Для души'));
    expect(screen.getByText('Practice')).toBeTruthy();
    expect(screen.queryByText('Family')).toBeNull();
    expect(screen.queryByText('Outline')).toBeNull();
    expect(preview).not.toHaveBeenCalled();
});
it('keeps unmarked times separate from explicit results', () => {
    const c = fixture();
    render(
        <MemoryRouter>
            <BlockJournal
                context={c}
                value={{ ...initial, view: 'journal' }}
                refresh={jest.fn()}
                search=""
                week={0}
                shift={jest.fn()}
            />
        </MemoryRouter>
    );
    expect(screen.getByText('Без отметки · 1')).toBeTruthy();
    expect(screen.getByText(/ещё нет отмеченных/)).toBeTruthy();
});
it.each([null, 'done', 'not_done'] as const)(
    'sends one reversible outcome for %s and no task or series change',
    async (outcome) => {
        const b = { ...fixture().blocks[0], outcome };
        const effect = { type: 'block_outcome', uid: b.uid };
        preview.mockResolvedValue({
            protected_options: {},
            normalized_effects: [effect],
            preview_hash: 'h',
        });
        apply.mockImplementation(async (req) => ({
            request_id: req.idempotencyKey,
            effects: [effect],
        }));
        const refresh = jest.fn().mockResolvedValue(null);
        render(<BlockTick block={b} now={now} refresh={refresh} />);
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply.mock.calls[0][0].changes).toEqual([
            {
                type: 'block_outcome',
                uid: b.uid,
                expected_version: 3,
                outcome: outcome === 'done' ? null : 'done',
            },
        ]);
    }
);
it('never authorizes extra effects from a tick', async () => {
    const b = fixture().blocks[0];
    preview.mockResolvedValue({
        protected_options: {},
        normalized_effects: [
            { type: 'block_outcome', uid: b.uid },
            { type: 'task_update', uid: b.task_uid },
        ],
    });
    render(
        <BlockTick
            block={b}
            now={now}
            refresh={jest.fn().mockResolvedValue(null)}
        />
    );
    fireEvent.click(screen.getByRole('button'));
    await screen.findByRole('alert');
    expect(apply).not.toHaveBeenCalled();
});

it('does not propose the occupied end of a full day', () => {
    const c = fixture();
    Object.assign(c.blocks[0], {
        start_at: '2026-09-01T04:30:00Z',
        end_at: '2026-09-01T19:00:00Z',
    });
    const s = new URL(startLink(c, c.tasks[0], now, 30), 'http://localhost')
        .searchParams;
    expect(s.get('date')).toBe('2026-09-02');
});
it('keeps task closure in the journal until it is undone, independently of slot outcomes', () => {
    const c = fixture();
    const t = {
        uid: c.tasks[0].uid,
        name: c.tasks[0].name,
        status: 'done',
        completed_at: now.toISOString(),
    } as Task;
    const history = { ...initial, view: 'journal' as const };
    expect(libraryRows([t], c, +now, history)).toEqual([t]);
    expect(libraryRows([t], c, +now, initial)).toEqual([]);
    const reopened = { ...t, status: 'open' as const };
    expect(libraryRows([reopened], c, +now, history)).toEqual([]);
    expect(libraryRows([reopened], c, +now, initial)).toEqual([reopened]);
});
it('leaves future outcomes untouched', () => {
    const b = { ...fixture().blocks[0], start_at: '2026-09-02T08:00:00Z' };
    render(<BlockTick block={b} now={now} refresh={jest.fn()} />);
    const tick = screen.getByRole('button') as HTMLButtonElement;
    expect(tick.disabled).toBe(true);
    fireEvent.click(tick);
    expect(preview).not.toHaveBeenCalled();
});

it('offers four task views, keeping older list links usable', () => {
    const onChange = jest.fn();
    render(<TaskViews value={initial} onChange={onChange} />);
    const tabs = screen
        .getByRole('group', { name: 'Список задач' })
        .querySelectorAll('button');
    expect(Array.from(tabs, (b) => b.textContent)).toEqual([
        'В фокусе',
        'Запланировано',
        'Бэклог',
        'Журнал',
    ]);
    fireEvent.click(tabs[2]);
    expect(onChange).toHaveBeenCalledWith({ ...initial, view: 'backlog' });
    expect(
        [
            'free',
            'all',
            'backlog',
            'scheduled',
            'journal',
            'constructor',
            null,
        ].map(taskView)
    ).toEqual([
        'backlog',
        'backlog',
        'backlog',
        'scheduled',
        'journal',
        'focus',
        'focus',
    ]);
});
it('keeps unscheduled, linked, dated and scheduled tasks in the inventory, with upcoming slots in time order', () => {
    const c = fixture();
    c.availableBacklog = ['task-2'];
    c.tasks[0].due_date = '2026-09-02T09:00:00Z';
    Object.assign(c.blocks[0], {
        start_at: '2026-09-01T10:00:00Z',
        end_at: '2026-09-01T10:30:00Z',
    });
    c.blocks.push({
        ...c.blocks[0],
        uid: 'second',
        task_uid: 'task-2',
        task: c.tasks[2],
        start_at: '2026-09-01T08:00:00Z',
        end_at: '2026-09-01T08:30:00Z',
    });
    const rows = c.tasks.map((t) => ({
        name: t.name,
        uid: t.uid,
        status: 'not_started',
    })) as Task[];
    rows.push({ uid: 'completed', name: 'Finished', status: 'done' } as Task);
    const list = (view: typeof initial.view, due = false) =>
        libraryRows(rows, c, +now, { ...initial, view, due }).map(
            (r) => r.name
        );
    expect(list('backlog')).toEqual([
        'Outline',
        'Polish',
        'Practice',
        'Family',
    ]);
    expect(list('backlog', true)).toEqual(['Outline']);
    expect(list('scheduled')).toEqual(['Practice', 'Family']);
    expect(list('journal')).toEqual(['Finished']);
    expect(list('focus')).toContain('Outline');
});

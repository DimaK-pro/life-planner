import React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import NextTaskSuggestion from '../NextTaskSuggestion';
import TasksToday from '../TasksToday';
import TodaySchedule from '../TodaySchedule';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import { serialize, deserialize } from 'node:v8';
import { clearCsrfToken } from '../../../utils/csrfService';
import type { PlannerContextEnvelope } from '../../../entities/PlannerContext';
import { useStore } from '../../../store/useStore';
import type { Task } from '../../../entities/Task';

jest.mock('react-i18next', () => {
    const t = (_key: string, fallback: string) => fallback;
    return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

it('keeps compact schedule control styling, accessible names, versioned outcomes and reload callback', async () => {
    const previousFetch = global.fetch,
        previousClone = globalThis.structuredClone;
    const randomUUID = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
    const blockUid = '00000000-0000-4000-8000-000000001403';
    const requestUid = '00000000-0000-4000-8000-000000001404';
    __resetPreparedScopeRequestsForTests();
    clearCsrfToken();
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'visual-owner', timezone: 'UTC' })
    );
    globalThis.structuredClone = (value) => deserialize(serialize(value));
    Object.defineProperty(crypto, 'randomUUID', {
        configurable: true,
        value: () => requestUid,
    });
    const requests: { path: string; body: any }[] = [];
    global.fetch = jest.fn().mockImplementation(async (input, options) => {
        const path = String(input),
            body = options?.body ? JSON.parse(options.body) : null;
        requests.push({ path, body });
        const reply = path.includes('csrf-token')
            ? { csrfToken: 'csrf-fixture' }
            : path.includes('preview')
              ? {
                    preview_hash: 'e'.repeat(64),
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                    summary: { operation_count: 1, effect_count: 1 },
                }
              : {
                    contract_version: 1,
                    request_id: requestUid,
                    effects: [],
                    context_etag: null,
                };
        return {
            ok: true,
            status: 200,
            json: async () => reply,
            text: async () => JSON.stringify(reply),
        };
    });
    const scheduleContext = {
        settings: { timezone: 'UTC' },
        projects: [],
        goals: [],
        areas: [],
        context_etag: 'a'.repeat(64),
        blocks: [
            {
                uid: blockUid,
                task_uid: first.uid,
                kind: 'task',
                state: 'scheduled',
                lock_policy: 'protected',
                notification_mode: 'default',
                outcome: null,
                version: 8,
                start_at: '2026-09-15T12:00:00.000Z',
                end_at: '2026-09-15T13:00:00.000Z',
                task: {
                    uid: first.uid,
                    name: first.name,
                    state: 'open',
                    archived_at: null,
                    project_uid: null,
                    area_uid: null,
                    goal_uid: null,
                    project_inherited_from_task_uid: null,
                    area_inherited_from_task_uid: null,
                    goal_inherited_from_task_uid: null,
                },
            },
        ],
    } as unknown as PlannerContextEnvelope;
    const user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue(undefined);
    try {
        render(
            <MemoryRouter>
                <PreparedScopeRequestHost />
                <TodaySchedule
                    context={scheduleContext}
                    localDate="2026-09-15"
                    now={new Date('2026-09-15T12:30:00.000Z')}
                    onReload={reload}
                />
            </MemoryRouter>
        );
        const section = screen.getByRole('region', { name: 'Today schedule' });
        expect(
            within(section).getByRole('heading', { name: 'Today schedule' })
        ).toHaveClass('text-xs', 'font-medium', 'uppercase', 'tracking-wider');
        for (const control of within(section).getAllByRole('button')) {
            if (control.classList.contains('lp-block-tick')) {
                expect(control).toHaveAccessibleName(
                    expect.stringContaining(first.name)
                );
                expect(control).toHaveAttribute('aria-pressed', 'false');
                continue;
            }
            expect(control).toHaveClass(
                'rounded-lg',
                'border',
                'px-3',
                'py-1.5',
                'text-sm',
                'focus-visible:ring-2',
                'disabled:opacity-50',
                'dark:border-gray-600'
            );
        }
        const done = within(section).getByRole('button', {
            name: `Done: ${first.name}`,
        });
        expect(
            within(section).getByRole('link', { name: 'Open in Calendar' })
        ).toHaveAttribute(
            'href',
            `/calendar?view=day&date=2026-09-15&block=${blockUid}`
        );
        expect(section).toHaveAttribute('data-now', '2026-09-15T12:30:00.000Z');
        await act(async () => {
            await user.click(done);
        });
        expect(done).toBeDisabled();
        const apply = await screen.findByRole('button', {
            name: 'Apply changes',
        });
        await act(async () => {
            await user.click(apply);
        });
        expect(reload).toHaveBeenCalledTimes(1);
        expect(
            requests.find((row) => row.path.includes('preview'))?.body
                .operations
        ).toEqual([
            {
                type: 'block_outcome',
                uid: blockUid,
                expected_version: 8,
                outcome: 'done',
            },
        ]);
        expect(done).toBeEnabled();
        expect(
            within(section).queryByRole('button', { name: /Start|Stop/ })
        ).not.toBeInTheDocument();
    } finally {
        global.fetch = previousFetch;
        globalThis.structuredClone = previousClone;
        if (randomUUID) Object.defineProperty(crypto, 'randomUUID', randomUUID);
        else delete (crypto as any).randomUUID;
        localStorage.clear();
        __resetPreparedScopeRequestsForTests();
    }
});
jest.mock('../TaskList', () => ({
    __esModule: true,
    default: ({ tasks = [] }: { tasks: Task[] }) => (
        <div>
            {tasks.map((task) => (
                <span key={task.uid}>{task.name}</span>
            ))}
        </div>
    ),
}));

const first: Task = {
    uid: '00000000-0000-4000-8000-000000001401',
    name: 'A long but readable next task',
    status: 'open',
    completed_at: null,
};
const second: Task = {
    uid: '00000000-0000-4000-8000-000000001402',
    name: 'Waiting next task',
    status: 'waiting',
    completed_at: null,
};

it('separates native Next action title and wrapping actions while preserving exact callbacks', async () => {
    const user = userEvent.setup(),
        open = jest.fn(),
        close = jest.fn();
    render(
        <MemoryRouter>
            <NextTaskSuggestion
                metrics={{
                    today_plan_tasks: [first],
                    tasks_due_today: [first],
                    suggested_tasks: [second],
                }}
                projects={[]}
                onOpenTask={open}
                onClose={close}
            />
        </MemoryRouter>
    );
    const section = screen.getByRole('complementary', { name: 'Next action' });
    expect(section).toHaveClass(
        'rounded-lg',
        'border-gray-200',
        'bg-white',
        'dark:bg-gray-900'
    );
    expect(within(section).getByText(first.name)).toHaveClass(
        'block',
        'break-words'
    );
    const details = within(section).getByRole('button', {
        name: 'Open task details',
    });
    expect(details).toHaveClass(
        'rounded-lg',
        'bg-blue-600',
        'px-4',
        'py-2',
        'text-sm',
        'focus-visible:ring-2'
    );
    expect(details.parentElement).toHaveClass(
        'flex',
        'flex-col',
        'gap-2',
        'sm:flex-row'
    );
    await act(async () => {
        await user.click(details);
    });
    expect(open).toHaveBeenLastCalledWith(first);
    await act(async () => {
        await user.click(
            within(section).getByRole('button', { name: 'Another next action' })
        );
    });
    expect(within(section).getByText(second.name)).toBeVisible();
    await act(async () => {
        await user.click(details);
    });
    expect(open).toHaveBeenLastCalledWith(second);
    await act(async () => {
        await user.click(
            within(section).getByRole('button', { name: 'Close next action' })
        );
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(section.querySelectorAll('button')).toHaveLength(3);
});

function RouteLocation() {
    return <output aria-label="Current route">{useLocation().pathname}</output>;
}
it('renders the real Today page with native shell spacing, light title and section rhythm', async () => {
    const previousFetch = global.fetch;
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'visual-owner', timezone: 'UTC' })
    );
    useStore.getState().tasksStore.setTasks([]);
    const hash = 'a'.repeat(64);
    global.fetch = jest.fn().mockImplementation(async (input) => {
        const url = new URL(String(input), 'http://localhost'),
            day = url.searchParams.get('from');
        const body = url.pathname.endsWith('/tasks')
            ? {
                  tasks: [first],
                  tasks_today_plan: [first],
                  tasks_due_today: [],
                  suggested_tasks: [],
              }
            : url.pathname.endsWith('/projects')
              ? { projects: [] }
              : {
                    contract_version: 1,
                    from: day,
                    to: day,
                    context_etag: hash,
                    areas: [],
                    goals: [],
                    projects: [],
                    tasks: [],
                    blocks: [],
                    virtual_containers: [],
                    warnings: [],
                    agreement: {
                        uid: 'agreement',
                        content: 'Keep agreed hours',
                        etag: 'c'.repeat(64),
                    },
                    settings: {
                        timezone: 'UTC',
                        etag: 'b'.repeat(64),
                        life_planner: {
                            agreements_note_uid: 'agreement',
                            area_balance_targets: {},
                            goal_cadences: {},
                            default_max_load_minutes: 60,
                            weekly_availability: Object.fromEntries(
                                [
                                    'mon',
                                    'tue',
                                    'wed',
                                    'thu',
                                    'fri',
                                    'sat',
                                    'sun',
                                ].map((key) => [key, [['09:00', '17:00']]])
                            ),
                            today_override: {
                                local_date: day,
                                windows: [['09:00', '17:00']],
                                max_load_minutes: 60,
                                confirmed_at: new Date().toISOString(),
                            },
                        },
                    },
                };
        return {
            ok: true,
            status: 200,
            headers: { get: () => `"context:${hash}"` },
            json: async () => body,
            text: async () => JSON.stringify(body),
        };
    });
    const user = userEvent.setup();
    try {
        render(
            <MemoryRouter initialEntries={['/today']}>
                <RouteLocation />
                <TasksToday />
            </MemoryRouter>
        );
        const main = await screen.findByRole('main');
        expect(main).toHaveClass(
            'px-4',
            'sm:px-6',
            'lg:px-8',
            'max-w-7xl',
            'mx-auto'
        );
        expect(
            within(main).getByRole('heading', { level: 1, name: 'Today' })
        ).toHaveClass('text-2xl', 'font-light');
        expect(
            within(main).getByRole('group', { name: 'Today task actions' })
        ).toHaveClass('space-y-6', 'min-w-0');
        for (const name of [
            'Today plan',
            'Overdue',
            'Due today',
            'Suggested',
            'Completed today',
        ]) {
            expect(within(main).getByRole('region', { name })).toHaveClass(
                'space-y-3'
            );
            expect(
                within(main).getByRole('heading', { level: 2, name })
            ).toHaveClass(
                'text-xs',
                'font-medium',
                'uppercase',
                'tracking-wider'
            );
        }
        await act(async () => {
            await user.click(
                screen.getByRole('button', { name: 'Open task details' })
            );
        });
        expect(
            screen.getByRole('status', { name: 'Current route' })
        ).toHaveTextContent(`/task/${first.uid}`);
        expect(useStore.getState().tasksStore.tasks[0]).toEqual(
            expect.objectContaining({ uid: first.uid, status: 'open' })
        );
    } finally {
        global.fetch = previousFetch;
        localStorage.clear();
    }
});

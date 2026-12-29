import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(__dirname, '../..'),
    read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
it('contains no legacy state/action projection outside the single Today read boundary', () => {
    const files = [
        'components/Kanban/KanbanBoard.tsx',
        'components/Task/NextTaskSuggestion.tsx',
        'components/Task/TodayPlan.tsx',
        'components/Task/TasksToday.tsx',
    ];
    const today = read('components/Task/TasksToday.tsx'),
        outsideToday = files.slice(0, 3).map(read).join('\n');
    expect(today.match(/tasks_in_progress/g) ?? []).toHaveLength(1);
    expect(outsideToday).not.toMatch(/tasks_in_progress/);
    expect(files.map(read).join('\n')).not.toMatch(
        /quickStartStatuses|Set in progress|status:\s*['"](?:in_progress|planned|archived)['"]/
    );
    expect(read('components/Kanban/KanbanBoard.tsx')).toMatch(
        /const ALL_COLS\s*=\s*\[\s*'open',\s*'waiting',\s*'done',\s*'cancelled',?\s*\]\s*as const/
    );
});

import os from 'node:os';
import { spawnSync } from 'node:child_process';
import React from 'react';
import { deserialize, serialize } from 'node:v8';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
    toLifePlannerState,
    visibleLifePlannerState,
} from '../../constants/taskStatus';
import type { Task } from '../../entities/Task';
import { useStore } from '../../store/useStore';
import KanbanBoard, {
    sanitizeVisibleColumns,
} from '../../components/Kanban/KanbanBoard';
import TasksToday, {
    normalizeTodayBoundary,
} from '../../components/Task/TasksToday';
import NextTaskSuggestion from '../../components/Task/NextTaskSuggestion';
import TaskStatusControl from '../../components/Task/TaskStatusControl';
import { updateTask } from '../tasksService';
import { fetchProjects } from '../projectsService';

// Today now reads its native rows without the legacy redirecting service.
// Keep these state/CAS regressions at the real HTTP read boundary.
const mockTodayRead = jest.fn();
const installTodayReadFixture = () => {
    const previousFetch = globalThis.fetch;
    const previousUser = localStorage.getItem('currentUser');
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'today-state-owner', timezone: 'UTC' })
    );
    Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: jest.fn(async (input: string) => {
            const url = new URL(input, 'http://localhost');
            if (url.pathname === '/api/tasks')
                return {
                    ok: true,
                    status: 200,
                    json: async () => mockTodayRead(),
                };
            if (url.pathname !== '/api/planner/context')
                throw new Error(
                    'Unexpected Today fixture read: ' + url.pathname
                );
            const day = url.searchParams.get('from'),
                hash = 'a'.repeat(64);
            const reply = {
                ok: true,
                status: 200,
                headers: { get: () => `"context:${hash}"` },
                json: async () => ({
                    contract_version: 1,
                    from: day,
                    to: url.searchParams.get('to'),
                    context_etag: hash,
                    tasks: [],
                    blocks: [],
                    projects: [],
                    goals: [],
                    areas: [],
                    virtual_containers: [],
                    warnings: [],
                    balance: { weeks: [] },
                    agreement: {
                        uid: 'today-state-agreement',
                        content: 'Keep agreed hours.',
                        etag: 'c'.repeat(64),
                    },
                    settings: {
                        timezone: 'UTC',
                        etag: 'b'.repeat(64),
                        life_planner: {
                            agreements_note_uid: 'today-state-agreement',
                            weekly_availability: Object.fromEntries(
                                [
                                    'mon',
                                    'tue',
                                    'wed',
                                    'thu',
                                    'fri',
                                    'sat',
                                    'sun',
                                ].map((value) => [value, [['09:00', '17:00']]])
                            ),
                            default_max_load_minutes: 60,
                            today_override: {
                                local_date: day,
                                windows: [['09:00', '17:00']],
                                max_load_minutes: 60,
                                confirmed_at: new Date().toISOString(),
                            },
                            weekly_rhythm: [],
                            active_mode: null,
                            area_balance_targets: {},
                            goal_cadences: {},
                        },
                    },
                }),
            };
            return {
                ...reply,
                text: async () => JSON.stringify(await reply.json()),
            };
        }),
    });
    return () => {
        Object.defineProperty(globalThis, 'fetch', {
            configurable: true,
            writable: true,
            value: previousFetch,
        });
        if (previousUser === null) localStorage.removeItem('currentUser');
        else localStorage.setItem('currentUser', previousUser);
    };
};

let mockTaskListMutation: Promise<void> | null = null;
let mockTaskListError: unknown = null;

jest.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }),
}));
jest.mock('../tasksService', () => ({
    updateTask: jest.fn(),
    fetchTasks: jest.fn(),
}));
jest.mock('../projectsService', () => ({ fetchProjects: jest.fn() }));
jest.mock('../../components/Task/TaskItem', () => ({
    __esModule: true,
    default: ({ task }: { task: Task }) =>
        React.createElement('span', null, task.name),
}));
jest.mock('../../components/Task/TaskList', () => ({
    __esModule: true,
    default: ({
        tasks,
        onTaskUpdate,
    }: {
        tasks: Task[];
        onTaskUpdate(task: Task): Promise<void>;
    }) =>
        React.createElement(
            'div',
            null,
            tasks.map((task) =>
                React.createElement(
                    'div',
                    {
                        key: task.uid,
                        'data-testid': 'state-row-' + task.uid,
                    },
                    React.createElement('span', null, task.name),
                    React.createElement(TaskStatusControl, {
                        task,
                        onTaskUpdate,
                        showMobileVariant: false,
                    }),
                    React.createElement(
                        'button',
                        {
                            onClick: () => {
                                mockTaskListMutation = onTaskUpdate({
                                    ...task,
                                    status: 'waiting',
                                }).catch((error) => {
                                    mockTaskListError = error;
                                });
                            },
                        },
                        'Wait: ' + task.name
                    )
                )
            )
        ),
}));

it('normalizes every legacy readable Task status but keeps archive orthogonal', () => {
    expect(
        ['not_started', 'planned', 'in_progress', 0, 1, 6].map((value) =>
            toLifePlannerState(value as Task['status'])
        )
    ).toEqual(['open', 'open', 'open', 'open', 'open', 'open']);
    expect(
        visibleLifePlannerState({
            status: 'done',
            archived_at: '2026-09-01T00:00:00.000Z',
        } as Task)
    ).toBeNull();
});

it('validates the entire rewrite before publishing and accepts its own exact output', () => {
    const repo = path.resolve(root, '..');
    const fixture = fs.mkdtempSync(
        path.join(os.tmpdir(), 'life-planner-task3-')
    );
    const files = [
        'frontend/components/Kanban/KanbanBoard.tsx',
        'frontend/components/Task/NextTaskSuggestion.tsx',
        'frontend/components/Task/TodayPlan.tsx',
        'frontend/components/Task/TasksToday.tsx',
    ];
    try {
        fs.mkdirSync(path.join(fixture, 'scripts/life-planner'), {
            recursive: true,
        });
        const script = path.join(
            fixture,
            'scripts/life-planner/rewrite-task-state-surfaces.js'
        );
        fs.copyFileSync(
            path.join(
                repo,
                'scripts/life-planner/rewrite-task-state-surfaces.js'
            ),
            script
        );
        fs.symlinkSync(
            path.join(repo, 'node_modules'),
            path.join(fixture, 'node_modules'),
            'dir'
        );
        // Later approved tasks change the live surfaces. This one-shot rewrite
        // must keep testing its own fixed stage output and reject foreign bytes.
        const templates = new Map(
            Array.from(
                fs
                    .readFileSync(script, 'utf8')
                    .matchAll(
                        /'([^']+\.tsx)':\{before:'[a-f0-9]+',body:String.raw`([\s\S]*?)`\}/g
                    ),
                (match) => [match[1], match[2]] as const
            )
        );
        expect([...templates.keys()]).toEqual(files);
        for (const relative of files) {
            fs.mkdirSync(path.dirname(path.join(fixture, relative)), {
                recursive: true,
            });
            fs.writeFileSync(
                path.join(fixture, relative),
                templates.get(relative)!
            );
        }
        expect(
            spawnSync(process.execPath, [script], { encoding: 'utf8' }).status
        ).toBe(0);
        expect(
            files.map((relative) =>
                fs.readFileSync(path.join(fixture, relative), 'utf8')
            )
        ).toEqual(files.map((relative) => templates.get(relative)));
        fs.appendFileSync(
            path.join(fixture, files[3]),
            '\n// unrelated owner change\n'
        );
        const before = files.map((relative) =>
            fs.readFileSync(path.join(fixture, relative), 'utf8')
        );
        const rejected = spawnSync(process.execPath, [script], {
            encoding: 'utf8',
        });
        expect(rejected.status).not.toBe(0);
        expect(rejected.stderr).toContain('unexpected cumulative source');
        expect(
            files.map((relative) =>
                fs.readFileSync(path.join(fixture, relative), 'utf8')
            )
        ).toEqual(before);
        for (const relative of files)
            expect(
                fs.existsSync(
                    path.join(fixture, relative + '.life-planner-task3.tmp')
                )
            ).toBe(false);
    } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});

it('rolls back a failed Kanban drop before reload settles and reports the update error', async () => {
    const originalFetch = global.fetch;
    const previousColumns = localStorage.getItem('kanban_visible_columns');
    localStorage.removeItem('kanban_visible_columns');
    const task = {
        uid: 'kanban-task',
        name: 'Kanban task',
        status: 'open',
        archived_at: null,
    } as Task;
    const response = {
        ok: true,
        json: async () => ({ tasks: [task] }),
    } as Response;
    let rejectUpdate!: (error: Error) => void;
    let finishReload!: (response: Response) => void;
    const update = new Promise<Task>((_resolve, reject) => {
        rejectUpdate = reject;
    });
    const reload = new Promise<Response>((resolve) => {
        finishReload = resolve;
    });
    const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(response)
        .mockReturnValueOnce(reload);
    global.fetch = fetchMock;
    jest.mocked(updateTask).mockReturnValueOnce(update);
    const rendered = render(React.createElement(KanbanBoard));
    try {
        const title = await screen.findByText('Kanban task');
        const open = screen.getByRole('region', { name: 'Open' });
        const waiting = screen.getByRole('region', { name: 'Waiting' });
        fireEvent.dragStart(title.closest('[draggable]')!);
        fireEvent.drop(waiting);
        expect(within(waiting).getByText('Kanban task')).toBeInTheDocument();
        expect(within(open).queryByText('Kanban task')).not.toBeInTheDocument();
        const failure = new Error('Kanban change rejected');
        await act(async () => {
            rejectUpdate(failure);
        });
        expect(within(open).getByText('Kanban task')).toBeInTheDocument();
        expect(
            within(waiting).queryByText('Kanban task')
        ).not.toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        await act(async () => {
            finishReload(response);
        });
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Kanban change rejected'
        );
    } finally {
        rendered.unmount();
        global.fetch = originalFetch;
        if (previousColumns === null)
            localStorage.removeItem('kanban_visible_columns');
        else localStorage.setItem('kanban_visible_columns', previousColumns);
    }
});

it('preserves the newer global cache when an old Today mutation fails after unmount', async () => {
    const restoreTodayRead = installTodayReadFixture();
    const previousStore = useStore.getState();
    const previousClone = globalThis.structuredClone;
    if (!previousClone)
        globalThis.structuredClone = (value) => deserialize(serialize(value));
    const task = {
        id: 31,
        uid: 'today-task',
        name: 'Today task',
        status: 'open',
        archived_at: null,
        planner_revision: 1,
        estimated_minutes: 30,
    } as Task;
    const initial = {
        tasks: [task],
        tasks_today_plan: [task],
        metrics: {
            total_open_tasks: 1,
            tasks_pending_over_month: 0,
            tasks_in_progress_count: 0,
            tasks_due_today_count: 0,
            today_plan_tasks_count: 1,
            suggested_tasks_count: 0,
            tasks_completed_today_count: 0,
            weekly_completions: [],
        },
    };
    mockTodayRead.mockReset().mockResolvedValue(initial);
    jest.mocked(fetchProjects).mockReset().mockResolvedValue([]);
    let rejectUpdate!: (error: Error) => void;
    const update = new Promise<Task>((_resolve, reject) => {
        rejectUpdate = reject;
    });
    jest.mocked(updateTask).mockReset().mockReturnValueOnce(update);
    mockTaskListMutation = null;
    mockTaskListError = null;
    const rendered = render(
        React.createElement(MemoryRouter, null, React.createElement(TasksToday))
    );
    try {
        fireEvent.click(
            await screen.findByRole('button', { name: 'Wait: Today task' })
        );
        expect(mockTaskListMutation).not.toBeNull();
        expect(jest.mocked(updateTask)).toHaveBeenCalledTimes(1);
        expect(useStore.getState().tasksStore.tasks[0].status).toBe('waiting');
        rendered.unmount();
        const newer = {
            ...task,
            status: 'done',
            planner_revision: 9,
            estimated_minutes: 120,
        } as Task;
        const unrelated = {
            id: 32,
            uid: 'other-task',
            name: 'Other task',
            status: 'open',
            archived_at: null,
        } as Task;
        useStore.getState().tasksStore.setTasks([newer, unrelated]);
        const failure = new Error('Old Today change rejected');
        await act(async () => {
            rejectUpdate(failure);
            await mockTaskListMutation;
        });
        expect(mockTaskListError).toBe(failure);
        expect({
            tasks: useStore.getState().tasksStore.tasks,
            taskReads: mockTodayRead.mock.calls.length,
            projectReads: jest.mocked(fetchProjects).mock.calls.length,
        }).toEqual({
            tasks: [newer, unrelated],
            taskReads: 1,
            projectReads: 1,
        });
    } finally {
        rendered.unmount();
        useStore.setState(previousStore, true);
        globalThis.structuredClone = previousClone;
        restoreTodayRead();
    }
});

it('keeps the restored Today row visible during reload and reports a failed state change after its control unmounts', async () => {
    const restoreTodayRead = installTodayReadFixture();
    const previousStore = useStore.getState();
    const previousClone = globalThis.structuredClone;
    if (!previousClone)
        globalThis.structuredClone = (value) => deserialize(serialize(value));
    const task = {
        id: 71,
        uid: 'today-state-failure',
        name: 'State change task',
        status: 'open',
        archived_at: null,
        planner_revision: 3,
        estimated_minutes: 45,
        subtasks: [],
    } as Task;
    const initial = {
        tasks: [task],
        tasks_today_plan: [task],
        metrics: {
            total_open_tasks: 1,
            tasks_pending_over_month: 0,
            tasks_in_progress_count: 0,
            tasks_due_today_count: 0,
            today_plan_tasks_count: 1,
            suggested_tasks_count: 0,
            tasks_completed_today_count: 0,
            weekly_completions: [],
        },
    };
    let rejectUpdate!: (error: Error) => void;
    let finishReload!: (value: typeof initial) => void;
    const update = new Promise<Task>((_resolve, reject) => {
        rejectUpdate = reject;
    });
    const reload = new Promise<typeof initial>((resolve) => {
        finishReload = resolve;
    });
    mockTodayRead
        .mockReset()
        .mockResolvedValueOnce(initial)
        .mockReturnValueOnce(reload);
    jest.mocked(fetchProjects).mockReset().mockResolvedValue([]);
    jest.mocked(updateTask).mockReset().mockReturnValueOnce(update);
    const rendered = render(
        React.createElement(MemoryRouter, null, React.createElement(TasksToday))
    );
    try {
        const plan = await screen.findByRole('region', { name: 'Today plan' });
        const row = within(plan).getByTestId('state-row-' + task.uid);
        fireEvent.click(
            within(row).getByRole('button', { name: 'Change task state' })
        );
        fireEvent.click(within(row).getByRole('menuitem', { name: 'Done' }));
        expect(
            within(plan).queryByTestId('state-row-' + task.uid)
        ).not.toBeInTheDocument();
        expect(
            within(
                screen.getByRole('region', { name: 'Completed today' })
            ).getByTestId('state-row-' + task.uid)
        ).toBeInTheDocument();
        expect(jest.mocked(updateTask)).toHaveBeenCalledWith(
            task.uid,
            expect.objectContaining({ status: 'done' }),
            expect.objectContaining({
                uid: task.uid,
                status: 'open',
                planner_revision: 3,
            })
        );
        const failure = new Error('TODAY_STATE_CHANGE_REJECTED');
        await act(async () => {
            rejectUpdate(failure);
        });
        expect(mockTodayRead).toHaveBeenCalledTimes(2);
        expect(
            useStore
                .getState()
                .tasksStore.tasks.find((value) => value.uid === task.uid)
        ).toEqual(task);
        const restored = within(
            screen.getByRole('region', { name: 'Today plan' })
        ).getByTestId('state-row-' + task.uid);
        expect(restored).toBeVisible();
        expect(
            within(restored).getByRole('button', { name: 'Change task state' })
        ).toHaveTextContent('Open');
        await act(async () => {
            finishReload(initial);
        });
        expect(
            await within(screen.getByRole('main')).findByRole('alert')
        ).toHaveTextContent('TODAY_STATE_CHANGE_REJECTED');
    } finally {
        await act(async () => {
            finishReload(initial);
        });
        rendered.unmount();
        useStore.setState(previousStore, true);
        globalThis.structuredClone = previousClone;
        restoreTodayRead();
    }
});

it('replaces legacy saved Kanban preferences with deduplicated canonical columns', async () => {
    const legacy = [
        'done',
        'planned',
        'in_progress',
        'waiting',
        'cancelled',
        'archived',
        'done',
    ];
    expect(sanitizeVisibleColumns(legacy)).toEqual([
        'open',
        'waiting',
        'done',
        'cancelled',
    ]);
    expect(sanitizeVisibleColumns(['archived', 'unknown'])).toEqual([
        'open',
        'waiting',
        'done',
    ]);
    const previousColumns = localStorage.getItem('kanban_visible_columns');
    const originalFetch = global.fetch;
    localStorage.setItem('kanban_visible_columns', JSON.stringify(legacy));
    global.fetch = jest
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ tasks: [] }) });
    let rendered: ReturnType<typeof render> | undefined;
    try {
        await act(async () => {
            rendered = render(React.createElement(KanbanBoard));
        });
        expect(
            JSON.parse(localStorage.getItem('kanban_visible_columns')!)
        ).toEqual(['open', 'waiting', 'done', 'cancelled']);
        expect(
            screen
                .getAllByRole('region')
                .map((region) => region.getAttribute('aria-label'))
        ).toEqual(['Open', 'Waiting', 'Done', 'Cancelled']);
    } finally {
        rendered?.unmount();
        global.fetch = originalFetch;
        if (previousColumns === null)
            localStorage.removeItem('kanban_visible_columns');
        else localStorage.setItem('kanban_visible_columns', previousColumns);
    }
});

it('normalizes legacy Today inputs into public states without leaking legacy list keys', () => {
    const legacy = {
        id: 51,
        uid: 'legacy',
        name: 'Legacy task',
        status: 'in_progress',
    };
    const numeric = { id: 52, uid: 'numeric', name: 'Numeric task', status: 1 };
    const planned = {
        id: 53,
        uid: 'planned',
        name: 'Planned task',
        status: 'planned',
    };
    const waiting = {
        id: 54,
        uid: 'waiting',
        name: 'Waiting task',
        status: 'waiting',
    };
    const result = normalizeTodayBoundary({
        tasks_in_progress: [legacy, numeric],
        tasks_today_plan: [planned],
        tasks_due_today: [waiting],
    });
    expect(result.tasks.map((task) => [task.uid, task.status])).toEqual([
        ['legacy', 'open'],
        ['numeric', 'open'],
        ['planned', 'open'],
        ['waiting', 'waiting'],
    ]);
    expect(result.lists.plan.map((task) => task.status)).toEqual([
        'open',
        'open',
        'open',
    ]);
    expect(result.lists.due[0].status).toBe('waiting');
    expect(Object.keys(result.lists)).toEqual([
        'plan',
        'due',
        'overdue',
        'suggested',
        'completed',
    ]);
    expect(legacy.status).toBe('in_progress');
});

it('opens suggested open or waiting task details without dispatching a state mutation', () => {
    const open = {
        id: 61,
        uid: 'next-open',
        name: 'Open candidate',
        status: 'open',
        archived_at: null,
    } as Task;
    const waiting = {
        id: 62,
        uid: 'next-waiting',
        name: 'Waiting candidate',
        status: 'waiting',
        archived_at: null,
    } as Task;
    const archived = {
        ...open,
        id: 63,
        uid: 'next-archived',
        name: 'Archived candidate',
        archived_at: '2026-09-01T00:00:00.000Z',
    };
    const done = {
        ...open,
        id: 64,
        uid: 'next-done',
        name: 'Done candidate',
        status: 'done',
    } as Task;
    const cancelled = {
        ...open,
        id: 65,
        uid: 'next-cancelled',
        name: 'Cancelled candidate',
        status: 'cancelled',
    } as Task;
    const onOpenTask = jest.fn();
    const previousMutations = jest.mocked(updateTask).mock.calls.length;
    render(
        React.createElement(NextTaskSuggestion, {
            metrics: {
                today_plan_tasks: [archived, done, cancelled, open],
                tasks_due_today: [waiting],
                suggested_tasks: [open],
            },
            projects: [],
            onOpenTask,
        })
    );
    expect(screen.getByText('Open candidate')).toBeInTheDocument();
    expect(
        screen.queryByText(
            /Archived candidate|Done candidate|Cancelled candidate/
        )
    ).not.toBeInTheDocument();
    expect(
        screen.getAllByRole('button').map((button) => button.textContent)
    ).toEqual(['Open task details', 'Another next action']);
    fireEvent.click(screen.getByRole('button', { name: 'Open task details' }));
    expect(onOpenTask.mock.calls[0][0]).toBe(open);
    fireEvent.click(
        screen.getByRole('button', { name: 'Another next action' })
    );
    expect(screen.getByText('Waiting candidate')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open task details' }));
    expect(onOpenTask.mock.calls[1][0]).toBe(waiting);
    expect(jest.mocked(updateTask)).toHaveBeenCalledTimes(previousMutations);
});

import { serialize, deserialize } from 'node:v8';
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
import React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from '@testing-library/react';
import TasksToday from '../TasksToday';
import { updateTask } from '../../../utils/tasksService';
import { TaskPreviewCancelled } from '../../../utils/taskMutationErrors';
import { useStore } from '../../../store/useStore';
import type { Task } from '../../../entities/Task';
import { fetchProjects } from '../../../utils/projectsService';
import { getPlannerContext } from '../../../utils/plannerService';
jest.mock('../../../utils/tasksService', () => ({
    fetchTasks: jest.fn(),
    updateTask: jest.fn(),
}));
jest.mock('../../../utils/projectsService', () => ({
    fetchProjects: jest.fn(),
}));
jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    getPlannerContext: jest.fn(),
}));

jest.mock('../../Onboarding/LifePlannerSetupPanel', () => ({
    __esModule: true,
    default: () => null,
    needsFirstDaySetup: () => false,
}));
jest.mock('../NextTaskSuggestion', () => () => null);
jest.mock(
    '../TaskList',
    () =>
        function TaskListFixture({ tasks = [], onTaskUpdate }: any) {
            return (
                <div data-testid="task-rows">
                    {tasks.map((row: any) => (
                        <div key={row.uid}>
                            <span>{row.name}</span>
                            <button
                                type="button"
                                onClick={() =>
                                    void onTaskUpdate({
                                        ...row,
                                        status: 'done',
                                    }).catch(() => undefined)
                                }
                            >
                                Complete {row.name}
                            </button>
                        </div>
                    ))}
                </div>
            );
        }
);
jest.mock(
    '../TodayPlan',
    () =>
        function TodayPlanFixture({
            todayPlanTasks = [],
            onTaskUpdate,
            onTaskCommitted,
        }: any) {
            mockTodayOwners.update = onTaskUpdate;
            mockTodayOwners.committed = onTaskCommitted;
            return (
                <div data-testid="today-plan">
                    <span data-testid="plan-names">
                        {todayPlanTasks.map((row: any) => row.name).join(',')}
                    </span>
                    {todayPlanTasks.map((row: any) => (
                        <button
                            key={row.uid}
                            type="button"
                            onClick={() =>
                                void onTaskUpdate({
                                    ...row,
                                    status: 'done',
                                }).catch(() => undefined)
                            }
                        >
                            Complete {row.name}
                        </button>
                    ))}
                </div>
            );
        }
);
jest.mock('react-router-dom', () => ({
    ...jest.requireActual('react-router-dom'),
    useNavigate: () => jest.fn(),
}));
const mockTodayOwners: {
    update: (task: Task) => Promise<void>;
    committed: (task: Task, revision: number) => void;
} = { update: async () => undefined, committed: () => undefined };
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
const fetchProjectsMock = fetchProjects as jest.MockedFunction<
        typeof fetchProjects
    >,
    contextMock = getPlannerContext as jest.MockedFunction<
        typeof getPlannerContext
    >;
beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    (updateTask as jest.Mock).mockReset();
    useStore.getState().tasksStore.setTasks([]);
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
    );
    const row = {
        uid: '00000000-0000-4000-8000-000000001014',
        name: 'Only once',
        status: 'not_started',
        archived_at: null,
    } as any;
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () =>
            ({
                tasks: [row],
                tasks_today_plan: [row],
                tasks_due_today: [],
                tasks_overdue: [],
                suggested_tasks: [],
                tasks_completed_today: [],
            }) as any,
    });
    fetchProjectsMock.mockResolvedValue([]);
    contextMock.mockImplementation(
        async ({ from, to }) =>
            ({
                contract_version: 1,
                from,
                to,
                etag: '"context:' + 'a'.repeat(64) + '"',
                virtual_containers: [],
                warnings: [],
                context_etag: 'a'.repeat(64),
                settings: {
                    timezone: 'UTC',
                    etag: 'b'.repeat(64),
                    life_planner: {},
                },
                tasks: [],
                blocks: [],
                projects: [],
                goals: [],
                areas: [],
                agreement: null,
            }) as any
    );
});
it('loads context exactly once on mount and completes the same Today read', async () => {
    render(<TasksToday />);
    expect(await screen.findByTestId('today-plan')).toHaveTextContent(
        'Only once'
    );
    await waitFor(() => expect(contextMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

const targetUid = '00000000-0000-4000-8000-000000001021',
    target = {
        id: 21,
        uid: targetUid,
        name: 'Target',
        status: 'open',
        archived_at: null,
        completed_at: null,
        planner_revision: 7,
    } as Task,
    before = {
        ...target,
        id: 22,
        uid: '00000000-0000-4000-8000-000000001022',
        name: 'Before',
    },
    after = {
        ...target,
        id: 23,
        uid: '00000000-0000-4000-8000-000000001023',
        name: 'After',
    };
const original = {
    tasks: [before, target, after],
    tasks_today_plan: [before, target, after],
    tasks_due_today: [target, after],
    tasks_overdue: [],
    suggested_tasks: [before, target],
    tasks_completed_today: [],
};
const nativeResponse = (value: any) => ({
    ok: true,
    status: 200,
    json: async () => value,
});
it('restores every original Today membership and flat row before waiting for failed authoritative reload, then requires explicit reload', async () => {
    let failCommit!: (error: Error) => void,
        failReload!: (error: Error) => void;
    const commit = new Promise<Task>((_, reject) => {
            failCommit = reject;
        }),
        reload = new Promise<never>((_, reject) => {
            failReload = reject;
        }),
        commitMock = updateTask as jest.Mock;
    commitMock.mockReturnValueOnce(commit);
    fetchMock
        .mockResolvedValueOnce(nativeResponse(original))
        .mockReturnValueOnce(reload)
        .mockResolvedValueOnce(nativeResponse(original));
    render(<TasksToday />);
    await screen.findByTestId('today-plan');
    const originalFlat = useStore.getState().tasksStore.tasks;
    fireEvent.click(
        within(screen.getByRole('region', { name: 'Today plan' })).getByRole(
            'button',
            { name: 'Complete Target' }
        )
    );
    expect(
        useStore
            .getState()
            .tasksStore.tasks.find((row) => row.uid === targetUid)?.status
    ).toBe('done');
    expect(
        within(
            screen.getByRole('region', { name: 'Completed today' })
        ).getByText('Target')
    ).toBeVisible();
    await act(async () => {
        failCommit(new Error('stale write'));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(useStore.getState().tasksStore.tasks).toEqual(originalFlat);
    expect(screen.getByTestId('plan-names')).toHaveTextContent(
        'Before,Target,After'
    );
    expect(
        within(screen.getByRole('region', { name: 'Due today' }))
            .getAllByText(/^(Target|After)$/)
            .map((node) => node.textContent)
    ).toEqual(['Target', 'After']);
    expect(
        within(screen.getByRole('region', { name: 'Suggested' }))
            .getAllByText(/^(Before|Target)$/)
            .map((node) => node.textContent)
    ).toEqual(['Before', 'Target']);
    expect(
        within(
            screen.getByRole('region', { name: 'Completed today' })
        ).queryByText('Target')
    ).not.toBeInTheDocument();
    await act(async () => {
        failReload(new Error('native offline'));
    });
    await screen.findByRole('button', { name: 'Reload Today' });
    for (const button of screen.getAllByRole('button', { name: /^Complete / }))
        expect(button).toBeDisabled();
    expect(commitMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Reload Today' }));
    await waitFor(() =>
        expect(
            screen.queryByRole('button', { name: 'Reload Today' })
        ).not.toBeInTheDocument()
    );
    for (const button of screen.getAllByRole('button', { name: /^Complete / }))
        expect(button).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
});
it('does not roll back a newer canonical target or discard an unrelated concurrent row', async () => {
    let failCommit!: (error: Error) => void,
        failReload!: (error: Error) => void;
    const commit = new Promise<Task>((_, reject) => {
            failCommit = reject;
        }),
        reload = new Promise<never>((_, reject) => {
            failReload = reject;
        });
    (updateTask as jest.Mock).mockReturnValueOnce(commit);
    fetchMock
        .mockResolvedValueOnce(nativeResponse(original))
        .mockReturnValueOnce(reload);
    render(<TasksToday />);
    await screen.findByTestId('today-plan');
    fireEvent.click(
        within(screen.getByRole('region', { name: 'Today plan' })).getByRole(
            'button',
            { name: 'Complete Target' }
        )
    );
    const newer = {
            ...target,
            name: 'Canonical newer',
            status: 'waiting' as const,
            planner_revision: 9,
        },
        added = {
            ...after,
            id: 24,
            uid: '00000000-0000-4000-8000-000000001024',
            name: 'Concurrent added',
        };
    act(() => {
        const store = useStore.getState().tasksStore;
        store.setTasks([
            ...store.tasks.map((row) => (row.uid === targetUid ? newer : row)),
            added,
        ]);
    });
    await act(async () => {
        failCommit(new Error('stale write'));
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
        useStore
            .getState()
            .tasksStore.tasks.find((row) => row.uid === targetUid)
    ).toBe(newer);
    expect(useStore.getState().tasksStore.tasks).toContain(added);
    await act(async () => {
        failReload(new Error('native offline'));
    });
});

it('admits only one optimistic owner before publication so another row cannot invalidate a pending Back rollback', async () => {
    let back!: (error: Error) => void;
    const firstCommit = new Promise<Task>((_, reject) => {
            back = reject;
        }),
        commitMock = updateTask as jest.Mock;
    commitMock
        .mockReturnValueOnce(firstCommit)
        .mockRejectedValueOnce(new Error('TASK_GRAPH_OR_STATE_WORK_ACTIVE'));
    fetchMock
        .mockResolvedValueOnce(nativeResponse(original))
        .mockRejectedValueOnce(new Error('second row reload offline'));
    render(<TasksToday />);
    await screen.findByTestId('today-plan');
    let first!: Promise<void>, second!: Promise<void>;
    act(() => {
        first = mockTodayOwners.update({ ...target, status: 'done' });
        second = mockTodayOwners.update({ ...before, status: 'done' });
        void first.catch(() => undefined);
        void second.catch(() => undefined);
    });
    await act(async () => {
        await second.catch(() => undefined);
        back(new TaskPreviewCancelled());
        await first;
    });
    expect(
        useStore
            .getState()
            .tasksStore.tasks.find((row) => row.uid === targetUid)?.status
    ).toBe('open');
    expect(
        useStore
            .getState()
            .tasksStore.tasks.find((row) => row.uid === before.uid)?.status
    ).toBe('open');
    expect(screen.getByTestId('plan-names')).toHaveTextContent(
        'Before,Target,After'
    );
    expect(
        within(
            screen.getByRole('region', { name: 'Completed today' })
        ).queryByText('Target')
    ).not.toBeInTheDocument();
    expect(commitMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const button of screen.getAllByRole('button', { name: /^Complete / }))
        expect(button).toBeEnabled();
});
it('reconciles a delayed successful native load against baseline and current rows with live group membership', async () => {
    let release!: (value: any) => void;
    const delayed = new Promise((resolve) => {
            release = resolve;
        }),
        commitMock = updateTask as jest.Mock;
    commitMock.mockRejectedValueOnce(new Error('trigger authoritative reload'));
    fetchMock
        .mockResolvedValueOnce(nativeResponse(original))
        .mockReturnValueOnce(delayed);
    render(<TasksToday />);
    await screen.findByTestId('today-plan');
    fireEvent.click(
        within(screen.getByRole('region', { name: 'Today plan' })).getByRole(
            'button',
            { name: 'Complete Target' }
        )
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const newer = {
            ...target,
            name: 'Newer canonical target',
            status: 'done' as const,
            planner_revision: 9,
        },
        added = {
            ...after,
            id: 24,
            uid: '00000000-0000-4000-8000-000000001024',
            name: 'Newly published child',
            planner_revision: 1,
        },
        published = { ...added, status: 'done' as const, planner_revision: 2 },
        sameRevision = { ...after, name: 'Concurrent equal revision' };
    act(() => {
        mockTodayOwners.committed(newer, 7);
        const store = useStore.getState().tasksStore;
        store.setTasks([
            ...store.tasks
                .filter((row) => row.uid !== before.uid)
                .map((row) => (row.uid === after.uid ? sameRevision : row)),
            added,
        ]);
        mockTodayOwners.committed(published, 1);
    });
    await act(async () => {
        release(nativeResponse(original));
    });
    await waitFor(() =>
        expect(
            screen.queryByRole('button', { name: 'Reload Today' })
        ).not.toBeInTheDocument()
    );
    const rows = useStore.getState().tasksStore.tasks;
    expect(rows.find((row) => row.uid === targetUid)).toBe(newer);
    expect(rows.find((row) => row.uid === added.uid)).toBe(published);
    expect(rows.find((row) => row.uid === after.uid)).toBe(sameRevision);
    expect(rows.some((row) => row.uid === before.uid)).toBe(false);
    const completed = within(
        screen.getByRole('region', { name: 'Completed today' })
    );
    expect(completed.getByText(newer.name)).toBeVisible();
    expect(completed.getByText(published.name)).toBeVisible();
    expect(
        within(screen.getByRole('region', { name: 'Today plan' })).queryByRole(
            'button',
            { name: 'Complete ' + newer.name }
        )
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('plan-names')).toHaveTextContent(
        sameRevision.name
    );
    expect(
        screen.queryByRole('button', { name: 'Complete Before' })
    ).not.toBeInTheDocument();
});

it.each(['same owner', 'newer canonical row', 'replacement owner'] as const)(
    'settles retained Back after route unmount without leaving or regressing shared optimistic state: %s',
    async (mode) => {
        let back!: (error: Error) => void;
        const deferred = new Promise<Task>((_, reject) => {
            back = reject;
        });
        (updateTask as jest.Mock).mockReturnValueOnce(deferred);
        fetchMock.mockResolvedValueOnce(nativeResponse(original));
        const view = render(<TasksToday />);
        await screen.findByTestId('today-plan');
        const originalTarget = useStore
            .getState()
            .tasksStore.tasks.find((row) => row.uid === targetUid)!;
        let attempt!: Promise<void>;
        act(() => {
            attempt = mockTodayOwners.update({ ...target, status: 'done' });
            void attempt.catch(() => undefined);
        });
        const optimistic = useStore
            .getState()
            .tasksStore.tasks.find((row) => row.uid === targetUid)!;
        expect(optimistic.status).toBe('done');
        view.unmount();
        const added = {
                ...after,
                id: 24,
                uid: '00000000-0000-4000-8000-000000001024',
                name: 'Concurrent added',
            },
            newer = {
                ...target,
                name: 'Newer canonical',
                status: 'waiting' as const,
                planner_revision: 9,
            },
            store = useStore.getState().tasksStore;
        if (mode === 'replacement owner')
            localStorage.setItem(
                'currentUser',
                JSON.stringify({ uid: 'owner-b', timezone: 'UTC' })
            );
        store.setTasks([
            ...store.tasks.map((row) =>
                mode === 'newer canonical row' && row.uid === targetUid
                    ? newer
                    : row
            ),
            added,
        ]);
        await act(async () => {
            back(new TaskPreviewCancelled());
            await attempt;
        });
        const rows = useStore.getState().tasksStore.tasks;
        expect(rows.find((row) => row.uid === targetUid)).toBe(
            mode === 'same owner'
                ? originalTarget
                : mode === 'newer canonical row'
                  ? newer
                  : optimistic
        );
        expect(rows).toContain(added);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(contextMock).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('today-plan')).not.toBeInTheDocument();
    }
);

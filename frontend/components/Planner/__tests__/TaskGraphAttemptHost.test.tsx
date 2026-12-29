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
import userEvent from '@testing-library/user-event';
import TaskGraphAttemptHost from '../TaskGraphAttemptHost';
import {
    __resetTaskGraphAttemptsForTests,
    acknowledgeTaskGraphTerminal,
    applyTaskGraphAttempt,
    closeTaskGraphReview,
    getTaskGraphAttemptSnapshot,
    prepareTaskGraphAttempt,
} from '../../../utils/taskGraphAttemptRegistry';
import {
    TaskGraphPostCommitError,
    applyPreparedTaskGraphUpdate,
    prepareTaskGraphUpdate,
} from '../../../utils/taskPlannerAdapter';
import { PlannerHttpError } from '../../../utils/plannerService';
import { fetchTaskByUid, fetchTasks } from '../../../utils/tasksService';
import { getCurrentUser } from '../../../utils/userUtils';
import { usePlannerMutationContext } from '../../../hooks/usePlannerMutationContext';
import { useStore } from '../../../store/useStore';
jest.mock('../../../utils/taskPlannerAdapter', () => ({
    ...jest.requireActual('../../../utils/taskPlannerAdapter'),
    prepareTaskGraphUpdate: jest.fn(),
    applyPreparedTaskGraphUpdate: jest.fn(),
}));
jest.mock('../../../utils/tasksService', () => ({
    ...jest.requireActual('../../../utils/tasksService'),
    fetchTaskByUid: jest.fn(),
    fetchTasks: jest.fn(),
}));
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
jest.mock('../../../hooks/usePlannerMutationContext', () => ({
    usePlannerMutationContext: jest.fn(),
}));
jest.mock('../../../store/useStore', () => ({
    useStore: { getState: jest.fn() },
}));
const OWNER = '00000000-0000-4000-8000-000000001000',
    OTHER_OWNER = '00000000-0000-4000-8000-000000001099',
    PARENT = '00000000-0000-4000-8000-000000001001',
    OTHER_PARENT = '00000000-0000-4000-8000-000000001002',
    CHILD = '00000000-0000-4000-8000-000000001006',
    BLOCK = '00000000-0000-4000-8000-000000001007',
    task = {
        uid: PARENT,
        name: 'Before',
        status: 'open',
        completed_at: null,
        planner_revision: 7,
        etag: '7'.repeat(64),
    } as any;
const makePrepared = (parentUid = PARENT) =>
        ({
            parent: { ...task, uid: parentUid },
            changes: [
                {
                    type: 'task_update',
                    uid: parentUid,
                    expected_revision: 7,
                    name: 'After',
                },
                {
                    type: 'task_create',
                    uid: CHILD,
                    expected_absent: true,
                    name: 'Child',
                    parent_task_uid: parentUid,
                },
            ],
            targets: [
                {
                    uid: parentUid,
                    revision: 7,
                    current: { ...task, uid: parentUid },
                },
                { uid: CHILD, revision: null, current: null },
            ],
            preview: {
                summary: { operation_count: 2, effect_count: 2 },
                preview_hash: 'a'.repeat(64),
                impact_hash: 'b'.repeat(64),
                protected_options: { [BLOCK]: {} },
                normalized_effects: [],
            },
            context: {
                from: '2026-09-01',
                to: '2026-09-01',
                context_etag: 'c'.repeat(64),
            },
            idempotencyKey: `00000000-0000-4000-8000-${parentUid.slice(-12)}`,
        }) as any,
    prepared = makePrepared(),
    updated = {
        task: { ...task, name: 'After', planner_revision: 8 },
        subtasks: [
            {
                ...task,
                uid: CHILD,
                name: 'Child',
                parent_task_uid: PARENT,
                planner_revision: 1,
            },
        ],
    };
const prepareMock = prepareTaskGraphUpdate as jest.MockedFunction<
        typeof prepareTaskGraphUpdate
    >,
    applyMock = applyPreparedTaskGraphUpdate as jest.MockedFunction<
        typeof applyPreparedTaskGraphUpdate
    >,
    fetchMock = fetchTaskByUid as jest.MockedFunction<typeof fetchTaskByUid>,
    listMock = fetchTasks as jest.MockedFunction<typeof fetchTasks>,
    ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>,
    contextMock = usePlannerMutationContext as jest.MockedFunction<
        typeof usePlannerMutationContext
    >,
    storeGet = useStore.getState as jest.Mock,
    reloadContext = jest.fn(),
    setTasks = jest.fn();
beforeEach(() => {
    jest.clearAllMocks();
    __resetTaskGraphAttemptsForTests();
    ownerMock.mockReturnValue({ uid: OWNER } as any);
    contextMock.mockReturnValue({
        context: null,
        reload: reloadContext,
    } as any);
    prepareMock.mockResolvedValue(prepared);
    applyMock.mockResolvedValue(updated);
    fetchMock.mockResolvedValue(updated.task);
    listMock.mockResolvedValue({ tasks: [task], metrics: {} } as any);
    storeGet.mockReturnValue({ tasksStore: { tasks: [task], setTasks } });
});
const seed = async (owner = OWNER, parent = task, next = prepared) => {
        prepareMock.mockResolvedValueOnce(next);
        await act(async () => {
            await prepareTaskGraphAttempt(
                owner,
                parent,
                { name: 'After' },
                [{ uid: CHILD, planner_revision: null, name: 'Child' }],
                'Europe/Moscow'
            );
        });
    },
    mount = (owner = OWNER) => {
        ownerMock.mockReturnValue({ uid: owner } as any);
        return render(<TaskGraphAttemptHost />);
    };

it('retains protected choices through Back/remount and replays an ambiguous Apply with the identical prepared object, choices, UUIDs, context, and key', async () => {
    await seed();
    const first = mount(),
        user = userEvent.setup();
    await user.click(screen.getByLabelText(/^Keep /));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]).toMatchObject({
        phase: 'ready',
        review: false,
        choices: { [BLOCK]: 'keep' },
    });
    first.unmount();
    const second = mount();
    await user.click(
        screen.getByRole('button', { name: 'Review exact task changes' })
    );
    applyMock
        .mockRejectedValueOnce(new TypeError('response lost'))
        .mockResolvedValueOnce(updated);
    const apply = screen.getByRole('button', { name: 'Apply changes' });
    fireEvent.click(apply);
    fireEvent.click(apply);
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]?.phase).toBe(
            'ambiguous'
        )
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    second.unmount();
    mount();
    const retry = await screen.findByRole('button', {
        name: 'Retry exact task graph',
    });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
    );
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[0][0]).toBe(prepared);
    expect(applyMock.mock.calls[1][0]).toBe(prepared);
    expect(applyMock.mock.calls[1][1]).toBe(applyMock.mock.calls[0][1]);
    expect(applyMock.mock.calls[0][1]).toEqual({ [BLOCK]: 'keep' });
    expect((applyMock.mock.calls[1][0] as any).changes[1].uid).toBe(CHILD);
    expect((applyMock.mock.calls[1][0] as any).context).toBe(prepared.context);
    expect((applyMock.mock.calls[1][0] as any).idempotencyKey).toBe(
        prepared.idempotencyKey
    );
});

it('terminal-rejects an Apply-time 422 after one request and never exposes exact replay', async () => {
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'INVALID_TASK_GRAPH', 'invalid task graph')
    );
    await seed();
    mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).terminals).toEqual([
            expect.objectContaining({
                parentUid: PARENT,
                outcome: 'rejected',
                message: 'invalid task graph',
            }),
        ])
    );
    expect(getTaskGraphAttemptSnapshot(OWNER).entries).toEqual([]);
    expect(
        screen.queryByRole('button', { name: 'Retry exact task graph' })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(prepareMock).toHaveBeenCalledTimes(1);
});

it('publishes one late successful Apply from the registry after the route and host remount', async () => {
    let release!: (value: typeof updated) => void;
    applyMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    await seed();
    const view = mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]?.phase).toBe(
        'applying'
    );
    view.unmount();
    await act(async () => {
        release(updated);
    });
    expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]?.phase).toBe(
        'publication'
    );
    mount();
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(reloadContext).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(setTasks).toHaveBeenCalledTimes(1);
    expect(setTasks.mock.calls[0][0]).toEqual(
        expect.arrayContaining([updated.task, updated.subtasks[0]])
    );
});

it('never regresses a strictly newer canonical list row during final exact publication', async () => {
    const newer = { ...task, name: 'Newer canonical', planner_revision: 9 };
    listMock.mockResolvedValueOnce({ tasks: [newer], metrics: {} } as any);
    await seed();
    mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
    );
    expect(setTasks).toHaveBeenCalledWith(
        expect.arrayContaining([newer, updated.subtasks[0]])
    );
    expect(
        setTasks.mock.calls[0][0].find((row: any) => row.uid === PARENT)
    ).toBe(newer);
    expect(getTaskGraphAttemptSnapshot(OWNER).terminals).toEqual([
        expect.objectContaining({ parentUid: PARENT, outcome: 'published' }),
    ]);
});

it('reconciles a committed graph once, memoizes that exact result, and retries only failed publication after remount', async () => {
    const reconcile = jest.fn().mockResolvedValue(updated),
        failure = new TaskGraphPostCommitError(
            new Error('effect mismatch'),
            [PARENT, CHILD],
            reconcile
        );
    applyMock.mockRejectedValue(failure);
    listMock
        .mockRejectedValueOnce(new Error('list offline'))
        .mockResolvedValueOnce({ tasks: [task], metrics: {} } as any);
    await seed();
    const view = mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]?.phase).toBe(
            'committed-reconcile'
        )
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload committed task graph' })
    );
    await screen.findByText(/list offline/);
    expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]?.phase).toBe(
        'publication'
    );
    view.unmount();
    mount();
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload committed task graph' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
    );
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(setTasks).toHaveBeenCalledTimes(1);
    expect(setTasks.mock.calls[0][0]).toEqual(
        expect.arrayContaining([updated.task, updated.subtasks[0]])
    );
});

it.each([409, 412])(
    'destroys the prepared graph after %i but holds the parent lock through remount and canonical-context-list reload',
    async (status) => {
        const order: string[] = [],
            canonical = { ...task, name: 'Canonical', planner_revision: 8 };
        applyMock.mockRejectedValue(
            new PlannerHttpError(status, 'STALE_VERSION', 'stale')
        );
        fetchMock.mockImplementation(async () => {
            order.push('task');
            return canonical;
        });
        reloadContext.mockImplementation(async () => {
            order.push('context');
        });
        listMock
            .mockImplementationOnce(async () => {
                order.push('list');
                throw new Error('offline');
            })
            .mockImplementationOnce(async () => {
                order.push('list');
                return { tasks: [canonical], metrics: {} } as any;
            });
        setTasks.mockImplementation(() => {
            order.push('publish');
        });
        await seed();
        const view = mount();
        await userEvent.click(screen.getByLabelText(/^Keep /));
        await userEvent.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
        await waitFor(() =>
            expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]?.phase).toBe(
                'definitive-reload'
            )
        );
        expect(
            getTaskGraphAttemptSnapshot(OWNER).entries[0]?.prepared
        ).toBeNull();
        await userEvent.click(
            screen.getByRole('button', { name: 'Reload task graph owners' })
        );
        await screen.findByText(/offline/);
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(1);
        expect(order).toEqual(['task', 'context', 'list']);
        view.unmount();
        mount();
        order.length = 0;
        const reload = screen.getByRole('button', {
            name: 'Reload task graph owners',
        });
        fireEvent.click(reload);
        fireEvent.click(reload);
        await waitFor(() =>
            expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
        );
        expect(order).toEqual(['task', 'context', 'list', 'publish']);
        expect(getTaskGraphAttemptSnapshot(OWNER).terminals).toEqual([
            expect.objectContaining({ parentUid: PARENT, outcome: 'reloaded' }),
        ]);
        expect(prepareMock).toHaveBeenCalledTimes(1);
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect((applyMock.mock.calls[0][0] as any).changes[1].uid).toBe(CHILD);
    }
);

it('coalesces a preparing claim and isolates both owner and parent keys', async () => {
    let release!: (value: any) => void;
    prepareMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const first = prepareTaskGraphAttempt(
            OWNER,
            task,
            { name: 'After' },
            [],
            'Europe/Moscow'
        ),
        second = prepareTaskGraphAttempt(
            OWNER,
            task,
            { name: 'Different ignored draft' },
            [],
            'Europe/Moscow'
        );
    expect(second).toBe(first);
    expect(prepareMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        release(prepared);
        await first;
    });
    const otherPrepared = makePrepared(OTHER_PARENT);
    await seed(OWNER, { ...task, uid: OTHER_PARENT }, otherPrepared);
    expect(
        getTaskGraphAttemptSnapshot(OWNER).entries.map(
            (entry) => entry.parentUid
        )
    ).toEqual([PARENT, OTHER_PARENT]);
    expect(getTaskGraphAttemptSnapshot(OTHER_OWNER).entries).toEqual([]);
    const other = mount(OTHER_OWNER);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
        screen.queryByRole('status', { name: 'Task graph recovery' })
    ).not.toBeInTheDocument();
    other.unmount();
    ownerMock.mockReturnValue({ uid: OWNER } as any);
    closeTaskGraphReview(OWNER, OTHER_PARENT);
    mount(OWNER);
    expect(
        screen.getAllByRole('button', { name: 'Review exact task changes' })
    ).toHaveLength(2);
});

it('refuses a graph claim while terminal state owns the authenticated owner', async () => {
    const state = await import('../PreparedTaskStateHost');
    state.__resetPreparedTaskStateAttemptsForTests();
    state.requestPreparedTaskState(
        PARENT,
        () => new Promise(() => undefined),
        jest.fn()
    );
    expect(() =>
        prepareTaskGraphAttempt(OWNER, task, { name: 'blocked' }, [], 'UTC')
    ).toThrow('TASK_GRAPH_OR_STATE_WORK_ACTIVE');
    expect(prepareMock).not.toHaveBeenCalled();
    state.__resetPreparedTaskStateAttemptsForTests();
});
it('never dispatches or changes a retained owner A graph while owner B is current', async () => {
    await seed();
    ownerMock.mockReturnValue({ uid: OTHER_OWNER } as any);
    await expect(async () =>
        applyTaskGraphAttempt(OWNER, PARENT)
    ).rejects.toThrow('TASK_GRAPH_OWNER_CHANGED');
    expect(applyMock).not.toHaveBeenCalled();
    expect(getTaskGraphAttemptSnapshot(OWNER).entries[0].phase).toBe('ready');
});
it('guards document close for an unresolved Apply even after host unmount and owner switch', async () => {
    applyMock.mockImplementation(() => new Promise(() => undefined));
    await seed();
    const view = mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    view.unmount();
    ownerMock.mockReturnValue({ uid: OTHER_OWNER } as any);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
});

it('preserves a newer concurrent cache row while a committed graph list read is pending', async () => {
    let release!: (value: any) => void;
    listMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    await seed();
    mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));
    const newest = { ...task, name: 'Concurrent change', planner_revision: 10 };
    storeGet.mockReturnValue({ tasksStore: { tasks: [newest], setTasks } });
    await act(async () => {
        release({ tasks: [task], metrics: {} });
    });
    await waitFor(() => expect(setTasks).toHaveBeenCalled());
    expect(
        setTasks.mock.calls[0][0].find((row: any) => row.uid === PARENT)
    ).toBe(newest);
});
it('shows the frozen Task title in graph confirmation', async () => {
    const labeled = {
        ...prepared,
        preview: {
            ...prepared.preview,
            normalized_effects: [
                {
                    type: 'task_update',
                    target_type: 'task',
                    uid: PARENT,
                    expected_revision: 7,
                    before: { name: 'Before' },
                    after: { name: 'After' },
                },
            ],
        },
    };
    await seed(OWNER, task, labeled);
    mount();
    expect(
        within(
            screen.getByRole('dialog', { name: 'Confirm task changes' })
        ).getByText(/Update · After/)
    ).toBeVisible();
});

it.each(['create', 'update'] as const)(
    'keeps authoritative equal-revision parent children visible after child-only %s publication and terminal acknowledgement',
    async (kind) => {
        const beforeChild = {
            ...task,
            uid: CHILD,
            name: 'Old child',
            parent_task_uid: PARENT,
            planner_revision: 2,
        };
        const parent = {
            ...task,
            subtasks: kind === 'update' ? [beforeChild] : [],
        };
        const child = {
            ...beforeChild,
            name: 'Saved child',
            planner_revision: kind === 'create' ? 1 : 3,
        };
        const graph = {
            ...makePrepared(),
            parent,
            changes: [
                kind === 'create'
                    ? {
                          type: 'task_create',
                          uid: CHILD,
                          expected_absent: true,
                          name: 'Saved child',
                          parent_task_uid: PARENT,
                      }
                    : {
                          type: 'task_update',
                          uid: CHILD,
                          expected_revision: 2,
                          name: 'Saved child',
                          parent_task_uid: PARENT,
                      },
            ],
            targets: [
                {
                    uid: CHILD,
                    revision: kind === 'create' ? null : 2,
                    current: kind === 'create' ? null : beforeChild,
                },
            ],
        };
        const authoritative = {
            ...parent,
            subtasks: [child],
            note: 'Fresh authoritative parent projection',
        };
        fetchMock.mockResolvedValueOnce(authoritative);
        let rows = [parent];
        setTasks.mockImplementation((value) => {
            rows = value;
        });
        storeGet.mockImplementation(() => ({
            tasksStore: { tasks: rows, setTasks },
        }));
        listMock.mockResolvedValueOnce({
            tasks: [authoritative],
            metrics: {},
        } as any);
        applyMock.mockResolvedValueOnce({ task: parent, subtasks: [child] });
        await seed(OWNER, parent, graph);
        mount();
        await userEvent.click(screen.getByLabelText(/^Keep /));
        await userEvent.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
        await waitFor(() =>
            expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
        );
        const ack = getTaskGraphAttemptSnapshot(OWNER).terminals[0];
        expect(ack).toMatchObject({ parentUid: PARENT, outcome: 'published' });
        await act(async () => {
            acknowledgeTaskGraphTerminal(OWNER, PARENT, ack.attemptId);
        });
        expect(getTaskGraphAttemptSnapshot(OWNER).terminals).toEqual([]);
        expect(rows.find((row) => row.uid === PARENT)).toBe(authoritative);
        expect(rows.find((row) => row.uid === PARENT)?.subtasks).toEqual([
            child,
        ]);
        expect(rows.filter((row) => row.uid === CHILD)).toEqual([child]);
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(prepareMock).toHaveBeenCalledTimes(1);
    }
);
it('keeps concurrently newer child projections under an unchanged parent revision after graph publication', async () => {
    const parent = { ...task, subtasks: [] },
        child = {
            ...task,
            uid: CHILD,
            name: 'Saved child',
            parent_task_uid: PARENT,
            planner_revision: 1,
        };
    const graph = {
        ...makePrepared(),
        parent,
        changes: [
            {
                type: 'task_create',
                uid: CHILD,
                expected_absent: true,
                name: child.name,
                parent_task_uid: PARENT,
            },
        ],
        targets: [{ uid: CHILD, revision: null, current: null }],
    };
    fetchMock.mockResolvedValueOnce({ ...parent, subtasks: [child] });
    let rows: any[] = [parent],
        release!: (value: any) => void;
    setTasks.mockImplementation((value) => {
        rows = value;
    });
    storeGet.mockImplementation(() => ({
        tasksStore: { tasks: rows, setTasks },
    }));
    listMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    applyMock.mockResolvedValueOnce({ task: parent, subtasks: [child] });
    await seed(OWNER, parent, graph);
    mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));
    const newestChild = { ...child, name: 'Newer child', planner_revision: 2 },
        newestParent = { ...parent, subtasks: [newestChild] },
        unrelated = {
            ...task,
            uid: OTHER_PARENT,
            name: 'Concurrent unrelated',
            planner_revision: 10,
        };
    rows = [newestParent, newestChild, unrelated];
    await act(async () => {
        release({
            tasks: [{ ...parent, subtasks: [child] }, child],
            metrics: {},
        });
    });
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
    );
    expect(rows.find((row) => row.uid === PARENT)).toBe(newestParent);
    expect(rows.find((row) => row.uid === CHILD)).toBe(newestChild);
    expect(rows.find((row) => row.uid === OTHER_PARENT)).toBe(unrelated);
    expect(getTaskGraphAttemptSnapshot(OWNER).terminals[0]?.outcome).toBe(
        'published'
    );
});

it('hydrates the exact nested parent omitted from the top-level list before acknowledgement without reusing its frozen preimage', async () => {
    const oldChild = {
            ...task,
            uid: OTHER_PARENT,
            name: 'Existing child',
            parent_task_uid: PARENT,
            planner_revision: 2,
        },
        newChild = {
            ...task,
            uid: CHILD,
            name: 'New child',
            parent_task_uid: PARENT,
            planner_revision: 1,
        };
    const parent = { ...task, parent_task_id: 19, subtasks: [oldChild] },
        canonical = { ...parent, subtasks: [oldChild, newChild] };
    const graph = {
        ...makePrepared(),
        parent,
        changes: [
            {
                type: 'task_create',
                uid: CHILD,
                expected_absent: true,
                name: newChild.name,
                parent_task_uid: PARENT,
            },
        ],
        targets: [{ uid: CHILD, revision: null, current: null }],
    };
    let rows: any[] = [parent];
    const order: string[] = [];
    storeGet.mockImplementation(() => ({
        tasksStore: { tasks: rows, setTasks },
    }));
    setTasks.mockImplementation((value) => {
        order.push('publish');
        rows = value;
    });
    fetchMock.mockImplementationOnce(async () => {
        order.push('parent');
        return canonical;
    });
    reloadContext.mockImplementationOnce(async () => {
        order.push('context');
    });
    listMock.mockImplementationOnce(async () => {
        order.push('list');
        return { tasks: [], metrics: {} } as any;
    });
    applyMock.mockResolvedValueOnce({ task: parent, subtasks: [newChild] });
    await seed(OWNER, parent, graph);
    mount();
    await userEvent.click(screen.getByLabelText(/^Keep /));
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
    );
    const ack = getTaskGraphAttemptSnapshot(OWNER).terminals[0];
    await act(async () => {
        acknowledgeTaskGraphTerminal(OWNER, PARENT, ack.attemptId);
    });
    expect(rows.find((row) => row.uid === PARENT)).toBe(canonical);
    expect(rows.find((row) => row.uid === PARENT)?.subtasks).toEqual([
        oldChild,
        newChild,
    ]);
    expect(order).toEqual(['parent', 'context', 'list', 'publish']);
    expect(fetchMock).toHaveBeenCalledWith(PARENT, OWNER);
    expect(applyMock).toHaveBeenCalledTimes(1);
});

it.each([
    ['mismatched UID', { ...updated.task, uid: OTHER_PARENT }],
    ['regressed revision', { ...updated.task, planner_revision: 7 }],
] as const)(
    'retains known commit on canonical parent %s and retries publication reads only',
    async (_label, invalid) => {
        fetchMock
            .mockResolvedValueOnce(invalid)
            .mockResolvedValueOnce(updated.task);
        listMock.mockResolvedValue({ tasks: [], metrics: {} } as any);
        await seed();
        mount();
        await userEvent.click(screen.getByLabelText(/^Keep /));
        await userEvent.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
        await waitFor(() =>
            expect(getTaskGraphAttemptSnapshot(OWNER).entries[0]).toMatchObject(
                {
                    phase: 'publication',
                    message: 'TASK_GRAPH_PARENT_RECONCILIATION_MISMATCH',
                }
            )
        );
        expect(setTasks).not.toHaveBeenCalled();
        expect(reloadContext).not.toHaveBeenCalled();
        expect(listMock).not.toHaveBeenCalled();
        await userEvent.click(
            screen.getByRole('button', { name: 'Reload committed task graph' })
        );
        await waitFor(() =>
            expect(getTaskGraphAttemptSnapshot(OWNER).entries).toHaveLength(0)
        );
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(prepareMock).toHaveBeenCalledTimes(1);
        expect(setTasks).toHaveBeenCalledWith(
            expect.arrayContaining([updated.task, updated.subtasks[0]])
        );
    }
);

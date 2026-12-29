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
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TaskEditDraftPanel from '../TaskEditDraftPanel';
import {
    cancelPreparedTaskState,
    getPreparedTaskStateSnapshot,
    requestPreparedTaskState,
    usePreparedTaskStateActivity,
} from '../../../Planner/PreparedTaskStateHost';
import {
    __resetTaskGraphAttemptsForTests,
    prepareTaskGraphAttempt,
    applyTaskGraphAttempt,
    getTaskGraphAttemptSnapshot,
    recoverTaskGraphAttempt,
} from '../../../../utils/taskGraphAttemptRegistry';
import {
    applyPreparedTaskGraphUpdate,
    prepareTaskGraphUpdate,
} from '../../../../utils/taskPlannerAdapter';
import { PlannerHttpError } from '../../../../utils/plannerService';
import { getCurrentUser } from '../../../../utils/userUtils';
jest.mock('../../../../utils/taskPlannerAdapter', () => ({
    ...jest.requireActual('../../../../utils/taskPlannerAdapter'),
    prepareTaskGraphUpdate: jest.fn(),
    applyPreparedTaskGraphUpdate: jest.fn(),
}));
jest.mock('../../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
const OWNER_UID = '00000000-0000-4000-8000-000000001000',
    TASK_UID = '00000000-0000-4000-8000-000000001001',
    CHILD_UID = '00000000-0000-4000-8000-000000001006',
    task = {
        uid: TASK_UID,
        name: 'Before',
        status: 'open',
        completed_at: null,
        planner_revision: 7,
        etag: '7'.repeat(64),
    } as any,
    prepared = {
        parent: task,
        changes: [
            {
                type: 'task_update',
                uid: TASK_UID,
                expected_revision: 7,
                name: 'After',
            },
            {
                type: 'task_create',
                uid: CHILD_UID,
                expected_absent: true,
                name: 'Child',
                parent_task_uid: TASK_UID,
            },
        ],
        targets: [
            { uid: TASK_UID, revision: 7, current: task },
            { uid: CHILD_UID, revision: null, current: null },
        ],
        preview: {
            summary: { operation_count: 2, effect_count: 2 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        },
        idempotencyKey: '00000000-0000-4000-8000-000000001009',
    } as any;
const prepareMock = prepareTaskGraphUpdate as jest.MockedFunction<
        typeof prepareTaskGraphUpdate
    >,
    applyMock = applyPreparedTaskGraphUpdate as jest.MockedFunction<
        typeof applyPreparedTaskGraphUpdate
    >,
    ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
beforeEach(() => {
    jest.clearAllMocks();
    __resetTaskGraphAttemptsForTests();
    ownerMock.mockReturnValue({ uid: OWNER_UID } as any);
    prepareMock.mockResolvedValue(prepared);
});
it('coalesces Preview synchronously and retains the exact attempt through draft edits, Back-equivalent rerenders, and route remount', async () => {
    let release!: (value: any) => void;
    prepareMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const discard = jest.fn(),
        props = {
            task,
            draft: { name: 'After' },
            subtasks: [
                { uid: CHILD_UID, planner_revision: null, name: 'Child' },
            ],
            ownerTimezone: 'Europe/Moscow',
            onDiscard: discard,
        },
        view = render(<TaskEditDraftPanel {...props} />),
        preview = screen.getByRole('button', { name: 'Preview task changes' });
    fireEvent.click(preview);
    fireEvent.click(preview);
    expect(prepareMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        release(prepared);
    });
    await waitFor(() =>
        expect(
            getTaskGraphAttemptSnapshot(OWNER_UID).entries[0]?.prepared
        ).toBe(prepared)
    );
    expect(
        screen.getByRole('button', { name: 'Discard task changes' })
    ).toBeDisabled();
    view.rerender(
        <TaskEditDraftPanel
            {...props}
            draft={{ name: 'A different local draft' }}
        />
    );
    expect(
        screen.getByRole('button', { name: 'Review task changes' })
    ).toBeEnabled();
    view.unmount();
    render(<TaskEditDraftPanel {...props} draft={{}} subtasks={[]} />);
    expect(screen.getByText('2 pending task graph changes')).toBeVisible();
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).entries[0]?.prepared).toBe(
        prepared
    );
    expect(discard).not.toHaveBeenCalled();
});
it('discards only an unsealed local draft and never prepares', async () => {
    const discard = jest.fn();
    render(
        <TaskEditDraftPanel
            task={task}
            draft={{ name: 'After' }}
            subtasks={[]}
            ownerTimezone="Europe/Moscow"
            onDiscard={discard}
        />
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Discard task changes' })
    );
    expect(discard).toHaveBeenCalledTimes(1);
    expect(prepareMock).not.toHaveBeenCalled();
});
it('acknowledges a child-only terminal publication, clears its local draft once, and cannot reapply it', async () => {
    const childOnly = {
            ...prepared,
            changes: [prepared.changes[1]],
            targets: [prepared.targets[1]],
            preview: {
                ...prepared.preview,
                summary: { operation_count: 1, effect_count: 1 },
            },
        },
        result = {
            task,
            subtasks: [
                {
                    uid: CHILD_UID,
                    name: 'Child',
                    status: 'open',
                    completed_at: null,
                    planner_revision: 1,
                },
            ],
        };
    prepareMock.mockResolvedValueOnce(childOnly as any);
    applyMock.mockResolvedValueOnce(result as any);
    const Harness = () => {
        const [children, setChildren] = React.useState<any[]>([
            { uid: CHILD_UID, planner_revision: null, name: 'Child' },
        ]);
        return (
            <TaskEditDraftPanel
                task={task}
                draft={{}}
                subtasks={children}
                ownerTimezone="Europe/Moscow"
                onDiscard={() => setChildren([])}
            />
        );
    };
    render(<Harness />);
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview task changes' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER_UID).entries[0]?.phase).toBe(
            'ready'
        )
    );
    await act(async () => {
        await applyTaskGraphAttempt(OWNER_UID, TASK_UID);
    });
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).entries[0]?.phase).toBe(
        'publication'
    );
    await act(async () => {
        await recoverTaskGraphAttempt(OWNER_UID, TASK_UID, {
            publish: jest.fn().mockResolvedValue(undefined),
            reloadDefinitive: jest.fn(),
        });
    });
    await waitFor(() =>
        expect(screen.getByText('0 pending task graph changes')).toBeVisible()
    );
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).entries).toEqual([]);
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).terminals).toEqual([]);
    fireEvent.click(
        screen.getByRole('button', { name: 'Preview task changes' })
    );
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
});
it('retains the visible draft behind an explicit terminal acknowledgement after Apply-time 422', async () => {
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'INVALID_TASK_GRAPH', 'invalid task graph')
    );
    const discard = jest.fn();
    render(
        <TaskEditDraftPanel
            task={task}
            draft={{ name: 'After' }}
            subtasks={[]}
            ownerTimezone="Europe/Moscow"
            onDiscard={discard}
        />
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview task changes' })
    );
    await waitFor(() =>
        expect(getTaskGraphAttemptSnapshot(OWNER_UID).entries[0]?.phase).toBe(
            'ready'
        )
    );
    await act(async () => {
        await expect(
            applyTaskGraphAttempt(OWNER_UID, TASK_UID)
        ).rejects.toMatchObject({ status: 422 });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'invalid task graph'
    );
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).terminals).toEqual([
        expect.objectContaining({ outcome: 'rejected' }),
    ]);
    expect(screen.getByText('1 pending task graph changes')).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Preview task changes' })
    ).toBeDisabled();
    expect(discard).not.toHaveBeenCalled();
    expect(applyMock).toHaveBeenCalledTimes(1);
    await userEvent.click(
        screen.getByRole('button', { name: 'Return to task draft' })
    );
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).terminals).toEqual([]);
    expect(
        screen.getByRole('button', { name: 'Preview task changes' })
    ).toBeEnabled();
    expect(discard).not.toHaveBeenCalled();
});
it('blocks graph Preview synchronously while the module terminal-state registry owns an attempt', async () => {
    let settle!: (value: any) => void;
    const terminalPrepared = {
            task,
            changes: [{ type: 'task_lifecycle' }],
            preview: prepared.preview,
            idempotencyKey: 'state-key',
        },
        terminalApply = jest.fn(),
        Coordinated = () => {
            const active = usePreparedTaskStateActivity();
            return (
                <TaskEditDraftPanel
                    task={task}
                    draft={{ name: 'After' }}
                    subtasks={[]}
                    ownerTimezone="Europe/Moscow"
                    disabled={active}
                    onDiscard={jest.fn()}
                />
            );
        };
    render(<Coordinated />);
    let terminal!: Promise<any>;
    act(() => {
        terminal = requestPreparedTaskState(
            TASK_UID,
            () =>
                new Promise((resolve) => {
                    settle = resolve;
                }),
            terminalApply
        );
    });
    fireEvent.click(
        screen.getByRole('button', { name: 'Preview task changes' })
    );
    expect(prepareMock).not.toHaveBeenCalled();
    await act(async () => {
        settle(terminalPrepared);
    });
    expect(getPreparedTaskStateSnapshot(OWNER_UID).phase).toBe('ready');
    cancelPreparedTaskState(OWNER_UID);
    await expect(terminal).resolves.toBeNull();
});

it('keeps a late owner A preview error out of owner B panel state', async () => {
    let reject!: (error: Error) => void;
    prepareMock.mockImplementationOnce(
        () =>
            new Promise((_, fail) => {
                reject = fail;
            })
    );
    const props = {
            task,
            draft: { name: 'After' },
            subtasks: [],
            ownerTimezone: 'Europe/Moscow',
            onDiscard: jest.fn(),
        },
        view = render(<TaskEditDraftPanel {...props} />);
    await userEvent.click(
        screen.getByRole('button', { name: 'Preview task changes' })
    );
    await waitFor(() => expect(prepareMock).toHaveBeenCalledTimes(1));
    ownerMock.mockReturnValue({
        uid: '00000000-0000-4000-8000-000000001099',
    } as any);
    view.rerender(<TaskEditDraftPanel {...props} />);
    await act(async () => {
        reject(new Error('Owner A private preview failure'));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(props.onDiscard).not.toHaveBeenCalled();
});
it('acknowledges a retained terminal exactly once under StrictMode remount effects', async () => {
    const result = { task: { ...task, planner_revision: 8 }, subtasks: [] };
    applyMock.mockResolvedValueOnce(result as any);
    await prepareTaskGraphAttempt(
        OWNER_UID,
        task,
        { name: 'After' },
        [],
        'Europe/Moscow'
    );
    await applyTaskGraphAttempt(OWNER_UID, TASK_UID);
    await recoverTaskGraphAttempt(OWNER_UID, TASK_UID, {
        publish: jest.fn().mockResolvedValue(undefined),
        reloadDefinitive: jest.fn(),
    });
    const discard = jest.fn();
    render(
        <React.StrictMode>
            <TaskEditDraftPanel
                task={task}
                draft={{ name: 'After' }}
                subtasks={[]}
                ownerTimezone="Europe/Moscow"
                onDiscard={discard}
            />
        </React.StrictMode>
    );
    expect(discard).toHaveBeenCalledTimes(1);
    expect(getTaskGraphAttemptSnapshot(OWNER_UID).terminals).toEqual([]);
});

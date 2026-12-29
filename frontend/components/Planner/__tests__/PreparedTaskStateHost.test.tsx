import { serialize, deserialize } from 'node:v8';
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PreparedTaskStateHost, {
    TaskStateAttemptReloaded,
    __resetPreparedTaskStateAttemptsForTests,
    getPreparedTaskStateSnapshot,
    isPreparedTaskStateActive,
    requestPreparedTaskState,
} from '../PreparedTaskStateHost';
import {
    TaskStatePostCommitError,
    type PreparedTaskState,
} from '../../../utils/taskPlannerAdapter';
import { PlannerHttpError } from '../../../utils/plannerService';
import { fetchTaskByUid, fetchTasks } from '../../../utils/tasksService';
import { getCurrentUser } from '../../../utils/userUtils';
import { usePlannerMutationContext } from '../../../hooks/usePlannerMutationContext';
import { useStore } from '../../../store/useStore';
import { __resetTaskGraphAttemptsForTests } from '../../../utils/taskGraphAttemptRegistry';
jest.mock('../../../utils/tasksService', () => ({
    ...jest.requireActual('../../../utils/tasksService'),
    fetchTaskByUid: jest.fn(),
    fetchTasks: jest.fn(),
}));
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
jest.mock('../../../hooks/usePlannerMutationContext', () => ({
    usePlannerMutationContext: jest.fn(),
}));
jest.mock('../../../store/useStore', () => {
    const useStore = Object.assign(jest.fn(), { getState: jest.fn() });
    return { useStore };
});
const TASK_UID = '00000000-0000-4000-8000-000000001011',
    BLOCK_UID = '00000000-0000-4000-8000-000000001012';
const prepared = {
    task: {
        uid: TASK_UID,
        name: 'Terminal',
        status: 'open',
        planner_revision: 5,
    },
    state: 'cancelled',
    changes: [
        {
            type: 'task_lifecycle',
            uid: TASK_UID,
            expected_revision: 5,
            action: 'set_state',
            state: 'cancelled',
        },
    ],
    preview: {
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: 'b'.repeat(64),
        normalized_effects: [],
        protected_options: {
            [BLOCK_UID]: { expected_version: 2, choices: ['keep', 'cancel'] },
        },
    },
    idempotencyKey: '00000000-0000-4000-8000-000000001013',
} as unknown as PreparedTaskState;
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>,
    contextMock = usePlannerMutationContext as jest.MockedFunction<
        typeof usePlannerMutationContext
    >,
    fetchTaskMock = fetchTaskByUid as jest.MockedFunction<
        typeof fetchTaskByUid
    >,
    fetchTasksMock = fetchTasks as jest.MockedFunction<typeof fetchTasks>,
    storeMock = useStore as unknown as { getState: jest.Mock },
    reloadContext = jest.fn(),
    setTasks = jest.fn(),
    saved = {
        uid: TASK_UID,
        name: 'Terminal',
        status: 'cancelled',
        planner_revision: 6,
    } as any;
beforeEach(() => {
    jest.clearAllMocks();
    __resetPreparedTaskStateAttemptsForTests();
    __resetTaskGraphAttemptsForTests();
    ownerMock.mockReturnValue({ uid: 'owner-a', timezone: 'UTC' } as any);
    contextMock.mockReturnValue({ reload: reloadContext } as any);
    reloadContext.mockResolvedValue(undefined);
    fetchTaskMock.mockResolvedValue(saved);
    fetchTasksMock.mockResolvedValue({ tasks: [], metrics: {} as any });
    storeMock.getState.mockReturnValue({ tasksStore: { tasks: [], setTasks } });
});
it('retains a late prepare across host remount without a new factory or identity', async () => {
    let release!: (value: PreparedTaskState) => void;
    const factory = jest.fn(
            () =>
                new Promise<PreparedTaskState>((resolve) => {
                    release = resolve;
                })
        ),
        apply = jest.fn();
    const first = render(<PreparedTaskStateHost />),
        result = requestPreparedTaskState(TASK_UID, factory, apply);
    first.unmount();
    await act(async () => release(prepared));
    expect(getPreparedTaskStateSnapshot('owner-a')).toMatchObject({
        phase: 'ready',
        taskUid: TASK_UID,
        prepared,
    });
    render(<PreparedTaskStateHost />);
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    await expect(result).resolves.toBeNull();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
});
it('retains owner A exact late prepared object and key through an auth switch without rerunning its route factory', async () => {
    let release!: (value: PreparedTaskState) => void;
    const factory = jest.fn(
            () =>
                new Promise<PreparedTaskState>((resolve) => {
                    release = resolve;
                })
        ),
        apply = jest.fn(),
        first = render(<PreparedTaskStateHost />),
        result = requestPreparedTaskState(TASK_UID, factory, apply);
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-b', timezone: 'UTC' } as any);
    const second = render(<PreparedTaskStateHost />);
    await act(async () => release(prepared));
    expect(getPreparedTaskStateSnapshot('owner-a')).toMatchObject({
        phase: 'ready',
        taskUid: TASK_UID,
        prepared,
    });
    expect(getPreparedTaskStateSnapshot('owner-b').active).toBe(false);
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-a', timezone: 'UTC' } as any);
    render(<PreparedTaskStateHost />);
    expect(
        await screen.findByRole('dialog', { name: 'Confirm task state' })
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expect(result).resolves.toBeNull();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
});
it('retries the identical frozen object and protected choices after Apply ambiguity and remount', async () => {
    const user = userEvent.setup(),
        factory = jest.fn().mockResolvedValue(prepared),
        apply = jest
            .fn()
            .mockRejectedValueOnce(new TypeError('lost response'))
            .mockResolvedValueOnce(saved),
        authoritative = { ...saved, name: 'Canonical same revision' };
    fetchTasksMock.mockResolvedValue({
        tasks: [authoritative],
        metrics: {} as any,
    });
    storeMock.getState.mockReturnValue({
        tasksStore: { tasks: [authoritative], setTasks },
    });
    const first = render(<PreparedTaskStateHost />),
        result = requestPreparedTaskState(TASK_UID, factory, apply);
    expect(isPreparedTaskStateActive()).toBe(true);
    await user.click(
        await screen.findByLabelText('Keep Affected schedule block 1')
    );
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('lost response');
    first.unmount();
    render(<PreparedTaskStateHost />);
    await user.click(
        await screen.findByRole('button', { name: 'Retry exact task state' })
    );
    await expect(result).resolves.toBe(authoritative);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls).toEqual([
        [prepared, { [BLOCK_UID]: 'keep' }],
        [prepared, { [BLOCK_UID]: 'keep' }],
    ]);
    expect(reloadContext).toHaveBeenCalledTimes(1);
    expect(fetchTasksMock).toHaveBeenCalledTimes(1);
    expect(setTasks).toHaveBeenCalledWith([authoritative]);
});
it('withholds late owner-A Apply success from owner B and publishes only when A returns', async () => {
    let release!: (value: any) => void;
    const apply = jest.fn(
            () =>
                new Promise<any>((resolve) => {
                    release = resolve;
                })
        ),
        first = render(<PreparedTaskStateHost />),
        result = requestPreparedTaskState(
            TASK_UID,
            async () => prepared,
            apply
        );
    await userEvent.click(
        await screen.findByLabelText('Keep Affected schedule block 1')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-b', timezone: 'UTC' } as any);
    const second = render(<PreparedTaskStateHost />);
    await act(async () => release(saved));
    expect(getPreparedTaskStateSnapshot('owner-a').phase).toBe('publication');
    expect(getPreparedTaskStateSnapshot('owner-b').active).toBe(false);
    expect(setTasks).not.toHaveBeenCalled();
    let settled = false;
    void result.finally(() => {
        settled = true;
    });
    await act(async () => Promise.resolve());
    expect(settled).toBe(false);
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-a', timezone: 'UTC' } as any);
    render(<PreparedTaskStateHost />);
    await expect(result).resolves.toBe(saved);
    expect(setTasks).toHaveBeenCalledTimes(1);
});
it('memoizes exact postcommit reconciliation before retrying fallible publication on a fresh host', async () => {
    const reconcile = jest.fn().mockResolvedValue(saved),
        apply = jest
            .fn()
            .mockRejectedValue(
                new TaskStatePostCommitError(
                    new Error('effect missing'),
                    TASK_UID,
                    reconcile
                )
            ),
        first = render(<PreparedTaskStateHost />),
        result = requestPreparedTaskState(
            TASK_UID,
            async () => prepared,
            apply
        );
    await userEvent.click(
        await screen.findByLabelText('Keep Affected schedule block 1')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    reloadContext
        .mockRejectedValueOnce(new Error('context offline'))
        .mockResolvedValueOnce(undefined);
    render(<PreparedTaskStateHost />);
    await userEvent.click(
        await screen.findByRole('button', {
            name: 'Reload committed task state',
        })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'context offline'
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload committed task state' })
    );
    await expect(result).resolves.toBe(saved);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(fetchTasksMock).toHaveBeenCalledTimes(1);
});
it.each([409, 412])(
    'destroys a %i preview and settles only after canonical Task context list publication',
    async (status) => {
        const failure = new PlannerHttpError(status, 'STALE', 'stale'),
            apply = jest.fn().mockRejectedValue(failure),
            result = requestPreparedTaskState(
                TASK_UID,
                async () => prepared,
                apply
            );
        render(<PreparedTaskStateHost />);
        await userEvent.click(
            await screen.findByLabelText('Keep Affected schedule block 1')
        );
        await userEvent.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
        expect(getPreparedTaskStateSnapshot('owner-a').prepared).toBeNull();
        await userEvent.click(
            await screen.findByRole('button', {
                name: 'Reload task state owners',
            })
        );
        await expect(result).rejects.toBeInstanceOf(TaskStateAttemptReloaded);
        expect(fetchTaskMock).toHaveBeenCalledWith(TASK_UID, 'owner-a');
        expect(reloadContext).toHaveBeenCalledTimes(1);
        expect(fetchTasksMock).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(1);
    }
);
it('retains a deterministic 422 acknowledgement tombstone and never offers exact replay', async () => {
    const apply = jest
            .fn()
            .mockRejectedValue(
                new PlannerHttpError(
                    422,
                    'INVALID_TASK_STATE',
                    'invalid task state'
                )
            ),
        result = requestPreparedTaskState(
            TASK_UID,
            async () => prepared,
            apply
        );
    render(<PreparedTaskStateHost />);
    await userEvent.click(
        await screen.findByLabelText('Keep Affected schedule block 1')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await expect(result).rejects.toMatchObject({ status: 422 });
    expect(getPreparedTaskStateSnapshot('owner-a')).toMatchObject({
        phase: 'rejected',
        active: true,
        prepared: null,
    });
    expect(screen.queryByText(/same frozen request/)).not.toBeInTheDocument();
    await userEvent.click(
        screen.getByRole('button', { name: 'Acknowledge rejected task state' })
    );
    expect(isPreparedTaskStateActive()).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
});
it('coalesces the owner claim synchronously and isolates owner B', () => {
    const first = requestPreparedTaskState(
        TASK_UID,
        () => new Promise(() => undefined),
        jest.fn()
    );
    expect(() =>
        requestPreparedTaskState(TASK_UID, async () => prepared, jest.fn())
    ).toThrow('TASK_GRAPH_OR_STATE_WORK_ACTIVE');
    ownerMock.mockReturnValue({ uid: 'owner-b', timezone: 'UTC' } as any);
    const other = requestPreparedTaskState(
        '00000000-0000-4000-8000-000000001099',
        () => new Promise(() => undefined),
        jest.fn()
    );
    expect(getPreparedTaskStateSnapshot('owner-a').active).toBe(true);
    expect(getPreparedTaskStateSnapshot('owner-b').active).toBe(true);
    void first;
    void other;
});

it('guards document close during unresolved terminal Apply through unmount and owner switch', async () => {
    const apply = jest.fn(() => new Promise<any>(() => undefined)),
        view = render(<PreparedTaskStateHost />);
    requestPreparedTaskState(TASK_UID, async () => prepared, apply);
    await userEvent.click(
        await screen.findByLabelText('Keep Affected schedule block 1')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    view.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-b' } as any);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
});
it('shows the frozen Task title in state confirmation', async () => {
    render(<PreparedTaskStateHost />);
    const labeled = {
        ...prepared,
        preview: {
            ...prepared.preview,
            normalized_effects: [
                {
                    type: 'task_lifecycle',
                    target_type: 'task',
                    uid: TASK_UID,
                    expected_revision: 5,
                    before: { name: 'Terminal' },
                    after: { name: 'Terminal', status: 'cancelled' },
                },
            ],
        },
    } as any;
    const pending = requestPreparedTaskState(
        TASK_UID,
        async () => labeled,
        jest.fn()
    );
    await screen.findByRole('dialog', { name: 'Confirm task state' });
    expect(screen.getByText(/· Terminal$/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expect(pending).resolves.toBeNull();
});

// Exercise the surviving ordinary-field ingress, including its real adapter and registry.
import { commitTaskIngress } from '../../../utils/tasksService';
import * as plannerService from '../../../utils/plannerService';
import * as effectMapper from '../../../utils/plannerEffectMapper';

it.each([0, 408, 503])(
    'retains ordinary field ingress after ambiguous %i through owner change and publication-only retry',
    async (status) => {
        const displayed = {
            ...saved,
            name: 'Before',
            status: 'open',
            priority: 0,
            tags: [],
            planner_revision: 5,
        };
        const incoming = {
            ...displayed,
            priority: 1,
            tags: [{ name: 'urgent' }],
        };
        const preview = jest
            .spyOn(plannerService, 'previewPlannerChanges')
            .mockResolvedValue({
                ...prepared.preview,
                protected_options: {},
            } as any);
        const failure = status
            ? new PlannerHttpError(status, 'UNAVAILABLE', 'lost field response')
            : new TypeError('lost field response');
        const apply = jest
            .spyOn(plannerService, 'applyPlannerChanges')
            .mockRejectedValueOnce(failure)
            .mockResolvedValue({} as any);
        const materialize = jest
            .spyOn(effectMapper, 'materializeTaskEffect')
            .mockResolvedValue({
                ...saved,
                status: 'open',
                priority: 1,
                tags: [{ name: 'urgent' }],
            });
        const first = render(<PreparedTaskStateHost />);
        const result = commitTaskIngress(displayed, incoming);
        void result.catch(() => undefined);
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
        await waitFor(() =>
            expect(getPreparedTaskStateSnapshot('owner-a').phase).toBe(
                'ambiguous'
            )
        );
        const exact = structuredClone(apply.mock.calls[0][0]);
        expect(exact.changes).toEqual([
            {
                type: 'task_update',
                uid: TASK_UID,
                expected_revision: 5,
                priority: 1,
                tag_names: ['urgent'],
            },
        ]);
        expect(exact.protectedChoices).toEqual({});
        expect(
            Object.isFrozen(
                getPreparedTaskStateSnapshot('owner-a').prepared!.changes
            )
        ).toBe(true);
        await expect(
            commitTaskIngress(displayed, { ...incoming, priority: 2 })
        ).rejects.toThrow('TASK_GRAPH_OR_STATE_WORK_ACTIVE');
        first.unmount();
        ownerMock.mockReturnValue({ uid: 'owner-b', timezone: 'UTC' } as any);
        const second = render(<PreparedTaskStateHost />);
        expect(
            screen.queryByRole('button', { name: 'Retry exact task changes' })
        ).not.toBeInTheDocument();
        expect(getPreparedTaskStateSnapshot('owner-b').active).toBe(false);
        const close = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(close);
        expect(close.defaultPrevented).toBe(true);
        second.unmount();
        ownerMock.mockReturnValue({ uid: 'owner-a', timezone: 'UTC' } as any);
        reloadContext.mockRejectedValueOnce(new Error('publication offline'));
        render(<PreparedTaskStateHost />);
        await userEvent.click(
            await screen.findByRole('button', {
                name: 'Retry exact task changes',
            })
        );
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'publication offline'
        );
        expect(getPreparedTaskStateSnapshot('owner-a').phase).toBe(
            'publication'
        );
        await userEvent.click(
            screen.getByRole('button', {
                name: 'Reload committed task changes',
            })
        );
        await expect(result).resolves.toMatchObject({
            planner_revision: 6,
            priority: 1,
        });
        expect(preview).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(2);
        expect(apply.mock.calls.map((call) => call[0])).toEqual([exact, exact]);
        expect(apply.mock.calls.map((call) => call[1])).toEqual([
            'owner-a',
            'owner-a',
        ]);
        expect(materialize).toHaveBeenCalledTimes(1);
        expect(setTasks).toHaveBeenCalledTimes(1);
        preview.mockRestore();
        apply.mockRestore();
        materialize.mockRestore();
    }
);

afterEach(() => jest.restoreAllMocks());

it('reconciles a committed ordinary field change exactly before publication without another Apply', async () => {
    const displayed = {
        ...saved,
        name: 'Before',
        status: 'open',
        priority: 0,
        planner_revision: 5,
    };
    const preview = jest
        .spyOn(plannerService, 'previewPlannerChanges')
        .mockResolvedValue({
            ...prepared.preview,
            protected_options: {},
        } as any);
    const apply = jest
        .spyOn(plannerService, 'applyPlannerChanges')
        .mockResolvedValue({} as any);
    const materialize = jest
        .spyOn(effectMapper, 'materializeTaskEffect')
        .mockRejectedValue(new Error('read after commit failed'));
    fetchTaskMock
        .mockResolvedValueOnce({ ...saved, planner_revision: 7 })
        .mockResolvedValue({ ...saved, status: 'open', priority: 1 });
    render(<PreparedTaskStateHost />);
    const result = commitTaskIngress(displayed, { ...displayed, priority: 1 });
    void result.catch(() => undefined);
    await waitFor(() =>
        expect(getPreparedTaskStateSnapshot('owner-a').phase).toBe(
            'committed-reconcile'
        )
    );
    await userEvent.click(
        await screen.findByRole('button', {
            name: 'Reload committed task changes',
        })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'TASK_UPDATE_COMMITTED_RECONCILIATION_MISMATCH'
    );
    expect(getPreparedTaskStateSnapshot('owner-a').phase).toBe(
        'committed-reconcile'
    );
    reloadContext.mockRejectedValueOnce(
        new Error('context publication unavailable')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload committed task changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'context publication unavailable'
    );
    expect(getPreparedTaskStateSnapshot('owner-a').phase).toBe('publication');
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload committed task changes' })
    );
    await expect(result).resolves.toMatchObject({
        planner_revision: 6,
        priority: 1,
    });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(fetchTaskMock.mock.calls).toEqual([
        [TASK_UID, 'owner-a'],
        [TASK_UID, 'owner-a'],
    ]);
});

const recurrencePrepared = {
    task: prepared.task,
    changes: [
        {
            type: 'recurrence_change',
            task_uid: TASK_UID,
            expected_revision: 5,
            action: 'set',
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1],
        },
    ],
    preview: prepared.preview,
    idempotencyKey: prepared.idempotencyKey,
} as any;
it('keeps recurrence review manual and allows Back without applying or publishing', async () => {
    const apply = jest.fn();
    render(<PreparedTaskStateHost />);
    const completion = requestPreparedTaskState(
        TASK_UID,
        async () => recurrencePrepared,
        apply,
        'recurrence'
    );
    expect(
        await screen.findByRole('dialog', { name: 'Confirm recurrence' })
    ).toBeVisible();
    expect(apply).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await expect(completion).resolves.toBeNull();
    expect(setTasks).not.toHaveBeenCalled();
});
it('retains the manual recurrence request and choices through a lost response and host remount', async () => {
    const apply = jest
            .fn()
            .mockRejectedValueOnce(new TypeError('lost recurrence response'))
            .mockResolvedValue(saved),
        factory = jest.fn().mockResolvedValue(recurrencePrepared),
        first = render(<PreparedTaskStateHost />);
    const completion = requestPreparedTaskState(
        TASK_UID,
        factory,
        apply,
        'recurrence'
    );
    await screen.findByRole('dialog', { name: 'Confirm recurrence' });
    await userEvent.click(
        screen.getByLabelText('Keep Affected schedule block 1')
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'lost recurrence response'
    );
    expect(
        screen.queryByRole('button', { name: 'Back' })
    ).not.toBeInTheDocument();
    first.unmount();
    render(<PreparedTaskStateHost />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Retry exact recurrence' })
    );
    await expect(completion).resolves.toBe(saved);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls).toEqual([
        [recurrencePrepared, { [BLOCK_UID]: 'keep' }],
        [recurrencePrepared, { [BLOCK_UID]: 'keep' }],
    ]);
});

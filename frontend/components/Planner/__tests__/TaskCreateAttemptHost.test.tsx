import fs from 'node:fs';
import path from 'node:path';
import { inventorySource } from '../../../utils/__tests__/inventorySource';
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TaskCreateAttemptHost from '../TaskCreateAttemptHost';
import * as tasksService from '../../../utils/tasksService';
import {
    __resetTaskCreateAttemptForTests,
    createTask,
    createTaskFromInbox,
    getTaskCreateAttemptSnapshot,
    TaskCreateAttemptLocked,
    TaskCreatePreviewCancelled,
} from '../../../utils/tasksService';
import {
    __resetInboxCommittedConversionsForTests,
    claimInboxConversion,
    InboxCommittedConversionLocked,
    releaseInboxConversionClaim,
} from '../../../utils/inboxCommittedConversion';
import { getCurrentUser } from '../../../utils/userUtils';
import {
    applyPreparedTaskCreate,
    prepareTaskCreate,
    TaskCreatePostCommitError,
} from '../../../utils/taskPlannerAdapter';
import { PlannerHttpError } from '../../../utils/plannerService';
import { usePlannerMutationContext } from '../../../hooks/usePlannerMutationContext';
import { useStore } from '../../../store/useStore';
import type { Task } from '../../../entities/Task';
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
jest.mock('../../../utils/taskPlannerAdapter', () => {
    class TaskCreatePostCommitError extends Error {
        constructor(
            readonly cause: unknown,
            readonly uid: string,
            readonly reconcile: () => Promise<any>
        ) {
            super('TASK_CREATE_COMMITTED_REFRESH_FAILED');
        }
    }
    const operation = (draft: any) => ({
            type: 'task_create',
            uid: draft.uid,
            expected_absent: true,
            name: draft.name,
            ...(draft.due_date ? { due_date: draft.due_date } : {}),
        }),
        prepare = jest.fn(async (draft: any, second?: any) => {
            const recurrence = second?.recurrence_type ? second : null;
            return {
                draft,
                changes: recurrence
                    ? [
                          operation(draft),
                          {
                              type: 'recurrence_change',
                              task_uid: draft.uid,
                              expected_revision: 1,
                              action: 'set',
                              ...recurrence,
                          },
                      ]
                    : [operation(draft)],
                preview: {
                    summary: {
                        operation_count: recurrence ? 2 : 1,
                        effect_count: recurrence ? 2 : 1,
                    },
                    preview_hash: 'a'.repeat(64),
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                },
                idempotencyKey: `key-${draft.uid}`,
                fingerprint: JSON.stringify([draft, recurrence]),
                terminalTypes: [
                    recurrence ? 'recurrence_change' : 'task_create',
                ],
                expectedTerminalRevision: recurrence ? 2 : 1,
            };
        });
    return {
        TaskCreatePostCommitError,
        plannerAdapterDepsForOwner: jest.fn(() => ({})),
        toPlannerTaskCreateDraft: (task: any, owner_timezone: string) => ({
            uid: task.uid,
            owner_timezone,
            name: task.name,
            due_date: task.due_date ?? null,
        }),
        taskCreateOperation: operation,
        recurrenceDraftFromTask: (task: any) =>
            task.recurrence_type
                ? {
                      recurrence_type: task.recurrence_type,
                      recurrence_interval: 1,
                      recurrence_weekdays:
                          task.recurrence_type === 'weekly' ? [1] : undefined,
                  }
                : null,
        taskCreateWithRecurrenceOperations: (draft: any, recurrence: any) => [
            operation(draft),
            {
                type: 'recurrence_change',
                task_uid: draft.uid,
                expected_revision: 1,
                action: 'set',
                ...recurrence,
            },
        ],
        prepareTaskCreate: prepare,
        prepareTaskCreateWithRecurrence: prepare,
        applyPreparedTaskCreate: jest.fn(),
    };
});
jest.mock('../../../hooks/usePlannerMutationContext', () => ({
    usePlannerMutationContext: jest.fn(),
}));
jest.mock('../../../store/useStore', () => {
    const useStore = Object.assign(jest.fn(), { getState: jest.fn() });
    return { useStore };
});
const prepareMock = prepareTaskCreate as jest.MockedFunction<
        typeof prepareTaskCreate
    >,
    applyMock = applyPreparedTaskCreate as jest.MockedFunction<
        typeof applyPreparedTaskCreate
    >,
    ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>,
    contextMock = usePlannerMutationContext as jest.MockedFunction<
        typeof usePlannerMutationContext
    >,
    storeMock = useStore as unknown as { getState: jest.Mock };
const reloadContext = jest.fn(),
    setTasks = jest.fn(),
    fetchTasksMock = jest.spyOn(tasksService, 'fetchTasks'),
    task = (name: string) => ({ name, uid: undefined }) as unknown as Task,
    mountHost = async (ownerUid: string) => {
        const view = render(<TaskCreateAttemptHost />);
        await waitFor(() =>
            expect(getTaskCreateAttemptSnapshot().ownerUid).toBe(ownerUid)
        );
        return view;
    },
    applyVisibleCreate = async () => {
        const button = await screen.findByRole('button', {
            name: 'Save task',
        });
        await clickButton(button);
    };
const clickButton = async (button: HTMLElement) => {
    await act(async () => {
        await userEvent.click(button);
    });
};
beforeEach(() => {
    __resetTaskCreateAttemptForTests();
    __resetInboxCommittedConversionsForTests();
    jest.clearAllMocks();
    setTasks.mockReset();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    reloadContext.mockResolvedValue(undefined);
    fetchTasksMock.mockResolvedValue({ tasks: [], metrics: {} as any });
    contextMock.mockReturnValue({ reload: reloadContext } as any);
    storeMock.getState.mockReturnValue({ tasksStore: { tasks: [], setTasks } });
});
it('never dispatches or publishes an accepted same-turn service cancellation and permits a subsequent create', async () => {
    applyMock.mockImplementationOnce(
        async (prepared) =>
            ({
                uid: prepared.draft.uid,
                name: prepared.draft.name,
                planner_revision: 1,
            }) as Task
    );
    await mountHost('owner-1');
    const cancelled = createTask(task('Cancelled before dispatch'));
    const rejected = expect(cancelled).rejects.toBeInstanceOf(
        TaskCreatePreviewCancelled
    );
    await screen.findByRole('dialog', { name: 'Confirm Task create' });
    await act(async () => {
        const applying = tasksService.applyTaskCreateAttempt('owner-1');
        tasksService.cancelTaskCreateAttempt('owner-1');
        await applying;
    });
    await rejected;
    expect(applyMock).not.toHaveBeenCalled();
    expect(setTasks).not.toHaveBeenCalled();
    expect(getTaskCreateAttemptSnapshot()).toMatchObject({
        locked: false,
        phase: 'idle',
    });
    const subsequent = createTask(task('Subsequent create'));
    await applyVisibleCreate();
    await expect(subsequent).resolves.toMatchObject({
        name: 'Subsequent create',
    });
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(setTasks).toHaveBeenCalledTimes(1);
});
it('identifies the frozen Task draft in its confirmation', async () => {
    const prepare = prepareMock.getMockImplementation()!;
    prepareMock.mockImplementationOnce(async (...args) => {
        const prepared = await prepare(...args);
        return {
            ...prepared,
            preview: {
                ...prepared.preview,
                normalized_effects: [
                    {
                        type: 'task_create',
                        target_type: 'task',
                        uid: prepared.draft.uid,
                        expected_revision: null,
                        before: null,
                        after: { name: prepared.draft.name },
                    },
                ],
            },
        } as any;
    });
    await mountHost('owner-1');
    const draft = task('Review this exact Task');
    const pending = createTask(draft);
    const rejected = expect(pending).rejects.toBeInstanceOf(
        TaskCreatePreviewCancelled
    );
    await screen.findByRole('dialog', { name: 'Confirm Task create' });
    draft.name = 'Later changed draft';
    expect(screen.getByText(/Create · Review this exact Task/)).toBeVisible();
    expect(screen.queryByText(/Later changed draft/)).toBeNull();
    await clickButton(screen.getByRole('button', { name: 'Back' }));
    await rejected;
    expect(applyMock).not.toHaveBeenCalled();
});
it('guards document close for a dispatched unknown create across host and owner changes until exact recovery publishes', async () => {
    applyMock
        .mockRejectedValueOnce(new TypeError('lost response'))
        .mockImplementationOnce(
            async (prepared) =>
                ({
                    uid: prepared.draft.uid,
                    name: 'Retained create',
                    planner_revision: 1,
                }) as Task
        );
    const first = await mountHost('owner-1');
    const pending = createTask(task('Retained create'));
    await screen.findByRole('dialog', { name: 'Confirm Task create' });
    const canClose = () =>
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(canClose()).toBe(true);
    await applyVisibleCreate();
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot().phase).toBe('ambiguous')
    );
    expect(canClose()).toBe(false);
    const exactAttempt = applyMock.mock.calls[0][0];
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    const second = await mountHost('owner-2');
    expect(getTaskCreateAttemptSnapshot().locked).toBe(false);
    expect(canClose()).toBe(false);
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    await mountHost('owner-1');
    await clickButton(
        await screen.findByRole('button', { name: 'Retry exact Task create' })
    );
    await expect(pending).resolves.toMatchObject({ name: 'Retained create' });
    expect(applyMock.mock.calls.map((call) => call[0])).toEqual([
        exactAttempt,
        exactAttempt,
    ]);
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(canClose()).toBe(true);
});
it('shows one server preview, coalesces same-turn callers and settles them only after explicit Apply plus same-owner authoritative publication', async () => {
    let release!: (value: Task) => void;
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    await mountHost('owner-1');
    const first = createTask(task('First')),
        same = createTask(task('First'));
    expect(
        await screen.findByRole('dialog', { name: 'Confirm Task create' })
    ).toBeVisible();
    expect(applyMock).not.toHaveBeenCalled();
    await expect(createTask(task('Changed'))).rejects.toBeInstanceOf(
        TaskCreateAttemptLocked
    );
    await applyVisibleCreate();
    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    const created = {
        uid: (applyMock.mock.calls[0][0] as any).draft.uid,
        name: 'First',
        planner_revision: 1,
    } as Task;
    await act(async () => release(created));
    await waitFor(() => expect(setTasks).toHaveBeenCalledTimes(1));
    await expect(Promise.all([first, same])).resolves.toEqual([
        created,
        created,
    ]);
    expect(fetchTasksMock).toHaveBeenCalledTimes(1);
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
});
it('uses visible Back before dispatch and releases the exact draft without an Apply', async () => {
    await mountHost('owner-1');
    const pending = createTask(task('Back me')),
        cancelled = expect(pending).rejects.toBeInstanceOf(
            TaskCreatePreviewCancelled
        );
    expect(
        await screen.findByRole('dialog', { name: 'Confirm Task create' })
    ).toBeVisible();
    await clickButton(screen.getByRole('button', { name: 'Back' }));
    await cancelled;
    expect(applyMock).not.toHaveBeenCalled();
    expect(getTaskCreateAttemptSnapshot()).toMatchObject({
        locked: false,
        phase: 'idle',
    });
});
it('retains an exact late preview and idempotency key through an auth switch without exposing it to the other owner', async () => {
    let release!: (value: any) => void;
    prepareMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const first = await mountHost('owner-1'),
        pending = createTask(task('Late preview'));
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot()).toMatchObject({
            ownerUid: 'owner-1',
            locked: true,
            phase: 'preparing',
        })
    );
    const uid = getTaskCreateAttemptSnapshot().uid!,
        prepared: any = {
            draft: {
                uid,
                owner_timezone: 'UTC',
                name: 'Late preview',
                due_date: null,
            },
            changes: [
                {
                    type: 'task_create',
                    uid,
                    expected_absent: true,
                    name: 'Late preview',
                },
            ],
            preview: {
                summary: { operation_count: 1, effect_count: 1 },
                preview_hash: 'a'.repeat(64),
                impact_hash: null,
                protected_options: {},
                normalized_effects: [],
            },
            idempotencyKey: 'sealed-late-key',
            fingerprint: 'sealed-late-fingerprint',
            terminalTypes: ['task_create'],
            expectedTerminalRevision: 1,
        },
        created = { uid, name: 'Late preview', planner_revision: 1 } as Task;
    applyMock.mockResolvedValueOnce(created);
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    const second = await mountHost('owner-2');
    await act(async () => release(prepared));
    expect(getTaskCreateAttemptSnapshot()).toMatchObject({
        ownerUid: 'owner-2',
        locked: false,
        prepared: null,
    });
    expect(applyMock).not.toHaveBeenCalled();
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    await mountHost('owner-1');
    expect(
        await screen.findByRole('dialog', { name: 'Confirm Task create' })
    ).toBeVisible();
    expect(getTaskCreateAttemptSnapshot().prepared).toBe(prepared);
    await applyVisibleCreate();
    await expect(pending).resolves.toEqual(created);
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledWith(prepared, expect.anything());
});
it('survives route remount and replays an ambiguous create with the identical prepared object UID and key', async () => {
    applyMock
        .mockRejectedValueOnce(new TypeError('lost response'))
        .mockImplementationOnce(
            async (prepared) =>
                ({
                    uid: (prepared as any).draft.uid,
                    name: 'Recovered',
                    planner_revision: 1,
                }) as Task
        );
    const firstView = await mountHost('owner-1'),
        pending = createTask(task('Recovered'));
    await applyVisibleCreate();
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot().phase).toBe('ambiguous')
    );
    const original = applyMock.mock.calls[0][0];
    firstView.unmount();
    await mountHost('owner-1');
    await clickButton(
        await screen.findByRole('button', { name: 'Retry exact Task create' })
    );
    await expect(pending).resolves.toMatchObject({ name: 'Recovered' });
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(applyMock.mock.calls.map((call) => call[0])).toEqual([
        original,
        original,
    ]);
});
it('memoizes committed reconciliation and never regresses a newer authoritative row', async () => {
    const canonical = {
            uid: '00000000-0000-4000-8000-000000000923',
            name: 'Committed',
            planner_revision: 1,
        } as Task,
        newer = {
            ...canonical,
            name: 'Newer canonical',
            planner_revision: 2,
        } as Task,
        reconcile = jest.fn().mockResolvedValue(canonical);
    applyMock.mockRejectedValueOnce(
        new TaskCreatePostCommitError(
            new Error('effect mismatch'),
            canonical.uid!,
            reconcile
        )
    );
    reloadContext
        .mockRejectedValueOnce(new Error('context offline'))
        .mockResolvedValueOnce(undefined);
    fetchTasksMock.mockResolvedValue({ tasks: [newer], metrics: {} as any });
    storeMock.getState.mockReturnValue({
        tasksStore: { tasks: [newer], setTasks },
    });
    await mountHost('owner-1');
    const pending = createTask(task('Committed'));
    await applyVisibleCreate();
    await clickButton(
        await screen.findByRole('button', { name: 'Reload Task create' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'context offline'
    );
    await clickButton(
        screen.getByRole('button', { name: 'Reload Task create' })
    );
    await expect(pending).resolves.toBe(newer);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(setTasks).toHaveBeenLastCalledWith([newer]);
});
it.each([409, 412])(
    'settles a definitive %i no-commit only after authoritative reload succeeds',
    async (status) => {
        applyMock.mockRejectedValueOnce(
            new PlannerHttpError(status, 'STALE', 'stale')
        );
        reloadContext
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(undefined);
        await mountHost('owner-1');
        const pending = createTask(task(`Conflict ${status}`)),
            terminal = expect(pending).rejects.toMatchObject({ status });
        await applyVisibleCreate();
        await clickButton(
            await screen.findByRole('button', { name: 'Reload Task create' })
        );
        expect(await screen.findByRole('alert')).toHaveTextContent('offline');
        expect(getTaskCreateAttemptSnapshot().locked).toBe(true);
        await clickButton(
            screen.getByRole('button', { name: 'Reload Task create' })
        );
        await terminal;
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(prepareMock).toHaveBeenCalledTimes(1);
    }
);
it('withholds a late owner-A success through owner-B and exact-retries it only when A returns', async () => {
    let release!: (value: Task) => void;
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const first = await mountHost('owner-1'),
        pending = createTask(task('Owner one'));
    await applyVisibleCreate();
    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    const exact = applyMock.mock.calls[0][0],
        ownerOneUid = (exact as any).draft.uid,
        created = {
            uid: ownerOneUid,
            name: 'Owner one',
            planner_revision: 1,
        } as Task;
    applyMock.mockResolvedValueOnce(created);
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    const second = await mountHost('owner-2');
    await act(async () => release(created));
    expect(getTaskCreateAttemptSnapshot()).toMatchObject({
        ownerUid: 'owner-2',
        locked: false,
    });
    expect(setTasks).not.toHaveBeenCalled();
    let settled = false;
    void pending.finally(() => {
        settled = true;
    });
    await act(async () => Promise.resolve());
    expect(settled).toBe(false);
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    await mountHost('owner-1');
    await clickButton(
        await screen.findByRole('button', { name: 'Retry exact Task create' })
    );
    await expect(pending).resolves.toMatchObject({ uid: ownerOneUid });
    expect(setTasks).toHaveBeenCalledTimes(1);
    expect(applyMock.mock.calls.map((call) => call[0])).toEqual([exact, exact]);
});
it('isolates ambiguous entries by owner and reuses the exact owner-A object after return', async () => {
    applyMock
        .mockRejectedValueOnce(new TypeError('owner one lost'))
        .mockImplementationOnce(
            async (prepared) =>
                ({
                    uid: (prepared as any).draft.uid,
                    name: 'Owner two',
                    planner_revision: 1,
                }) as Task
        )
        .mockImplementationOnce(
            async (prepared) =>
                ({
                    uid: (prepared as any).draft.uid,
                    name: 'Owner one',
                    planner_revision: 1,
                }) as Task
        );
    const first = await mountHost('owner-1'),
        ownerOne = createTask(task('Owner one'));
    await applyVisibleCreate();
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot().phase).toBe('ambiguous')
    );
    const exact = applyMock.mock.calls[0][0];
    first.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    const second = await mountHost('owner-2'),
        ownerTwo = createTask(task('Owner two'));
    await applyVisibleCreate();
    await expect(ownerTwo).resolves.toMatchObject({ name: 'Owner two' });
    second.unmount();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    await mountHost('owner-1');
    await clickButton(
        screen.getByRole('button', { name: 'Retry exact Task create' })
    );
    await expect(ownerOne).resolves.toMatchObject({ name: 'Owner one' });
    expect(applyMock.mock.calls[2][0]).toBe(exact);
});
it('lets one Inbox Task claim dispatch exactly once and rejects a competing Project claim', async () => {
    applyMock.mockImplementationOnce(
        async (prepared) =>
            ({
                uid: (prepared as any).draft.uid,
                name: 'Inbox Task',
                planner_revision: 1,
            }) as Task
    );
    await mountHost('owner-1');
    const pending = createTaskFromInbox('inbox-race', task('Inbox Task'));
    expect(
        await screen.findByRole('dialog', { name: 'Confirm Task create' })
    ).toBeVisible();
    expect(() =>
        claimInboxConversion('owner-1', 'inbox-race', 'project')
    ).toThrow(InboxCommittedConversionLocked);
    await applyVisibleCreate();
    await expect(pending).resolves.toMatchObject({ name: 'Inbox Task' });
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
});
it('rejects an Inbox Task before preview when the same Inbox UID is already claimed by Project', async () => {
    await mountHost('owner-1');
    claimInboxConversion('owner-1', 'inbox-race', 'project');
    await expect(
        createTaskFromInbox('inbox-race', task('Must not create'))
    ).rejects.toBeInstanceOf(InboxCommittedConversionLocked);
    expect(prepareMock).not.toHaveBeenCalled();
    expect(applyMock).not.toHaveBeenCalled();
    releaseInboxConversionClaim('owner-1', 'inbox-race', 'project');
});

it('preserves concurrent live cache changes while applying authoritative absence only to unchanged baseline rows', async () => {
    const old = {
        uid: 'existing',
        name: 'Before',
        planner_revision: 1,
    } as Task;
    const unchangedGone = {
        uid: 'server-removed',
        name: 'Removed on server',
        planner_revision: 1,
    } as Task;
    const localGone = {
        uid: 'locally-removed',
        name: 'Removed during read',
        planner_revision: 1,
    } as Task;
    const serverOld = {
        uid: 'server-updated',
        name: 'Server old',
        planner_revision: 1,
    } as Task;
    const serverNew = { ...serverOld, name: 'Server new', planner_revision: 2 };
    let rows: Task[] = [old, unchangedGone, localGone, serverOld];
    setTasks.mockImplementation((next: Task[]) => {
        rows = next;
    });
    storeMock.getState.mockImplementation(() => ({
        tasksStore: { tasks: rows, setTasks },
    }));
    let release!: (value: any) => void;
    fetchTasksMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    let created!: Task;
    applyMock.mockImplementationOnce(
        async (prepared) =>
            (created = {
                uid: (prepared as any).draft.uid,
                name: 'New Task',
                planner_revision: 1,
            } as Task)
    );
    await mountHost('owner-1');
    const pending = createTask(task('New Task'));
    await applyVisibleCreate();
    await waitFor(() => expect(fetchTasksMock).toHaveBeenCalledTimes(1));
    const liveNew = { ...old, name: 'Concurrent edit', planner_revision: 3 };
    const unrelated = {
        uid: 'concurrent-row',
        name: 'Concurrent addition',
        planner_revision: 1,
    } as Task;
    const createdNew = {
        ...created,
        name: 'Concurrent new Task edit',
        planner_revision: 2,
    };
    rows = [liveNew, unchangedGone, serverOld, unrelated, createdNew];
    await act(async () =>
        release({ tasks: [old, localGone, serverNew, created], metrics: {} })
    );
    await expect(pending).resolves.toBe(createdNew);
    expect(rows).toEqual(
        expect.arrayContaining([liveNew, serverNew, unrelated, createdNew])
    );
    expect(rows).toHaveLength(4);
    expect(
        rows.some(
            (row) =>
                row.uid === 'server-removed' || row.uid === 'locally-removed'
        )
    ).toBe(false);
    expect(setTasks).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
});

it('lets owner B publish while the same mounted host still has owner A publication pending', async () => {
    const rowsByOwner: Record<string, Task[]> = {
        'owner-1': [],
        'owner-2': [],
    };
    const published: Array<{ owner: string; rows: Task[] }> = [];
    setTasks.mockImplementation((rows: Task[]) => {
        const owner = ownerMock()!.uid!;
        rowsByOwner[owner] = rows;
        published.push({ owner, rows });
    });
    storeMock.getState.mockImplementation(() => ({
        tasksStore: { tasks: rowsByOwner[ownerMock()!.uid!], setTasks },
    }));
    let releaseA!: (result: any) => void;
    const delayedA = new Promise<any>((resolve) => {
        releaseA = resolve;
    });
    let ownerAReads = 0;
    fetchTasksMock.mockImplementation(async () => {
        if (ownerMock()!.uid === 'owner-1' && ownerAReads++ === 0)
            return delayedA;
        return { tasks: [], metrics: {} as any };
    });
    applyMock.mockImplementation(
        async (prepared) =>
            ({
                uid: (prepared as any).draft.uid,
                name: (prepared as any).draft.name,
                planner_revision: 1,
            }) as Task
    );
    const host = await mountHost('owner-1');
    const pendingA = createTask(task('Owner A retained'));
    let settledA = false;
    void pendingA.then(() => {
        settledA = true;
    });
    await applyVisibleCreate();
    await waitFor(() => expect(fetchTasksMock).toHaveBeenCalledTimes(1));
    const createdA = {
        uid: getTaskCreateAttemptSnapshot().uid!,
        name: 'Owner A retained',
        planner_revision: 1,
    } as Task;
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    host.rerender(<TaskCreateAttemptHost />);
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot().ownerUid).toBe('owner-2')
    );
    const pendingB = createTask(task('Owner B independent'));
    await applyVisibleCreate();
    try {
        await waitFor(() =>
            expect(published).toEqual([
                {
                    owner: 'owner-2',
                    rows: [
                        expect.objectContaining({
                            name: 'Owner B independent',
                        }),
                    ],
                },
            ])
        );
        await expect(pendingB).resolves.toMatchObject({
            name: 'Owner B independent',
        });
    } finally {
        await act(async () => releaseA({ tasks: [createdA], metrics: {} }));
    }
    expect(published).toHaveLength(1);
    expect(settledA).toBe(false);
    expect(rowsByOwner['owner-2'].some((row) => row.uid === createdA.uid)).toBe(
        false
    );
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    host.rerender(<TaskCreateAttemptHost />);
    const reload = await screen.findByRole('button', {
        name: 'Reload Task create',
    });
    await waitFor(() => expect(reload).toBeEnabled());
    await clickButton(reload);
    await expect(pendingA).resolves.toMatchObject({
        uid: createdA.uid,
        name: 'Owner A retained',
    });
    expect(published.map((item) => item.owner)).toEqual(['owner-2', 'owner-1']);
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(fetchTasksMock).toHaveBeenCalledTimes(3);
    expect(fetchTasksMock.mock.calls).toEqual([
        ['', 'owner-1'],
        ['', 'owner-2'],
        ['', 'owner-1'],
    ]);
});
it('keeps a lost recurring create sealed across schedule edits and replays the same progressive batch', async () => {
    applyMock
        .mockRejectedValueOnce(new TypeError('lost recurring response'))
        .mockImplementationOnce(
            async (prepared) =>
                ({
                    uid: (prepared as any).draft.uid,
                    name: 'Series',
                    planner_revision: 2,
                }) as Task
        );
    await mountHost('owner-1');
    const original = {
            ...task('Series'),
            due_date: '2026-09-07',
            recurrence_type: 'weekly',
        } as Task,
        completion = createTask(original);
    expect(
        await screen.findByRole('dialog', { name: 'Confirm Task create' })
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save task' }));
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot()).toMatchObject({
            locked: true,
            phase: 'ambiguous',
        })
    );
    const frozen = applyMock.mock.calls[0][0];
    expect((frozen as any).changes.map((row: any) => row.type)).toEqual([
        'task_create',
        'recurrence_change',
    ]);
    await expect(
        createTask({ ...original, due_date: '2026-09-08' })
    ).rejects.toBeInstanceOf(TaskCreateAttemptLocked);
    await userEvent.click(
        screen.getByRole('button', { name: 'Retry exact Task create' })
    );
    await expect(completion).resolves.toEqual(
        expect.objectContaining({ name: 'Series', planner_revision: 2 })
    );
    await waitFor(() =>
        expect(getTaskCreateAttemptSnapshot().locked).toBe(false)
    );
    expect(prepareMock).toHaveBeenCalledTimes(1);
    expect(applyMock.mock.calls.map((call) => call[0])).toEqual([
        frozen,
        frozen,
    ]);
    expect((applyMock.mock.calls[1][0] as any).idempotencyKey).toBe(
        (frozen as any).idempotencyKey
    );
});
it('widens the final Task-create registry without replacing its owner completion or publication protocol', () => {
    const service = inventorySource(
        fs.readFileSync(
            path.resolve(__dirname, '../../../utils/tasksService.ts'),
            'utf8'
        ),
        'tasksService.ts'
    );
    expect(service).toMatch(
        /interface TaskCreateEntry[\s\S]*recurrence:[^;]+RecurrenceDraft\|null[\s\S]*completion:Promise<Task>/
    );
    expect(service).toMatch(
        /prepareTaskCreateEntry[\s\S]*plannerAdapterDepsForOwner\(entry\.ownerUid\)[\s\S]*prepareTaskCreateWithRecurrence/
    );
    expect(service).toMatch(
        /semanticKey=JSON\.stringify\(\{draft:[\s\S]*recurrence\}\)[\s\S]*return entry\.completion/
    );
    expect(service).toMatch(
        /entry=\{ownerUid:owner\.uid[\s\S]*completion,resolve,reject,settled:false/
    );
    expect(service).toMatch(
        /recoverTaskCreateAttempt[\s\S]*settleTaskCreate\(entry,published\)/
    );
    expect(service).not.toMatch(
        /preparedPromise:Promise\.resolve\(null as never\)/
    );
});

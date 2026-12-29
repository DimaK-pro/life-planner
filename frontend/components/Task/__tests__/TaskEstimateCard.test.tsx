import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { deserialize, serialize } from 'v8';
import TaskEstimateCard, {
    createTaskEstimateController,
    publishTaskEstimateRows,
    installTaskEstimateGuard,
    readTaskEstimate,
} from '../TaskEstimateCard';
import type { Task } from '../../../entities/Task';
import { TaskPreviewCancelled } from '../../../utils/taskMutationErrors';
import { getCsrfToken, clearCsrfToken } from '../../../utils/csrfService';
import {
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    PlannerHttpError,
    type PlannerApplyResult,
} from '../../../utils/plannerService';

// jsdom lacks this browser API; use the isolated Node runtime's structured serializer.
it('keeps a cancelled estimate draft without showing a protocol error', async () => {
    const user = userEvent.setup();
    const save = jest.fn().mockRejectedValue(new TaskPreviewCancelled());
    render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={save}
        />
    );
    await user.clear(screen.getByLabelText('Estimated minutes'));
    await user.type(screen.getByLabelText('Estimated minutes'), '45');
    await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    expect(screen.getByLabelText('Estimated minutes')).toHaveValue('45');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
it('preserves the estimate draft when stale recovery refreshes the canonical value', async () => {
    let reject!: (caught: unknown) => void;
    const save = jest.fn(
            () =>
                new Promise<void>((_resolve, fail) => {
                    reject = fail;
                })
        ),
        user = userEvent.setup();
    const view = render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={save}
        />
    );
    await user.clear(screen.getByLabelText('Estimated minutes'));
    await user.type(screen.getByLabelText('Estimated minutes'), '45');
    await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    view.rerender(
        <TaskEstimateCard
            estimatedMinutes={60}
            disabled={false}
            onSave={save}
        />
    );
    await act(async () => {
        reject(new TaskPreviewCancelled());
    });
    expect(screen.getByLabelText('Estimated minutes')).toHaveValue('45');
    expect(screen.getByRole('button', { name: 'Save estimate' })).toBeEnabled();
});
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});

const estimateFixture = () => {
    const task = {
        uid: 'nativeTaskUid01',
        name: 'Read a chapter',
        status: 'not_started',
        completed_at: null,
        planner_revision: 1,
        estimated_minutes: 30,
    } as Task;
    const updated = {
        ...task,
        planner_revision: 2,
        estimated_minutes: 45,
        etag: `"task:${'a'.repeat(64)}:2"`,
    };
    const result: PlannerApplyResult = {
        contract_version: 1,
        request_id: '550e8400-e29b-41d4-a716-446655440000',
        context_etag: null,
        effects: [
            {
                type: 'task_update',
                target_type: 'task',
                uid: task.uid!,
                before: null,
                after: { planner_revision: 2, state: 'open' },
            },
        ],
    };
    const preview = jest.fn().mockResolvedValue({
        preview_hash: 'preview-hash',
        impact_hash: null,
        summary: { operation_count: 1, effect_count: 1 },
        protected_options: {},
        normalized_effects: [],
    });
    const wireApply = jest.fn().mockResolvedValue(result);
    const controller = createTaskEstimateController({
        prepare: (input) =>
            preparePlannerAttempt(input, {
                preview,
                newRequestId: () => result.request_id,
            }),
        apply: (attempt, choices) =>
            applyPreparedPlannerAttempt(attempt, choices, {
                apply: wireApply,
            }),
    });
    const session = {
        ownerUid: 'owner-one',
        task,
        isCurrent: jest.fn(() => true),
        currentRows: () => [task],
        read: jest.fn().mockResolvedValue(updated),
        publish: jest.fn(),
        onDispatch: jest.fn(),
        onSealChange: jest.fn(),
        reload: jest.fn().mockResolvedValue(undefined),
    };
    return { controller, session, preview, wireApply, updated, result };
};

it.each(['wrong receipt', 'wrong uid', 'bad etag', 'bad status'])(
    'keeps a newer native row sealed after %s',
    async (fault) => {
        const { controller, session, wireApply, updated, result } =
            estimateFixture();
        const newer = {
            ...updated,
            planner_revision: 3,
            etag: `"task:${'e'.repeat(64)}:3"`,
        };
        if (fault === 'wrong receipt')
            wireApply.mockResolvedValue({
                ...result,
                request_id: '550e8400-e29b-41d4-a716-446655440099',
            });
        if (fault === 'wrong uid') newer.uid = 'another-task';
        if (fault === 'bad etag') newer.etag = `"task:${'e'.repeat(64)}:2"`;
        if (fault === 'bad status') newer.status = 'invented' as Task['status'];
        session.read.mockResolvedValue(newer);
        await expect(controller.save(45, session)).rejects.toThrow();
        expect(session.publish).not.toHaveBeenCalled();
        expect(controller.sealed).toBe(true);
        expect(wireApply).toHaveBeenCalledTimes(1);
    }
);

it('reconciles a later committed target without overwriting a cache change during the read', async () => {
    const { controller, session, wireApply, updated } = estimateFixture();
    let rows: Task[] = [session.task];
    session.currentRows = () => rows;
    session.publish.mockImplementation((expectedRevision, row) => {
        rows = publishTaskEstimateRows(
            rows,
            session.task.uid!,
            expectedRevision,
            row
        );
    });
    const read = deferredDetail<Task>();
    session.read.mockImplementationOnce(() => read.promise);
    const saving = controller.save(45, session);
    await waitFor(() => expect(session.read).toHaveBeenCalled());
    const latest = {
        ...updated,
        planner_revision: 5,
        etag: `"task:${'f'.repeat(64)}:5"`,
        estimated_minutes: 60,
    };
    rows = [latest];
    read.resolve({
        ...updated,
        planner_revision: 3,
        etag: `"task:${'e'.repeat(64)}:3"`,
    });
    await expect(saving).rejects.toThrow('TASK_CLIENT_CAS_FAILED');
    expect(rows).toEqual([latest]);
    expect(controller.sealed).toBe(true);
    session.read.mockResolvedValue(latest);
    await controller.save(45, session);
    expect(rows).toEqual([latest]);
    expect(wireApply).toHaveBeenCalledTimes(1);
    expect(controller.sealed).toBe(false);
});

it('publishes an authoritative estimate through one typed preview and Apply', async () => {
    const fixture = estimateFixture();
    await fixture.controller.save(45, fixture.session);
    expect(fixture.preview).toHaveBeenCalledWith({
        changes: [
            {
                type: 'task_update',
                uid: fixture.session.task.uid,
                expected_revision: 1,
                estimated_minutes: 45,
            },
        ],
        context: undefined,
    });
    expect(fixture.wireApply).toHaveBeenCalledTimes(1);
    expect(fixture.session.publish).toHaveBeenCalledWith(1, fixture.updated);
    expect(fixture.session.onDispatch).toHaveBeenCalledTimes(1);
    expect(fixture.controller.sealed).toBe(false);
    expect(fixture.controller.pending).toBe(false);
    expect(fixture.controller.target).toBeNull();
});

it('seals the target and draft after unknown Apply and replays the exact envelope', async () => {
    const { controller, session, preview, wireApply } = estimateFixture();
    wireApply.mockRejectedValueOnce(new TypeError('Network interrupted'));
    await expect(controller.save(45, session)).rejects.toThrow(
        'Network interrupted'
    );
    const target = controller.target;
    expect(target).toEqual({
        ownerUid: 'owner-one',
        uid: session.task.uid,
        revision: 1,
        minutes: 45,
    });
    expect(Object.isFrozen(target)).toBe(true);
    expect(controller.sealed).toBe(true);
    expect(controller.pending).toBe(false);
    await expect(controller.save(60, session)).rejects.toThrow(
        'TASK_ESTIMATE_SEALED'
    );
    await expect(
        controller.save(45, { ...session, ownerUid: 'owner-two' })
    ).rejects.toThrow('TASK_ESTIMATE_SEALED');
    await expect(
        controller.save(45, {
            ...session,
            task: { ...session.task, uid: 'otherTask' },
        })
    ).rejects.toThrow('TASK_ESTIMATE_SEALED');
    expect(controller.target).toBe(target);
    expect(session.publish).not.toHaveBeenCalled();
    await controller.save(45, session);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(wireApply).toHaveBeenCalledTimes(2);
    expect(wireApply.mock.calls[1]).toEqual(wireApply.mock.calls[0]);
    expect(controller.target).toBeNull();
    expect(session.publish).toHaveBeenCalledTimes(1);
});

it('refuses a duplicate submission before preview completes', async () => {
    const { controller, session, preview, wireApply } = estimateFixture();
    let resolvePreview!: (value: unknown) => void;
    preview.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                resolvePreview = resolve;
            })
    );
    const first = controller.save(45, session);
    expect(controller.pending).toBe(true);
    await expect(controller.save(45, session)).rejects.toThrow(
        'TASK_ESTIMATE_PENDING'
    );
    expect(preview).toHaveBeenCalledTimes(1);
    resolvePreview({
        preview_hash: 'frozen-preview',
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
        summary: { operation_count: 1, effect_count: 1 },
    });
    await first;
    expect(wireApply).toHaveBeenCalledTimes(1);
    expect(session.publish).toHaveBeenCalledTimes(1);
});

it.each(['preview', 'apply', 'read'] as const)(
    'prevents stale-owner publication when the session changes during %s',
    async (stage) => {
        const { controller, session, preview, wireApply, result, updated } =
            estimateFixture();
        const losesSession = async (value: unknown) => {
            session.isCurrent.mockReturnValue(false);
            return value;
        };
        if (stage === 'preview')
            preview.mockImplementationOnce(() =>
                losesSession({
                    preview_hash: 'preview-hash',
                    impact_hash: null,
                    protected_options: {},
                    normalized_effects: [],
                    summary: { operation_count: 1, effect_count: 1 },
                })
            );
        if (stage === 'apply')
            wireApply.mockImplementationOnce(() => losesSession(result));
        if (stage === 'read')
            session.read.mockImplementationOnce(() => losesSession(updated));
        await expect(controller.save(45, session)).rejects.toThrow(
            'TASK_ESTIMATE_SESSION_CHANGED'
        );
        expect(session.publish).not.toHaveBeenCalled();
        expect(controller.pending).toBe(false);
        if (stage === 'preview') {
            expect(wireApply).not.toHaveBeenCalled();
            expect(controller.target).toBeNull();
            expect(controller.sealed).toBe(false);
        } else {
            expect(wireApply).toHaveBeenCalledTimes(1);
            expect(controller.sealed).toBe(true);
        }
    }
);

it('reconciles a committed estimate after a failed read without another Apply', async () => {
    const { controller, session, wireApply, preview, updated } =
        estimateFixture();
    session.read.mockRejectedValueOnce(new Error('Read interrupted'));
    await expect(controller.save(45, session)).rejects.toThrow(
        'Read interrupted'
    );
    expect(controller.sealed).toBe(true);
    expect(session.publish).not.toHaveBeenCalled();
    // A native loader may already see the commit while the estimate card is recovering.
    const nextSession = {
        ...session,
        task: updated,
        currentRows: () => [updated],
    };
    await controller.save(45, nextSession);
    expect(wireApply).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(session.read).toHaveBeenCalledTimes(2);
    expect(session.publish).toHaveBeenCalledWith(1, updated);
    expect(controller.sealed).toBe(false);
});

it.each([409, 412])(
    'destroys a %s conflict and reloads without silently applying again',
    async (status) => {
        const { controller, session, preview, wireApply } = estimateFixture();
        const conflict = new PlannerHttpError(status, 'STALE', 'Task changed');
        wireApply.mockRejectedValueOnce(conflict);
        await expect(controller.save(45, session)).rejects.toBe(conflict);
        expect(controller.sealed).toBe(false);
        expect(controller.target).toBeNull();
        expect(controller.pending).toBe(false);
        expect(session.reload).toHaveBeenCalledTimes(1);
        expect(session.publish).not.toHaveBeenCalled();
        expect(preview).toHaveBeenCalledTimes(1);
        expect(wireApply).toHaveBeenCalledTimes(1);
    }
);

it('publishes only the captured cache revision or an already matching terminal row', () => {
    const { session, updated } = estimateFixture();
    const unrelated = { ...session.task, uid: 'unrelatedTask' };
    const rows = [session.task, unrelated];
    const published = publishTaskEstimateRows(
        rows,
        session.task.uid!,
        1,
        updated
    );
    expect(published).toEqual([updated, unrelated]);
    expect(published[1]).toBe(unrelated);
    expect(rows[0]).toBe(session.task);
    expect(
        publishTaskEstimateRows(published, session.task.uid!, 1, updated)
    ).toEqual(published);
    const revisionFive = {
        ...updated,
        planner_revision: 5,
        etag: `"task:${'a'.repeat(64)}:5"`,
    };
    const lateRevisionFour = {
        ...updated,
        planner_revision: 4,
        etag: `"task:${'a'.repeat(64)}:4"`,
    };
    expect(() =>
        publishTaskEstimateRows(
            [revisionFive, unrelated],
            session.task.uid!,
            4,
            lateRevisionFour
        )
    ).toThrow('TASK_CLIENT_CAS_FAILED');
    expect(() =>
        publishTaskEstimateRows(
            [{ ...updated, etag: 'different' }, unrelated],
            session.task.uid!,
            1,
            updated
        )
    ).toThrow('TASK_CLIENT_CAS_FAILED');
    expect(() =>
        publishTaskEstimateRows([unrelated], session.task.uid!, 1, updated)
    ).toThrow('TASK_CLIENT_CAS_FAILED');
});

it.each([undefined, 0, 3, Number.NaN])(
    'refuses cache hydration with missing or regressed revision %s',
    (revision) => {
        const { session } = estimateFixture();
        const current = { ...session.task, planner_revision: 4 };
        const stale = { ...session.task, planner_revision: revision };
        expect(() =>
            publishTaskEstimateRows([current], current.uid!, 4, stale)
        ).toThrow('TASK_CLIENT_CAS_FAILED');
    }
);

it('blocks navigation and outside creation while allowing the sealed estimate retry', () => {
    const create = jest.fn(),
        retry = jest.fn(),
        key = jest.fn();
    render(
        <>
            <div data-testid="estimate-boundary">
                <button onClick={retry}>Retry estimate</button>
            </div>
            <button onClick={create} onKeyDown={key}>
                Create task
            </button>
        </>
    );
    const navigator = { push: jest.fn(), replace: jest.fn(), go: jest.fn() };
    const original = { ...navigator };
    let locked = true;
    const release = installTaskEstimateGuard({
        navigator,
        isLocked: () => locked,
        boundary: () => screen.getByTestId('estimate-boundary'),
        onBlocked: jest.fn(),
    });
    try {
        navigator.push('/today');
        navigator.replace('/calendar');
        navigator.go(-1);
        expect(original.push).not.toHaveBeenCalled();
        expect(original.replace).not.toHaveBeenCalled();
        expect(original.go).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Create task'));
        fireEvent.keyDown(screen.getByText('Create task'), { key: 'n' });
        expect(create).not.toHaveBeenCalled();
        expect(key).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Retry estimate'));
        expect(retry).toHaveBeenCalledTimes(1);
        const close = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(close);
        expect(close.defaultPrevented).toBe(true);
        locked = false;
        navigator.push('/today');
        expect(original.push).toHaveBeenCalledWith('/today');
        fireEvent.click(screen.getByText('Create task'));
        expect(create).toHaveBeenCalledTimes(1);
    } finally {
        release();
    }
    expect(navigator).toEqual(original);
    locked = true;
    fireEvent.click(screen.getByText('Create task'));
    expect(create).toHaveBeenCalledTimes(2);
});

it('restores browser Back before router observers see it and fails closed without a history index', () => {
    const initial = { state: window.history.state, href: window.location.href };
    window.history.replaceState({ idx: 4 }, '', '/task/nativeTaskUid01');
    const lockedHref = window.location.href;
    const go = jest
        .spyOn(window.history, 'go')
        .mockImplementation(() => undefined);
    const routerObserver = jest.fn();
    const release = installTaskEstimateGuard({
        navigator: { push: jest.fn(), replace: jest.fn(), go: jest.fn() },
        isLocked: () => true,
        boundary: () => null,
        onBlocked: jest.fn(),
    });
    window.addEventListener('popstate', routerObserver);
    try {
        window.history.replaceState({ idx: 3 }, '', '/today');
        window.dispatchEvent(
            new PopStateEvent('popstate', { state: { idx: 3 } })
        );
        expect(go).toHaveBeenCalledWith(1);
        expect(routerObserver).not.toHaveBeenCalled();
        window.history.replaceState({ idx: 4 }, '', '/task/nativeTaskUid01');
        window.dispatchEvent(
            new PopStateEvent('popstate', { state: { idx: 4 } })
        );
        expect(go).toHaveBeenCalledTimes(1);
        expect(routerObserver).not.toHaveBeenCalled();
        window.history.replaceState({}, '', '/calendar');
        window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
        expect(window.location.href).toBe(lockedHref);
        expect(routerObserver).not.toHaveBeenCalled();
    } finally {
        release();
        go.mockRestore();
        window.removeEventListener('popstate', routerObserver);
        window.history.replaceState(initial.state, '', initial.href);
    }
});

it('permits only the internal login route and signals recovery before forwarding it', () => {
    const order: string[] = [];
    const navigator = {
        push: jest.fn<void, [unknown]>(() => {
            order.push('push');
        }),
        replace: jest.fn<void, [unknown]>(() => {
            order.push('replace');
        }),
        go: jest.fn(),
    };
    const original = { ...navigator };
    const onAuthRecovery = jest.fn(() => {
        order.push('recover');
    });
    const release = installTaskEstimateGuard({
        navigator,
        isLocked: () => true,
        boundary: () => null,
        onBlocked: jest.fn(),
        onAuthRecovery,
    });
    try {
        navigator.push('/login');
        navigator.replace({ pathname: '/login', search: '?resume=estimate' });
        navigator.push('/login?resume=estimate#form');
        expect(order).toEqual([
            'recover',
            'push',
            'recover',
            'replace',
            'recover',
            'push',
        ]);
        for (const path of [
            '/today',
            '/login-extra',
            '/login/',
            'login',
            '//outside.test/login',
            'https://outside.test/login',
            '/login/../today',
        ])
            navigator.push(path);
        navigator.replace({ pathname: '/login-extra' });
        navigator.go(-1);
        expect(original.push).toHaveBeenCalledTimes(2);
        expect(original.replace).toHaveBeenCalledTimes(1);
        expect(original.go).not.toHaveBeenCalled();
        expect(onAuthRecovery).toHaveBeenCalledTimes(3);
    } finally {
        release();
    }
});

it.each(['apply', 'read'] as const)(
    'keeps a %s401 attempt available for sign-in and exact reconciliation',
    async (stage) => {
        const { controller, session, preview, wireApply } = estimateFixture();
        const authError = new PlannerHttpError(
            401,
            'AUTH_REQUIRED',
            'Sign in required'
        );
        if (stage === 'apply') wireApply.mockRejectedValueOnce(authError);
        else session.read.mockRejectedValueOnce(authError);
        await expect(controller.save(45, session)).rejects.toBe(authError);
        expect(controller.authRequired).toBe(true);
        expect(controller.sealed).toBe(true);
        const target = controller.target;
        const onSignIn = jest.fn();
        const onSave = (minutes: number | null) =>
            controller.save(minutes, session);
        const { rerender } = render(
            <TaskEstimateCard
                estimatedMinutes={45}
                disabled={false}
                sealed
                onSave={onSave}
                onSignIn={onSignIn}
            />
        );
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Sign in to retry' })
            );
        });
        expect(onSignIn).toHaveBeenCalledTimes(1);
        expect(controller.target).toBe(target);
        expect(wireApply).toHaveBeenCalledTimes(1);
        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: 'Save estimate' })
            );
        });
        expect(preview).toHaveBeenCalledTimes(1);
        expect(wireApply).toHaveBeenCalledTimes(stage === 'apply' ? 2 : 1);
        if (stage === 'apply')
            expect(wireApply.mock.calls[1]).toEqual(wireApply.mock.calls[0]);
        expect(controller.authRequired).toBe(false);
        expect(controller.sealed).toBe(false);
        expect(session.publish).toHaveBeenCalledTimes(1);
        rerender(
            <TaskEstimateCard
                estimatedMinutes={45}
                disabled={false}
                onSave={onSave}
            />
        );
        expect(
            screen.queryByRole('button', { name: 'Sign in to retry' })
        ).not.toBeInTheDocument();
    }
);

it('reads estimates with native headers and reports401 without scheduling a hard redirect', async () => {
    const { updated } = estimateFixture();
    const previousFetch = globalThis.fetch;
    const timer = jest.spyOn(window, 'setTimeout');
    const location = window.location.href;
    const wire = jest
        .fn()
        .mockResolvedValueOnce({
            ok: false,
            status: 401,
            json: async () => ({ error: 'Authentication required' }),
        })
        .mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => updated,
        });
    globalThis.fetch = wire;
    try {
        await expect(readTaskEstimate('native/task?tag')).rejects.toMatchObject(
            {
                status: 401,
                code: 'TASK_REFETCH_FAILED',
            }
        );
        expect(timer.mock.calls.some((call) => call[1] === 100)).toBe(false);
        expect(window.location.href).toBe(location);
        await expect(readTaskEstimate(updated.uid!)).resolves.toBe(updated);
        expect(wire).toHaveBeenNthCalledWith(
            1,
            '/api/task/native%2Ftask%3Ftag',
            {
                credentials: 'include',
                headers: {
                    Accept: 'application/json',
                    'X-Requested-With': 'XMLHttpRequest',
                    Origin: window.location.origin,
                },
            }
        );
        expect(wire).toHaveBeenCalledTimes(2);
    } finally {
        timer.mockRestore();
        globalThis.fetch = previousFetch;
    }
});

it('saves 45 minutes without a block operation', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
        <TaskEstimateCard
            estimatedMinutes={null}
            disabled={false}
            onSave={onSave}
        />
    );
    await act(async () => {
        await user.type(screen.getByLabelText('Estimated minutes'), '45');
        await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    });
    expect(onSave).toHaveBeenCalledWith(45);
    expect(JSON.stringify(onSave.mock.calls)).not.toContain('block_');
});

it('keeps the displayed draft sealed and retries the same minutes after an unknown outcome', async () => {
    const user = userEvent.setup();
    const onSave = jest
        .fn()
        .mockRejectedValueOnce(new Error('Save outcome unknown'))
        .mockResolvedValueOnce(undefined);
    const { rerender } = render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={onSave}
        />
    );
    await act(async () => {
        await user.clear(screen.getByLabelText('Estimated minutes'));
        await user.type(screen.getByLabelText('Estimated minutes'), '45');
        await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Save outcome unknown');
    rerender(
        <TaskEstimateCard
            estimatedMinutes={90}
            disabled={false}
            sealed
            onSave={onSave}
        />
    );
    const input = screen.getByLabelText('Estimated minutes');
    expect(input).toHaveValue('45');
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save estimate' })).toBeEnabled();
    await act(async () => {
        await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    });
    expect(onSave.mock.calls).toEqual([[45], [45]]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerender(
        <TaskEstimateCard
            estimatedMinutes={90}
            disabled={false}
            onSave={onSave}
        />
    );
    expect(input).toHaveValue('90');
});

it('keeps one pending save despite repeated form submission', async () => {
    let resolveSave!: () => void;
    const onSave = jest.fn(() => {
        fireEvent.submit(form);
        return new Promise<void>((resolve) => {
            resolveSave = resolve;
        });
    });
    render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={onSave}
        />
    );
    const input = screen.getByLabelText('Estimated minutes');
    const form = input.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(input).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Save estimate' })
    ).toBeDisabled();
    await act(async () => {
        resolveSave();
    });
    expect(input).toBeEnabled();
});

it.each(['4', '1441', '12.5', 'invalid'])(
    'rejects %s without saving',
    async (value) => {
        const onSave = jest.fn();
        const user = userEvent.setup();
        render(
            <TaskEstimateCard
                estimatedMinutes={30}
                disabled={false}
                onSave={onSave}
            />
        );
        await act(async () => {
            await user.clear(screen.getByLabelText('Estimated minutes'));
            await user.type(screen.getByLabelText('Estimated minutes'), value);
            await user.click(
                screen.getByRole('button', { name: 'Save estimate' })
            );
        });
        expect(screen.getByRole('alert')).toHaveTextContent(
            'whole number from 5 to 1440'
        );
        expect(onSave).not.toHaveBeenCalled();
        expect(
            screen.getByRole('button', { name: 'Save estimate' })
        ).toBeEnabled();
    }
);

it.each([
    ['5', 5],
    ['1440', 1440],
    ['', null],
] as const)('saves boundary or cleared value %s', async (value, expected) => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={onSave}
        />
    );
    await act(async () => {
        await user.clear(screen.getByLabelText('Estimated minutes'));
        if (value)
            await user.type(screen.getByLabelText('Estimated minutes'), value);
        await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    });
    expect(onSave).toHaveBeenCalledWith(expected);
});

it('disables both controls and refuses form submission when disabled and sealed', () => {
    const onSave = jest.fn();
    render(
        <TaskEstimateCard
            estimatedMinutes={45}
            disabled
            sealed
            onSave={onSave}
        />
    );
    const input = screen.getByLabelText('Estimated minutes');
    expect(input).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Save estimate' })
    ).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(onSave).not.toHaveBeenCalled();
});

it('holds pending minutes across refreshed props and displays the refresh after completion', async () => {
    let resolveSave!: () => void;
    const onSave = jest.fn(
        () =>
            new Promise<void>((resolve) => {
                resolveSave = resolve;
            })
    );
    const { rerender } = render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={onSave}
        />
    );
    const input = screen.getByLabelText('Estimated minutes');
    fireEvent.submit(input.closest('form')!);
    rerender(
        <TaskEstimateCard
            estimatedMinutes={60}
            disabled={false}
            onSave={onSave}
        />
    );
    expect(input).toHaveValue('30');
    expect(input).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => {
        resolveSave();
    });
    expect(input).toHaveValue('60');
    expect(input).toBeEnabled();
});

it('does not carry a rejected save into a replacement card after unmount', async () => {
    let rejectSave!: (error: Error) => void;
    const onSave = jest.fn(
        () =>
            new Promise<void>((_resolve, reject) => {
                rejectSave = reject;
            })
    );
    const first = render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={onSave}
        />
    );
    fireEvent.submit(
        screen.getByLabelText('Estimated minutes').closest('form')!
    );
    first.unmount();
    const replacementSave = jest.fn().mockResolvedValue(undefined);
    render(
        <TaskEstimateCard
            estimatedMinutes={60}
            disabled={false}
            onSave={replacementSave}
        />
    );
    await act(async () => {
        rejectSave(new Error('Previous task save failed'));
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Estimated minutes')).toHaveValue('60');
    expect(screen.getByRole('button', { name: 'Save estimate' })).toBeEnabled();
    await act(async () => {
        fireEvent.submit(
            screen.getByLabelText('Estimated minutes').closest('form')!
        );
    });
    expect(replacementSave).toHaveBeenCalledWith(60);
    expect(onSave).toHaveBeenCalledTimes(1);
});

// Exercise the actual page, store and Back button; only unrelated content and server calls are fixtures.
import {
    MemoryRouter,
    Route,
    Routes,
    useLocation,
    useNavigate,
} from 'react-router-dom';
import { waitFor } from '@testing-library/react';
import TaskDetails from '../TaskDetails';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
    reloadPreparedScopeOwners,
} from '../../Planner/PreparedScopeRequestHost';
import { usePlannerMutationContext } from '../../../hooks/usePlannerMutationContext';
import { getCurrentUser } from '../../../utils/userUtils';
import { useStore } from '../../../store/useStore';
import { ToastProvider } from '../../Shared/ToastContext';
import {
    fetchTaskByUid,
    fetchSubtasks,
    fetchTaskNextIterations,
} from '../../../utils/tasksService';
import { fetchAttachments } from '../../../utils/attachmentsService';

jest.mock('../../../i18n', () => ({
    __esModule: true,
    default: { language: 'en', t: (key: string) => key },
}));
jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback: unknown) =>
            typeof fallback === 'string' ? fallback : key,
        i18n: { language: 'en' },
    }),
}));
jest.mock('../../../utils/csrfService', () => ({
    getCsrfToken: jest.fn(async () => 'fixture-csrf'),
    clearCsrfToken: jest.fn(() =>
        jest
            .requireActual<
                typeof import('../../../utils/csrfService')
            >('../../../utils/csrfService')
            .clearCsrfToken()
    ),
}));
jest.mock('../../../utils/tasksService', () => ({
    ...jest.requireActual('../../../utils/tasksService'),
    fetchTasks: jest.fn(async () => ({
        tasks: jest.requireActual('../../../store/useStore').useStore.getState()
            .tasksStore.tasks,
        metrics: {},
    })),
    fetchTaskByUid: jest.fn(),
    fetchSubtasks: jest.fn(),
    fetchTaskNextIterations: jest.fn(),
    updateTask: jest.fn(),
    deleteTask: jest.fn(),
    toggleTaskCompletion: jest.fn(),
}));
jest.mock('../../../utils/attachmentsService', () => ({
    fetchAttachments: jest.fn(),
}));
jest.mock('../../../hooks/usePlannerMutationContext', () => {
    const actual = jest.requireActual(
        '../../../hooks/usePlannerMutationContext'
    );
    const today = new Date().toISOString().slice(0, 10);
    const context = () => ({
        contract_version: 1,
        from: today,
        to: today,
        context_etag: 'c'.repeat(64),
        etag: '"context:' + 'c'.repeat(64) + '"',
        tasks: [],
        blocks: [],
        virtual_containers: [],
        areas: [],
        goals: [],
        projects: [],
        warnings: [],
        balance: { weeks: [] },
        agreement: null,
        settings: {
            timezone: 'UTC',
            etag: 'e'.repeat(64),
            life_planner: {
                agreements_note_uid: null,
                weekly_availability: {
                    mon: [],
                    tue: [],
                    wed: [],
                    thu: [],
                    fri: [],
                    sat: [],
                    sun: [],
                },
                default_max_load_minutes: 0,
                today_override: null,
                weekly_rhythm: [],
                active_mode: null,
                area_balance_targets: {},
                goal_cadences: {},
            },
        },
    });
    const reload = jest.fn(async () => context());
    return {
        ...actual,
        usePlannerMutationContext: () => ({
            context: context(),
            reload,
            loading: false,
            error: null,
            needsReload: false,
        }),
    };
});
jest.mock('../TaskTimeline', () => ({ __esModule: true, default: () => null }));
jest.mock('../../AI/TaskAIInsights', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../TaskDetails/', () => ({
    TaskDetailsHeader: jest.requireActual('../TaskDetails/TaskDetailsHeader')
        .default,
    TaskContentCard: () => null,
    TaskParentCard: () => null,
    TaskEditDraftPanel: () => null,
    TaskProjectCard: () => null,
    TaskAreaCard: () => null,
    TaskTagsCard: () => null,
    TaskSubtasksCard: ({ subtasks }: { subtasks: Task[] }) =>
        jest
            .requireActual<typeof import('react')>('react')
            .createElement(
                'div',
                { 'data-testid': 'detail-subtasks' },
                subtasks.map((row) => row.name).join(',')
            ),
    TaskRecurrenceCard: () => null,
    TaskDueDateCard: () => null,
    TaskDeferUntilCard: () => null,
    TaskAttachmentsCard: () => null,
    TaskAssignedToCard: () => null,
    TaskGoalCard: () => null,
}));

const deferredDetail = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((finish) => {
        resolve = finish;
    });
    return { promise, resolve };
};
let detailSequence = 0;
describe('estimate on the real TaskDetails page', () => {
    let before: Task, fresh: Task, unrelated: Task;
    let wire: jest.Mock;
    let detailOwner: { uid: string; timezone: string };
    const newTask = jest.fn();
    const PageHarness = () => {
        const planner = usePlannerMutationContext();
        const location = useLocation(),
            navigate = useNavigate();
        return (
            <>
                <button
                    onClick={() => {
                        newTask();
                        navigate('/today');
                    }}
                >
                    New task fixture
                </button>
                <output data-testid="detail-location">
                    {location.pathname}
                </output>
                <PreparedScopeRequestHost
                    reload={async (_caught, saved) => {
                        const owner = getCurrentUser()?.uid;
                        if (!owner) throw new Error('OWNER_REQUIRED');
                        await reloadPreparedScopeOwners(
                            owner,
                            planner.reload,
                            saved
                        );
                    }}
                />
                <Routes>
                    <Route path="/task/:uid" element={<TaskDetails />} />
                    <Route path="/today" element={<p>Today fixture</p>} />
                    <Route
                        path="/login"
                        element={
                            <button
                                onClick={() => {
                                    window.dispatchEvent(
                                        new CustomEvent('userLoggedIn', {
                                            detail: detailOwner,
                                        })
                                    );
                                    navigate('/today');
                                }}
                            >
                                Complete sign-in fixture
                            </button>
                        }
                    />
                </Routes>
            </>
        );
    };
    const renderDetails = () =>
        render(
            <MemoryRouter
                initialEntries={['/today', `/task/${before.uid}`]}
                initialIndex={1}
            >
                <ToastProvider>
                    <PageHarness />
                </ToastProvider>
            </MemoryRouter>
        );
    const submitEstimate = async () => {
        const user = userEvent.setup();
        await user.clear(await screen.findByLabelText('Estimated minutes'));
        await user.type(screen.getByLabelText('Estimated minutes'), '45');
        await user.click(screen.getByRole('button', { name: 'Save estimate' }));
        await user.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        return user;
    };
    beforeEach(() => {
        jest.mocked(getCsrfToken).mockReset().mockResolvedValue('fixture-csrf');
        clearCsrfToken();
        const sequence = ++detailSequence;
        __resetPreparedScopeRequestsForTests();
        detailOwner = { uid: `estimate-owner-${sequence}`, timezone: 'UTC' };
        localStorage.setItem('currentUser', JSON.stringify(detailOwner));
        Object.defineProperty(globalThis.crypto, 'randomUUID', {
            configurable: true,
            value: () => '550e8400-e29b-41d4-a716-446655440000',
        });
        before = {
            uid: `EstimateTask${sequence}`,
            name: 'Read a chapter',
            status: 'not_started',
            completed_at: null,
            planner_revision: 1,
            etag: `"task:${'a'.repeat(64)}:1"`,
            archived_at: null,
            estimated_minutes: 30,
            subtasks: [
                {
                    uid: 'child',
                    name: 'Existing child',
                    status: 'not_started',
                    completed_at: null,
                },
            ],
        };
        fresh = {
            ...before,
            planner_revision: 2,
            etag: `"task:${'b'.repeat(64)}:2"`,
            estimated_minutes: 45,
        };
        unrelated = {
            uid: 'unrelated',
            name: 'Unrelated newest row',
            status: 'waiting',
            completed_at: null,
            planner_revision: 9,
        };
        const state = useStore.getState();
        useStore.setState({
            tasksStore: { ...state.tasksStore, tasks: [before, unrelated] },
            projectsStore: {
                ...state.projectsStore,
                hasLoaded: true,
                isLoading: false,
                projects: [],
            },
            areasStore: {
                ...state.areasStore,
                hasLoaded: true,
                isLoading: false,
                areas: [],
            },
            goalsStore: {
                ...state.goalsStore,
                hasLoaded: true,
                isLoading: false,
                goals: [],
            },
            tagsStore: {
                ...state.tagsStore,
                hasLoaded: true,
                isLoading: false,
                tags: [],
            },
            userSettingsStore: {
                ...state.userSettingsStore,
                aiAssistantEnabled: false,
            },
        });
        jest.mocked(fetchTaskByUid).mockReset().mockResolvedValue(fresh);
        jest.mocked(fetchSubtasks).mockReset().mockResolvedValue([]);
        jest.mocked(fetchTaskNextIterations).mockReset().mockResolvedValue([]);
        jest.mocked(fetchAttachments).mockReset().mockResolvedValue([]);
        newTask.mockReset();
        const response = (body: unknown) => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify(body),
            json: async () => body,
            headers: { get: () => null },
        });
        wire = jest.fn(async (url: string, init?: any) => {
            if (url.startsWith('/api/task/'))
                return response(
                    await fetchTaskByUid(
                        decodeURIComponent(url.slice('/api/task/'.length))
                    )
                );
            if (url.endsWith('/planner/changes/preview'))
                return response({
                    preview_hash: 'c'.repeat(64),
                    impact_hash: null,
                    summary: { operation_count: 1, effect_count: 1 },
                    protected_options: {},
                    normalized_effects: [],
                });
            if (url.endsWith('/planner/changes/apply'))
                return response({
                    contract_version: 1,
                    request_id: init.headers['Idempotency-Key'],
                    context_etag: null,
                    effects: [
                        {
                            type: 'task_update',
                            target_type: 'task',
                            uid: before.uid,
                            before: null,
                            after: { planner_revision: 2, state: 'open' },
                        },
                    ],
                });
            throw new Error(`Unexpected fixture transport ${url}`);
        });
        globalThis.fetch = wire;
    });
    afterEach(() => {
        __resetPreparedScopeRequestsForTests();
        localStorage.removeItem('currentUser');
        clearCsrfToken();
    });

    it('does not roll back a saved estimate when the initial native read arrives late', async () => {
        const initial = deferredDetail<Task>();
        jest.mocked(fetchTaskByUid)
            .mockResolvedValue(fresh)
            .mockImplementationOnce(() => initial.promise);
        renderDetails();
        await submitEstimate();
        await waitFor(() =>
            expect(
                useStore
                    .getState()
                    .tasksStore.tasks.find((row) => row.uid === before.uid)
                    ?.planner_revision
            ).toBe(2)
        );
        const later = {
            ...unrelated,
            name: 'Concurrent unrelated update',
            planner_revision: 10,
        };
        act(() => useStore.getState().tasksStore.setTasks([fresh, later]));
        await act(async () => {
            initial.resolve(before);
            await initial.promise;
        });
        expect(useStore.getState().tasksStore.tasks).toEqual([fresh, later]);
        expect(screen.getByLabelText('Estimated minutes')).toHaveValue('45');
    });

    it('merges subtasks into a fresh row without restoring the old estimate revision', async () => {
        before = { ...before, subtasks: [] };
        fresh = { ...fresh, subtasks: [] };
        useStore.getState().tasksStore.setTasks([before, unrelated]);
        const children = deferredDetail<Task[]>();
        jest.mocked(fetchSubtasks).mockImplementation(() => children.promise);
        jest.mocked(fetchTaskByUid)
            .mockResolvedValue(fresh)
            .mockResolvedValueOnce(before);
        renderDetails();
        await waitFor(() => expect(fetchSubtasks).toHaveBeenCalled());
        await submitEstimate();
        await waitFor(() =>
            expect(
                useStore
                    .getState()
                    .tasksStore.tasks.find((row) => row.uid === before.uid)
                    ?.planner_revision
            ).toBe(2)
        );
        const child: Task = {
            uid: 'new-child',
            name: 'New child',
            status: 'not_started',
            completed_at: null,
        };
        await act(async () => {
            children.resolve([child]);
            await children.promise;
        });
        await waitFor(() =>
            expect(screen.getByTestId('detail-subtasks')).toHaveTextContent(
                'New child'
            )
        );
        expect(
            useStore
                .getState()
                .tasksStore.tasks.find((row) => row.uid === before.uid)
        ).toMatchObject({ planner_revision: 2, estimated_minutes: 45 });
        expect(
            useStore
                .getState()
                .tasksStore.tasks.find((row) => row.uid === unrelated.uid)
        ).toEqual(unrelated);
    });

    it('blocks the real Back and create-before-navigation control until exact replay resolves', async () => {
        jest.mocked(fetchTaskByUid)
            .mockResolvedValue(fresh)
            .mockResolvedValueOnce(before);
        const realWire = wire.getMockImplementation()!;
        let applyCount = 0;
        wire.mockImplementation(async (url, init) => {
            if (
                String(url).endsWith('/planner/changes/apply') &&
                applyCount++ === 0
            )
                throw new TypeError('connection lost');
            return realWire(url, init);
        });
        renderDetails();
        const user = await submitEstimate();
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'connection lost'
        );
        expect(screen.getByLabelText('Estimated minutes')).toBeDisabled();
        expect(
            within(screen.getByRole('dialog')).getByRole('button', {
                name: 'Back',
            })
        ).toBeDisabled();
        await user.click(
            screen
                .getAllByRole('button', { name: 'Back' })
                .find((button) => !button.closest('[role=dialog]'))!
        );
        await user.click(
            screen.getByRole('button', { name: 'New task fixture' })
        );
        expect(screen.getByTestId('detail-location')).toHaveTextContent(
            `/task/${before.uid}`
        );
        expect(newTask).not.toHaveBeenCalled();
        await user.click(
            within(screen.getByRole('dialog')).getByRole('button', {
                name: 'Apply changes',
            })
        );
        await waitFor(() =>
            expect(screen.getByLabelText('Estimated minutes')).toBeEnabled()
        );
        const requests = wire.mock.calls.filter(([url]) =>
            String(url).endsWith('/planner/changes/apply')
        );
        expect(requests).toHaveLength(2);
        expect(requests[0][1]).toEqual(requests[1][1]);
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(screen.getByTestId('detail-location')).toHaveTextContent(
            '/today'
        );
    });
    it.each([false, true])(
        'recovers a committed estimate after canonical read401 without another Apply; different owner first: %s',
        async (differentOwnerFirst) => {
            let denied = true,
                signedInReadCount = 0;
            const originalOwner = detailOwner;
            jest.mocked(fetchTaskByUid)
                .mockImplementation(async () => {
                    if (denied)
                        throw new PlannerHttpError(
                            401,
                            'UNAUTHORIZED',
                            'Sign in required'
                        );
                    if (++signedInReadCount === 1)
                        throw new Error('Initial page read offline');
                    return fresh;
                })
                .mockResolvedValueOnce(before);
            const syncAuth = (event: Event) => {
                const owner = (event as CustomEvent).detail;
                if (owner)
                    localStorage.setItem('currentUser', JSON.stringify(owner));
                else localStorage.removeItem('currentUser');
                if (owner?.uid === originalOwner.uid) {
                    denied = false;
                    useStore.getState().tasksStore.setTasks([]);
                }
            };
            window.addEventListener('userLoggedIn', syncAuth);
            try {
                renderDetails();
                const user = await submitEstimate();
                const recovery = await screen.findByRole('alertdialog', {
                    name: 'Planner action recovery',
                });
                expect(
                    within(recovery).getByRole('button', {
                        name: 'Reload planner data',
                    })
                ).toBeEnabled();
                await user.click(
                    within(recovery).getByRole('button', {
                        name: 'Sign in to retry',
                    })
                );
                expect(screen.getByTestId('detail-location')).toHaveTextContent(
                    '/login'
                );
                expect(localStorage.getItem('currentUser')).toBeNull();
                if (differentOwnerFirst)
                    detailOwner = {
                        uid: originalOwner.uid + '-different',
                        timezone: 'UTC',
                    };
                await user.click(
                    screen.getByRole('button', {
                        name: 'Complete sign-in fixture',
                    })
                );
                if (differentOwnerFirst) {
                    expect(
                        screen.getByTestId('detail-location')
                    ).toHaveTextContent('/today');
                    expect(
                        screen.queryByRole('alertdialog')
                    ).not.toBeInTheDocument();
                    detailOwner = originalOwner;
                    await act(async () => {
                        window.dispatchEvent(
                            new CustomEvent('userLoggedIn', {
                                detail: originalOwner,
                            })
                        );
                    });
                }
                await waitFor(() =>
                    expect(
                        screen.getByTestId('detail-location')
                    ).toHaveTextContent(`/task/${before.uid}`)
                );
                await user.click(
                    screen.getByRole('button', { name: 'New task fixture' })
                );
                expect(newTask).not.toHaveBeenCalled();
                await screen.findByRole('heading', { name: 'Task not found' });
                await user.click(
                    await screen.findByRole('button', {
                        name: 'Reload planner data',
                    })
                );
                await waitFor(() =>
                    expect(
                        screen.queryByRole('alertdialog')
                    ).not.toBeInTheDocument()
                );
                expect(screen.getByLabelText('Estimated minutes')).toHaveValue(
                    '45'
                );
                expect(
                    screen.getByLabelText('Estimated minutes')
                ).toBeEnabled();
                expect(
                    useStore
                        .getState()
                        .tasksStore.tasks.find((row) => row.uid === before.uid)
                ).toMatchObject({ planner_revision: 2, estimated_minutes: 45 });
                expect(
                    wire.mock.calls.filter(([url]) =>
                        String(url).endsWith('/planner/changes/apply')
                    )
                ).toHaveLength(1);
                expect(
                    wire.mock.calls.filter(([url]) =>
                        String(url).endsWith('/planner/changes/preview')
                    )
                ).toHaveLength(1);
            } finally {
                window.removeEventListener('userLoggedIn', syncAuth);
            }
        }
    );

    it('replays an unknown estimate even when a newer archived row is already visible', async () => {
        jest.mocked(fetchTaskByUid)
            .mockResolvedValue(fresh)
            .mockResolvedValueOnce(before);
        const realWire = wire.getMockImplementation()!;
        let applyCount = 0;
        wire.mockImplementation(async (url, init) => {
            if (
                String(url).endsWith('/planner/changes/apply') &&
                applyCount++ === 0
            )
                throw new TypeError('connection lost');
            return realWire(url, init);
        });
        renderDetails();
        const user = await submitEstimate();
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'connection lost'
        );
        const archived = {
            ...fresh,
            planner_revision: 3,
            etag: `"task:${'d'.repeat(64)}:3"`,
            archived_at: '2026-09-08T10:00:00.000Z',
        };
        jest.mocked(fetchTaskByUid).mockResolvedValue(archived);
        act(() =>
            useStore.getState().tasksStore.setTasks([archived, unrelated])
        );
        expect(
            screen.getByRole('button', { name: 'Save estimate' })
        ).toBeDisabled();
        await user.click(
            within(screen.getByRole('dialog')).getByRole('button', {
                name: 'Apply changes',
            })
        );
        await waitFor(() =>
            expect(screen.queryByRole('alert')).not.toBeInTheDocument()
        );
        expect(useStore.getState().tasksStore.tasks).toEqual([
            archived,
            unrelated,
        ]);
        const requests = wire.mock.calls.filter(([url]) =>
            String(url).endsWith('/planner/changes/apply')
        );
        expect(requests).toHaveLength(2);
        expect(requests[0][1]).toEqual(requests[1][1]);
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(screen.getByTestId('detail-location')).toHaveTextContent(
            '/today'
        );
    });
    it('treats real cached CSRF403 as definitive and requires a new explicit preview with a fresh token and key', async () => {
        const csrf = jest.requireActual<
            typeof import('../../../utils/csrfService')
        >('../../../utils/csrfService');
        jest.mocked(getCsrfToken).mockImplementation(csrf.getCsrfToken);
        jest.mocked(fetchTaskByUid)
            .mockResolvedValue(fresh)
            .mockResolvedValueOnce(before);
        let sessionToken = 'session-a',
            previewCount = 0;
        const tokensRead: string[] = [];
        const realWire = wire.getMockImplementation()!;
        wire.mockImplementation(async (url, init) => {
            if (String(url).endsWith('/csrf-token')) {
                tokensRead.push(sessionToken);
                return {
                    ok: true,
                    json: async () => ({ csrfToken: sessionToken }),
                };
            }
            if (String(url).endsWith('/planner/changes/preview')) {
                const result = await realWire(url, init);
                if (++previewCount === 1) sessionToken = 'session-b';
                return result;
            }
            if (
                String(url).endsWith('/planner/changes/apply') &&
                init.headers['x-csrf-token'] !== sessionToken
            )
                return {
                    ok: false,
                    status: 403,
                    text: async () =>
                        JSON.stringify({
                            code: 'EBADCSRFTOKEN',
                            error: 'Invalid CSRF token',
                        }),
                    headers: { get: () => null },
                };
            return realWire(url, init);
        });
        renderDetails();
        const user = await submitEstimate();
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Invalid CSRF token'
        );
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(
            screen.queryByRole('button', { name: 'Sign in to retry' })
        ).not.toBeInTheDocument();
        expect(screen.getByLabelText('Estimated minutes')).toHaveValue('45');
        const applies = () =>
            wire.mock.calls.filter(([url]) =>
                String(url).endsWith('/planner/changes/apply')
            );
        expect(applies()).toHaveLength(1);
        // A new session is explicitly established; a rejected Apply is never replayed.
        csrf.clearCsrfToken();
        Object.defineProperty(globalThis.crypto, 'randomUUID', {
            configurable: true,
            value: () => '550e8400-e29b-41d4-a716-446655440001',
        });
        await user.click(screen.getByRole('button', { name: 'Save estimate' }));
        await screen.findByRole('dialog');
        expect(applies()).toHaveLength(1);
        await user.click(screen.getByRole('button', { name: 'Apply changes' }));
        await waitFor(() =>
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        );
        expect(applies()).toHaveLength(2);
        expect(applies()[1][1].headers['Idempotency-Key']).not.toBe(
            applies()[0][1].headers['Idempotency-Key']
        );
        const operation = [
            {
                type: 'task_update',
                uid: before.uid,
                expected_revision: 1,
                estimated_minutes: 45,
            },
        ];
        expect(JSON.parse(applies()[0][1].body).operations).toEqual(operation);
        expect(JSON.parse(applies()[1][1].body).operations).toEqual(operation);
        expect(applies()[0][1].headers['x-csrf-token']).toBe('session-a');
        expect(applies()[1][1].headers['x-csrf-token']).toBe('session-b');
        expect(tokensRead).toEqual(['session-a', 'session-b']);
        expect(previewCount).toBe(2);
        expect(
            useStore
                .getState()
                .tasksStore.tasks.find((row) => row.uid === before.uid)
        ).toMatchObject({ planner_revision: 2, estimated_minutes: 45 });
    });
});

it('routes estimate and recurrence through the shared host while keeping graph edits separate', () => {
    const source = fs.readFileSync(
        path.resolve(__dirname, '../TaskDetails.tsx'),
        'utf8'
    );
    expect(source).toContain('requestRouteOwnedPreparedScope');
    expect(source).toContain('usePreparedScopeRequestLocked');
    expect(source).toMatch(/saveEstimate[\s\S]*requestRouteOwnedPreparedScope/);
    expect(source).toMatch(
        /beginRecurrencePreview[\s\S]*requestRouteOwnedPreparedScope/
    );
    expect(source).toContain('TASK_ESTIMATE_ROUTE_CHANGED');
    expect(source).toContain('TASK_RECURRENCE_ROUTE_CHANGED');
    expect(source).not.toMatch(
        /estimateEntries|estimateEntryFor|createTaskEstimateController|estimateAttemptRef/
    );
    expect(
        source.slice(
            source.indexOf('const saveEstimate'),
            source.indexOf('const beginRecurrencePreview')
        )
    ).not.toContain('stageTaskPatch');
});
it('surfaces a definitive estimate rejection while retaining the draft and honoring the shared lock', async () => {
    const failure = new PlannerHttpError(422, 'INVALID_ESTIMATE', 'invalid');
    const save = jest.fn().mockRejectedValue(failure),
        user = userEvent.setup();
    const view = render(
        <TaskEstimateCard
            estimatedMinutes={30}
            disabled={false}
            onSave={save}
        />
    );
    await user.clear(screen.getByLabelText('Estimated minutes'));
    await user.type(screen.getByLabelText('Estimated minutes'), '45');
    await user.click(screen.getByRole('button', { name: 'Save estimate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid');
    expect(screen.getByLabelText('Estimated minutes')).toHaveValue('45');
    view.rerender(
        <TaskEstimateCard estimatedMinutes={30} disabled onSave={save} />
    );
    expect(
        screen.getByRole('button', { name: 'Save estimate' })
    ).toBeDisabled();
    expect(save).toHaveBeenCalledTimes(1);
});

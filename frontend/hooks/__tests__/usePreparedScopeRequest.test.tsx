import { flushSync } from 'react-dom';
import * as taskReads from '../../utils/tasksService';
import { useStore } from '../../store/useStore';
import { ownerLocalDate } from '../../utils/ownerTime';
import { serialize, deserialize } from 'node:v8';
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
import React from 'react';
import { MemoryRouter, useNavigate, useLocation } from 'react-router-dom';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    ScopeApplyOutcomeUnknown,
    usePreparedScopeRequest,
} from '../usePreparedScopeRequest';
import PreparedScopeRequestDialog from '../../components/Planner/PreparedScopeRequestDialog';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
    getPreparedScopeRequestSnapshot,
    requestPreparedScope,
    requestRouteOwnedPreparedScope,
    applyPreparedScopeRequest,
    choosePreparedScopeRequest,
    usePreparedScopeRouteOwner,
    reloadPreparedScopeOwners,
    type ScopeStaleReconciler,
} from '../../components/Planner/PreparedScopeRequestHost';
import {
    ScopePostCommitError,
    withScopeOwnerCommit,
} from '../../utils/scopePlannerAdapter';
import { PlannerHttpError } from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import {
    requestPreparedTaskState,
    __resetPreparedTaskStateAttemptsForTests,
} from '../../components/Planner/PreparedTaskStateHost';
import {
    prepareTaskGraphAttempt,
    __resetTaskGraphAttemptsForTests,
} from '../../utils/taskGraphAttemptRegistry';
import {
    createTask,
    __resetTaskCreateAttemptForTests,
} from '../../utils/tasksService';
import {
    __resetInboxCommittedConversionsForTests,
    claimInboxConversion,
    InboxCommittedConversionLocked,
    releaseInboxConversionClaim,
} from '../../utils/inboxCommittedConversion';
jest.mock('../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>,
    OWNER_ONE = 'owner-1',
    OWNER_TWO = 'owner-2';
const prepared = {
    changes: [
        {
            type: 'scope_update',
            scope_type: 'project',
            uid: '00000000-0000-4000-8000-000000001201',
            expected_etag: 'a'.repeat(64),
            name: 'Studio',
        },
    ],
    preview: {
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'b'.repeat(64),
        impact_hash: null,
        protected_options: {
            block: { expected_version: 2, choices: ['keep', 'cancel'] },
        },
        normalized_effects: [],
    },
    idempotencyKey: '00000000-0000-4000-8000-000000001204',
} as any;
beforeEach(() => {
    __resetPreparedTaskStateAttemptsForTests();
    __resetTaskGraphAttemptsForTests();
    __resetTaskCreateAttemptForTests();
    jest.clearAllMocks();
    __resetPreparedScopeRequestsForTests();
    ownerMock.mockReturnValue({ uid: OWNER_ONE, timezone: 'UTC' } as any);
});

it('claims Scope before its factory and denies Task state graph and create ingress', async () => {
    render(<PreparedScopeRequestHost />);
    const never = () => new Promise<any>(() => {}),
        stateFactory = jest.fn(never);
    act(() => {
        void requestPreparedScope(never, jest.fn(), jest.fn());
    });
    expect(() =>
        requestPreparedTaskState('task', stateFactory, jest.fn())
    ).toThrow('SCOPE_PREVIEW_ALREADY_OPEN');
    expect(() =>
        prepareTaskGraphAttempt(
            OWNER_ONE,
            { uid: 'task', name: 'Task', planner_revision: 1 } as any,
            {},
            [],
            'UTC'
        )
    ).toThrow('SCOPE_PREVIEW_ALREADY_OPEN');
    await expect(createTask({ name: 'Task' } as any)).rejects.toThrow(
        'SCOPE_PREVIEW_ALREADY_OPEN'
    );
    expect(stateFactory).not.toHaveBeenCalled();
});

it('keeps a lost Apply guarded outside the portal and across auth remounts', async () => {
    let navigate!: ReturnType<typeof useNavigate>;
    function Shell() {
        navigate = useNavigate();
        const location = useLocation();
        return (
            <>
                <p data-testid="route">{location.pathname}</p>
                <button onClick={outside}>Outside create</button>
                <PreparedScopeRequestHost />
            </>
        );
    }
    const outside = jest.fn(),
        apply = jest.fn().mockRejectedValue(new Error('lost'));
    const view = render(
        <MemoryRouter initialEntries={['/projects']}>
            <Shell />
        </MemoryRouter>
    );
    act(() => {
        void requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            jest.fn()
        );
    });
    const dialog = await screen.findByRole('dialog', {
        name: 'Confirm planner changes',
    });
    expect(view.container.contains(dialog)).toBe(false);
    await userEvent.click(
        screen.getByRole('button', { name: 'Apply changes' })
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Outside create' })
    );
    expect(outside).not.toHaveBeenCalled();
    act(() => navigate('/tasks'));
    expect(screen.getByTestId('route')).toHaveTextContent('/projects');
    const closing = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(closing);
    expect(closing.defaultPrevented).toBe(true);
    view.unmount();
    ownerMock.mockReturnValue({ uid: OWNER_TWO, timezone: 'UTC' } as any);
    render(<PreparedScopeRequestHost />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const remountedClose = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(remountedClose);
    expect(remountedClose.defaultPrevented).toBe(true);
});

it('rejects a captured owner mismatch before factory or claim', () => {
    render(<PreparedScopeRequestHost />);
    const factory = jest.fn();
    expect(() =>
        requestPreparedScope(factory, jest.fn(), jest.fn(), OWNER_TWO)
    ).toThrow('SCOPE_OWNER_CHANGED');
    expect(factory).not.toHaveBeenCalled();
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull();
});

it.each([401, 403])(
    'offers sign in for committed read authentication failure %s while retaining the exact receipt',
    async (status) => {
        const failure = new PlannerHttpError(
            status,
            'AUTH_REQUIRED',
            'Authentication required'
        );
        const read = jest
            .fn()
            .mockRejectedValueOnce(failure)
            .mockResolvedValue({ uid: prepared.changes[0].uid });
        const apply = jest
            .fn()
            .mockRejectedValue(
                new ScopePostCommitError(
                    failure,
                    [prepared.changes[0].uid],
                    read
                )
            );
        let navigate!: ReturnType<typeof useNavigate>;
        function Shell() {
            navigate = useNavigate();
            const location = useLocation();
            return (
                <>
                    <p data-testid="auth-route">{location.pathname}</p>
                    <PreparedScopeRequestHost />
                </>
            );
        }
        const view = render(
            <MemoryRouter initialEntries={['/projects']}>
                <Shell />
            </MemoryRouter>
        );
        let result!: Promise<unknown>;
        act(() => {
            result = requestPreparedScope(
                async () => ({
                    ...prepared,
                    preview: { ...prepared.preview, protected_options: {} },
                }),
                apply,
                jest.fn()
            );
        });
        await userEvent.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        await userEvent.click(
            await screen.findByRole('button', { name: 'Sign in to retry' })
        );
        expect(screen.getByTestId('auth-route')).toHaveTextContent('/login');
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
            'postcommit-reload'
        );
        act(() => {
            ownerMock.mockReturnValue({
                uid: OWNER_TWO,
                timezone: 'UTC',
            } as any);
            window.dispatchEvent(new Event('userLoggedIn'));
        });
        expect(screen.getByTestId('auth-route')).toHaveTextContent('/login');
        act(() => {
            ownerMock.mockReturnValue({
                uid: OWNER_ONE,
                timezone: 'UTC',
            } as any);
            window.dispatchEvent(new Event('userLoggedIn'));
            navigate('/today');
        });
        expect(screen.getByTestId('auth-route')).toHaveTextContent('/projects');
        view.unmount();
        render(<PreparedScopeRequestHost />);
        await userEvent.click(
            await screen.findByRole('button', { name: 'Reload planner data' })
        );
        await expect(result).resolves.toEqual({ uid: prepared.changes[0].uid });
        expect(apply).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(2);
    }
);

it('denies Scope before its factory when a Task state preparation already claimed the owner', () => {
    render(<PreparedScopeRequestHost />);
    requestPreparedTaskState(
        'task',
        () => new Promise<any>(() => {}),
        jest.fn()
    );
    const factory = jest.fn();
    expect(() => requestPreparedScope(factory, jest.fn(), jest.fn())).toThrow(
        'TASK_MUTATION_ALREADY_OPEN'
    );
    expect(factory).not.toHaveBeenCalled();
});

it('denies Scope during the first asynchronous Task-create import', async () => {
    render(<PreparedScopeRequestHost />);
    const failed = createTask({ name: '' } as any).catch((caught) => caught);
    const factory = jest.fn();
    expect(() => requestPreparedScope(factory, jest.fn(), jest.fn())).toThrow(
        'TASK_MUTATION_ALREADY_OPEN'
    );
    expect(factory).not.toHaveBeenCalled();
    await failed;
});

it('treats a mounted controller 422 as final and never offers exact replay', async () => {
    const failure = new PlannerHttpError(
        422,
        'INVALID_CHANGE',
        'Invalid change'
    );
    const apply = jest.fn().mockRejectedValue(failure),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply,
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm changes"
                controller={controller}
            />
        );
    }
    render(<Host />);
    let result!: Promise<unknown>;
    act(() => {
        result = seen.controller.request(async () => ({
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        }));
    });
    const rejected = result.catch((caught) => caught);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    await expect(rejected).resolves.toBe(failure);
    await act(async () => {
        await seen.controller.applyNow();
    });
    expect(apply).toHaveBeenCalledTimes(1);
});

it('does not dispatch or seal an incomplete or invented protected choice', async () => {
    render(<PreparedScopeRequestHost />);
    const apply = jest.fn().mockResolvedValue({ uid: prepared.changes[0].uid });
    let result!: Promise<unknown>;
    act(() => {
        result = requestPreparedScope(async () => prepared, apply, jest.fn());
    });
    await screen.findByRole('button', { name: 'Apply changes' });
    await act(async () => {
        await applyPreparedScopeRequest(OWNER_ONE);
    });
    expect(apply).not.toHaveBeenCalled();
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.backLocked).toBe(
        false
    );
    expect(() =>
        choosePreparedScopeRequest(OWNER_ONE, 'invented', 'keep')
    ).toThrow('SCOPE_CHOICE_UNKNOWN');
    act(() => choosePreparedScopeRequest(OWNER_ONE, 'block', 'keep'));
    await act(async () => {
        await applyPreparedScopeRequest(OWNER_ONE);
    });
    await expect(result).resolves.toEqual({ uid: prepared.changes[0].uid });
    expect(apply).toHaveBeenCalledWith(prepared, { block: 'keep' });
});
it('waits for a complete choice and explicit apply', async () => {
    const apply = jest.fn().mockResolvedValue({
            uid: prepared.changes[0].uid,
            name: 'Studio',
        }),
        stale = jest.fn(),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({ apply, onStale: stale });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    const user = userEvent.setup();
    render(<Host />);
    let result!: Promise<any>;
    act(() => {
        result = seen.controller.request(async () => prepared);
    });
    expect(apply).not.toHaveBeenCalled();
    await user.click(
        await screen.findByLabelText('Keep Affected schedule block 1')
    );
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await expect(result).resolves.toEqual(
        expect.objectContaining({ name: 'Studio' })
    );
    expect(apply).toHaveBeenCalledWith(prepared, { block: 'keep' });
});
it('settles stale once without retry', async () => {
    const apply = jest
            .fn()
            .mockRejectedValue(
                new PlannerHttpError(412, 'STALE_VERSION', 'stale')
            ),
        stale = jest.fn().mockResolvedValue(undefined),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({ apply, onStale: stale });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    render(<Host />);
    let result!: Promise<any>;
    act(() => {
        result = seen.controller.request(async () => ({
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        }));
    });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await expect(result).resolves.toBeNull();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(stale).toHaveBeenCalledTimes(1);
});
it('rejects the exact non-conflict preparation failure instead of recasting it as Back', async () => {
    const failure = new Error('preview offline'),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply: jest.fn(),
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    render(<Host />);
    const result = seen.controller.request(async () => {
        throw failure;
    });
    await expect(result).rejects.toBe(failure);
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'preview offline'
    );
});
it('settles a stale request even when authoritative reload fails', async () => {
    const apply = jest
            .fn()
            .mockRejectedValue(
                new PlannerHttpError(412, 'STALE_VERSION', 'stale')
            ),
        stale = jest.fn().mockRejectedValue(new Error('offline')),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({ apply, onStale: stale });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    render(<Host />);
    const result = seen.controller.request(async () => ({
        ...prepared,
        preview: { ...prepared.preview, protected_options: {} },
    }));
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await expect(result).resolves.toBeNull();
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'reload failed: offline'
    );
    expect(
        screen.queryByRole('button', { name: 'Back' })
    ).not.toBeInTheDocument();
});
it('claims preparation immediately and cancels a preparing request on unmount', async () => {
    let release!: (value: any) => void;
    const factory = () =>
            new Promise<any>((resolve) => {
                release = resolve;
            }),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply: jest.fn(),
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return null;
    }
    const view = render(<Host />),
        first = seen.controller.request(factory);
    expect(() => seen.controller.request(async () => prepared)).toThrow(
        'SCOPE_PREVIEW_ALREADY_OPEN'
    );
    view.unmount();
    await expect(first).resolves.toBeNull();
    release(prepared);
});
it('disables Back and settles the committed result when unmounted during Apply', async () => {
    let release!: (value: any) => void;
    const committed = { uid: prepared.changes[0].uid, name: 'Committed' },
        apply = jest.fn(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        ),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply,
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    const user = userEvent.setup(),
        view = render(<Host />);
    const result = seen.controller.request(async () => ({
        ...prepared,
        preview: { ...prepared.preview, protected_options: {} },
    }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    view.unmount();
    release(committed);
    await expect(result).resolves.toEqual(committed);
    expect(apply).toHaveBeenCalledTimes(1);
});
it('preserves an unknown in-flight Apply outcome and exact identity when the host unmounts before rejection', async () => {
    let rejectApply!: (error: unknown) => void;
    const failure = new TypeError('network reset'),
        apply = jest.fn(
            () =>
                new Promise<any>((_resolve, reject) => {
                    rejectApply = reject;
                })
        ),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply,
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    const view = render(<Host />),
        attempt = {
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        },
        result = seen.controller.request(async () => attempt);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    view.unmount();
    rejectApply(failure);
    let rejected: unknown;
    try {
        await result;
    } catch (caught) {
        rejected = caught;
    }
    expect(rejected).toBeInstanceOf(ScopeApplyOutcomeUnknown);
    expect(rejected).toMatchObject({
        cause: failure,
        idempotencyKey: attempt.idempotencyKey,
        targetUids: [prepared.changes[0].uid],
    });
    expect(apply).toHaveBeenCalledTimes(1);
});
it('preserves a definitive 422 Apply rejection on unmount without misclassifying it as unknown', async () => {
    let rejectApply!: (error: unknown) => void;
    const failure = new PlannerHttpError(
            422,
            'INVALID_SCOPE_CHANGE',
            'invalid'
        ),
        apply = jest.fn(
            () =>
                new Promise<any>((_resolve, reject) => {
                    rejectApply = reject;
                })
        ),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply,
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    const view = render(<Host />),
        result = seen.controller.request(async () => ({
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        }));
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    view.unmount();
    rejectApply(failure);
    await expect(result).rejects.toBe(failure);
    expect(apply).toHaveBeenCalledTimes(1);
});
it('seals an ambiguous dispatch against Back, close, and a fresh request, then retries the exact object and key', async () => {
    const apply = jest
            .fn()
            .mockRejectedValueOnce(new Error('timeout'))
            .mockResolvedValueOnce({ uid: prepared.changes[0].uid }),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply,
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    const user = userEvent.setup();
    render(<Host />);
    const attempt = {
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        },
        factory = jest.fn(async () => attempt),
        result = seen.controller.request(factory);
    let settled = false;
    void result.finally(() => {
        settled = true;
    });
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Outcome is unknown'
    );
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Close preview' })
    ).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(settled).toBe(false);
    expect(() =>
        seen.controller.request(async () => ({
            ...attempt,
            idempotencyKey: '00000000-0000-4000-8000-000000001299',
        }))
    ).toThrow('SCOPE_RELOAD_REQUIRED');
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await expect(result).resolves.toEqual(
        expect.objectContaining({ uid: prepared.changes[0].uid })
    );
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls).toEqual([
        [attempt, {}],
        [attempt, {}],
    ]);
    expect(apply.mock.calls[0][0].idempotencyKey).toBe(attempt.idempotencyKey);
});
it('rejects an ambiguous sealed request with retained UID and key instead of recasting unmount as Back', async () => {
    const failure = new Error('timeout'),
        apply = jest.fn().mockRejectedValue(failure),
        seen: any = {};
    function Host() {
        const controller = usePreparedScopeRequest({
            apply,
            onStale: jest.fn(),
        });
        seen.controller = controller;
        return (
            <PreparedScopeRequestDialog
                title="Confirm project changes"
                controller={controller}
            />
        );
    }
    const view = render(<Host />),
        attempt = {
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        },
        result = seen.controller.request(async () => attempt);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await screen.findByText(/Outcome is unknown/);
    view.unmount();
    let rejected: unknown;
    try {
        await result;
    } catch (caught) {
        rejected = caught;
    }
    expect(rejected).toBeInstanceOf(ScopeApplyOutcomeUnknown);
    expect(rejected).toMatchObject({
        cause: failure,
        idempotencyKey: attempt.idempotencyKey,
        targetUids: [prepared.changes[0].uid],
    });
});
it('defers owner publication recovery until explicit Reload and never reapplies', async () => {
    const uid = '00000000-0000-4000-8000-000000001209',
        saved = { uid, name: 'Committed Project' },
        reconcile = jest.fn().mockResolvedValue(saved),
        failure = new ScopePostCommitError(
            new Error('owner offline'),
            [uid],
            reconcile,
            { deferReconcile: true }
        ),
        apply = jest.fn().mockRejectedValue(failure),
        factory = jest.fn(async () => ({
            ...prepared,
            changes: [{ ...prepared.changes[0], uid, expected_absent: true }],
            preview: { ...prepared.preview, protected_options: {} },
        })),
        view = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(factory, apply, jest.fn());
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(reconcile).not.toHaveBeenCalled();
    expect(
        screen.queryByRole('button', { name: 'Back' })
    ).not.toBeInTheDocument();
    expect(() => requestPreparedScope(factory, apply, jest.fn())).toThrow(
        'SCOPE_RELOAD_REQUIRED'
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload planner data' })
    );
    await expect(result).resolves.toBe(saved);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    view.unmount();
});
it('retains a deferred post-commit publication across a full host remount and never reapplies', async () => {
    let rejectApply!: (error: unknown) => void;
    const uid = '00000000-0000-4000-8000-000000001210',
        saved = { uid, name: 'Recovered Project' },
        reconcile = jest.fn().mockResolvedValue(saved),
        failure = new ScopePostCommitError(
            new Error('owner offline'),
            [uid],
            reconcile,
            { deferReconcile: true }
        ),
        apply = jest.fn(
            () =>
                new Promise<any>((_resolve, reject) => {
                    rejectApply = reject;
                })
        ),
        factory = jest.fn(async () => ({
            ...prepared,
            changes: [{ ...prepared.changes[0], uid, expected_absent: true }],
            preview: { ...prepared.preview, protected_options: {} },
        })),
        first = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(factory, apply, jest.fn());
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    await act(async () => {
        rejectApply(failure);
    });
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
        'postcommit-reload'
    );
    expect(reconcile).not.toHaveBeenCalled();
    const second = render(<PreparedScopeRequestHost />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await expect(result).resolves.toBe(saved);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    second.unmount();
});
it('uses a fresh host owner as terminal authority when an unmounted publication callback always fails', async () => {
    let releaseApply!: (value: any) => void;
    const saved = { uid: prepared.changes[0].uid, name: 'Committed' },
        runApply = jest.fn(
            () =>
                new Promise((resolve) => {
                    releaseApply = resolve;
                })
        ),
        oldPublication = jest
            .fn()
            .mockRejectedValue(new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED')),
        apply = jest.fn(() =>
            withScopeOwnerCommit([saved.uid], runApply, oldPublication)
        ),
        first = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            jest.fn()
        );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    await act(async () => {
        releaseApply(saved);
    });
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
        'postcommit-reload'
    );
    const freshReload = jest.fn().mockResolvedValue(undefined),
        second = render(<PreparedScopeRequestHost reload={freshReload} />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await expect(result).resolves.toBe(saved);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(oldPublication).toHaveBeenCalledTimes(2);
    expect(oldPublication.mock.calls[0][0]).toBe(saved);
    expect(oldPublication.mock.calls[1][0]).toBe(saved);
    expect(freshReload).toHaveBeenCalledTimes(1);
    second.unmount();
});
it.each([
    ['Project', '00000000-0000-4000-8000-000000001205'],
    ['Goal', '00000000-0000-4000-8000-000000001305'],
    ['Area', '00000000-0000-4000-8000-000000001405'],
] as const)(
    'resolves a committed %s create from its exact sealed UID without opening a second preview',
    async (kind, uid) => {
        const canonical = { uid, name: `Recovered ${kind}` },
            reconcile = jest.fn().mockResolvedValue(canonical),
            apply = jest
                .fn()
                .mockRejectedValue(
                    new ScopePostCommitError(
                        new Error('first canonical read failed'),
                        [uid],
                        reconcile
                    )
                ),
            stale = jest.fn(),
            seen: any = {};
        function Host() {
            const controller = usePreparedScopeRequest({
                apply,
                onStale: stale,
            });
            seen.controller = controller;
            return (
                <PreparedScopeRequestDialog
                    title={`Confirm ${kind} changes`}
                    controller={controller}
                />
            );
        }
        const user = userEvent.setup();
        render(<Host />);
        const attempt = {
                ...prepared,
                changes: [
                    {
                        ...prepared.changes[0],
                        scope_type: kind.toLowerCase(),
                        uid,
                        expected_absent: true,
                    },
                ],
                preview: { ...prepared.preview, protected_options: {} },
            },
            factory = jest.fn(async () => attempt),
            result = seen.controller.request(factory);
        await user.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        await expect(result).resolves.toEqual(canonical);
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(factory).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(stale).not.toHaveBeenCalled();
    }
);
it.each([
    ['Project', '00000000-0000-4000-8000-000000001206'],
    ['Goal', '00000000-0000-4000-8000-000000001306'],
    ['Area', '00000000-0000-4000-8000-000000001406'],
] as const)(
    'keeps a committed %s create pending and latched until its exact UID reload succeeds',
    async (kind, uid) => {
        const canonical = { uid, name: `Recovered ${kind}` },
            reconcile = jest
                .fn()
                .mockRejectedValueOnce(new Error('offline'))
                .mockResolvedValueOnce(canonical),
            failure = new ScopePostCommitError(
                new Error('first canonical read failed'),
                [uid],
                reconcile
            ),
            apply = jest.fn().mockRejectedValue(failure),
            stale = jest.fn(),
            view = render(<PreparedScopeRequestHost />),
            attempt = {
                ...prepared,
                changes: [
                    {
                        ...prepared.changes[0],
                        scope_type: kind.toLowerCase(),
                        uid,
                        expected_absent: true,
                    },
                ],
                preview: { ...prepared.preview, protected_options: {} },
            },
            factory = jest.fn(async () => attempt),
            result = requestPreparedScope(factory, apply, stale);
        let settled = false;
        void result.finally(() => {
            settled = true;
        });
        await userEvent.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'recovery failed: offline'
        );
        expect(settled).toBe(false);
        expect(failure.targetUids).toEqual([uid]);
        expect(() => requestPreparedScope(factory, apply, stale)).toThrow(
            'SCOPE_RELOAD_REQUIRED'
        );
        await userEvent.click(
            screen.getByRole('button', { name: 'Reload planner data' })
        );
        await expect(result).resolves.toEqual(canonical);
        expect(reconcile).toHaveBeenCalledTimes(2);
        expect(factory).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(stale).not.toHaveBeenCalled();
        view.unmount();
    }
);
it('claims before factory and resumes a late preparation through a new host instance', async () => {
    let releasePrepare!: (value: any) => void;
    const attempt = {
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        },
        factory = jest.fn(
            () =>
                new Promise<any>((resolve) => {
                    releasePrepare = resolve;
                })
        ),
        apply = jest.fn().mockResolvedValue({ uid: prepared.changes[0].uid }),
        first = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(factory, apply, jest.fn());
    expect(() =>
        requestPreparedScope(async () => attempt, apply, jest.fn())
    ).toThrow('SCOPE_PREVIEW_ALREADY_OPEN');
    first.unmount();
    await act(async () => {
        releasePrepare(attempt);
    });
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toMatchObject({
        phase: 'ready',
        prepared: attempt,
    });
    const second = render(<PreparedScopeRequestHost />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await expect(result).resolves.toEqual({ uid: prepared.changes[0].uid });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(attempt, {});
    second.unmount();
});
it('keeps a late prepared object hidden from a newly authenticated owner until the captured owner returns', async () => {
    let current = OWNER_ONE,
        releasePrepare!: (value: any) => void;
    ownerMock.mockImplementation(
        () => ({ uid: current, timezone: 'UTC' }) as any
    );
    const attempt = {
            ...prepared,
            preview: { ...prepared.preview, protected_options: {} },
        },
        factory = jest.fn(
            () =>
                new Promise<any>((resolve) => {
                    releasePrepare = resolve;
                })
        ),
        apply = jest.fn().mockResolvedValue({ uid: prepared.changes[0].uid }),
        first = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(factory, apply, jest.fn());
    first.unmount();
    current = OWNER_TWO;
    const second = render(<PreparedScopeRequestHost />);
    await act(async () => {
        releasePrepare(attempt);
    });
    expect(getPreparedScopeRequestSnapshot(OWNER_TWO).entry).toBeNull();
    expect(
        screen.queryByRole('dialog', { name: 'Confirm planner changes' })
    ).not.toBeInTheDocument();
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toMatchObject({
        phase: 'ready',
        prepared: attempt,
    });
    second.unmount();
    current = OWNER_ONE;
    const third = render(<PreparedScopeRequestHost />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await expect(result).resolves.toEqual({ uid: prepared.changes[0].uid });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    third.unmount();
});
it.each([
    ['network', new TypeError('network reset')],
    ['408', new PlannerHttpError(408, 'REQUEST_TIMEOUT', 'timeout')],
    ['5xx', new PlannerHttpError(503, 'UNAVAILABLE', 'offline')],
] as const)(
    'retains an ambiguous %s Apply across remount and retries the same object choices and idempotency key',
    async (_kind, failure) => {
        const attempt = {
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            },
            factory = jest.fn(async () => attempt),
            apply = jest
                .fn()
                .mockRejectedValueOnce(failure)
                .mockResolvedValueOnce({ uid: prepared.changes[0].uid }),
            first = render(<PreparedScopeRequestHost />),
            result = requestPreparedScope(factory, apply, jest.fn());
        await userEvent.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'outcome is unknown'
        );
        const firstPrepared = apply.mock.calls[0][0],
            firstChoices = apply.mock.calls[0][1];
        first.unmount();
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
            'ambiguous'
        );
        const second = render(<PreparedScopeRequestHost />);
        expect(
            await screen.findByRole('button', { name: 'Back' })
        ).toBeDisabled();
        await userEvent.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
        await expect(result).resolves.toEqual({ uid: prepared.changes[0].uid });
        expect(factory).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(2);
        expect(apply.mock.calls[1][0]).toBe(firstPrepared);
        expect(apply.mock.calls[1][1]).toBe(firstChoices);
        expect(apply.mock.calls[1][0].idempotencyKey).toBe(
            attempt.idempotencyKey
        );
        second.unmount();
    }
);
it('uses a fresh remounted owner reload once and retries only durable work after the captured route callback rejects forever', async () => {
    let rejectApply!: (error: unknown) => void;
    const conflict = new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
        localStale = jest
            .fn()
            .mockRejectedValue(new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED')),
        durable = jest
            .fn()
            .mockRejectedValueOnce(new Error('durable offline'))
            .mockResolvedValueOnce(undefined),
        stale = Object.assign(localStale, {
            afterAuthoritativeReload: durable,
        }) as ScopeStaleReconciler,
        apply = jest.fn(
            () =>
                new Promise<any>((_resolve, reject) => {
                    rejectApply = reject;
                })
        ),
        first = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            stale
        );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    await act(async () => {
        rejectApply(conflict);
    });
    await expect(result).resolves.toBeNull();
    await waitFor(() =>
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
            'stale-reload'
        )
    );
    const freshReload = jest.fn().mockResolvedValue(undefined),
        second = render(<PreparedScopeRequestHost reload={freshReload} />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await screen.findByText(/durable offline/);
    const reload = screen.getByRole('button', { name: 'Reload planner data' });
    await waitFor(() => expect(reload).toBeEnabled());
    await userEvent.click(reload);
    await waitFor(() =>
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull()
    );
    expect(localStale).toHaveBeenCalledTimes(2);
    expect(freshReload).toHaveBeenCalledTimes(1);
    expect(durable).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledTimes(1);
    second.unmount();
});
it('preserves durable stale cleanup through the route-owned wrapper after the original route unmounts', async () => {
    let rejectApply!: (error: unknown) => void;
    const mounted = { current: true },
        conflict = new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
        routeStale = jest.fn(),
        durable = jest.fn(),
        stale = Object.assign(routeStale, {
            afterAuthoritativeReload: durable,
        }) as ScopeStaleReconciler,
        apply = jest.fn(
            () =>
                new Promise<any>((_resolve, reject) => {
                    rejectApply = reject;
                })
        ),
        first = render(<PreparedScopeRequestHost />),
        result = requestRouteOwnedPreparedScope({
            mounted,
            factory: async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply: async () => apply(),
            onCommitted: jest.fn(),
            onStale: stale,
        });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    mounted.current = false;
    first.unmount();
    await act(async () => {
        rejectApply(conflict);
    });
    await expect(result).resolves.toBeNull();
    const freshReload = jest.fn().mockResolvedValue(undefined),
        second = render(<PreparedScopeRequestHost reload={freshReload} />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() =>
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull()
    );
    expect(routeStale).not.toHaveBeenCalled();
    expect(freshReload).toHaveBeenCalledTimes(1);
    expect(durable).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    second.unmount();
});
it.each([409, 412])(
    'retains the request owner across a failed %i reload, locks a second preview, then uses the fresh ETag',
    async (status) => {
        const user = userEvent.setup(),
            conflict = new PlannerHttpError(status, 'STALE_VERSION', 'stale'),
            apply = jest
                .fn()
                .mockRejectedValueOnce(conflict)
                .mockResolvedValueOnce({ uid: prepared.changes[0].uid }),
            stale = jest
                .fn()
                .mockRejectedValueOnce(new Error('offline'))
                .mockImplementationOnce(async () => {
                    displayed = 'c'.repeat(64);
                }),
            view = render(<PreparedScopeRequestHost />);
        let displayed = 'a'.repeat(64);
        const make = () => ({
                ...prepared,
                changes: [{ ...prepared.changes[0], expected_etag: displayed }],
                preview: { ...prepared.preview, protected_options: {} },
            }),
            first = requestPreparedScope(async () => make(), apply, stale);
        await user.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        await expect(first).resolves.toBeNull();
        expect(stale).toHaveBeenNthCalledWith(1, conflict);
        expect(() =>
            requestPreparedScope(async () => make(), apply, jest.fn())
        ).toThrow('SCOPE_RELOAD_REQUIRED');
        expect(
            screen.getByRole('button', { name: 'Reload planner data' })
        ).toBeVisible();
        await user.click(
            screen.getByRole('button', { name: 'Reload planner data' })
        );
        await waitFor(() => expect(stale).toHaveBeenCalledTimes(2));
        await waitFor(() =>
            expect(
                screen.queryByRole('button', { name: 'Reload planner data' })
            ).not.toBeInTheDocument()
        );
        const second = requestPreparedScope(async () => make(), apply, stale);
        await user.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        await expect(second).resolves.toEqual(
            expect.objectContaining({ uid: prepared.changes[0].uid })
        );
        expect((apply.mock.calls[1][0] as any).changes[0].expected_etag).toBe(
            'c'.repeat(64)
        );
        view.unmount();
    }
);
it('retains an Inbox Project claim until authoritative stale recovery runs its durable release', async () => {
    __resetInboxCommittedConversionsForTests();
    const ownerUid = OWNER_ONE,
        inboxUid = 'inbox-stale',
        conflict = new PlannerHttpError(412, 'STALE_VERSION', 'stale'),
        apply = jest.fn().mockRejectedValue(conflict),
        onStale = jest
            .fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(undefined);
    claimInboxConversion(ownerUid, inboxUid, 'project');
    let staleAttempted = false;
    const reconcileConversionClaim = Object.assign(
            async (caught: unknown) => {
                staleAttempted = true;
                await onStale(caught);
            },
            {
                afterAuthoritativeReload: async () => {
                    releaseInboxConversionClaim(ownerUid, inboxUid, 'project');
                },
            }
        ) as ScopeStaleReconciler,
        view = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            reconcileConversionClaim
        ).then((value) => {
            if (value === null && !staleAttempted)
                releaseInboxConversionClaim(ownerUid, inboxUid, 'project');
            return value;
        });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await expect(result).resolves.toBeNull();
    expect(() => claimInboxConversion(ownerUid, inboxUid, 'task')).toThrow(
        InboxCommittedConversionLocked
    );
    await userEvent.click(
        screen.getByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() => expect(onStale).toHaveBeenCalledTimes(2));
    expect(() =>
        claimInboxConversion(ownerUid, inboxUid, 'task')
    ).not.toThrow();
    releaseInboxConversionClaim(ownerUid, inboxUid, 'task');
    expect(apply).toHaveBeenCalledTimes(1);
    view.unmount();
    __resetInboxCommittedConversionsForTests();
});
it('isolates an in-flight owner across auth switch and publishes only after that owner returns', async () => {
    let current = OWNER_ONE,
        releaseApply!: (value: any) => void;
    ownerMock.mockImplementation(
        () => ({ uid: current, timezone: 'UTC' }) as any
    );
    const saved = { uid: prepared.changes[0].uid, name: 'Committed' },
        runApply = jest.fn(
            () =>
                new Promise((resolve) => {
                    releaseApply = resolve;
                })
        ),
        publish = jest.fn(),
        apply = jest.fn(() =>
            withScopeOwnerCommit([saved.uid], runApply, publish)
        ),
        first = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            jest.fn()
        );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    current = OWNER_TWO;
    const second = render(<PreparedScopeRequestHost />);
    await act(async () => {
        releaseApply(saved);
    });
    await waitFor(() =>
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
            'postcommit-reload'
        )
    );
    expect(getPreparedScopeRequestSnapshot(OWNER_TWO).entry).toBeNull();
    expect(publish).not.toHaveBeenCalled();
    const other = requestPreparedScope(
        async () => ({
            ...prepared,
            idempotencyKey: '00000000-0000-4000-8000-000000001299',
            preview: { ...prepared.preview, protected_options: {} },
        }),
        jest.fn(),
        jest.fn()
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    await expect(other).resolves.toBeNull();
    second.unmount();
    current = OWNER_ONE;
    const third = render(<PreparedScopeRequestHost />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await expect(result).resolves.toBe(saved);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    third.unmount();
});
it('treats a non-408 4xx as definitive and never offers exact Apply replay', async () => {
    const failure = new PlannerHttpError(
            422,
            'INVALID_SCOPE_CHANGE',
            'invalid'
        ),
        apply = jest.fn().mockRejectedValue(failure),
        view = render(<PreparedScopeRequestHost />),
        result = requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            jest.fn()
        );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await expect(result).rejects.toBe(failure);
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    expect(apply).toHaveBeenCalledTimes(1);
    view.unmount();
});
it('hands an unmounted route publication to the fresh owner host without reapplying', async () => {
    let release!: (value: { uid: string }) => void;
    const mounted = { current: true },
        saved = { uid: '00000000-0000-4000-8000-00000000121a' },
        factory = jest.fn(async () => ({
            ...prepared,
            changes: [{ ...prepared.changes[0], uid: saved.uid }],
            preview: { ...prepared.preview, protected_options: {} },
        })),
        runApply = jest.fn(
            () =>
                new Promise<{ uid: string }>((resolve) => {
                    release = resolve;
                })
        ),
        routePublish = jest.fn(),
        first = render(<PreparedScopeRequestHost />),
        result = requestRouteOwnedPreparedScope({
            mounted,
            factory,
            apply: async () => runApply(),
            onCommitted: routePublish,
            onStale: jest.fn(),
        });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    mounted.current = false;
    first.unmount();
    await act(async () => {
        release(saved);
    });
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
        'postcommit-reload'
    );
    expect(routePublish).not.toHaveBeenCalled();
    const freshReload = jest.fn().mockResolvedValue(undefined),
        second = render(<PreparedScopeRequestHost reload={freshReload} />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await expect(result).resolves.toBe(saved);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(routePublish).not.toHaveBeenCalled();
    expect(freshReload).toHaveBeenCalledTimes(1);
    second.unmount();
});

it('publishes the memoized canonical result into the matching fresh route without another canonical read', async () => {
    const saved = { uid: prepared.changes[0].uid, name: 'Committed' },
        mounted = { current: true },
        read = jest.fn().mockResolvedValue(saved),
        oldPublish = jest
            .fn()
            .mockRejectedValue(new Error('old route unavailable')),
        freshPublish = jest.fn(),
        freshReload = jest.fn(),
        wrongPublish = jest.fn();
    const first = render(<PreparedScopeRequestHost />);
    let completion!: Promise<unknown>;
    act(() => {
        completion = requestRouteOwnedPreparedScope({
            mounted,
            factory: async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply: async () => read(),
            onCommitted: oldPublish,
            onStale: jest.fn(),
        });
    });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(read).toHaveBeenCalledTimes(1);
    first.unmount();
    mounted.current = false;
    function Fresh() {
        usePreparedScopeRouteOwner({
            key: 'project:current',
            matches: (value) =>
                value.changes.some(
                    (change) => 'uid' in change && change.uid === saved.uid
                ),
            publish: freshPublish,
            reload: jest.fn(),
        });
        usePreparedScopeRouteOwner({
            key: 'wrong',
            matches: () => false,
            publish: wrongPublish,
            reload: jest.fn(),
        });
        return <PreparedScopeRequestHost reload={freshReload} />;
    }
    render(<Fresh />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await expect(completion).resolves.toBe(saved);
    expect(freshPublish).toHaveBeenCalledWith(saved);
    expect(freshReload).toHaveBeenCalledTimes(1);
    expect(wrongPublish).not.toHaveBeenCalled();
    expect(oldPublish).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
});
it('uses the matching fresh route reload after a stale original route unmounts', async () => {
    const oldMounted = { current: true },
        oldReload = jest.fn().mockRejectedValue(new Error('route unavailable')),
        freshReload = jest.fn(),
        layoutReload = jest.fn();
    const first = render(<PreparedScopeRequestHost />);
    act(() => {
        void requestRouteOwnedPreparedScope({
            mounted: oldMounted,
            factory: async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply: jest
                .fn()
                .mockRejectedValue(
                    new PlannerHttpError(409, 'STALE', 'Changed')
                ),
            onCommitted: jest.fn(),
            onStale: oldReload,
        });
    });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() => expect(oldReload).toHaveBeenCalledTimes(1));
    first.unmount();
    oldMounted.current = false;
    function Fresh() {
        usePreparedScopeRouteOwner({
            key: 'project:current',
            matches: () => true,
            publish: jest.fn(),
            reload: freshReload,
        });
        return <PreparedScopeRequestHost reload={layoutReload} />;
    }
    render(<Fresh />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() =>
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull()
    );
    expect(freshReload).toHaveBeenCalledTimes(1);
    expect(layoutReload).toHaveBeenCalledTimes(1);
});

it('publishes a saved canonical Task through Layout without rereading it and preserves concurrent cache changes', async () => {
    const uid = '00000000-0000-4000-8000-000000001255',
        before: any = {
            uid,
            name: 'Before',
            planner_revision: 1,
            status: 'open',
        },
        saved: any = {
            ...before,
            name: 'Saved',
            planner_revision: 2,
            etag: '"task:' + 'b'.repeat(64) + ':2"',
        },
        newer = { ...saved, name: 'Newer', planner_revision: 3 },
        other: any = { uid: 'other', name: 'Unrelated', planner_revision: 1 };
    useStore.getState().tasksStore.setTasks([before]);
    const native = jest
            .spyOn(taskReads, 'fetchTaskByUid')
            .mockResolvedValue(saved),
        list = jest
            .spyOn(taskReads, 'fetchTasks')
            .mockImplementation(async () => {
                useStore.getState().tasksStore.setTasks([newer, other]);
                return { tasks: [before] } as any;
            });
    const day = ownerLocalDate(new Date(), 'UTC'),
        reload = jest.fn().mockResolvedValue({
            contract_version: 1,
            from: day,
            to: day,
            context_etag: 'c'.repeat(64),
            etag: '"context:' + 'c'.repeat(64) + '"',
            settings: {
                timezone: 'UTC',
                life_planner: {
                    area_balance_targets: {},
                    goal_cadences: {},
                },
            },
            tasks: [],
            projects: [],
            goals: [],
            areas: [],
            blocks: [],
            virtual_containers: [],
            warnings: [],
        });
    const view = render(<PreparedScopeRequestHost />);
    act(() => {
        void requestPreparedScope(
            async () => ({
                ...prepared,
                changes: [
                    {
                        type: 'task_lifecycle',
                        uid,
                        expected_revision: 1,
                        action: 'reactivate',
                    },
                ],
                preview: { ...prepared.preview, protected_options: {} },
            }),
            jest.fn(),
            jest.fn()
        );
    });
    await screen.findByRole('button', { name: 'Apply changes' });
    try {
        await (reloadPreparedScopeOwners as any)(OWNER_ONE, reload, {
            task: saved,
            expectedRevision: 1,
        });
        expect(native).not.toHaveBeenCalled();
        expect(list).toHaveBeenCalledWith('', OWNER_ONE);
        expect(useStore.getState().tasksStore.tasks).toEqual([newer, other]);
    } finally {
        native.mockRestore();
        list.mockRestore();
        view.unmount();
    }
});

it('settles the matching fresh route once after releasing the planner claim', async () => {
    const saved = { uid: prepared.changes[0].uid },
        mounted = { current: true },
        settled = jest.fn(() => {
            expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull();
        }),
        first = render(<PreparedScopeRequestHost />);
    let completion!: Promise<unknown>;
    act(() => {
        completion = requestRouteOwnedPreparedScope({
            mounted,
            factory: async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply: async () => saved,
            onCommitted: jest.fn().mockRejectedValue(new Error('route gone')),
            onStale: jest.fn(),
        });
    });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    mounted.current = false;
    function Fresh() {
        usePreparedScopeRouteOwner({
            key: 'project',
            matches: () => true,
            publish: jest.fn(),
            settle: settled,
            reload: jest.fn(),
        });
        return <PreparedScopeRequestHost />;
    }
    render(<Fresh />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await expect(completion).resolves.toBe(saved);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(saved);
});
it('rejects a duplicate mounted Host for one owner while another owner has an independent empty registry', () => {
    const report = jest
            .spyOn(console, 'error')
            .mockImplementation(() => undefined),
        first = render(<PreparedScopeRequestHost />);
    try {
        expect(() => render(<PreparedScopeRequestHost />)).toThrow(
            'PREPARED_SCOPE_HOST_DUPLICATE'
        );
        first.unmount();
        ownerMock.mockReturnValue({ uid: OWNER_TWO, timezone: 'UTC' } as any);
        const second = render(<PreparedScopeRequestHost />);
        expect(getPreparedScopeRequestSnapshot(OWNER_TWO).entry).toBeNull();
        second.unmount();
    } finally {
        report.mockRestore();
    }
});

it('finishes fresh canonical publication that synchronously removes its own route surface', async () => {
    const saved = { uid: prepared.changes[0].uid },
        mounted = { current: true },
        settled = jest.fn(),
        first = render(<PreparedScopeRequestHost />);
    let completion!: Promise<unknown>, hide!: () => void;
    act(() => {
        completion = requestRouteOwnedPreparedScope({
            mounted,
            factory: async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply: async () => saved,
            onCommitted: jest.fn().mockRejectedValue(new Error('unmounted')),
            onStale: jest.fn(),
        });
    });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    mounted.current = false;
    function Surface() {
        usePreparedScopeRouteOwner({
            key: 'project',
            matches: () => true,
            publish: () => {
                flushSync(hide);
            },
            settle: settled,
            reload: jest.fn(),
        });
        return <p>Current project row</p>;
    }
    function Fresh() {
        const [shown, setShown] = React.useState(true);
        hide = () => setShown(false);
        return (
            <>
                {shown && <Surface />}
                <PreparedScopeRequestHost />
            </>
        );
    }
    render(<Fresh />);
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() =>
        expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull()
    );
    await expect(completion).resolves.toBe(saved);
    expect(settled).toHaveBeenCalledTimes(1);
});

it('clears the authenticated App boundary before opening login and retains committed recovery', async () => {
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: OWNER_ONE, timezone: 'UTC' })
    );
    ownerMock.mockImplementation(() =>
        JSON.parse(localStorage.getItem('currentUser') ?? 'null')
    );
    function AppBoundary() {
        const [user, setUser] = React.useState(getCurrentUser());
        React.useEffect(() => {
            const changed = (event: Event) => {
                const value = (event as CustomEvent).detail;
                if (value === null) localStorage.removeItem('currentUser');
                setUser(value);
            };
            window.addEventListener('userLoggedIn', changed);
            return () => window.removeEventListener('userLoggedIn', changed);
        }, []);
        return user ? <PreparedScopeRequestHost /> : <p>Real login form</p>;
    }
    const read = jest
            .fn()
            .mockRejectedValue(
                new PlannerHttpError(401, 'AUTH_REQUIRED', 'Sign in')
            ),
        apply = jest
            .fn()
            .mockRejectedValue(
                new ScopePostCommitError(
                    new Error('committed'),
                    [prepared.changes[0].uid],
                    read
                )
            );
    render(
        <MemoryRouter>
            <AppBoundary />
        </MemoryRouter>
    );
    act(() => {
        void requestPreparedScope(
            async () => ({
                ...prepared,
                preview: { ...prepared.preview, protected_options: {} },
            }),
            apply,
            jest.fn()
        );
    });
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Sign in to retry' })
    );
    expect(localStorage.getItem('currentUser')).toBeNull();
    expect(screen.getByText('Real login form')).toBeVisible();
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry?.phase).toBe(
        'postcommit-reload'
    );
    expect(apply).toHaveBeenCalledTimes(1);
    localStorage.removeItem('currentUser');
});

it('matches a fresh route by captured key when stale preparation failed before producing a preview', async () => {
    const mounted = { current: true },
        freshReload = jest.fn();
    let fail!: (reason: unknown) => void;
    const first = render(<PreparedScopeRequestHost />);
    act(() => {
        void requestRouteOwnedPreparedScope({
            mounted,
            routeKey: 'scope:project:' + prepared.changes[0].uid,
            factory: () =>
                new Promise<any>((_resolve, reject) => {
                    fail = reject;
                }),
            apply: jest.fn(),
            onCommitted: jest.fn(),
            onStale: jest.fn(),
        });
    });
    first.unmount();
    mounted.current = false;
    function Fresh() {
        usePreparedScopeRouteOwner({
            key: 'scope:project:' + prepared.changes[0].uid,
            matches: () => false,
            publish: jest.fn(),
            reload: freshReload,
        });
        return <PreparedScopeRequestHost />;
    }
    render(<Fresh />);
    await act(async () => {
        fail(new PlannerHttpError(412, 'STALE', 'Changed'));
    });
    await waitFor(() => expect(freshReload).toHaveBeenCalledTimes(1));
    expect(getPreparedScopeRequestSnapshot(OWNER_ONE).entry).toBeNull();
});

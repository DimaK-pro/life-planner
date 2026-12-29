import { deserialize, serialize } from 'node:v8';
import React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProductionBlockEditor, {
    NewBlockEditor as ProductionNewBlockEditor,
    lockOperation,
    moveOperation,
} from '../BlockEditor';
import {
    PlannerHttpError,
    applyPlannerChanges,
    previewPlannerChanges,
} from '../../../utils/plannerService';
import {
    __resetBlockCreateAttemptsForTests,
    getBlockCreateAttemptSnapshot,
} from '../../../utils/blockCreateAttemptRegistry';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import { getCurrentUser } from '../../../utils/userUtils';
import type { ScheduleBlock } from '../../../entities/ScheduleBlock';

Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
jest.mock('../../../utils/plannerService', () => {
    const actual = jest.requireActual('../../../utils/plannerService');
    return {
        ...actual,
        previewPlannerChanges: jest.fn(),
        applyPlannerChanges: jest.fn(),
    };
});
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
const previewMock = previewPlannerChanges as jest.MockedFunction<
    typeof previewPlannerChanges
>;
const applyMock = applyPlannerChanges as jest.MockedFunction<
    typeof applyPlannerChanges
>;
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const BLOCK_UID = '00000000-0000-4000-8000-000000001801',
    TASK_UID = '00000000-0000-4000-8000-000000001802',
    CONTEXT = {
        from: '2026-09-01',
        to: '2026-09-07',
        context_etag: 'c'.repeat(64),
    };
const NewBlockEditor: React.FC<
    Omit<React.ComponentProps<typeof ProductionNewBlockEditor>, 'context'> & {
        context?: React.ComponentProps<
            typeof ProductionNewBlockEditor
        >['context'];
    }
> = ({ context = CONTEXT, ...props }) => (
    <ProductionNewBlockEditor {...props} context={context} />
);
const BlockEditor: React.FC<
    React.ComponentProps<typeof ProductionBlockEditor>
> = (props) => (
    <>
        <PreparedScopeRequestHost
            labels={props.impactLabels ?? {}}
            reload={async () => {
                await props.onReload();
            }}
        />
        <ProductionBlockEditor {...props} />
    </>
);
const task = {
    uid: TASK_UID,
    name: 'Family dinner',
    state: 'waiting' as const,
    priority: 1,
    due_date: null,
    defer_until: null,
    estimated_minutes: 45,
    archived_at: null,
    completed_at: null,
    parent_task_uid: null,
    project_uid: null,
    project_inherited_from_task_uid: null,
    goal_uid: null,
    goal_inherited_from_task_uid: null,
    area_uid: null,
    area_inherited_from_task_uid: null,
    tag_names: [],
    planner_revision: 3,
    etag: 'e'.repeat(64),
    tags: [],
    scheduling_eligible: true,
};
const projection = {
    uid: TASK_UID,
    name: 'Family dinner',
    state: 'waiting' as const,
    archived_at: null,
    project_uid: null,
    project_inherited_from_task_uid: null,
    goal_uid: null,
    goal_inherited_from_task_uid: null,
    area_uid: null,
    area_inherited_from_task_uid: null,
};
const block = (patch: Partial<ScheduleBlock>): ScheduleBlock => ({
    uid: BLOCK_UID,
    task_uid: TASK_UID,
    task: projection,
    kind: 'fixed_event',
    start_at: '2026-09-01T09:00:00.000Z',
    end_at: '2026-09-01T09:45:00.000Z',
    state: 'scheduled',
    lock_policy: 'flexible',
    notification_mode: 'default',
    outcome: null,
    version: 2,
    ...patch,
});
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.clearAllMocks();
    __resetBlockCreateAttemptsForTests();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001806',
        context_etag: null,
        effects: [],
    });
});

it('rolls a stale move back and reloads fresh context', async () => {
    const user = userEvent.setup();
    const reloadMock = jest.fn().mockResolvedValue(undefined);
    applyMock.mockRejectedValue(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={reloadMock}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Move block' }));
    fireEvent.change(screen.getByLabelText('Start'), {
        target: { value: '2026-09-01T10:00' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-09-01T10:45' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(reloadMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(
        'Calendar changed. Fresh values loaded.'
    );
});
it('keeps the stale apply notice while a reload rerenders the same block', async () => {
    const user = userEvent.setup();
    applyMock.mockRejectedValue(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    const RerenderingEditor = () => {
        const [currentBlock, setCurrentBlock] = React.useState(block({}));
        return (
            <BlockEditor
                block={currentBlock}
                ownerTimezone="UTC"
                onReload={async () => {
                    await new Promise<void>((resolve) => {
                        setTimeout(() => {
                            setCurrentBlock(
                                block({
                                    version: 3,
                                    start_at: '2026-09-01T11:00:00.000Z',
                                    end_at: '2026-09-01T11:45:00.000Z',
                                })
                            );
                            resolve();
                        }, 0);
                    });
                }}
                onClose={jest.fn()}
            />
        );
    };
    render(<RerenderingEditor />);

    await user.click(screen.getByRole('button', { name: 'Move block' }));
    fireEvent.change(screen.getByLabelText('Start'), {
        target: { value: '2026-09-01T10:00' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-09-01T10:45' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Calendar changed. Fresh values loaded.'
    );
    const updatedTime = screen.getByTitle('2026-09-01T11:00–2026-09-01T11:45');
    expect(updatedTime).toBeVisible();
    expect(updatedTime).toHaveTextContent(/11:00.*11:45/);
    expect(screen.getByRole('button', { name: 'Move block' })).toBeEnabled();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
});
it('does not expose movement until a locked block is manually unlocked', async () => {
    render(
        <BlockEditor
            block={block({ lock_policy: 'locked' })}
            ownerTimezone="UTC"
            onReload={jest.fn()}
            onClose={jest.fn()}
        />
    );
    expect(
        screen.queryByRole('button', { name: 'Move block' })
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Resize block' })
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Cancel block' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlock block' })).toBeVisible();
});
it.each([
    ['flexible', 'protected', false],
    ['flexible', 'locked', false],
    ['protected', 'flexible', false],
    ['protected', 'locked', false],
    ['locked', 'protected', true],
    ['locked', 'flexible', true],
] as const)('emits %s to %s with manual=%s', (from, to, manual) => {
    expect(lockOperation(block({ lock_policy: from }), to)).toEqual({
        type: 'block_lock_change',
        uid: BLOCK_UID,
        expected_version: 2,
        lock_policy: to,
        ...(manual ? { manual_unlock_confirmed: true } : {}),
    });
});
it('disambiguates start and end DST overlaps independently', async () => {
    const user = userEvent.setup();
    render(
        <BlockEditor
            block={block({
                start_at: '2026-11-01T05:00:00.000Z',
                end_at: '2026-11-01T07:00:00.000Z',
            })}
            ownerTimezone="America/New_York"
            onReload={jest.fn()}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Move block' }));
    fireEvent.change(screen.getByLabelText('Start'), {
        target: { value: '2026-11-01T01:30' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-11-01T01:45' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));
    expect(previewMock).not.toHaveBeenCalled();
    expect(
        screen.getByRole('group', { name: 'Start occurrence' })
    ).toBeVisible();
    expect(screen.getByRole('group', { name: 'End occurrence' })).toBeVisible();
    await user.click(screen.getByLabelText('Earlier start occurrence'));
    await user.click(screen.getByLabelText('Later end occurrence'));
    await user.click(screen.getByRole('button', { name: 'Preview changes' }));
    expect(previewMock).toHaveBeenCalledWith(
        {
            changes: [
                expect.objectContaining({
                    start_at: '2026-11-01T05:30:00.000Z',
                    end_at: '2026-11-01T06:45:00.000Z',
                }),
            ],
        },
        'owner-1'
    );
});
it('rejects a create that falls in an owner-time DST gap before preview transport', async () => {
    const user = userEvent.setup();
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-03-08"
            ownerTimezone="America/New_York"
            tasks={[task]}
            onReload={jest.fn()}
            onClose={jest.fn()}
        />
    );
    fireEvent.change(screen.getByLabelText('Start'), {
        target: { value: '2026-03-08T02:30' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-03-08T03:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    expect(previewMock).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('OWNER_TIME_DST_GAP');
});
it('locks the editor when a conflict reload fails', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline'));
    applyMock.mockRejectedValue(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={reload}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Cancel block' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(
        await screen.findByText(/authoritative reload failed: offline/)
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Move block' })).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
});
it('destroys a conflicting edit preview and reloads before another attempt', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue(undefined);
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed')
    );
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={reload}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Cancel block' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Calendar changed. Fresh values loaded; preview again.'
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(applyMock).not.toHaveBeenCalled();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
});
it('locks the edit surface when a preview-conflict reload fails', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline'));
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={reload}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Cancel block' }));
    expect(
        await screen.findByText(/authoritative reload failed: offline/)
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Move block' })).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
});
it.each([
    block({ state: 'cancelled' }),
    block({
        start_at: '2026-09-01T18:00:00.000Z',
        end_at: '2026-09-01T19:00:00.000Z',
    }),
])('does not offer an outcome for cancelled or future blocks', (row) => {
    render(
        <BlockEditor
            block={row}
            now={new Date('2026-09-01T17:00:00.000Z')}
            ownerTimezone="UTC"
            onReload={jest.fn()}
            onClose={jest.fn()}
        />
    );
    expect(
        screen.queryByRole('button', { name: 'Done' })
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Not done' })
    ).not.toBeInTheDocument();
});
it('cannot close or edit a new-block draft after its first Apply dispatch', async () => {
    let release!: (value: any) => void;
    const committed = new Promise((resolve) => {
            release = resolve;
        }),
        close = jest.fn(),
        reload = jest.fn(async (uid: string) => block({ uid })),
        user = userEvent.setup();
    applyMock.mockReturnValueOnce(
        committed as ReturnType<typeof applyPlannerChanges>
    );
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={close}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(screen.getByLabelText('Start')).toBeDisabled();
    fireEvent.keyDown(
        screen.getByRole('dialog', { name: 'Add schedule block' }),
        { key: 'Escape' }
    );
    expect(close).not.toHaveBeenCalled();
    release({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000001807',
        context_etag: null,
        effects: [],
    });
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
});
it('abandons only a preview-time expected-absent collision after reload and retains the draft with a fresh UID', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue(null);
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'BLOCK_UID_EXISTS', 'collision')
    );
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'fresh block identity'
    );
    const first = (previewMock.mock.calls[0][0].changes[0] as any).uid;
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    await screen.findByRole('dialog', { name: 'Confirm new block' });
    const second = (previewMock.mock.calls[1][0].changes[0] as any).uid;
    expect(second).not.toBe(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(applyMock).not.toHaveBeenCalled();
});
it('keeps a preview collision route-lock when its authoritative reload fails', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline')),
        close = jest.fn();
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={close}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
    expect(
        screen.getByRole('button', { name: 'Preview new block' })
    ).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload calendar' })
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
});
it('keeps keyboard focus contained while create recovery is blocked', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline'));
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={jest.fn()}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    const retry = await screen.findByRole('button', {
            name: 'Reload calendar',
        }),
        tab = new KeyboardEvent('keydown', {
            key: 'Tab',
            bubbles: true,
            cancelable: true,
        }),
        shiftTab = new KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        });
    retry.focus();
    fireEvent(retry, tab);
    expect(tab.defaultPrevented).toBe(true);
    fireEvent(retry, shiftTab);
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(retry).toHaveFocus();
});
it('retains one ambiguous create across route remount and retries identical bytes, UID, choices, and key', async () => {
    applyMock
        .mockRejectedValueOnce(new TypeError('response lost'))
        .mockResolvedValueOnce({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000001808',
            context_etag: null,
            effects: [],
        });
    const reload = jest.fn(async (uid: string) => block({ uid })),
        firstClose = jest.fn(),
        user = userEvent.setup(),
        first = render(
            <NewBlockEditor
                ownerUid="owner-1"
                initialDate="2026-09-01"
                ownerTimezone="UTC"
                tasks={[task]}
                onReload={reload}
                onClose={firstClose}
            />
        );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(
        await screen.findByRole('button', { name: 'Retry exact block create' })
    ).toBeVisible();
    const original = structuredClone(applyMock.mock.calls[0][0]),
        uid = (original.changes[0] as any).uid;
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    first.unmount();
    const secondClose = jest.fn();
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={secondClose}
        />
    );
    expect(screen.getByLabelText('Start')).toBeDisabled();
    await user.click(
        await screen.findByRole('button', { name: 'Retry exact block create' })
    );
    await waitFor(() => expect(secondClose).toHaveBeenCalledTimes(1));
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[1][0]).toEqual(original);
    expect((applyMock.mock.calls[1][0].changes[0] as any).uid).toBe(uid);
    expect(applyMock.mock.calls[1][0].idempotencyKey).toBe(
        original.idempotencyKey
    );
    expect(reload).toHaveBeenCalledWith(uid, '2026-09-01');
});
it('retains a committed exact UID when publication reload fails and retries reload only', async () => {
    const close = jest.fn(),
        user = userEvent.setup(),
        reload = jest
            .fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockImplementationOnce(async (uid: string) => block({ uid }));
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={close}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    const uid = getBlockCreateAttemptSnapshot('owner-1').entry?.draft.uid;
    await user.click(screen.getByRole('button', { name: 'Reload calendar' }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(reload.mock.calls.map((call) => call[0])).toEqual([uid, uid]);
});
it('does not freshen an Apply-time 412 UID and clears only after authoritative reload', async () => {
    const close = jest.fn(),
        user = userEvent.setup(),
        reload = jest
            .fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(null);
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={close}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    const uid = getBlockCreateAttemptSnapshot('owner-1').entry?.draft.uid;
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
    expect(getBlockCreateAttemptSnapshot('owner-1').entry?.draft.uid).toBe(uid);
    await user.click(screen.getByRole('button', { name: 'Reload calendar' }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(reload.mock.calls.map((call) => call[0])).toEqual([uid, uid]);
});
it('classifies Apply-time 422 as definitive and never offers exact replay', async () => {
    const close = jest.fn(),
        user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue(null);
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'VALIDATION_FAILED', 'invalid')
    );
    render(
        <NewBlockEditor
            ownerUid="owner-1"
            initialDate="2026-09-01"
            ownerTimezone="UTC"
            tasks={[task]}
            onReload={reload}
            onClose={close}
        />
    );
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(
        screen.queryByRole('button', { name: 'Retry exact block create' })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
});
it.each(['edit', 'new'] as const)(
    'coalesces same-turn %s block preview and apply activations',
    async (kind) => {
        let releasePreview!: (value: any) => void,
            releaseApply!: (value: any) => void;
        previewMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    releasePreview = resolve;
                })
        );
        applyMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    releaseApply = resolve;
                })
        );
        const reload =
                kind === 'new'
                    ? jest.fn(async (uid: string) => block({ uid }))
                    : jest.fn().mockResolvedValue(undefined),
            close = jest.fn();
        render(
            kind === 'edit' ? (
                <BlockEditor
                    block={block({})}
                    ownerTimezone="UTC"
                    onReload={reload}
                    onClose={close}
                />
            ) : (
                <NewBlockEditor
                    ownerUid="owner-1"
                    initialDate="2026-09-01"
                    ownerTimezone="UTC"
                    tasks={[task]}
                    onReload={reload}
                    onClose={close}
                />
            )
        );
        const preview = screen.getByRole('button', {
            name: kind === 'edit' ? 'Cancel block' : 'Preview new block',
        });
        act(() => {
            preview.click();
            preview.click();
        });
        expect(previewMock).toHaveBeenCalledTimes(1);
        await act(async () =>
            releasePreview({
                summary: { operation_count: 1, effect_count: 1 },
                preview_hash: 'a'.repeat(64),
                impact_hash: null,
                protected_options: {},
                normalized_effects: [],
            })
        );
        const apply = await screen.findByRole('button', {
            name: 'Apply changes',
        });
        act(() => {
            apply.click();
            apply.click();
        });
        expect(applyMock).toHaveBeenCalledTimes(1);
        await act(async () =>
            releaseApply({
                contract_version: 1,
                request_id: '00000000-0000-4000-8000-000000001808',
                context_etag: null,
                effects: [],
            })
        );
        await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    }
);
it('retains an ambiguous existing-block edit across remount and reapplies identical bytes, choices, and key', async () => {
    applyMock
        .mockRejectedValueOnce(new TypeError('response lost'))
        .mockResolvedValueOnce({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-00000000180a',
            context_etag: null,
            effects: [],
        });
    const first = render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={jest.fn()}
            onClose={jest.fn()}
        />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel block' }));
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    const original = structuredClone(applyMock.mock.calls[0][0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('unknown');
    first.unmount();
    const reload = jest.fn().mockResolvedValue(undefined);
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={reload}
            onClose={jest.fn()}
        />
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(applyMock.mock.calls[1][0]).toEqual(original);
    expect(applyMock.mock.calls[1][0].idempotencyKey).toBe(
        original.idempotencyKey
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    expect(reload).toHaveBeenCalledTimes(1);
});
it('retains a late committed existing-block edit and lets only the fresh host reload it', async () => {
    let release!: (value: any) => void;
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const firstReload = jest.fn(),
        first = render(
            <BlockEditor
                block={block({})}
                ownerTimezone="UTC"
                onReload={firstReload}
                onClose={jest.fn()}
            />
        );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel block' }));
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    await act(async () =>
        release({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-00000000180b',
            context_etag: null,
            effects: [],
        })
    );
    const freshReload = jest.fn().mockResolvedValue(undefined);
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={freshReload}
            onClose={jest.fn()}
        />
    );
    await userEvent.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(firstReload).not.toHaveBeenCalled();
    expect(freshReload).toHaveBeenCalledTimes(1);
});
it('classifies an existing-block Apply-time 422 as terminal and never exposes replay', async () => {
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'VALIDATION_FAILED', 'invalid edit')
    );
    render(
        <BlockEditor
            block={block({})}
            ownerTimezone="UTC"
            onReload={jest.fn()}
            onClose={jest.fn()}
        />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel block' }));
    await userEvent.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid edit');
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
});
it.each(['task', 'fixed_event', 'rest'] as const)(
    'anchors %s create to one eligible Task',
    async (kind) => {
        const user = userEvent.setup();
        render(
            <NewBlockEditor
                ownerUid="owner-1"
                initialDate="2026-09-01"
                ownerTimezone="UTC"
                tasks={[
                    task,
                    {
                        ...task,
                        uid: '00000000-0000-4000-8000-000000001803',
                        name: 'Archived',
                        state: 'open',
                        archived_at: '2026-09-01T00:00:00Z',
                    },
                ]}
                onReload={jest.fn()}
                onClose={jest.fn()}
            />
        );
        await user.selectOptions(screen.getByLabelText('Kind'), kind);
        expect(
            screen.getByRole('option', { name: 'Family dinner' })
        ).toBeVisible();
        expect(
            screen.queryByRole('option', { name: 'Archived' })
        ).not.toBeInTheDocument();
        await user.click(
            screen.getByRole('button', { name: 'Preview new block' })
        );
        expect(previewMock).toHaveBeenLastCalledWith(
            {
                changes: [
                    expect.objectContaining({
                        type: 'block_create',
                        kind,
                        task_uid: TASK_UID,
                    }),
                ],
                context: CONTEXT,
            },
            'owner-1'
        );
    }
);
it.each(['flexible', 'protected', 'locked'] as const)(
    'previews %s only on owner selection and shows the sealed reservation',
    async (mode) => {
        previewMock.mockImplementationOnce(async ({ changes }) => ({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'f'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [
                {
                    type: 'block_create',
                    target_type: 'schedule_block',
                    uid: (changes[0] as { uid: string }).uid,
                    before: null,
                    after: { lock_policy: mode },
                },
            ],
        }));
        const user = userEvent.setup();
        render(
            <NewBlockEditor
                ownerUid="owner-1"
                initialDate="2026-09-01"
                ownerTimezone="UTC"
                tasks={[task]}
                onReload={jest.fn()}
                onClose={jest.fn()}
            />
        );
        const policy = screen.getByLabelText('Lock policy');
        expect(policy).toHaveValue('flexible');
        await user.selectOptions(policy, mode);
        await user.click(
            screen.getByRole('button', { name: 'Preview new block' })
        );
        expect(previewMock).toHaveBeenLastCalledWith(
            {
                changes: [
                    expect.objectContaining({
                        type: 'block_create',
                        lock_policy: mode,
                    }),
                ],
                context: CONTEXT,
            },
            'owner-1'
        );
        const confirm = await screen.findByRole('dialog', {
            name: 'Confirm new block',
        });
        expect(confirm).toHaveTextContent('Family dinner');
        expect(confirm).toHaveTextContent('09:00–09:30');
        expect(confirm).toHaveTextContent(
            {
                flexible: 'Можно двигать',
                protected: 'Спросить меня',
                locked: 'Зафиксировать',
            }[mode]
        );
        expect(applyMock).not.toHaveBeenCalled();
    }
);
it.each(['edit', 'new'] as const)(
    'traps focus in the %s block modal and restores its exact trigger',
    async (kind) => {
        const user = userEvent.setup();
        function Harness() {
            const [open, setOpen] = React.useState(false);
            return (
                <>
                    <button onClick={() => setOpen(true)}>
                        Open {kind} modal
                    </button>
                    {open &&
                        (kind === 'edit' ? (
                            <BlockEditor
                                block={block({})}
                                ownerTimezone="UTC"
                                onReload={jest.fn()}
                                onClose={() => setOpen(false)}
                            />
                        ) : (
                            <NewBlockEditor
                                ownerUid="owner-1"
                                initialDate="2026-09-01"
                                ownerTimezone="UTC"
                                tasks={[task]}
                                onReload={jest.fn()}
                                onClose={() => setOpen(false)}
                            />
                        ))}
                </>
            );
        }
        render(<Harness />);
        const trigger = screen.getByRole('button', {
            name: `Open ${kind} modal`,
        });
        await user.click(trigger);
        const dialog = await screen.findByRole('dialog', {
                name:
                    kind === 'edit'
                        ? 'Edit schedule block'
                        : 'Add schedule block',
            }),
            first =
                kind === 'edit'
                    ? screen.getByRole('button', { name: 'Close block editor' })
                    : screen.getByRole('button', { name: 'Close' }),
            controls = Array.from(
                dialog.querySelectorAll<HTMLElement>(
                    'button:not([disabled]),input:not([disabled]),select:not([disabled])'
                )
            ),
            last = controls.at(-1)!;
        expect(first).toHaveFocus();
        last.focus();
        fireEvent.keyDown(last, { key: 'Tab' });
        expect(first).toHaveFocus();
        first.focus();
        fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
        expect(last).toHaveFocus();
        await user.click(first);
        expect(trigger).toHaveFocus();
    }
);
it('builds a move operation from the displayed version', () => {
    expect(
        moveOperation(
            block({}),
            '2026-09-01T10:00:00.000Z',
            '2026-09-01T10:45:00.000Z'
        )
    ).toEqual({
        type: 'block_move',
        uid: BLOCK_UID,
        expected_version: 2,
        start_at: '2026-09-01T10:00:00.000Z',
        end_at: '2026-09-01T10:45:00.000Z',
    });
});

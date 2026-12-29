import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    MemoryRouter,
    Route,
    Routes,
    useLocation,
    useNavigate,
} from 'react-router-dom';
import { deserialize, serialize } from 'v8';
import { flushSync } from 'react-dom';
import TaskLifecycleActions from '../TaskLifecycleActions';
import type { Task } from '../../../entities/Task';
import * as planner from '../../../utils/plannerService';
import * as estimate from '../TaskEstimateCard';
import TaskDetails from '../TaskDetails';
import TaskHeader from '../TaskHeader';
import { useStore } from '../../../store/useStore';
import { ToastProvider } from '../../Shared/ToastContext';
import {
    createTask,
    updateTask,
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
jest.mock('../../../utils/tasksService', () => ({
    ...jest.requireActual('../../../utils/tasksService'),
    createTask: jest.fn(),
    updateTask: jest.fn(),
    fetchTaskByUid: jest.fn(),
    fetchSubtasks: jest.fn(),
    fetchTaskNextIterations: jest.fn(),
    toggleTaskCompletion: jest.fn(),
}));
jest.mock('../../../utils/attachmentsService', () => ({
    fetchAttachments: jest.fn(),
}));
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
    TaskSubtasksCard: () => null,
    TaskRecurrenceCard: () => null,
    TaskDueDateCard: () => null,
    TaskDeferUntilCard: () => null,
    TaskAttachmentsCard: () => null,
    TaskAssignedToCard: () => null,
    TaskGoalCard: () => null,
}));

jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
}));
const preview = planner.previewPlannerChanges as jest.MockedFunction<
    typeof planner.previewPlannerChanges
>;
const apply = planner.applyPlannerChanges as jest.MockedFunction<
    typeof planner.applyPlannerChanges
>;
const requestId = '00000000-0000-4000-8000-000000000405';
let ownerSequence = 0;
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    preview.mockReset();
    apply.mockReset();
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: `lifecycle-owner-${++ownerSequence}` })
    );
    jest.spyOn(crypto, 'randomUUID').mockReturnValue(requestId);
    preview.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: '1'.repeat(64),
        impact_hash: null,
        normalized_effects: [],
        protected_options: {},
    });
});
const task = (fields: Partial<Task> = {}): Task => ({
    uid: 'opaqueNativeTask01',
    name: 'Recurring task',
    status: 'not_started',
    completed_at: null,
    planner_revision: 3,
    archived_at: null,
    ...fields,
});
const canonical = (fields: Partial<Task> = {}): Task =>
    task({
        planner_revision: 4,
        etag: `"task:${'a'.repeat(64)}:4"`,
        archived_at: '2026-09-08T12:00:00Z',
        ...fields,
    });
const receipt = (type = 'task_lifecycle'): planner.PlannerApplyResult => ({
    contract_version: 1,
    request_id: requestId,
    context_etag: null,
    effects: [
        {
            type,
            target_type: 'task',
            uid: task().uid!,
            before: { planner_revision: 3 },
            ...(type === 'recurrence_change' ? { action: 'stop' } : {}),
            after:
                type === 'recurrence_change'
                    ? {
                          planner_revision: 4,
                          recurrence_type: 'none',
                          recurrence_interval: null,
                          recurrence_end_date: null,
                          recurrence_weekday: null,
                          recurrence_weekdays: null,
                          recurrence_month_day: null,
                          recurrence_week_of_month: null,
                          completion_based: false,
                      }
                    : {
                          planner_revision: 4,
                          status: 0,
                          completed_at: null,
                          archived_at: '2026-09-08T12:00:00Z',
                      },
        },
    ],
});
const click = async (name: string) => {
    await act(async () => {
        await userEvent.click(screen.getByRole('button', { name }));
    });
};

it('archives through one preview/apply and publishes the canonical row before settling', async () => {
    const row = canonical(),
        events: string[] = [];
    apply.mockResolvedValue(receipt());
    const read = jest
        .spyOn(estimate, 'readTaskEstimate')
        .mockResolvedValue(row);
    const onCommitted = jest.fn(async () => {
        events.push('publish');
    });
    const onSettled = jest.fn(async () => {
        events.push('settle');
    });
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={task()}
                    onCommitted={onCommitted}
                    onSettled={onSettled}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    expect(preview).toHaveBeenCalledWith({
        changes: [
            {
                type: 'task_lifecycle',
                uid: task().uid,
                expected_revision: 3,
                action: 'archive',
            },
        ],
        context: undefined,
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(
        expect.objectContaining({
            idempotencyKey: requestId,
            protectedChoices: {},
        })
    );
    expect(read).toHaveBeenCalledWith(task().uid);
    expect(onCommitted).toHaveBeenCalledWith(row, 3);
    expect(events).toEqual(['publish', 'settle']);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('publishes a stopped series from the canonical recurrence receipt without an invented lifecycle state', async () => {
    const row = canonical({ archived_at: null, recurrence_type: 'none' });
    const result = receipt('recurrence_change');
    result.effects[0] = {
        type: 'recurrence_change',
        target_type: 'task',
        uid: task().uid!,
        action: 'stop',
        expected_revision: 3,
        before: { planner_revision: 3, recurrence_type: 'weekly' },
        after: {
            planner_revision: 4,
            recurrence_type: 'none',
            recurrence_interval: null,
            recurrence_end_date: null,
            recurrence_weekday: null,
            recurrence_weekdays: null,
            recurrence_month_day: null,
            recurrence_week_of_month: null,
            completion_based: false,
        },
    };
    apply.mockResolvedValue(result);
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(row);
    const onCommitted = jest.fn();
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={task({ recurrence_type: 'weekly' })}
                    onCommitted={onCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Stop series');
    await click('Apply changes');
    await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(row, 3));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each([
    ['wrong action', { action: 'set' }],
    ['wrong revision', { after: { planner_revision: 3 } }],
    ['still recurring', { after: { recurrence_type: 'weekly' } }],
    ['completion based', { after: { completion_based: true } }],
    ['retained interval', { after: { recurrence_interval: 1 } }],
    ['missing stop field', { after: { recurrence_weekdays: undefined } }],
] as const)('rejects a malformed stop receipt: %s', async (_name, patch) => {
    const result = receipt('recurrence_change');
    result.effects[0] = {
        ...result.effects[0],
        ...patch,
        after: {
            ...result.effects[0].after,
            ...('after' in patch ? patch.after : {}),
        },
    };
    apply.mockResolvedValue(result);
    const read = jest.spyOn(estimate, 'readTaskEstimate');
    const onCommitted = jest.fn();
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={task({ recurrence_type: 'weekly' })}
                    onCommitted={onCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Stop series');
    await click('Apply changes');
    await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(
            'TASK_LIFECYCLE_RECONCILIATION_INVALID'
        )
    );
    expect(read).not.toHaveBeenCalled();
    expect(onCommitted).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
});

it.each(['reactivate', 'stop_series'] as const)(
    'previews and applies the exact %s operation without inferred block writes',
    async (intent) => {
        const input = task(
            intent === 'reactivate'
                ? { archived_at: '2026-09-01T00:00:00Z' }
                : { recurrence_type: 'weekly' }
        );
        const row = canonical({ archived_at: null });
        apply.mockResolvedValue(
            receipt(
                intent === 'stop_series'
                    ? 'recurrence_change'
                    : 'task_lifecycle'
            )
        );
        jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(row);
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={input}
                        onCommitted={jest.fn()}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click(
            intent === 'reactivate' ? 'Reactivate task' : 'Stop series'
        );
        await click('Apply changes');
        expect(apply.mock.calls[0][0].changes).toEqual([
            intent === 'stop_series'
                ? {
                      type: 'recurrence_change',
                      task_uid: input.uid,
                      expected_revision: 3,
                      action: 'stop',
                  }
                : {
                      type: 'task_lifecycle',
                      uid: input.uid,
                      expected_revision: 3,
                      action: 'reactivate',
                  },
        ]);
    }
);

it('requires the exact server protected choices and names retained blocks', async () => {
    const protectedUid = '00000000-0000-4000-8000-000000000403',
        lockedUid = '00000000-0000-4000-8000-000000000404';
    preview.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 3 },
        preview_hash: '1'.repeat(64),
        impact_hash: '2'.repeat(64),
        normalized_effects: [
            {
                type: 'block_retained',
                target_type: 'schedule_block',
                uid: lockedUid,
                before: { state: 'scheduled' },
                after: { state: 'scheduled' },
                reason: 'locked',
            },
        ],
        protected_options: {
            [protectedUid]: {
                expected_version: 2,
                choices: ['keep', 'cancel'],
            },
        },
    });
    apply.mockResolvedValue(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={task({ recurrence_type: 'weekly' })}
                    impactLabels={{
                        [protectedUid]: 'Dinner · Tue 19:00 · protected',
                        [lockedUid]: 'Flight · Wed 07:30 · locked',
                    }}
                    onCommitted={jest.fn()}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    expect(screen.getByText('Flight · Wed 07:30 · locked')).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Apply changes' })
    ).toBeDisabled();
    await act(async () => {
        await userEvent.click(
            screen.getByLabelText('Cancel Dinner · Tue 19:00 · protected')
        );
    });
    await click('Apply changes');
    expect(apply).toHaveBeenCalledWith(
        expect.objectContaining({
            impactHash: '2'.repeat(64),
            protectedChoices: { [protectedUid]: 'cancel' },
        })
    );
    expect(screen.getByRole('button', { name: 'Stop series' })).toBeEnabled();
});

it('replays an unknown Apply after revision refresh and unmount with the same frozen request', async () => {
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    const onCommitted = jest.fn();
    const view = render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    const dispatched = apply.mock.calls[0][0];
    view.rerender(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={canonical()}
                    onCommitted={onCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    view.unmount();
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={canonical()}
                    onCommitted={onCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    await click('Apply changes');
    expect(preview).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[1][0]).toEqual(dispatched);
    expect(apply.mock.calls[1][0].changes).toBe(dispatched.changes);
    await click('Reload planner data');
    expect(onCommitted).toHaveBeenCalledWith(canonical(), 3);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each(['read', 'publish'] as const)(
    'reconciles a committed %s failure with reads only and one same-turn reload',
    async (failure) => {
        let finish!: (value: Task) => void;
        const pendingRead = new Promise<Task>((resolve) => {
            finish = resolve;
        });
        const read = jest.spyOn(estimate, 'readTaskEstimate');
        if (failure === 'read')
            read.mockRejectedValueOnce(new Error('offline'))
                .mockRejectedValueOnce(new Error('still offline'))
                .mockReturnValueOnce(pendingRead);
        else
            read.mockResolvedValueOnce(canonical()).mockReturnValueOnce(
                pendingRead
            );
        const onCommitted = jest.fn();
        if (failure === 'publish')
            onCommitted
                .mockRejectedValueOnce(new Error('store offline'))
                .mockResolvedValueOnce(undefined);
        apply.mockResolvedValue(receipt());
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive task');
        await click('Apply changes');
        expect(screen.getByRole('alert')).toHaveTextContent('committed');
        expect(
            screen.getByRole('button', { name: 'Archive task' })
        ).toBeDisabled();
        const reload = screen.getByRole('button', {
            name: 'Reload planner data',
        });
        act(() => {
            reload.click();
            reload.click();
        });
        expect(read).toHaveBeenCalledTimes(failure === 'read' ? 3 : 1);
        await act(async () => {
            finish(canonical());
            await pendingRead;
        });
        expect(apply).toHaveBeenCalledTimes(1);
        expect(onCommitted).toHaveBeenLastCalledWith(canonical(), 3);
        if (failure === 'publish') {
            expect(onCommitted).toHaveBeenCalledTimes(2);
            expect(onCommitted.mock.calls[1][0]).toBe(
                onCommitted.mock.calls[0][0]
            );
        }
        expect(
            screen.getByRole('button', { name: 'Archive task' })
        ).toBeEnabled();
    }
);

it.each([409, 412])(
    'destroys a %s preview conflict and requires a fresh explicit preview',
    async (status) => {
        const good: planner.PlannerPreview = {
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: '1'.repeat(64),
            impact_hash: null,
            normalized_effects: [],
            protected_options: {},
        };
        preview
            .mockRejectedValueOnce(
                new planner.PlannerHttpError(status, 'STALE', 'stale')
            )
            .mockResolvedValueOnce(good);
        jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(
            canonical({ archived_at: null })
        );
        const Host = () => {
            const [current, setCurrent] = React.useState(task());
            return (
                <TaskLifecycleActions
                    task={current}
                    onCommitted={(next) => setCurrent(next)}
                />
            );
        };
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <Host />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive task');
        expect(screen.getByRole('alert')).toHaveTextContent('Fresh values');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(apply).not.toHaveBeenCalled();
        await click('Archive task');
        expect(preview.mock.calls.map((call) => call[0].changes)).toEqual([
            [expect.objectContaining({ expected_revision: 3 })],
            [expect.objectContaining({ expected_revision: 4 })],
        ]);
    }
);

it.each(['preview', 'apply'] as const)(
    'keeps a %s conflict locked after reload failure until one explicit reload succeeds',
    async (stage) => {
        const conflict = new planner.PlannerHttpError(412, 'STALE', 'stale');
        if (stage === 'preview') preview.mockRejectedValueOnce(conflict);
        else apply.mockRejectedValueOnce(conflict);
        let finish!: (value: Task) => void;
        const pendingRead = new Promise<Task>((resolve) => {
            finish = resolve;
        });
        const read = jest
            .spyOn(estimate, 'readTaskEstimate')
            .mockRejectedValueOnce(new Error('offline'))
            .mockReturnValueOnce(pendingRead);
        const onCommitted = jest.fn();
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive task');
        if (String(stage) === 'apply') await click('Apply changes');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('reload failed');
        expect(
            screen.getByRole('button', { name: 'Archive task' })
        ).toBeDisabled();
        const reload = screen.getByRole('button', {
            name: 'Reload planner data',
        });
        act(() => {
            reload.click();
            reload.click();
        });
        expect(read).toHaveBeenCalledTimes(2);
        await act(async () => {
            finish(canonical({ archived_at: null }));
            await pendingRead;
        });
        expect(onCommitted).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(String(stage) === 'apply' ? 1 : 0);
        expect(preview).toHaveBeenCalledTimes(1);
        expect(
            screen.getByRole('button', { name: 'Archive task' })
        ).toBeEnabled();
    }
);

it('blocks fresh creation, SPA navigation and leaving while unknown, then releases before settlement navigation', async () => {
    let navigate!: ReturnType<typeof useNavigate>;
    const create = jest.fn();
    const Navigation = () => {
        navigate = useNavigate();
        const location = useLocation();
        return (
            <>
                <span data-testid="location">{location.pathname}</span>
                <button
                    onClick={() => {
                        create();
                        navigate('/new');
                    }}
                >
                    Create outside
                </button>
            </>
        );
    };
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    render(
        <MemoryRouter initialEntries={['/before', '/task/opaqueNativeTask01']}>
            <LifecycleTestBoundary>
                <Navigation />
                <TaskLifecycleActions
                    task={task()}
                    onCommitted={jest.fn()}
                    onSettled={() => navigate('/today')}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    await click('Create outside');
    act(() => {
        navigate('/new');
        navigate(-1);
    });
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByTestId('location')).toHaveTextContent(
        '/task/opaqueNativeTask01'
    );
    const unload = new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(unload)).toBe(false);
    await click('Apply changes');
    expect(screen.getByTestId('location')).toHaveTextContent('/today');
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
});

it.each(['preview', 'apply', 'read'] as const)(
    'does not publish or continue a late %s response after owner loss',
    async (stage) => {
        let finish!: (value: any) => void;
        const pending = new Promise<any>((resolve) => {
            finish = resolve;
        });
        if (stage === 'preview') preview.mockReturnValueOnce(pending);
        if (String(stage) === 'apply') apply.mockReturnValueOnce(pending);
        else apply.mockResolvedValue(receipt());
        const read = jest.spyOn(estimate, 'readTaskEstimate');
        if (stage === 'read') read.mockReturnValueOnce(pending);
        else read.mockResolvedValue(canonical());
        const onCommitted = jest.fn(),
            originalOwner = localStorage.getItem('currentUser')!;
        const view = render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive task');
        if (stage !== 'preview') await click('Apply changes');
        localStorage.setItem(
            'currentUser',
            JSON.stringify({ uid: 'replacement-owner' })
        );
        view.rerender(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        const result =
            stage === 'preview'
                ? {
                      summary: { operation_count: 1, effect_count: 1 },
                      preview_hash: '1'.repeat(64),
                      impact_hash: null,
                      normalized_effects: [],
                      protected_options: {},
                  }
                : String(stage) === 'apply'
                  ? receipt()
                  : canonical();
        await act(async () => {
            finish(result);
            await pending;
        });
        expect(onCommitted).not.toHaveBeenCalled();
        if (stage === 'preview') expect(apply).not.toHaveBeenCalled();
        if (String(stage) === 'apply') expect(read).not.toHaveBeenCalled();
        view.unmount();
        localStorage.setItem('currentUser', originalOwner);
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        if (stage !== 'preview') {
            read.mockResolvedValue(canonical());
            await click('Reload planner data');
            expect(apply).toHaveBeenCalledTimes(1);
            expect(onCommitted).toHaveBeenCalledTimes(1);
        } else {
            expect(screen.getByRole('dialog')).toBeVisible();
            expect(apply).not.toHaveBeenCalled();
            await click('Back');
        }
    }
);

it('blocks another Task UID after an unknown Apply and resumes only the original target', async () => {
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    const onCommitted = jest.fn();
    const view = render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    view.rerender(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={task({ uid: 'anotherNativeTask' })}
                    onCommitted={onCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    expect(screen.getByRole('button', { name: 'Archive task' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeEnabled();
    expect(preview).toHaveBeenCalledTimes(1);
    view.rerender(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Apply changes');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1][0].changes).toEqual([
        expect.objectContaining({ uid: task().uid }),
    ]);
    expect(onCommitted).toHaveBeenCalledTimes(1);
});

it.each(['read'] as const)(
    'keeps a %s 401 attempt through same-owner sign in before Login redirects to Today',
    async (stage) => {
        const unauthorized = new planner.PlannerHttpError(
            401,
            'AUTH',
            'Authentication required'
        );
        if (String(stage) === 'apply')
            apply
                .mockRejectedValueOnce(unauthorized)
                .mockResolvedValueOnce(receipt());
        else apply.mockResolvedValue(receipt());
        const read = jest.spyOn(estimate, 'readTaskEstimate');
        if (stage === 'read')
            read.mockRejectedValueOnce(unauthorized)
                .mockRejectedValueOnce(unauthorized)
                .mockResolvedValueOnce(canonical());
        else read.mockResolvedValue(canonical());
        const owner = JSON.parse(localStorage.getItem('currentUser')!),
            onCommitted = jest.fn();
        const Login = () => {
            const navigate = useNavigate();
            return (
                <button
                    onClick={() => {
                        localStorage.setItem(
                            'currentUser',
                            JSON.stringify(owner)
                        );
                        window.dispatchEvent(
                            new CustomEvent('userLoggedIn', { detail: owner })
                        );
                        navigate('/today');
                    }}
                >
                    Complete sign in
                </button>
            );
        };
        render(
            <MemoryRouter initialEntries={['/task/opaqueNativeTask01']}>
                <LifecycleTestBoundary>
                    <Routes>
                        <Route
                            path="/task/:uid"
                            element={
                                <TaskLifecycleActions
                                    task={task()}
                                    onCommitted={onCommitted}
                                />
                            }
                        />
                        <Route path="/login" element={<Login />} />
                        <Route
                            path="/today"
                            element={<div>Today destination</div>}
                        />
                    </Routes>
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive task');
        await click('Apply changes');
        await click('Sign in to retry');
        await click('Complete sign in');
        expect(screen.queryByText('Today destination')).not.toBeInTheDocument();
        await click(stage === 'read' ? 'Reload planner data' : 'Apply changes');
        expect(preview).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledTimes(stage === 'read' ? 1 : 2);
        expect(onCommitted).toHaveBeenCalledTimes(1);
        if (String(stage) === 'apply')
            expect(apply.mock.calls[1][0]).toEqual(apply.mock.calls[0][0]);
    }
);

it('keeps one active preview when desktop and mobile headers mount the same Task', async () => {
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    const desktopCommitted = jest.fn(),
        mobileCommitted = jest.fn();
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={task()}
                    onCommitted={desktopCommitted}
                />
                <TaskLifecycleActions
                    task={task()}
                    onCommitted={mobileCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await act(async () => {
        await userEvent.click(
            screen.getAllByRole('button', { name: 'Archive task' })[0]
        );
    });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await click('Apply changes');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await click('Apply changes');
    expect(desktopCommitted).toHaveBeenCalledTimes(1);
    expect(mobileCommitted).not.toHaveBeenCalled();
});

it('reconciles a later authoritative revision read-only after the saved receipt proves its earlier commit', async () => {
    const newer = canonical({
        planner_revision: 5,
        etag: `"task:${'b'.repeat(64)}:5"`,
    });
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(newer);
    const onCommitted = jest.fn();
    const view = render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    view.rerender(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions
                    task={canonical()}
                    onCommitted={onCommitted}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Apply changes');
    expect(onCommitted).toHaveBeenCalledWith(newer, 4);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(
        screen.queryByRole('button', { name: 'Reload planner data' })
    ).not.toBeInTheDocument();
    expect(
        screen.getByRole('button', { name: 'Reactivate task' })
    ).toBeEnabled();
});

it.each(['uid', 'etag', 'status'] as const)(
    'refuses a malformed conflict reload %s before publishing',
    async (fault) => {
        preview.mockRejectedValueOnce(
            new planner.PlannerHttpError(412, 'STALE', 'stale')
        );
        const malformed = canonical({ archived_at: null });
        if (fault === 'uid') malformed.uid = 'wrongTaskUid';
        if (fault === 'etag') malformed.etag = `"task:${'a'.repeat(64)}:3"`;
        if (fault === 'status') malformed.status = 'invented' as Task['status'];
        jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(malformed);
        const onCommitted = jest.fn();
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await click('Archive task');
        expect(onCommitted).not.toHaveBeenCalled();
        expect(
            screen.getByRole('button', { name: 'Archive task' })
        ).toBeDisabled();
        expect(
            screen.getByRole('button', { name: 'Reload planner data' })
        ).toBeEnabled();
    }
);

it('does not start conflict recovery reads in a replacement owner session', async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<planner.PlannerPreview>((_resolve, fail) => {
        reject = fail;
    });
    preview.mockReturnValueOnce(pending);
    const read = jest
        .spyOn(estimate, 'readTaskEstimate')
        .mockResolvedValue(canonical());
    const onCommitted = jest.fn();
    const view = render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'another-conflict-owner' })
    );
    view.rerender(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await act(async () => {
        reject(new planner.PlannerHttpError(412, 'STALE', 'stale'));
        await pending.catch(() => undefined);
    });
    expect(read).not.toHaveBeenCalled();
    expect(onCommitted).not.toHaveBeenCalled();
});

it('claims a same-turn preview before React renders busy state', async () => {
    let finish!: (value: planner.PlannerPreview) => void;
    const pending = new Promise<planner.PlannerPreview>((resolve) => {
        finish = resolve;
    });
    preview.mockReturnValueOnce(pending);
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={jest.fn()} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const archive = screen.getByRole('button', { name: 'Archive task' });
    act(() => {
        archive.click();
        archive.click();
    });
    expect(preview).toHaveBeenCalledTimes(1);
    await act(async () => {
        finish({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: '1'.repeat(64),
            impact_hash: null,
            normalized_effects: [],
            protected_options: {},
        });
        await pending;
    });
    expect(screen.getByRole('dialog')).toBeVisible();
});

it('settles its own successful publication after archive removes the originating row', async () => {
    apply.mockResolvedValue(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    const onSettled = jest.fn();
    const Host = () => {
        const [visible, setVisible] = React.useState(true);
        return visible ? (
            <TaskLifecycleActions
                task={task()}
                onCommitted={() => {
                    flushSync(() => setVisible(false));
                }}
                onSettled={onSettled}
            />
        ) : (
            <div>Archived row removed</div>
        );
    };
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <Host />
                <TaskLifecycleActions
                    recoveryOnly
                    task={task()}
                    onCommitted={jest.fn()}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    expect(screen.getByText('Archived row removed')).toBeVisible();
    await click('Reload planner data');
    expect(onSettled).toHaveBeenCalledWith(canonical());
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
});

it('transfers an unmounted dropdown attempt to a persistent recovery-only host using its frozen preimage', async () => {
    let closeDropdown!: () => void;
    const sourceCommitted = jest.fn(),
        recoveryCommitted = jest.fn();
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    const Host = () => {
        const [open, setOpen] = React.useState(true);
        closeDropdown = () => setOpen(false);
        return (
            <>
                {open && (
                    <TaskLifecycleActions
                        task={task()}
                        onCommitted={sourceCommitted}
                    />
                )}
                <TaskLifecycleActions
                    recoveryOnly
                    task={{
                        uid: task().uid,
                        name: 'Task',
                        status: 'open',
                        completed_at: null,
                    }}
                    onCommitted={recoveryCommitted}
                />
            </>
        );
    };
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <Host />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    expect(
        screen.getAllByRole('button', { name: 'Archive task' })
    ).toHaveLength(1);
    await click('Archive task');
    await click('Apply changes');
    await act(async () => {
        closeDropdown();
    });
    expect(screen.getByRole('dialog')).toBeVisible();
    await click('Apply changes');
    await click('Reload planner data');
    expect(sourceCommitted).not.toHaveBeenCalled();
    expect(recoveryCommitted).toHaveBeenCalledWith(canonical(), 3);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(
        screen.queryByRole('button', { name: 'Archive task' })
    ).not.toBeInTheDocument();
});

it('keeps a lost row attempt in the shared host without navigating or dispatching another Apply', async () => {
    let removeRow!: () => void;
    apply
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(receipt());
    jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
    const onCommitted = jest.fn();
    const List = () => {
        const [visible, setVisible] = React.useState(true);
        removeRow = () => setVisible(false);
        return visible ? (
            <TaskLifecycleActions task={task()} onCommitted={onCommitted} />
        ) : (
            <div>Row disappeared</div>
        );
    };
    const Location = () => (
        <span data-testid="location">{useLocation().pathname}</span>
    );
    render(
        <MemoryRouter initialEntries={['/list']}>
            <LifecycleTestBoundary>
                <Location />
                <TaskLifecycleActions
                    recoveryOnly
                    task={task()}
                    onCommitted={onCommitted}
                />
                <Routes>
                    <Route path="/list" element={<List />} />
                    <Route
                        path="/task/opaqueNativeTask01"
                        element={
                            <TaskLifecycleActions
                                recoveryOnly
                                task={{
                                    uid: task().uid,
                                    name: 'Task',
                                    status: 'open',
                                    completed_at: null,
                                }}
                                onCommitted={onCommitted}
                            />
                        }
                    />
                </Routes>
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    await act(async () => {
        removeRow();
    });
    expect(screen.getByTestId('location')).toHaveTextContent('/list');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeVisible();
    await click('Apply changes');
    await click('Reload planner data');
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledTimes(1);
});

describe('lifecycle preview from the real TaskHeader menu', () => {
    beforeEach(() => {
        act(() => {
            useStore.getState().userSettingsStore.setShowTaskContextMenu(true);
        });
    });
    afterEach(() => {
        act(() => {
            useStore.getState().userSettingsStore.setShowTaskContextMenu(false);
        });
    });
    const mountHeader = (onCommitted = jest.fn()) => {
        const onTaskClick = jest.fn();
        const view = render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TaskHeader
                        task={task()}
                        onTaskClick={onTaskClick}
                        onToggleCompletion={jest.fn()}
                        onTaskUpdate={jest.fn()}
                        onTaskCommitted={onCommitted}
                    />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        return { ...view, onTaskClick };
    };
    const openHeaderPreview = async () => {
        await act(async () => {
            await userEvent.click(
                screen.getAllByRole('button', { name: 'More actions' })[0]
            );
        });
        const trigger = screen.getAllByRole('button', {
            name: 'Archive task',
        })[0];
        await act(async () => {
            await userEvent.click(trigger);
        });
        return trigger;
    };

    it('places the preview outside Header clipping ancestors and restores its inline trigger on Back', async () => {
        const { container, onTaskClick } = mountHeader();
        const trigger = await openHeaderPreview();
        const dialog = screen.getByRole('dialog');
        expect(container).not.toContainElement(dialog);
        expect(dialog).toBeVisible();
        expect(screen.getAllByRole('dialog')).toHaveLength(1);
        await click('Back');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
        expect(onTaskClick).not.toHaveBeenCalled();
        expect(apply).not.toHaveBeenCalled();
    });

    it('restores the activating Header trigger when the browser blurs it during pending preview', async () => {
        let finishPreview!: () => void;
        preview.mockReturnValueOnce(
            new Promise((resolve) => {
                finishPreview = () =>
                    resolve({
                        summary: { operation_count: 1, effect_count: 1 },
                        preview_hash: '1'.repeat(64),
                        impact_hash: null,
                        normalized_effects: [],
                        protected_options: {},
                    });
            })
        );
        mountHeader();
        const trigger = await openHeaderPreview();
        expect(trigger).toBeDisabled();
        // Chromium blurs a focused native button when preview disables it.
        document.body.tabIndex = -1;
        document.body.focus();
        document.body.removeAttribute('tabindex');
        expect(document.body).toHaveFocus();
        await act(async () => {
            finishPreview();
        });
        await click('Back');
        expect(trigger).toBeEnabled();
        expect(trigger).toHaveFocus();
    });

    it('keeps a single exact retry visible when the real Header responsive ancestor becomes hidden', async () => {
        apply
            .mockRejectedValueOnce(new Error('response lost'))
            .mockResolvedValueOnce(receipt());
        jest.spyOn(estimate, 'readTaskEstimate').mockResolvedValue(canonical());
        const onCommitted = jest.fn();
        const { container, onTaskClick } = mountHeader(onCommitted);
        const trigger = await openHeaderPreview();
        expect(container).not.toContainElement(screen.getByRole('dialog'));
        await click('Apply changes');
        expect(apply).toHaveBeenCalledTimes(1);
        const frozen = apply.mock.calls[0][0];
        const desktop = trigger.closest<HTMLElement>('[class~="md:flex"]');
        expect(desktop).not.toBeNull();
        desktop!.style.display = 'none';
        expect(screen.getAllByRole('dialog')).toHaveLength(1);
        expect(screen.getByRole('dialog')).toBeVisible();
        await click('Apply changes');
        expect(apply).toHaveBeenCalledTimes(2);
        expect(apply.mock.calls[1][0]).toEqual(frozen);
        expect(preview).toHaveBeenCalledTimes(1);
        expect(onCommitted).toHaveBeenCalledWith(canonical(), 3);
        expect(onTaskClick).not.toHaveBeenCalled();
        expect(
            window.dispatchEvent(
                new Event('beforeunload', { cancelable: true })
            )
        ).toBe(true);
    });

    it('keeps committed read recovery visible and keyboard reachable outside the Header menu', async () => {
        apply.mockResolvedValue(receipt());
        jest.spyOn(estimate, 'readTaskEstimate')
            .mockRejectedValueOnce(new Error('read unavailable'))
            .mockRejectedValueOnce(new Error('read unavailable'))
            .mockResolvedValueOnce(canonical());
        const onCommitted = jest.fn();
        const { container } = mountHeader(onCommitted);
        const trigger = await openHeaderPreview();
        await click('Apply changes');
        const recovery = screen.getByRole('alertdialog', {
            name: 'Planner action recovery',
        });
        expect(container).not.toContainElement(recovery);
        const desktop = trigger.closest<HTMLElement>('[class~="md:flex"]');
        desktop!.style.display = 'none';
        expect(recovery).toBeVisible();
        const reload = screen.getByRole('button', {
            name: 'Reload planner data',
        });
        expect(reload).toHaveFocus();
        await act(async () => {
            await userEvent.tab();
        });
        expect(reload).toHaveFocus();
        await click('Reload planner data');
        expect(onCommitted).toHaveBeenCalledWith(canonical(), 3);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(preview).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
});

describe('lifecycle recovery on the real TaskDetails page', () => {
    const unrelated = task({
        uid: 'unrelatedCurrentTask',
        name: 'Unrelated current row',
        planner_revision: 9,
        status: 'waiting',
    });
    beforeEach(() => {
        const state = useStore.getState();
        useStore.setState({
            tasksStore: { ...state.tasksStore, tasks: [unrelated] },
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
        jest.mocked(fetchSubtasks).mockResolvedValue([]);
        jest.mocked(fetchTaskNextIterations).mockResolvedValue([]);
        jest.mocked(fetchAttachments).mockResolvedValue([]);
    });

    it.each([
        ['unknown', 'error', 'archive'],
        ['unknown', 'loading', 'archive'],
        ['committed', 'error', 'archive'],
        ['committed', 'loading', 'archive'],
        ['committed', 'error', 'reactivate'],
        ['committed', 'loading', 'reactivate'],
    ] as const)(
        'recovers a %s result through the real %s page for %s with an empty target cache slot',
        async (outcome, initialPage, intent) => {
            let removeSource!: () => void,
                finishInitial!: (value: Task) => void,
                rejectInitial!: (error: Error) => void;
            const input = task(
                intent === 'reactivate'
                    ? { archived_at: '2026-09-01T00:00:00Z' }
                    : {}
            );
            const recovered = canonical(
                intent === 'reactivate'
                    ? { archived_at: null, subtasks: [] }
                    : {}
            );
            const initialRead = new Promise<Task>((resolve, reject) => {
                finishInitial = resolve;
                rejectInitial = reject;
            });
            const canonicalRead = jest.fn<Promise<Task>, [string]>();
            if (outcome === 'unknown')
                apply
                    .mockRejectedValueOnce(new Error('response lost'))
                    .mockResolvedValueOnce(receipt());
            else {
                apply.mockResolvedValue(receipt());
                canonicalRead
                    .mockRejectedValueOnce(
                        new Error('committed native read unavailable')
                    )
                    .mockRejectedValueOnce(
                        new Error('committed native recovery unavailable')
                    );
            }
            if (initialPage === 'error')
                canonicalRead.mockRejectedValueOnce(
                    new Error('initial native read unavailable')
                );
            else canonicalRead.mockReturnValueOnce(initialRead);
            canonicalRead.mockResolvedValue(recovered);
            const wire = jest.fn(async (url: string, init?: RequestInit) => {
                if (
                    url !== `/api/task/${task().uid}` ||
                    (init?.method && init.method !== 'GET')
                )
                    throw new Error(
                        `Unexpected lifecycle recovery transport: ${url}`
                    );
                const row = await canonicalRead(url);
                return {
                    ok: true,
                    status: 200,
                    json: async () => row,
                    text: async () => JSON.stringify(row),
                    headers: { get: () => null },
                } as unknown as Response;
            });
            globalThis.fetch = wire;
            const expectedError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => undefined);
            const sourceCommitted = jest.fn();
            const Source = () => {
                const [visible, setVisible] = React.useState(true);
                removeSource = () => setVisible(false);
                return visible ? (
                    <TaskLifecycleActions
                        task={input}
                        onCommitted={sourceCommitted}
                    />
                ) : (
                    <TaskDetails />
                );
            };
            const Harness = () => {
                const location = useLocation();
                return (
                    <>
                        <output data-testid="real-detail-location">
                            {location.pathname}
                        </output>
                        <Routes>
                            <Route path="/source" element={<Source />} />
                            <Route path="/task/:uid" element={<Source />} />
                            <Route
                                path="/today"
                                element={<p>Today after archive</p>}
                            />
                        </Routes>
                    </>
                );
            };
            render(
                <MemoryRouter initialEntries={[`/task/${task().uid}`]}>
                    <LifecycleTestBoundary>
                        <ToastProvider>
                            <Harness />
                        </ToastProvider>
                    </LifecycleTestBoundary>
                </MemoryRouter>
            );
            await click(
                intent === 'reactivate' ? 'Reactivate task' : 'Archive task'
            );
            await click('Apply changes');
            const firstDispatch = apply.mock.calls[0][0];
            await act(async () => {
                removeSource();
            });
            await waitFor(() =>
                expect(
                    screen.getByTestId('real-detail-location')
                ).toHaveTextContent(`/task/${task().uid}`)
            );
            if (initialPage === 'error')
                expect(await screen.findByText('Task not found')).toBeVisible();
            else
                expect(
                    screen.getByText('Loading application... Please wait.')
                ).toBeVisible();
            expect(useStore.getState().tasksStore.tasks).toEqual([unrelated]);
            expect(apply).toHaveBeenCalledTimes(1);
            if (outcome === 'unknown')
                expect(screen.getByRole('dialog')).toBeVisible();
            await click(
                outcome === 'unknown' ? 'Apply changes' : 'Reload planner data'
            );
            if (outcome === 'unknown') await click('Reload planner data');
            await waitFor(() =>
                expect(
                    screen.getByTestId('real-detail-location')
                ).toHaveTextContent(
                    intent === 'reactivate' ? `/task/${task().uid}` : '/today'
                )
            );
            if (intent === 'reactivate') {
                expect(
                    screen.queryByText('Task not found')
                ).not.toBeInTheDocument();
                expect(
                    screen.queryByText('Loading application... Please wait.')
                ).not.toBeInTheDocument();
            }
            expect(useStore.getState().tasksStore.tasks).toEqual([
                unrelated,
                recovered,
            ]);
            expect(sourceCommitted).not.toHaveBeenCalled();
            expect(preview).toHaveBeenCalledTimes(1);
            expect(apply).toHaveBeenCalledTimes(outcome === 'unknown' ? 2 : 1);
            if (outcome === 'unknown')
                expect(apply.mock.calls[1][0]).toEqual(firstDispatch);
            expect(createTask).not.toHaveBeenCalled();
            expect(updateTask).not.toHaveBeenCalled();
            expect(
                wire.mock.calls.every(
                    ([, init]) => !init?.method || init.method === 'GET'
                )
            ).toBe(true);
            if (initialPage === 'loading') {
                await act(async () => {
                    if (intent === 'reactivate')
                        rejectInitial(
                            new Error('late initial native read unavailable')
                        );
                    else finishInitial(task());
                    await initialRead.catch(() => undefined);
                });
                expect(useStore.getState().tasksStore.tasks).toEqual([
                    unrelated,
                    recovered,
                ]);
                if (intent === 'reactivate')
                    expect(
                        screen.queryByText('Task not found')
                    ).not.toBeInTheDocument();
            } else
                expect(expectedError).toHaveBeenCalledWith(
                    'Error fetching task:',
                    expect.any(Error)
                );
        }
    );
});

afterEach(__resetPreparedScopeRequestsForTests);

const LifecycleTestBoundary = ({ children }: { children: React.ReactNode }) => {
    const labels: Record<string, string> = {};
    const collect = (nodes: React.ReactNode) =>
        React.Children.forEach(nodes, (node) => {
            if (React.isValidElement<any>(node)) {
                Object.assign(
                    labels,
                    node.props.labels ?? node.props.impactLabels ?? {}
                );
                collect(node.props.children);
            }
        });
    collect(children);
    return (
        <>
            <PreparedScopeRequestHost labels={labels} />
            {children}
        </>
    );
};

it('closes a definitive Task Apply 401 without canonical reads or exact replay', async () => {
    const read = jest.spyOn(estimate, 'readTaskEstimate'),
        committed = jest.fn();
    apply.mockRejectedValueOnce(
        new planner.PlannerHttpError(401, 'AUTH', 'Authentication required')
    );
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TaskLifecycleActions task={task()} onCommitted={committed} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await click('Archive task');
    await click('Apply changes');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive task' })).toBeEnabled();
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
});

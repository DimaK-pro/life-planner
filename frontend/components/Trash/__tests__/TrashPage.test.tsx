import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import React from 'react';
import { deserialize, serialize } from 'v8';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { Task } from '../../../entities/Task';
import { useStore } from '../../../store/useStore';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TrashPage from '../TrashPage';
import {
    fetchPlannerTrashPage,
    hydratePlannerTrashRow,
} from '../../../utils/plannerTrashService';
import {
    PlannerHttpError,
    getPlannerContext,
    type PlannerApplyResult,
    applyPlannerChanges,
    previewPlannerChanges,
} from '../../../utils/plannerService';
import * as projectsService from '../../../utils/projectsService';
import * as goalsService from '../../../utils/goalsService';
import * as areasService from '../../../utils/areasService';
jest.mock('../../../utils/plannerTrashService');
jest.mock('../../../utils/plannerService', () => ({
    ...jest.requireActual('../../../utils/plannerService'),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
    getPlannerContext: jest.fn(),
}));
const pageMock = fetchPlannerTrashPage as jest.MockedFunction<
        typeof fetchPlannerTrashPage
    >,
    hydrateMock = hydratePlannerTrashRow as jest.MockedFunction<
        typeof hydratePlannerTrashRow
    >;
const previewMock = previewPlannerChanges as jest.MockedFunction<
    typeof previewPlannerChanges
>;
const applyMock = applyPlannerChanges as jest.MockedFunction<
    typeof applyPlannerChanges
>;
const TASK_UID = '00000000-0000-4000-8000-000000000601',
    PROJECT_UID = '00000000-0000-4000-8000-000000000602';
const contextMock = getPlannerContext as jest.MockedFunction<
    typeof getPlannerContext
>;
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
const requestId = '00000000-0000-4000-8000-000000000603';
const nativeTask = (revision = 5): Task => ({
    uid: TASK_UID,
    name: 'Old task',
    status: 'open',
    completed_at: null,
    planner_revision: revision,
    etag: `"task:${'c'.repeat(64)}:${revision}"`,
    archived_at: null,
});
const taskReceipt = (): PlannerApplyResult => ({
    contract_version: 1,
    request_id: requestId,
    context_etag: null,
    effects: [
        {
            type: 'task_lifecycle',
            target_type: 'task',
            uid: TASK_UID,
            expected_revision: 4,
            before: {
                planner_revision: 4,
                status: 0,
                completed_at: null,
                archived_at: '2026-09-01T00:00:00.000Z',
            },
            after: {
                planner_revision: 5,
                status: 0,
                completed_at: null,
                archived_at: null,
            },
            condition: null,
        },
    ],
});
const testingUser = () => {
    const user = userEvent.setup();
    return {
        ...user,
        click: async (element: Element) => {
            await act(async () => {
                await user.click(element);
            });
        },
    };
};
let ownerSequence = 0;
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    pageMock.mockReset();
    hydrateMock.mockReset();
    previewMock.mockReset();
    applyMock.mockReset();
    useStore.getState().tasksStore.setTasks([]);
    contextMock.mockReset();
    fetchMock.mockReset();
    localStorage.setItem(
        'currentUser',
        JSON.stringify({
            uid: `trash-owner-${++ownerSequence}`,
            timezone: 'UTC',
        })
    );
    jest.spyOn(crypto, 'randomUUID').mockReturnValue(
        '00000000-0000-4000-8000-000000000603'
    );
    pageMock.mockImplementation(async (kind) => ({
        rows:
            kind === 'tasks'
                ? [
                      {
                          uid: TASK_UID,
                          name: 'Old task',
                          status: 'open',
                          completed_at: null,
                          planner_revision: 4,
                          etag: '"task:' + 'c'.repeat(64) + ':4"',
                          archived_at: '2026-09-01T00:00:00Z',
                      } as any,
                  ]
                : kind === 'projects'
                  ? [
                        {
                            uid: PROJECT_UID,
                            name: 'Old project',
                            archived_at: '2026-09-01T00:00:00Z',
                        } as any,
                    ]
                  : [],
        nextOffset: null,
    }));
    hydrateMock.mockImplementation(async (kind, row) =>
        kind === 'projects'
            ? ({ ...row, scope_etag: 'a'.repeat(64) } as any)
            : row
    );
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'b'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000603',
        effects: [],
        context_etag: null,
    });
});
it.each([
    [0, 'not_started', null],
    [1, 'in_progress', null],
    [4, 'waiting', null],
    [2, 'done', '2026-08-31T09:00:00.000Z'],
    [5, 'cancelled', null],
    [6, 'planned', null],
] as const)(
    'reactivates an archived native status %i receipt without changing its state or completion',
    async (status, nativeStatus, completedAt) => {
        const archivedAt = '2026-09-01T00:00:00.000Z';
        const archived = {
            ...nativeTask(4),
            status,
            completed_at: completedAt,
            archived_at: archivedAt,
        };
        pageMock.mockImplementation(async (kind) => ({
            rows: kind === 'tasks' ? [archived] : [],
            nextOffset: null,
        }));
        const receipt = taskReceipt();
        receipt.effects[0].before = {
            planner_revision: 4,
            status,
            completed_at: completedAt,
            archived_at: archivedAt,
        };
        receipt.effects[0].after = {
            planner_revision: 5,
            status,
            completed_at: completedAt,
            archived_at: null,
        };
        applyMock.mockResolvedValue(receipt);
        fetchMock.mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({
                ...nativeTask(),
                status,
                completed_at: completedAt,
            }),
        });
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TrashPage />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        const user = testingUser();
        await user.click(
            await screen.findByRole('button', { name: 'Reactivate Old task' })
        );
        expect(previewMock).toHaveBeenCalledWith({
            changes: [
                {
                    type: 'task_lifecycle',
                    uid: TASK_UID,
                    expected_revision: 4,
                    action: 'reactivate',
                },
            ],
        });
        pageMock.mockResolvedValue({ rows: [], nextOffset: null });
        await user.click(screen.getByRole('button', { name: 'Apply changes' }));
        await waitFor(() =>
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        );
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(applyMock.mock.calls[0][0]).toMatchObject({
            idempotencyKey: requestId,
            changes: [
                {
                    type: 'task_lifecycle',
                    uid: TASK_UID,
                    expected_revision: 4,
                    action: 'reactivate',
                },
            ],
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(`/api/task/${TASK_UID}`);
        expect(useStore.getState().tasksStore.tasks).toEqual([
            expect.objectContaining({
                uid: TASK_UID,
                status: nativeStatus,
                completed_at: completedAt,
                planner_revision: 5,
                archived_at: null,
                etag: nativeTask().etag,
            }),
        ]);
        expect(
            screen.queryByRole('button', { name: 'Reactivate Old task' })
        ).not.toBeInTheDocument();
    }
);

it.each([3, -1, 7, 0.5, '0', 'open', null, undefined])(
    'rejects malformed or legacy receipt status %p before canonical reads or publication',
    async (status) => {
        const receipt = taskReceipt();
        receipt.effects[0].after = { ...receipt.effects[0].after, status };
        applyMock.mockResolvedValue(receipt);
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TrashPage />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        const user = testingUser();
        await user.click(
            await screen.findByRole('button', { name: 'Reactivate Old task' })
        );
        await user.click(screen.getByRole('button', { name: 'Apply changes' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'TRASH_RECEIPT_REVISION_INVALID'
        );
        expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(useStore.getState().tasksStore.tasks).toEqual([]);
        expect(applyMock).toHaveBeenCalledTimes(1);
    }
);

it.each([
    ['request identity', 'TRASH_RECEIPT_MISMATCH'],
    ['revision unchanged', 'TRASH_RECEIPT_REVISION_INVALID'],
    ['revision skipped', 'TRASH_RECEIPT_REVISION_INVALID'],
    ['revision string', 'TRASH_RECEIPT_REVISION_INVALID'],
    ['still archived', 'TRASH_RECEIPT_STATE_INVALID'],
] as const)(
    'keeps %s receipt invalid despite a valid numeric status',
    async (invalid, code) => {
        const receipt = taskReceipt();
        if (invalid === 'request identity') receipt.request_id = PROJECT_UID;
        else if (invalid === 'still archived')
            receipt.effects[0].after = {
                ...receipt.effects[0].after,
                archived_at: '2026-09-01T00:00:00.000Z',
            };
        else
            receipt.effects[0].after = {
                ...receipt.effects[0].after,
                planner_revision:
                    invalid === 'revision unchanged'
                        ? 4
                        : invalid === 'revision skipped'
                          ? 6
                          : '5',
            };
        applyMock.mockResolvedValue(receipt);
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TrashPage />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        const user = testingUser();
        await user.click(
            await screen.findByRole('button', { name: 'Reactivate Old task' })
        );
        await user.click(screen.getByRole('button', { name: 'Apply changes' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(code);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(useStore.getState().tasksStore.tasks).toEqual([]);
        expect(applyMock).toHaveBeenCalledTimes(1);
    }
);

it('keeps a committed numeric receipt sealed until its canonical native status agrees', async () => {
    applyMock.mockResolvedValue(taskReceipt());
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ...nativeTask(), status: 4 }),
    });
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const user = testingUser();
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    const reload = await screen.findByRole('button', {
        name: 'Reload planner data',
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
        'TASK_EFFECT_STATUS_MISMATCH'
    );
    expect(useStore.getState().tasksStore.tasks).toEqual([]);
    expect(applyMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ...nativeTask(), status: 0 }),
    });
    pageMock.mockResolvedValue({ rows: [], nextOffset: null });
    await user.click(reload);
    await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(useStore.getState().tasksStore.tasks).toEqual([
        expect.objectContaining({
            uid: TASK_UID,
            status: 'not_started',
            planner_revision: 5,
            archived_at: null,
        }),
    ]);
});

it('shows archived rows and reactivates both kinds without a purge surface', async () => {
    const user = testingUser();
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    expect(previewMock).toHaveBeenCalledWith({
        changes: [
            {
                type: 'task_lifecycle',
                uid: TASK_UID,
                expected_revision: 4,
                action: 'reactivate',
            },
        ],
    });
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(
        screen.getByRole('button', { name: 'Reactivate Old project' })
    );
    expect(previewMock).toHaveBeenLastCalledWith({
        changes: [
            {
                type: 'scope_lifecycle',
                scope_type: 'project',
                uid: PROJECT_UID,
                expected_etag: 'a'.repeat(64),
                action: 'reactivate',
            },
        ],
    });
    expect(hydrateMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/delete permanently/i)).not.toBeInTheDocument();
    expect(projectsService).not.toHaveProperty('deleteProject');
    expect(goalsService).not.toHaveProperty('deleteGoal');
    expect(areasService).not.toHaveProperty('deleteArea');
});
it('claims same-turn reactivation before hydration and preview can be duplicated', async () => {
    let release!: (value: any) => void;
    hydrateMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const button = await screen.findByRole('button', {
        name: 'Reactivate Old task',
    });
    act(() => {
        button.click();
        button.click();
    });
    expect(hydrateMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        release({
            uid: TASK_UID,
            name: 'Old task',
            status: 'open',
            completed_at: null,
            planner_revision: 4,
            etag: '"task:' + 'c'.repeat(64) + ':4"',
            archived_at: '2026-09-01T00:00:00Z',
        });
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
});
it('claims one same-turn full Trash reload', async () => {
    pageMock.mockRejectedValueOnce(new Error('offline'));
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const reload = await screen.findByRole('button', { name: 'Reload Trash' });
    await waitFor(() => expect(pageMock).toHaveBeenCalledTimes(4));
    act(() => {
        reload.click();
        reload.click();
    });
    expect(pageMock).toHaveBeenCalledTimes(8);
    await waitFor(() =>
        expect(
            screen.queryByRole('button', { name: 'Reload Trash' })
        ).not.toBeInTheDocument()
    );
});
it('claims one same-turn page read for a kind', async () => {
    pageMock.mockImplementation(async (kind, offset = 0) => ({
        rows:
            kind === 'tasks'
                ? [
                      {
                          uid: TASK_UID,
                          name: 'Old task',
                          status: 'open',
                          completed_at: null,
                          planner_revision: 4,
                          etag: '"task:' + 'c'.repeat(64) + ':4"',
                          archived_at: '2026-09-01T00:00:00Z',
                      } as any,
                  ]
                : [],
        nextOffset: kind === 'tasks' && offset === 0 ? 25 : null,
    }));
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const more = await screen.findByRole('button', { name: 'Load more Tasks' });
    let release!: (value: any) => void;
    pageMock.mockImplementation((kind, offset = 0) =>
        kind === 'tasks' && offset === 25
            ? new Promise((resolve) => {
                  release = resolve;
              })
            : Promise.resolve({ rows: [], nextOffset: null })
    );
    act(() => {
        more.click();
        more.click();
    });
    expect(
        pageMock.mock.calls.filter(
            ([kind, offset]) => kind === 'tasks' && offset === 25
        )
    ).toHaveLength(1);
    await act(async () => {
        release({ rows: [], nextOffset: null });
    });
});

function Harness({
    show = true,
    onCreate = () => {},
}: {
    show?: boolean;
    onCreate?: () => void;
}) {
    const navigate = useNavigate(),
        location = useLocation();
    return (
        <>
            <button
                onClick={() => {
                    onCreate();
                    navigate('/new');
                }}
            >
                Create elsewhere
            </button>
            <button onClick={() => navigate(-1)}>Navigate back</button>
            <span data-testid="route">{location.pathname}</span>
            {show && <TrashPage />}
        </>
    );
}
it('retains the frozen unknown attempt across unmount and blocks outside creation until exact replay', async () => {
    const user = testingUser(),
        create = jest.fn();
    applyMock
        .mockRejectedValueOnce(new TypeError('network lost'))
        .mockResolvedValue(taskReceipt());
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => nativeTask(),
    });
    const view = (show: boolean) => (
        <MemoryRouter initialEntries={['/today', '/trash']} initialIndex={1}>
            <LifecycleTestBoundary>
                <Harness show={show} onCreate={create} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const mounted = render(view(true));
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await screen.findByText(/network lost/);
    const exact = applyMock.mock.calls[0][0];
    await user.click(screen.getByRole('button', { name: 'Create elsewhere' }));
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByTestId('route')).toHaveTextContent('/trash');
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    mounted.rerender(view(false));
    mounted.rerender(view(true));
    expect(
        await screen.findByRole('heading', { name: 'Confirm planner changes' })
    ).toBeInTheDocument();
    pageMock.mockResolvedValue({ rows: [], nextOffset: null });
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    await user.click(
        screen.getByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[1][0]).toEqual(exact);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(hydrateMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Create elsewhere' }));
    expect(create).toHaveBeenCalledTimes(1);
});
it('retains the claimed preview across route remount until explicit Back', async () => {
    const user = testingUser();
    let oldPreview!: (value: any) => void, newPreview!: (value: any) => void;
    const value = {
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'b'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    };
    previewMock
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    oldPreview = resolve;
                })
        )
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    newPreview = resolve;
                })
        );
    const view = (show: boolean) => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                <Harness show={show} />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const mounted = render(view(true));
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    mounted.rerender(view(false));
    mounted.rerender(view(true));
    await waitFor(() =>
        expect(
            screen.getByRole('button', { name: 'Reactivate Old task' })
        ).toBeDisabled()
    );
    expect(previewMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        oldPreview(value);
    });
    expect(
        screen.getByRole('button', { name: 'Reactivate Old project' })
    ).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(
        screen.getByRole('button', { name: 'Reactivate Old task' })
    );
    expect(previewMock).toHaveBeenCalledTimes(2);
    await act(async () => {
        newPreview(value);
    });
    await user.click(screen.getByRole('button', { name: 'Back' }));
});
it.each([5, 6])(
    'reconciles committed Task revision %i by reads only after failure and preserves fresh cache rows',
    async (revision) => {
        const user = testingUser();
        applyMock.mockResolvedValue(taskReceipt());
        fetchMock
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({
                    ...nativeTask(revision),
                    archived_at: revision === 6 ? '2026-09-09T00:00:00Z' : null,
                }),
            });
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TrashPage />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await user.click(
            await screen.findByRole('button', { name: 'Reactivate Old task' })
        );
        await user.click(screen.getByRole('button', { name: 'Apply changes' }));
        expect(
            await screen.findByRole('button', { name: 'Reload planner data' })
        ).toBeEnabled();
        expect(applyMock).toHaveBeenCalledTimes(1);
        const unrelated = {
                ...nativeTask(),
                uid: 'other-task',
                name: 'Keep me',
            },
            fresh = nativeTask(revision);
        useStore.getState().tasksStore.setTasks([unrelated, fresh]);
        pageMock.mockResolvedValue({ rows: [], nextOffset: null });
        await user.click(
            screen.getByRole('button', { name: 'Reload planner data' })
        );
        await waitFor(() =>
            expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
        );
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(useStore.getState().tasksStore.tasks[0]).toBe(unrelated);
        expect(useStore.getState().tasksStore.tasks[1].planner_revision).toBe(
            revision
        );
    }
);
const scopeRow = (
    kind: 'projects' | 'goals' | 'areas',
    etag = 'd'.repeat(64)
) => ({
    uid: PROJECT_UID,
    ...(kind === 'goals'
        ? {
              title: 'Old goal',
              why: null,
              horizon: 'season',
              strategy_horizon_years: null,
              target_date: null,
              area_uid: null,
              status: 'open',
          }
        : {
              name: kind === 'projects' ? 'Old project' : 'Old area',
              description: null,
              ...(kind === 'projects'
                  ? {
                        priority: null,
                        due_date_at: null,
                        area_uid: null,
                        goal_uid: null,
                        status: 'not_started',
                    }
                  : {}),
          }),
    color: null,
    archived_at: null,
    scope_etag: etag,
});
const scopeContext = (kind: 'projects' | 'goals' | 'areas') => ({
    contract_version: 1,
    from: new Date().toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
    context_etag: 'f'.repeat(64),
    etag: `"context:${'f'.repeat(64)}"`,
    projects: [],
    goals: [],
    areas: [],
    [kind]: [scopeRow(kind)],
    tasks: [],
    blocks: [],
    virtual_containers: [],
    warnings: [],
    settings: {
        timezone: 'UTC',
        life_planner: { area_balance_targets: {}, goal_cadences: {} },
    },
});
it.each(['projects', 'goals', 'areas'] as const)(
    'reactivates %s then reconciles current exact context without another write or hash ordering',
    async (kind) => {
        const user = testingUser(),
            canonical = scopeRow(kind, 'a'.repeat(64)),
            archived = { ...canonical, archived_at: '2026-09-01T00:00:00Z' };
        pageMock.mockImplementation(async (value) => ({
            rows: value === kind ? [archived as any] : [],
            nextOffset: null,
        }));
        hydrateMock.mockResolvedValue(archived as any);
        applyMock.mockResolvedValue({
            contract_version: 1,
            request_id: requestId,
            context_etag: null,
            effects: [
                {
                    type: 'scope_lifecycle',
                    target_type: kind.slice(0, -1) as any,
                    uid: PROJECT_UID,
                    expected_etag: 'a'.repeat(64),
                    before: { archived_at: archived.archived_at },
                    after: { etag: 'e'.repeat(64), archived_at: null },
                },
            ],
        });
        contextMock
            .mockRejectedValueOnce(
                new PlannerHttpError(503, 'OFFLINE', 'Context offline')
            )
            .mockRejectedValueOnce(
                new PlannerHttpError(503, 'OFFLINE', 'Context still offline')
            )
            .mockResolvedValue(scopeContext(kind) as any);
        const key = `${kind}Store` as
            | 'projectsStore'
            | 'goalsStore'
            | 'areasStore';
        useStore.setState((state) => ({
            [key]: { ...state[key], hasLoaded: true },
        }));
        render(
            <MemoryRouter>
                <LifecycleTestBoundary>
                    <TrashPage />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        await user.click(
            await screen.findByRole('button', {
                name: `Reactivate ${'name' in canonical ? canonical.name : canonical.title}`,
            })
        );
        await user.click(screen.getByRole('button', { name: 'Apply changes' }));
        const reload = await screen.findByRole('button', {
            name: 'Reload planner data',
        });
        pageMock.mockResolvedValue({ rows: [], nextOffset: null });
        await user.click(reload);
        await waitFor(() =>
            expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
        );
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(contextMock).toHaveBeenCalledTimes(3);
        expect(contextMock).toHaveBeenLastCalledWith(
            expect.objectContaining({
                scope: {
                    type: kind.slice(0, -1),
                    uid: PROJECT_UID,
                    archived: true,
                },
            })
        );
        expect(useStore.getState()[key].hasLoaded).toBe(false);
    }
);
it('keeps a validated receipt after owner loss and resumes only its read-only reconciliation for that owner', async () => {
    const user = testingUser(),
        owner = localStorage.getItem('currentUser')!;
    let release!: (value: PlannerApplyResult) => void;
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => nativeTask(),
    });
    const mounted = render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'replacement-owner', timezone: 'UTC' })
    );
    await act(async () => {
        release(taskReceipt());
    });
    expect(fetchMock).not.toHaveBeenCalled();
    mounted.unmount();
    pageMock.mockResolvedValue({ rows: [], nextOffset: null });
    localStorage.setItem('currentUser', owner);
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await user.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() =>
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
});
it('treats a Trash Apply 401 as definitive and never replays it', async () => {
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(401, 'AUTH_REQUIRED', 'Sign in required')
    );
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const user = testingUser();
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Sign in required');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
    expect(
        screen.getByRole('button', { name: 'Reactivate Old task' })
    ).toBeEnabled();
});

it('keeps committed recovery sealed when the terminal native Task is still archived', async () => {
    const user = testingUser();
    applyMock.mockResolvedValue(taskReceipt());
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
            ...nativeTask(),
            archived_at: '2026-09-01T00:00:00Z',
        }),
    });
    render(
        <MemoryRouter>
            <LifecycleTestBoundary>
                <TrashPage />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await user.click(
        await screen.findByRole('button', { name: 'Reactivate Old task' })
    );
    pageMock.mockResolvedValue({ rows: [], nextOffset: null });
    await user.click(screen.getByRole('button', { name: 'Apply changes' }));
    const reload = await screen.findByRole('button', {
        name: 'Reload planner data',
    });
    expect(useStore.getState().tasksStore.tasks).toEqual([]);
    fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => nativeTask(),
    });
    await user.click(reload);
    await waitFor(() =>
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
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

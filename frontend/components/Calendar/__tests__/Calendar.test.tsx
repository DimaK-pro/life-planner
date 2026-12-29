import { deserialize, serialize } from 'node:v8';
import React from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProductionCalendar from '../../Calendar';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import {
    PlannerHttpError,
    applyPlannerChanges,
    getPlannerContext,
    previewPlannerChanges,
} from '../../../utils/plannerService';
import {
    __resetBlockCreateAttemptsForTests,
    getBlockCreateAttemptSnapshot,
} from '../../../utils/blockCreateAttemptRegistry';
import { getCurrentUser } from '../../../utils/userUtils';
import type { PlannerContextEnvelope } from '../../../entities/PlannerContext';

Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});

jest.mock('../../../utils/plannerService', () => {
    const actual = jest.requireActual('../../../utils/plannerService');
    return {
        ...actual,
        getPlannerContext: jest.fn(),
        previewPlannerChanges: jest.fn(),
        applyPlannerChanges: jest.fn(),
    };
});
jest.mock('../../../utils/userUtils', () => ({
    getCurrentUser: jest.fn(() => ({
        uid: '00000000-0000-4000-8000-000000001600',
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    })),
    setCurrentUser: jest.fn(),
}));

const contextMock = getPlannerContext as jest.MockedFunction<
    typeof getPlannerContext
>;
const Calendar = () => (
    <>
        <PreparedScopeRequestHost reload={async () => undefined} />
        <ProductionCalendar />
    </>
);
const OWNER_UID = '00000000-0000-4000-8000-000000001600';
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    __resetBlockCreateAttemptsForTests();
    jest.clearAllMocks();
    contextMock.mockReset();
    (getCurrentUser as jest.Mock).mockReturnValue({
        uid: OWNER_UID,
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    });
});
const TASK_UID = '00000000-0000-4000-8000-000000001601';
const BLOCK_UID = '00000000-0000-4000-8000-000000001602';
const context = (
    patch: Partial<PlannerContextEnvelope>
): PlannerContextEnvelope => ({
    contract_version: 1,
    from: '2026-09-01',
    to: '2026-09-30',
    context_etag: 'e'.repeat(64),
    etag: `"context:${'e'.repeat(64)}"`,
    tasks: [],
    blocks: [],
    virtual_containers: [],
    areas: [],
    goals: [],
    projects: [],
    settings: {
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
        etag: 'f'.repeat(64),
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
            default_max_load_minutes: 480,
            today_override: null,
            weekly_rhythm: [],
            active_mode: null,
            area_balance_targets: {},
            goal_cadences: {},
        },
    },
    agreement: null,
    balance: { weeks: [] },
    warnings: [],
    ...patch,
});

it('retains a late preview-412 draft across Calendar remount, locks fresh create, aligns the route, and re-previews the same UID with a fresh seal', async () => {
    const eligible = {
            uid: TASK_UID,
            name: 'Draft',
            state: 'open' as const,
            priority: 0,
            due_date: null,
            defer_until: null,
            estimated_minutes: 30,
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
            planner_revision: 2,
            etag: 'a'.repeat(64),
            tags: [],
            scheduling_eligible: true,
        },
        visible = context({
            from: '2026-09-01',
            to: '2026-09-01',
            context_etag: 'e'.repeat(64),
            tasks: [eligible],
        }),
        fresh = context({
            from: '2026-09-02',
            to: '2026-09-02',
            context_etag: 'f'.repeat(64),
            tasks: [eligible],
        }),
        preview = previewPlannerChanges as jest.MockedFunction<
            typeof previewPlannerChanges
        >;
    let rejectPreview!: (reason: unknown) => void,
        releaseExact!: (value: PlannerContextEnvelope) => void;
    const exactRead = new Promise<PlannerContextEnvelope>((resolve) => {
        releaseExact = resolve;
    });
    preview
        .mockImplementationOnce(
            () =>
                new Promise((_, reject) => {
                    rejectPreview = reject;
                })
        )
        .mockResolvedValueOnce({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        });
    contextMock.mockImplementation((request) =>
        request.from === '2026-09-02' && request.to === '2026-09-02'
            ? exactRead
            : Promise.resolve(visible)
    );
    const user = userEvent.setup(),
        first = render(
            <MemoryRouter
                initialEntries={['/calendar?view=day&date=2026-09-01']}
            >
                <Calendar />
            </MemoryRouter>
        );
    await user.click(await screen.findByRole('button', { name: 'Add block' }));
    fireEvent.change(await screen.findByLabelText('Start'), {
        target: { value: '2026-09-02T09:00' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-09-02T09:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    const originalUid = (preview.mock.calls[0][0].changes[0] as { uid: string })
        .uid;
    first.unmount();
    await act(async () => {
        rejectPreview(new PlannerHttpError(412, 'CONTEXT_CHANGED', 'stale'));
    });
    expect(getBlockCreateAttemptSnapshot(OWNER_UID).entry).toMatchObject({
        phase: 'definitive-reload',
        draft: { uid: originalUid, startLocal: '2026-09-02T09:00' },
    });
    const LocationProbe = () => {
            const location = useLocation();
            return (
                <output data-testid="calendar-location">
                    {location.search}
                </output>
            );
        },
        second = render(
            <MemoryRouter
                initialEntries={['/calendar?view=day&date=2026-09-01']}
            >
                <LocationProbe />
                <Calendar />
            </MemoryRouter>
        );
    try {
        const add = await screen.findByRole('button', { name: 'Add block' });
        expect(add).toBeDisabled();
        expect(screen.getByTestId('calendar-location')).toHaveTextContent(
            'date=2026-09-01'
        );
        fireEvent.click(
            screen.getByRole('button', { name: 'Create at 00:00' })
        );
        expect(screen.getByTestId('calendar-location')).toHaveTextContent(
            'date=2026-09-01'
        );
        await act(async () => {
            releaseExact(fresh);
        });
        await waitFor(() =>
            expect(screen.getByTestId('calendar-location')).toHaveTextContent(
                'date=2026-09-02'
            )
        );
        const rePreview = await screen.findByRole('button', {
            name: 'Preview new block',
        });
        await waitFor(() => expect(rePreview).toBeEnabled());
        await user.click(rePreview);
        expect(preview).toHaveBeenCalledTimes(2);
        expect(
            (preview.mock.calls[1][0].changes[0] as { uid: string }).uid
        ).toBe(originalUid);
        expect(preview.mock.calls[1][0].context).toEqual({
            from: '2026-09-02',
            to: '2026-09-02',
            context_etag: 'f'.repeat(64),
        });
        expect(
            screen.getByRole('dialog', { name: 'Confirm new block' })
        ).toBeVisible();
        expect(contextMock).toHaveBeenCalledWith(
            { from: '2026-09-02', to: '2026-09-02', includeArchived: false },
            OWNER_UID
        );
    } finally {
        second.unmount();
        __resetBlockCreateAttemptsForTests();
    }
});

it('leaves a preview-stale recovery owned by the registry when its Calendar route detaches', async () => {
    const eligible = {
            uid: TASK_UID,
            name: 'Draft',
            state: 'open' as const,
            priority: 0,
            due_date: null,
            defer_until: null,
            estimated_minutes: 30,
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
            planner_revision: 2,
            etag: 'a'.repeat(64),
            tags: [],
            scheduling_eligible: true,
        },
        visible = context({
            from: '2026-09-01',
            to: '2026-09-01',
            tasks: [eligible],
        }),
        fresh = context({
            from: '2026-09-02',
            to: '2026-09-02',
            context_etag: 'f'.repeat(64),
            tasks: [eligible],
        }),
        preview = previewPlannerChanges as jest.MockedFunction<
            typeof previewPlannerChanges
        >;
    let releaseExact!: (value: PlannerContextEnvelope) => void;
    const exactRead = new Promise<PlannerContextEnvelope>((resolve) => {
        releaseExact = resolve;
    });
    preview.mockRejectedValueOnce(
        new PlannerHttpError(412, 'CONTEXT_CHANGED', 'stale')
    );
    contextMock.mockImplementation((request) =>
        request.from === '2026-09-02' && request.to === '2026-09-02'
            ? exactRead
            : Promise.resolve(visible)
    );
    const Shell = () => {
            const location = useLocation(),
                navigate = useNavigate();
            return (
                <>
                    <output data-testid="route-location">
                        {location.pathname}
                        {location.search}
                    </output>
                    <button
                        type="button"
                        onClick={() => navigate('/projects?safe=1')}
                    >
                        Leave calendar
                    </button>
                    {location.pathname === '/calendar' && <Calendar />}
                </>
            );
        },
        user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/calendar?view=day&date=2026-09-01']}>
            <Shell />
        </MemoryRouter>
    );
    await user.click(await screen.findByRole('button', { name: 'Add block' }));
    fireEvent.change(await screen.findByLabelText('Start'), {
        target: { value: '2026-09-02T09:00' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-09-02T09:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    const originalUid = (preview.mock.calls[0][0].changes[0] as { uid: string })
        .uid;
    await waitFor(() =>
        expect(contextMock).toHaveBeenCalledWith(
            { from: '2026-09-02', to: '2026-09-02', includeArchived: false },
            OWNER_UID
        )
    );
    await user.click(screen.getByRole('button', { name: 'Leave calendar' }));
    expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/projects?safe=1'
    );
    await act(async () => {
        releaseExact(fresh);
    });
    await waitFor(() =>
        expect(getBlockCreateAttemptSnapshot(OWNER_UID).entry).toMatchObject({
            phase: 'definitive-reload',
            draft: { uid: originalUid, startLocal: '2026-09-02T09:00' },
        })
    );
    expect(screen.getByTestId('route-location')).toHaveTextContent(
        '/projects?safe=1'
    );
});

it('maps a 45-minute protected block and no due/defer event', async () => {
    contextMock.mockResolvedValue(
        context({
            tasks: [
                {
                    uid: TASK_UID,
                    name: 'Draft',
                    state: 'open',
                    priority: 0,
                    due_date: '2026-09-02',
                    defer_until: '2026-09-01T05:00:00Z',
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
                    planner_revision: 2,
                    etag: 'a'.repeat(64),
                    tags: [],
                    scheduling_eligible: true,
                },
            ],
            blocks: [
                {
                    uid: BLOCK_UID,
                    task_uid: TASK_UID,
                    task: {
                        uid: TASK_UID,
                        name: 'Draft',
                        state: 'open',
                        archived_at: null,
                        project_uid: null,
                        project_inherited_from_task_uid: null,
                        goal_uid: null,
                        goal_inherited_from_task_uid: null,
                        area_uid: null,
                        area_inherited_from_task_uid: null,
                    },
                    kind: 'task',
                    start_at: '2026-09-01T06:30:00Z',
                    end_at: '2026-09-01T07:15:00Z',
                    state: 'scheduled',
                    lock_policy: 'protected',
                    notification_mode: 'default',
                    outcome: null,
                    version: 3,
                },
            ],
        })
    );
    render(
        <MemoryRouter initialEntries={['/calendar?view=month&date=2026-09-01']}>
            <Calendar />
        </MemoryRouter>
    );
    const event = await screen.findByTestId(`calendar-event-${BLOCK_UID}`);
    expect(event).toHaveAttribute('data-start', '2026-09-01T06:30:00.000Z');
    expect(event).toHaveAttribute('data-end', '2026-09-01T07:15:00.000Z');
    expect(screen.queryByTestId(/task-due|task-defer/)).not.toBeInTheDocument();
});

const BLOCK_TWO_UID = '00000000-0000-4000-8000-000000001603';
const BLOCK_TASK = {
    uid: TASK_UID,
    name: 'Draft',
    state: 'open' as const,
    archived_at: null,
    project_uid: null,
    project_inherited_from_task_uid: null,
    goal_uid: null,
    goal_inherited_from_task_uid: null,
    area_uid: null,
    area_inherited_from_task_uid: null,
};
it('resumes a cross-date committed create after Calendar route remount without a second Apply', async () => {
    const eligible = {
            uid: TASK_UID,
            name: 'Draft',
            state: 'open' as const,
            priority: 0,
            due_date: null,
            defer_until: null,
            estimated_minutes: 30,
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
            planner_revision: 2,
            etag: 'a'.repeat(64),
            tags: [],
            scheduling_eligible: true,
        },
        initial = context({
            from: '2026-09-01',
            to: '2026-09-01',
            tasks: [eligible],
        }),
        preview = previewPlannerChanges as jest.MockedFunction<
            typeof previewPlannerChanges
        >,
        apply = applyPlannerChanges as jest.MockedFunction<
            typeof applyPlannerChanges
        >;
    let createdUid = '',
        releaseApply!: (
            value: Awaited<ReturnType<typeof applyPlannerChanges>>
        ) => void;
    preview.mockImplementation(async (request) => {
        createdUid = (request.changes[0] as { uid: string }).uid;
        return {
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        };
    });
    apply.mockImplementationOnce(
        () =>
            new Promise<Awaited<ReturnType<typeof applyPlannerChanges>>>(
                (resolve) => {
                    releaseApply = resolve;
                }
            )
    );
    contextMock.mockImplementation(async (request) =>
        request.from === '2026-09-02' && request.to === '2026-09-02'
            ? context({
                  from: '2026-09-02',
                  to: '2026-09-02',
                  tasks: [eligible],
                  blocks: [
                      {
                          uid: createdUid,
                          task_uid: TASK_UID,
                          task: BLOCK_TASK,
                          kind: 'task',
                          start_at: '2026-09-02T06:00:00.000Z',
                          end_at: '2026-09-02T06:30:00.000Z',
                          state: 'scheduled',
                          lock_policy: 'flexible',
                          notification_mode: 'default',
                          outcome: null,
                          version: 1,
                      },
                  ],
              })
            : initial
    );
    const user = userEvent.setup(),
        first = render(
            <MemoryRouter
                initialEntries={['/calendar?view=day&date=2026-09-01']}
            >
                <Calendar />
            </MemoryRouter>
        );
    await user.click(await screen.findByRole('button', { name: 'Add block' }));
    fireEvent.change(await screen.findByLabelText('Start'), {
        target: { value: '2026-09-02T09:00' },
    });
    fireEvent.change(screen.getByLabelText('End'), {
        target: { value: '2026-09-02T09:30' },
    });
    await user.click(screen.getByRole('button', { name: 'Preview new block' }));
    await user.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(getBlockCreateAttemptSnapshot(OWNER_UID).entry?.phase).toBe(
        'applying'
    );
    first.unmount();
    await act(async () => {
        releaseApply({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000001604',
            context_etag: null,
            effects: [],
        });
    });
    expect(getBlockCreateAttemptSnapshot(OWNER_UID).entry?.phase).toBe(
        'committed-reload'
    );
    const second = render(
        <MemoryRouter initialEntries={['/calendar?view=day&date=2026-09-01']}>
            <Calendar />
        </MemoryRouter>
    );
    await waitFor(() =>
        expect(getBlockCreateAttemptSnapshot(OWNER_UID).entry).toBeNull()
    );
    expect(apply).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith(
        {
            changes: [
                expect.objectContaining({
                    uid: createdUid,
                    start_at: '2026-09-02T06:00:00.000Z',
                }),
            ],
            context: {
                from: '2026-09-01',
                to: '2026-09-01',
                context_etag: 'e'.repeat(64),
            },
        },
        OWNER_UID
    );
    expect(contextMock).toHaveBeenCalledWith(
        { from: '2026-09-02', to: '2026-09-02', includeArchived: false },
        OWNER_UID
    );
    second.unmount();
    __resetBlockCreateAttemptsForTests();
});
it('selects the exact block from the Calendar query', async () => {
    contextMock.mockResolvedValue(
        context({
            blocks: [
                {
                    uid: BLOCK_UID,
                    task_uid: TASK_UID,
                    task: BLOCK_TASK,
                    kind: 'fixed_event',
                    start_at: '2026-09-01T06:30:00Z',
                    end_at: '2026-09-01T07:15:00Z',
                    state: 'scheduled',
                    lock_policy: 'protected',
                    notification_mode: 'default',
                    outcome: null,
                    version: 3,
                },
            ],
        })
    );
    render(
        <MemoryRouter initialEntries={[`/calendar?block=${BLOCK_UID}`]}>
            <Calendar />
        </MemoryRouter>
    );
    expect(
        await screen.findByRole('dialog', { name: 'Edit schedule block' })
    ).toBeVisible();
    expect(
        screen.queryByText('BLOCK_DEEP_LINK_NOT_IN_RANGE')
    ).not.toBeInTheDocument();
});
it('keeps the exact Calendar owner locked when conflict reload fails', async () => {
    const user = userEvent.setup(),
        value = context({
            from: '2026-09-01',
            to: '2026-09-01',
            blocks: [
                {
                    uid: BLOCK_UID,
                    task_uid: TASK_UID,
                    task: BLOCK_TASK,
                    kind: 'fixed_event',
                    start_at: '2026-09-01T06:30:00Z',
                    end_at: '2026-09-01T07:15:00Z',
                    state: 'scheduled',
                    lock_policy: 'protected',
                    notification_mode: 'default',
                    outcome: null,
                    version: 3,
                },
            ],
        });
    contextMock
        .mockResolvedValueOnce(value)
        .mockRejectedValueOnce(new Error('offline'));
    (
        previewPlannerChanges as jest.MockedFunction<
            typeof previewPlannerChanges
        >
    ).mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <MemoryRouter
            initialEntries={[
                `/calendar?view=day&date=2026-09-01&block=${BLOCK_UID}`,
            ]}
        >
            <Calendar />
        </MemoryRouter>
    );
    expect(
        await screen.findByRole('dialog', { name: 'Edit schedule block' })
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel block' }));
    expect(
        await screen.findByText(/authoritative reload failed: offline/)
    ).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel block' })).toBeDisabled();
    expect(previewPlannerChanges).toHaveBeenCalledTimes(1);
    expect(contextMock).toHaveBeenLastCalledWith(
        { from: '2026-09-01', to: '2026-09-01', includeArchived: false },
        OWNER_UID
    );
});
it('honours and synchronizes an owner-zone week deep link', async () => {
    contextMock.mockResolvedValue(
        context({ from: '2026-08-31', to: '2026-09-06' })
    );
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/calendar?view=week&date=2026-09-02']}>
            <Calendar />
        </MemoryRouter>
    );
    expect(await screen.findByRole('button', { name: 'Week' })).toHaveAttribute(
        'aria-pressed',
        'true'
    );
    expect(contextMock).toHaveBeenCalledWith(
        { from: '2026-08-31', to: '2026-09-06', includeArchived: false },
        OWNER_UID
    );
    await user.click(screen.getByRole('button', { name: 'Day' }));
    await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Day' })).toHaveAttribute(
            'aria-pressed',
            'true'
        )
    );
});
it('reacts to same-route history changes and closes or switches the exact block drawer', async () => {
    const first = {
        uid: BLOCK_UID,
        task_uid: TASK_UID,
        task: BLOCK_TASK,
        kind: 'fixed_event' as const,
        start_at: '2026-09-01T06:30:00Z',
        end_at: '2026-09-01T07:15:00Z',
        state: 'scheduled' as const,
        lock_policy: 'protected' as const,
        notification_mode: 'default' as const,
        outcome: null,
        version: 3,
    };
    const second = {
        ...first,
        uid: BLOCK_TWO_UID,
        kind: 'rest' as const,
        task: { ...first.task, name: 'Music' },
    };
    contextMock.mockResolvedValue(context({ blocks: [first, second] }));
    const Controls = () => {
        const navigate = useNavigate();
        return (
            <>
                <button
                    onClick={() =>
                        navigate(
                            `/calendar?view=day&date=2026-09-02&block=${BLOCK_TWO_UID}`
                        )
                    }
                >
                    Switch route
                </button>
                <button
                    onClick={() =>
                        navigate('/calendar?view=week&date=2026-09-03')
                    }
                >
                    Clear block route
                </button>
            </>
        );
    };
    const user = userEvent.setup();
    render(
        <MemoryRouter
            initialEntries={[
                `/calendar?view=month&date=2026-09-01&block=${BLOCK_UID}`,
            ]}
        >
            <Controls />
            <Calendar />
        </MemoryRouter>
    );
    expect(
        await screen.findByRole('dialog', { name: 'Edit schedule block' })
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Switch route' }));
    await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Day' })).toHaveAttribute(
            'aria-pressed',
            'true'
        )
    );
    expect(await screen.findByRole('heading', { name: 'Music' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Clear block route' }));
    await waitFor(() =>
        expect(
            screen.queryByRole('dialog', { name: 'Edit schedule block' })
        ).not.toBeInTheDocument()
    );
    await waitFor(() =>
        expect(contextMock).toHaveBeenLastCalledWith(
            { from: '2026-08-31', to: '2026-09-06', includeArchived: false },
            OWNER_UID
        )
    );
});
it.each([
    [0, '2026-08-30', '2026-09-05'],
    [6, '2026-08-29', '2026-09-04'],
] as const)(
    'uses owner first_day_of_week=%s for URL week range',
    async (firstDay, from, to) => {
        (getCurrentUser as jest.Mock).mockReturnValue({
            uid: OWNER_UID,
            timezone: 'Europe/Moscow',
            first_day_of_week: firstDay,
        });
        contextMock.mockResolvedValue(
            context({
                from,
                to,
                settings: {
                    ...context({}).settings,
                    first_day_of_week: firstDay,
                },
            })
        );
        render(
            <MemoryRouter
                initialEntries={['/calendar?view=week&date=2026-09-02']}
            >
                <Calendar />
            </MemoryRouter>
        );
        await waitFor(() =>
            expect(contextMock).toHaveBeenCalledWith(
                { from, to, includeArchived: false },
                OWNER_UID
            )
        );
    }
);
it('withholds a late same-timezone context after the authenticated owner changes', async () => {
    const owner = getCurrentUser as jest.Mock;
    owner.mockReturnValue({
        uid: 'owner-a',
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    });
    let release!: (value: PlannerContextEnvelope) => void;
    contextMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    render(
        <MemoryRouter initialEntries={['/calendar?view=day&date=2026-09-01']}>
            <Calendar />
        </MemoryRouter>
    );
    await waitFor(() => expect(contextMock).toHaveBeenCalledTimes(1));
    owner.mockReturnValue({
        uid: 'owner-b',
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    });
    await act(async () => {
        release(
            context({
                blocks: [
                    {
                        uid: BLOCK_UID,
                        task_uid: TASK_UID,
                        task: BLOCK_TASK,
                        kind: 'fixed_event',
                        start_at: '2026-09-01T06:30:00Z',
                        end_at: '2026-09-01T07:15:00Z',
                        state: 'scheduled',
                        lock_policy: 'protected',
                        notification_mode: 'default',
                        outcome: null,
                        version: 3,
                    },
                ],
            })
        );
    });
    expect(
        screen.queryByTestId(`calendar-event-${BLOCK_UID}`)
    ).not.toBeInTheDocument();
});

it('fails closed when the authenticated owner changes after calendar data is visible', async () => {
    const owner = getCurrentUser as jest.Mock;
    owner.mockReturnValue({
        uid: 'owner-a',
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    });
    contextMock.mockResolvedValueOnce(
        context({
            blocks: [
                {
                    uid: BLOCK_UID,
                    task_uid: TASK_UID,
                    task: BLOCK_TASK,
                    kind: 'fixed_event',
                    start_at: '2026-09-01T06:30:00Z',
                    end_at: '2026-09-01T07:15:00Z',
                    state: 'scheduled',
                    lock_policy: 'protected',
                    notification_mode: 'default',
                    outcome: null,
                    version: 3,
                },
            ],
        })
    );
    let release!: (value: PlannerContextEnvelope) => void;
    contextMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const Controls = () => {
        const navigate = useNavigate();
        return (
            <button
                onClick={() =>
                    navigate(
                        `/calendar?view=day&date=2026-09-01&block=${BLOCK_UID}`
                    )
                }
            >
                Reload as next owner
            </button>
        );
    };
    const user = userEvent.setup();
    render(
        <MemoryRouter
            initialEntries={[
                `/calendar?view=month&date=2026-09-01&block=${BLOCK_UID}`,
            ]}
        >
            <Controls />
            <Calendar />
        </MemoryRouter>
    );
    expect(
        await screen.findByTestId(`calendar-event-${BLOCK_UID}`)
    ).toBeVisible();
    expect(
        await screen.findByRole('dialog', { name: 'Edit schedule block' })
    ).toBeVisible();
    owner.mockReturnValue({
        uid: 'owner-b',
        timezone: 'Europe/Moscow',
        first_day_of_week: 1,
    });
    await user.click(
        screen.getByRole('button', { name: 'Reload as next owner' })
    );
    await waitFor(() => expect(contextMock).toHaveBeenCalledTimes(2));
    expect(
        screen.queryByTestId(`calendar-event-${BLOCK_UID}`)
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('dialog', { name: 'Edit schedule block' })
    ).not.toBeInTheDocument();
    await act(async () => {
        release(context({ blocks: [] }));
    });
});

it.each(['month', 'week', 'day'] as const)(
    'opens a %s block by keyboard and restores exact trigger focus',
    async (view) => {
        contextMock.mockResolvedValue(
            context({
                blocks: [
                    {
                        uid: BLOCK_UID,
                        task_uid: TASK_UID,
                        task: BLOCK_TASK,
                        kind: 'task',
                        start_at: '2026-09-01T06:30:00Z',
                        end_at: '2026-09-01T07:15:00Z',
                        state: 'scheduled',
                        lock_policy: 'protected',
                        notification_mode: 'default',
                        outcome: null,
                        version: 3,
                    },
                ],
            })
        );
        const user = userEvent.setup();
        render(
            <MemoryRouter
                initialEntries={[`/calendar?view=${view}&date=2026-09-01`]}
            >
                <Calendar />
            </MemoryRouter>
        );
        const event = await screen.findByTestId(`calendar-event-${BLOCK_UID}`);
        event.focus();
        await user.keyboard('{Enter}');
        await screen.findByRole('dialog', {
            name: 'Edit schedule block',
        });
        const close = screen.getByRole('button', {
            name: 'Close block editor',
        });
        await waitFor(() => expect(close).toHaveFocus());
        await user.click(close);
        await waitFor(() => expect(event).toHaveFocus());
    }
);

it('hides cancelled blocks by default and reveals them only on request', async () => {
    contextMock.mockResolvedValue(
        context({
            blocks: [
                {
                    uid: BLOCK_UID,
                    task_uid: TASK_UID,
                    task: BLOCK_TASK,
                    kind: 'task',
                    start_at: '2026-09-01T06:30:00Z',
                    end_at: '2026-09-01T07:15:00Z',
                    state: 'cancelled',
                    lock_policy: 'protected',
                    notification_mode: 'default',
                    outcome: null,
                    version: 3,
                },
            ],
        })
    );
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/calendar?view=month&date=2026-09-01']}>
            <Calendar />
        </MemoryRouter>
    );
    await waitFor(() => expect(contextMock).toHaveBeenCalled());
    expect(
        screen.queryByTestId(`calendar-event-${BLOCK_UID}`)
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Show cancelled' }));
    expect(
        await screen.findByTestId(`calendar-event-${BLOCK_UID}`)
    ).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: 'Show cancelled' }));
    expect(
        screen.queryByTestId(`calendar-event-${BLOCK_UID}`)
    ).not.toBeInTheDocument();
});

it('keeps a cancelled block off the grid while allowing an exact deep link to its details', async () => {
    contextMock.mockResolvedValue(
        context({
            blocks: [
                {
                    uid: BLOCK_UID,
                    task_uid: TASK_UID,
                    task: BLOCK_TASK,
                    kind: 'task',
                    start_at: '2026-09-01T06:30:00Z',
                    end_at: '2026-09-01T07:15:00Z',
                    state: 'cancelled',
                    lock_policy: 'protected',
                    notification_mode: 'default',
                    outcome: null,
                    version: 3,
                },
            ],
        })
    );
    render(
        <MemoryRouter
            initialEntries={[
                `/calendar?view=month&date=2026-09-01&block=${BLOCK_UID}`,
            ]}
        >
            <Calendar />
        </MemoryRouter>
    );
    expect(
        await screen.findByRole('dialog', { name: 'Edit schedule block' })
    ).toBeVisible();
    expect(
        screen.queryByTestId(`calendar-event-${BLOCK_UID}`)
    ).not.toBeInTheDocument();
});

it('normalizes an invalid same-route view to month before loading', async () => {
    contextMock.mockResolvedValue(context({}));
    const Controls = () => {
        const navigate = useNavigate();
        const location = useLocation();
        return (
            <>
                <button
                    onClick={() =>
                        navigate('/calendar?view=invalid&date=2026-09-02')
                    }
                >
                    Invalid route
                </button>
                <output data-testid="calendar-location">
                    {location.search}
                </output>
            </>
        );
    };
    const user = userEvent.setup();
    render(
        <MemoryRouter initialEntries={['/calendar?view=week&date=2026-09-02']}>
            <Controls />
            <Calendar />
        </MemoryRouter>
    );
    await waitFor(() => expect(contextMock).toHaveBeenCalled());
    contextMock.mockClear();
    await user.click(screen.getByRole('button', { name: 'Invalid route' }));
    await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute(
            'aria-pressed',
            'true'
        )
    );
    await waitFor(() =>
        expect(contextMock).toHaveBeenLastCalledWith(
            { from: '2026-08-31', to: '2026-10-04', includeArchived: false },
            OWNER_UID
        )
    );
    await waitFor(() =>
        expect(screen.getByTestId('calendar-location')).toHaveTextContent(
            'view=month&date=2026-09-02'
        )
    );
});

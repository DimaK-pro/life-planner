import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { deserialize, serialize } from 'node:v8';
import StrategyPage from '../StrategyPage';
import LifePlannerPlanningTab from '../../Profile/tabs/LifePlannerPlanningTab';
import { nearestActionBlock } from '../GoalTrace';
import ProductionRhythmEditor, {
    effectiveRhythmForDate,
    rhythmOperation,
    type RhythmEditorProps,
} from '../../PlannerSettings/RhythmEditor';
import {
    PlannerHttpError,
    applyPlannerChanges,
    getPlannerContext,
    previewPlannerChanges,
} from '../../../utils/plannerService';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import { getCurrentUser } from '../../../utils/userUtils';
import type {
    PlannerContextEnvelope,
    PlannerContextSettings,
} from '../../../entities/PlannerContext';
jest.mock('../../../utils/plannerService', () => {
    const actual = jest.requireActual('../../../utils/plannerService');
    return {
        ...actual,
        getPlannerContext: jest.fn(),
        previewPlannerChanges: jest.fn(),
        applyPlannerChanges: jest.fn(),
    };
});
jest.mock('../../../utils/userUtils', () => ({ getCurrentUser: jest.fn() }));
const contextMock = getPlannerContext as jest.MockedFunction<
        typeof getPlannerContext
    >,
    previewMock = previewPlannerChanges as jest.MockedFunction<
        typeof previewPlannerChanges
    >,
    applyMock = applyPlannerChanges as jest.MockedFunction<
        typeof applyPlannerChanges
    >,
    ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>,
    originalStructuredClone = globalThis.structuredClone;
const RhythmEditor: React.FC<RhythmEditorProps> = (props) => (
    <>
        <PreparedScopeRequestHost
            labels={props.impactLabels ?? {}}
            reload={async () => {
                await props.onCommitted();
            }}
        />
        <ProductionRhythmEditor {...props} />
    </>
);
const click = async (
    user: ReturnType<typeof userEvent.setup>,
    element: Element
) => {
    await act(async () => {
        await user.click(element);
        await Promise.resolve();
    });
};
const AREA_UID = '00000000-0000-4000-8000-000000002001',
    GOAL_1 = '00000000-0000-4000-8000-000000002002',
    GOAL_3 = '00000000-0000-4000-8000-000000002003',
    GOAL_5 = '00000000-0000-4000-8000-000000002004',
    GOAL_NONE = '00000000-0000-4000-8000-000000002005';
const PROJECT_UID = '00000000-0000-4000-8000-000000002006',
    TASK_UID = '00000000-0000-4000-8000-000000002007',
    BLOCK_UID = '00000000-0000-4000-8000-000000002008';
const settingsWithDatedMode = (): PlannerContextSettings => ({
    timezone: 'Europe/Moscow',
    etag: 'a'.repeat(64),
    life_planner: {
        agreements_note_uid: null,
        weekly_availability: {
            mon: [['09:00', '18:00']],
            tue: [],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
        },
        default_max_load_minutes: 480,
        today_override: {
            local_date: '2026-09-01',
            windows: [['09:00', '18:00']],
            max_load_minutes: 480,
            rhythm_override: [
                {
                    weekday: 'tue',
                    start_local: '09:00',
                    end_local: '10:00',
                    primary_area_uid: AREA_UID,
                },
            ],
        },
        weekly_rhythm: [],
        active_mode: {
            scope: 'dated_mode',
            starts_on: '2026-09-01',
            ends_on: '2026-09-07',
            rhythm_override: [],
        },
        area_balance_targets: {},
        goal_cadences: {},
    },
});
const goal = (uid: string, title: string, horizon: 1 | 3 | 5 | null) => ({
    uid,
    title,
    why: null,
    horizon: 'year' as const,
    strategy_horizon_years: horizon,
    target_date: null,
    area_uid: AREA_UID,
    color: null,
    status: 'active',
    scope_etag: 'd'.repeat(64),
    archived_at: null,
});
const strategyContext = (): PlannerContextEnvelope => ({
    contract_version: 1,
    from: '2026-09-01',
    to: '2027-09-01',
    context_etag: 'b'.repeat(64),
    etag: `"context:${'b'.repeat(64)}"`,
    settings: settingsWithDatedMode(),
    agreement: null,
    balance: { weeks: [] },
    virtual_containers: [],
    areas: [
        {
            uid: AREA_UID,
            name: 'Work',
            description: null,
            color: null,
            scope_etag: 'c'.repeat(64),
            archived_at: null,
        },
    ],
    goals: [
        goal(GOAL_1, 'One', 1),
        goal(GOAL_3, 'Launch studio', 3),
        goal(GOAL_5, 'Five', 5),
        goal(GOAL_NONE, 'Unconfirmed', null),
    ],
    projects: [
        {
            uid: PROJECT_UID,
            name: 'Studio launch',
            description: null,
            priority: null,
            due_date_at: null,
            area_uid: AREA_UID,
            goal_uid: GOAL_3,
            color: null,
            status: 'active',
            scope_etag: '2'.repeat(64),
            archived_at: null,
        },
    ],
    tasks: [
        {
            uid: TASK_UID,
            name: 'Prepare budget',
            state: 'open',
            priority: 0,
            due_date: null,
            defer_until: null,
            estimated_minutes: 30,
            archived_at: null,
            completed_at: null,
            parent_task_uid: null,
            project_uid: PROJECT_UID,
            project_inherited_from_task_uid: TASK_UID,
            goal_uid: GOAL_3,
            goal_inherited_from_task_uid: TASK_UID,
            area_uid: AREA_UID,
            area_inherited_from_task_uid: TASK_UID,
            tag_names: [],
            planner_revision: 1,
            etag: '3'.repeat(64),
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
                name: 'Prepare budget',
                state: 'open',
                archived_at: null,
                project_uid: PROJECT_UID,
                project_inherited_from_task_uid: TASK_UID,
                goal_uid: GOAL_3,
                goal_inherited_from_task_uid: TASK_UID,
                area_uid: AREA_UID,
                area_inherited_from_task_uid: TASK_UID,
            },
            kind: 'task',
            start_at: '2026-09-01T06:00:00.000Z',
            end_at: '2026-09-01T06:30:00.000Z',
            state: 'scheduled',
            lock_policy: 'flexible',
            notification_mode: 'default',
            outcome: null,
            version: 1,
        },
    ],
    warnings: [],
});
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
afterAll(() => {
    globalThis.structuredClone = originalStructuredClone;
});
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.clearAllMocks();
    ownerMock.mockReturnValue({
        uid: 'owner-1',
        timezone: 'Europe/Moscow',
    } as any);
});
afterEach(async () => {
    await act(async () => {
        cleanup();
        __resetPreparedScopeRequestsForTests();
        await Promise.resolve();
    });
});
it('groups strategy and traces the nearest ongoing or future action', () => {
    const context = strategyContext(),
        finished = {
            ...context.blocks[0],
            uid: '00000000-0000-4000-8000-000000002009',
            start_at: '2026-09-01T04:00:00.000Z',
            end_at: '2026-09-01T04:30:00.000Z',
        },
        ongoing = {
            ...context.blocks[0],
            uid: '00000000-0000-4000-8000-000000002010',
            start_at: '2026-09-01T05:30:00.000Z',
            end_at: '2026-09-01T06:30:00.000Z',
        },
        future = {
            ...context.blocks[0],
            uid: '00000000-0000-4000-8000-000000002011',
            start_at: '2026-09-01T07:00:00.000Z',
            end_at: '2026-09-01T07:30:00.000Z',
        };
    context.blocks = [finished, ongoing, future];
    expect(
        nearestActionBlock(
            context,
            context.goals[1],
            new Date('2026-09-01T06:00:00.000Z')
        )?.uid
    ).toBe(ongoing.uid);
    render(
        <MemoryRouter>
            <StrategyPage
                initialContext={context}
                now={new Date('2026-09-01T06:00:00.000Z')}
            />
        </MemoryRouter>
    );
    for (const heading of [
        '1 year',
        '3 years',
        '5 years',
        'Horizon not confirmed',
    ])
        expect(screen.getByRole('heading', { name: heading })).toBeVisible();
    for (const trace of [
        'One → No scheduled next action',
        'Five → No scheduled next action',
        'Unconfirmed → No scheduled next action',
    ])
        expect(screen.getByText(trace)).toBeVisible();
    expect(
        screen.getByText(
            'Launch studio → Studio launch → Prepare budget → Tue 08:30'
        )
    ).toBeVisible();
});
it('uses only the canonical effective Task goal for direct and inherited traces', () => {
    const direct = strategyContext();
    direct.tasks[0].goal_uid = GOAL_1;
    direct.blocks[0].task!.goal_uid = GOAL_1;
    expect(
        nearestActionBlock(
            direct,
            direct.goals[1],
            new Date('2026-09-01T05:00:00.000Z')
        )
    ).toBeUndefined();
    expect(
        nearestActionBlock(
            direct,
            direct.goals[0],
            new Date('2026-09-01T05:00:00.000Z')
        )?.uid
    ).toBe(BLOCK_UID);
    const inherited = strategyContext();
    inherited.projects[0].goal_uid = GOAL_1;
    inherited.tasks[0].goal_uid = GOAL_3;
    inherited.tasks[0].goal_inherited_from_task_uid = TASK_UID;
    inherited.blocks[0].task!.goal_uid = GOAL_3;
    inherited.blocks[0].task!.goal_inherited_from_task_uid = TASK_UID;
    expect(
        nearestActionBlock(
            inherited,
            inherited.goals[1],
            new Date('2026-09-01T05:00:00.000Z')
        )?.uid
    ).toBe(BLOCK_UID);
});
it('withholds late Strategy and Planning-tab context from a same-timezone replacement owner', async () => {
    const visible = render(
        <MemoryRouter>
            <StrategyPage
                initialContext={strategyContext()}
                now={new Date('2026-09-01T06:00:00.000Z')}
            />
        </MemoryRouter>
    );
    expect(
        screen.getByText(/^Launch studio → Studio launch → Prepare budget →/)
    ).toBeVisible();
    visible.unmount();
    let releaseStrategy!: (value: PlannerContextEnvelope) => void,
        releasePlanning!: (value: PlannerContextEnvelope) => void;
    contextMock
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    releaseStrategy = resolve;
                })
        )
        .mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    releasePlanning = resolve;
                })
        );
    const strategy = render(
        <MemoryRouter>
            <StrategyPage />
        </MemoryRouter>
    );
    await waitFor(() => expect(contextMock).toHaveBeenCalledTimes(1));
    ownerMock.mockReturnValue({
        uid: 'owner-2',
        timezone: 'Europe/Moscow',
    } as any);
    await act(async () => {
        releaseStrategy(strategyContext());
        await Promise.resolve();
    });
    expect(
        screen.queryByText(/^Launch studio → Studio launch → Prepare budget →/)
    ).not.toBeInTheDocument();
    strategy.unmount();
    ownerMock.mockReturnValue({
        uid: 'owner-1',
        timezone: 'Europe/Moscow',
    } as any);
    const planning = render(<LifePlannerPlanningTab isActive />);
    await waitFor(() => expect(contextMock).toHaveBeenCalledTimes(2));
    ownerMock.mockReturnValue({
        uid: 'owner-2',
        timezone: 'Europe/Moscow',
    } as any);
    await act(async () => {
        releasePlanning(strategyContext());
        await Promise.resolve();
    });
    expect(
        screen.queryByRole('heading', { name: 'Rhythm scope' })
    ).not.toBeInTheDocument();
    planning.unmount();
});
it('uses matching Today only when rhythm_override is present, then inclusive mode, then baseline, and filters every source to the owner weekday', () => {
    const settings = settingsWithDatedMode().life_planner,
        tuesday = {
            weekday: 'tue',
            start_local: '09:00',
            end_local: '10:00',
            primary_area_uid: AREA_UID,
        } as const,
        monday = { ...tuesday, weekday: 'mon' as const },
        mode = { ...settings.active_mode!, rhythm_override: [monday, tuesday] },
        todayWithoutRhythm = { ...settings.today_override! };
    delete todayWithoutRhythm.rhythm_override;
    expect(
        effectiveRhythmForDate(
            {
                ...settings,
                today_override: {
                    ...settings.today_override!,
                    rhythm_override: [monday, tuesday],
                },
            },
            '2026-09-01'
        )
    ).toEqual([tuesday]);
    expect(
        effectiveRhythmForDate(
            {
                ...settings,
                today_override: todayWithoutRhythm,
                active_mode: mode,
            },
            '2026-09-01'
        )
    ).toEqual([tuesday]);
    expect(
        effectiveRhythmForDate(
            {
                ...settings,
                today_override: { ...todayWithoutRhythm, rhythm_override: [] },
                active_mode: mode,
            },
            '2026-09-01'
        )
    ).toEqual([]);
    expect(
        effectiveRhythmForDate(
            {
                ...settings,
                today_override: {
                    ...settings.today_override!,
                    local_date: '2026-08-31',
                },
                active_mode: mode,
            },
            '2026-09-01'
        )
    ).toEqual([tuesday]);
    expect(
        effectiveRhythmForDate(
            {
                ...settings,
                today_override: null,
                active_mode: {
                    ...settings.active_mode!,
                    ends_on: '2026-08-31',
                },
                weekly_rhythm: [monday, tuesday],
            },
            '2026-09-01'
        )
    ).toEqual([tuesday]);
});
it('groups scope radios per editor instance and supports arrow-key selection', async () => {
    const user = userEvent.setup(),
        props = {
            settings: settingsWithDatedMode(),
            areas: [],
            now: new Date('2026-09-01T06:00:00.000Z'),
            onCommitted: jest.fn(),
        };
    render(
        <>
            <ProductionRhythmEditor {...props} />
            <ProductionRhythmEditor {...props} />
        </>
    );
    const today = screen.getAllByLabelText('Today only') as HTMLInputElement[],
        dated = screen.getAllByLabelText('Dated mode') as HTMLInputElement[],
        baseline = screen.getAllByLabelText('Baseline') as HTMLInputElement[];
    expect(today[0].name).toBe(dated[0].name);
    expect(dated[0].name).toBe(baseline[0].name);
    expect(today[0].name).not.toBe(today[1].name);
    await click(user, today[0]);
    await act(async () => {
        await user.keyboard('{ArrowRight}');
        await Promise.resolve();
    });
    expect(dated[0]).toBeChecked();
    expect(baseline[0]).not.toBeChecked();
    expect(baseline[1]).toBeChecked();
});
it('writes the real owner Today, preserves dated mode, and forwards protected choices', async () => {
    const user = userEvent.setup(),
        settings = settingsWithDatedMode();
    settings.life_planner.today_override = {
        ...settings.life_planner.today_override!,
        local_date: '2026-09-01',
        confirmed_at: '2026-09-01T05:00:00.000Z',
    };
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: '4'.repeat(64),
        impact_hash: null,
        protected_options: {
            sacrifice: { expected_version: 2, choices: ['keep', 'cancel'] },
        },
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000002013',
        context_etag: null,
        effects: [],
    });
    render(
        <RhythmEditor
            settings={settings}
            areas={[
                {
                    uid: AREA_UID,
                    name: 'Work',
                    description: null,
                    color: null,
                    archived_at: null,
                    scope_etag: 'b'.repeat(64),
                },
                {
                    uid: '00000000-0000-4000-8000-000000002012',
                    name: 'Archived',
                    description: null,
                    color: null,
                    archived_at: '2026-08-01T00:00:00.000Z',
                    scope_etag: 'c'.repeat(64),
                },
            ]}
            impactLabels={{ sacrifice: 'Sacrifice · Tue 18:00 · protected' }}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={jest.fn()}
        />
    );
    await click(user, screen.getByLabelText('Today only'));
    expect(screen.getByText('2026-09-01')).toBeVisible();
    expect(
        screen.queryByRole('option', { name: 'Archived' })
    ).not.toBeInTheDocument();
    await click(user, screen.getByRole('button', { name: 'Preview rhythm' }));
    const op = previewMock.mock.calls[0][0].changes[0];
    expect(op.type).toBe('day_constraints');
    if (op.type !== 'day_constraints')
        throw new Error('expected day_constraints');
    expect(op.today_override?.rhythm_override).toBeDefined();
    expect(op.today_override?.local_date).toBe('2026-09-01');
    expect(op.today_override).not.toHaveProperty('confirmed_at');
    expect(op).not.toHaveProperty('active_mode');
    await click(
        user,
        screen.getByLabelText('Keep Sacrifice · Tue 18:00 · protected')
    );
    await click(user, screen.getByRole('button', { name: 'Apply changes' }));
    expect(applyMock).toHaveBeenCalledWith(
        expect.objectContaining({ protectedChoices: { sacrifice: 'keep' } }),
        'owner-1'
    );
});
it('does not publish a completed rhythm reload after the route owner changes', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: '4'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockResolvedValue({
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-00000000201b',
        context_etag: null,
        effects: [],
    });
    let release!: (value: void) => void;
    const committed = jest.fn(
        () =>
            new Promise<void>((resolve) => {
                release = resolve;
            })
    );
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={committed}
        />
    );
    await click(
        userEvent.setup(),
        screen.getByRole('button', { name: 'Preview rhythm' })
    );
    await click(
        userEvent.setup(),
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() => expect(committed).toHaveBeenCalledTimes(1));
    ownerMock.mockReturnValue({
        uid: 'owner-2',
        timezone: 'Europe/Moscow',
    } as any);
    await act(async () => {
        release();
    });
    expect(
        screen.queryByText(
            'Planning settings changed. Fresh values loaded; preview again.'
        )
    ).not.toBeInTheDocument();
});
it('catches invalid editor input instead of rejecting the click handler', async () => {
    const user = userEvent.setup();
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={jest.fn()}
        />
    );
    await click(
        user,
        screen.getByRole('button', { name: 'Add rhythm window' })
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
        'Choose an active Area'
    );
    expect(previewMock).not.toHaveBeenCalled();
});
it('locks rhythm edits when authoritative conflict reload fails', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline'));
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: '4'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockRejectedValue(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={reload}
        />
    );
    await click(user, screen.getByRole('button', { name: 'Preview rhythm' }));
    await click(
        user,
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(
        await screen.findByText(/authoritative reload failed: offline/)
    ).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Preview rhythm' })
    ).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
});
it('destroys a conflicting rhythm preview and reloads canonical settings before another preview', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockResolvedValue(undefined);
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'CONTEXT_CHANGED', 'changed')
    );
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={reload}
        />
    );
    await click(user, screen.getByRole('button', { name: 'Preview rhythm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'Planning settings changed. Fresh values loaded; preview again.'
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(applyMock).not.toHaveBeenCalled();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
});
it('locks rhythm edits when a preview-conflict reload fails', async () => {
    const user = userEvent.setup(),
        reload = jest.fn().mockRejectedValue(new Error('offline'));
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'STALE_VERSION', 'stale')
    );
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={reload}
        />
    );
    await click(user, screen.getByRole('button', { name: 'Preview rhythm' }));
    expect(
        await screen.findByText(/authoritative reload failed: offline/)
    ).toBeVisible();
    expect(
        screen.getByRole('button', { name: 'Preview rhythm' })
    ).toBeDisabled();
    expect(
        screen.getByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
});
it('coalesces same-turn rhythm preview and apply activations', async () => {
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
    const committed = jest.fn().mockResolvedValue(undefined);
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[
                {
                    uid: AREA_UID,
                    name: 'Work',
                    description: null,
                    color: null,
                    archived_at: null,
                    scope_etag: 'b'.repeat(64),
                },
            ]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={committed}
        />
    );
    const preview = screen.getByRole('button', { name: 'Preview rhythm' });
    act(() => {
        preview.click();
        preview.click();
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
    await act(async () =>
        releasePreview({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: '4'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        })
    );
    const apply = await screen.findByRole('button', { name: 'Apply changes' });
    act(() => {
        apply.click();
        apply.click();
    });
    expect(applyMock).toHaveBeenCalledTimes(1);
    await act(async () =>
        releaseApply({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000002019',
            context_etag: null,
            effects: [],
        })
    );
    expect(committed).toHaveBeenCalledTimes(1);
});
it('retains a late rhythm preview across a route and host remount', async () => {
    let release!: (value: any) => void;
    previewMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const first = render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={jest.fn()}
        />
    );
    await click(
        userEvent.setup(),
        screen.getByRole('button', { name: 'Preview rhythm' })
    );
    first.unmount();
    await act(async () =>
        release({
            summary: { operation_count: 1, effect_count: 1 },
            preview_hash: '4'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        })
    );
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={jest.fn()}
        />
    );
    expect(
        await screen.findByRole('dialog', { name: 'Confirm planner changes' })
    ).toBeVisible();
    expect(applyMock).not.toHaveBeenCalled();
});
it('retains a late committed rhythm across a full remount and reloads through the fresh host without reapply', async () => {
    let releaseApply!: (value: any) => void;
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: '4'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releaseApply = resolve;
            })
    );
    const firstReload = jest.fn(),
        first = render(
            <RhythmEditor
                settings={settingsWithDatedMode()}
                areas={[]}
                now={new Date('2026-09-01T06:00:00.000Z')}
                onCommitted={firstReload}
            />
        );
    await click(
        userEvent.setup(),
        screen.getByRole('button', { name: 'Preview rhythm' })
    );
    await click(
        userEvent.setup(),
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    first.unmount();
    await act(async () =>
        releaseApply({
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-00000000201a',
            context_etag: null,
            effects: [],
        })
    );
    const freshReload = jest.fn().mockResolvedValue(undefined);
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={freshReload}
        />
    );
    await click(
        userEvent.setup(),
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(firstReload).not.toHaveBeenCalled();
    expect(freshReload).toHaveBeenCalledTimes(1);
});
it('treats an Apply-time rhythm 422 as definitive and never exposes exact replay', async () => {
    previewMock.mockResolvedValue({
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: '4'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'VALIDATION_FAILED', 'invalid rhythm')
    );
    render(
        <RhythmEditor
            settings={settingsWithDatedMode()}
            areas={[]}
            now={new Date('2026-09-01T06:00:00.000Z')}
            onCommitted={jest.fn()}
        />
    );
    await click(
        userEvent.setup(),
        screen.getByRole('button', { name: 'Preview rhythm' })
    );
    await click(
        userEvent.setup(),
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
        'invalid rhythm'
    );
    expect(
        screen.queryByRole('button', { name: /Retry exact/i })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
});
it('encodes clear scopes without conflating absent Today rhythm with explicit empty rhythm', () => {
    const planner = settingsWithDatedMode().life_planner,
        draft = {
            todayOverride: {
                local_date: '2026-09-01',
                windows: [['09:00', '18:00']] as Array<[string, string]>,
                max_load_minutes: 480,
                rhythm_override: planner.today_override!.rhythm_override,
            },
            activeMode: planner.active_mode!,
            weeklyRhythm: planner.weekly_rhythm,
        };
    expect(
        rhythmOperation('dated_mode', draft, 'a'.repeat(64), 'clear_scope')
    ).toEqual({
        type: 'planning_settings',
        expected_settings_etag: 'a'.repeat(64),
        active_mode: null,
    });
    expect(
        rhythmOperation('baseline', draft, 'a'.repeat(64), 'clear_scope')
    ).toEqual({
        type: 'planning_settings',
        expected_settings_etag: 'a'.repeat(64),
        weekly_rhythm: [],
    });
    const remove = rhythmOperation(
        'today',
        draft,
        'a'.repeat(64),
        'remove_today_rhythm'
    );
    expect(remove).toEqual({
        type: 'day_constraints',
        expected_settings_etag: 'a'.repeat(64),
        today_override: {
            local_date: '2026-09-01',
            windows: [['09:00', '18:00']],
            max_load_minutes: 480,
        },
    });
    expect(
        rhythmOperation('today', draft, 'a'.repeat(64), 'clear_scope')
    ).toEqual({
        type: 'day_constraints',
        expected_settings_etag: 'a'.repeat(64),
        today_override: null,
    });
});

it('opens a read-only goal sheet with real project, task and goal routes', async () => {
    const user = userEvent.setup();
    const context = strategyContext();
    const direct = {
        ...context.tasks[0],
        uid: 'direct',
        project_uid: null,
        name: 'Direct task',
    };
    context.tasks.push(direct, {
        ...direct,
        uid: 'archived',
        name: 'Old task',
        archived_at: '2025-01-01',
    });
    const originalShow = HTMLDialogElement.prototype.showModal;
    const originalClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = function () {
        this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new Event('close'));
    };
    try {
        render(
            <MemoryRouter>
                <StrategyPage
                    initialContext={context}
                    now={new Date('2026-09-01T06:00:00.000Z')}
                />
            </MemoryRouter>
        );
        expect(screen.getByRole('link', { name: 'All goals' })).toHaveAttribute(
            'href',
            '/goals'
        );
        await click(
            user,
            screen.getByRole('button', { name: 'Launch studio Now' })
        );
        expect(
            screen.getByRole('dialog', { name: 'Launch studio' })
        ).toBeVisible();
        expect(
            screen.getByRole('link', { name: 'Studio launch' })
        ).toHaveAttribute('href', `/project/${PROJECT_UID}-studio-launch`);
        expect(
            screen.getByRole('link', { name: /Prepare budget/ })
        ).toHaveAttribute('href', `/task/${TASK_UID}`);
        expect(
            screen.getByRole('link', { name: /Direct task/ })
        ).toHaveAttribute('href', '/task/direct');
        expect(screen.queryByText('Old task')).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open goal' })).toHaveAttribute(
            'href',
            `/goal/${GOAL_3}-launch-studio`
        );
        await click(user, screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(contextMock).not.toHaveBeenCalled();
        expect(previewMock).not.toHaveBeenCalled();
        expect(applyMock).not.toHaveBeenCalled();
    } finally {
        HTMLDialogElement.prototype.showModal = originalShow;
        HTMLDialogElement.prototype.close = originalClose;
    }
});
it('does not highlight a completed task, a resolved interval or a cancelled block', () => {
    const ctx = strategyContext();
    const nearest = () =>
        nearestActionBlock(ctx, ctx.goals[1], new Date('2026-09-01T06:10:00Z'));
    ctx.blocks[0].state = 'cancelled';
    expect(nearest()).toBeUndefined();
    ctx.blocks[0].state = 'scheduled';
    ctx.blocks[0].outcome = 'not_done';
    expect(nearest()).toBeUndefined();
    ctx.blocks[0].outcome = null;
    ctx.tasks[0].state = 'done';
    expect(nearest()).toBeUndefined();
});

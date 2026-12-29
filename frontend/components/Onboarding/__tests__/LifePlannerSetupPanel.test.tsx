import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import React from 'react';
import fs from 'fs';
import TasksToday from '../../Task/TasksToday';
import * as authUtils from '../../../utils/authUtils';
import { useStore } from '../../../store/useStore';
import { ownerLocalDate } from '../../../utils/ownerTime';
import path from 'path';
import ts from 'typescript';
import { MemoryRouter } from 'react-router-dom';
import { deserialize, serialize } from 'v8';
import {
    act,
    render as rtlRender,
    screen,
    waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LifePlannerSetupPanel from '../LifePlannerSetupPanel';
import {
    getPlannerContext,
    applyPlannerChanges,
    previewPlannerChanges,
    PlannerHttpError,
} from '../../../utils/plannerService';
import type { PlannerContextEnvelope } from '../../../entities/PlannerContext';
jest.mock('../../../utils/plannerService', () => {
    const actual = jest.requireActual('../../../utils/plannerService');
    return {
        ...actual,
        previewPlannerChanges: jest.fn(),
        applyPlannerChanges: jest.fn(),
        getPlannerContext: jest.fn(),
    };
});
jest.mock('../../Task/TaskList', () => ({
    __esModule: true,
    default: ({ tasks }: { tasks: Array<{ uid: string; name: string }> }) => (
        <div>
            {tasks.map((task) => (
                <span key={task.uid}>{task.name}</span>
            ))}
        </div>
    ),
}));
jest.mock('../../Task/TodayPlan', () => ({
    __esModule: true,
    default: () => null,
}));
jest.mock('../../Task/NextTaskSuggestion', () => ({
    __esModule: true,
    default: () => null,
}));
const contextMock = getPlannerContext as jest.MockedFunction<
    typeof getPlannerContext
>;
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
const response = (value: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => value,
    text: async () => JSON.stringify(value),
});
const freshDayContext = () => {
    const value = readyContext(),
        day = new Date().toISOString().slice(0, 10);
    return {
        ...value,
        from: day,
        to: day,
        settings: {
            ...value.settings,
            life_planner: {
                ...value.settings.life_planner,
                today_override: {
                    ...value.settings.life_planner.today_override!,
                    local_date: day,
                },
            },
        },
    };
};
const action = {
    click: async (element: Element) => {
        await act(async () => {
            await userEvent.click(element);
        });
    },
    type: async (element: Element, text: string) => {
        await act(async () => {
            await userEvent.type(element, text);
        });
    },
    selectOptions: async (element: Element, value: string) => {
        await act(async () => {
            await userEvent.selectOptions(element, value);
        });
    },
};
const previewMock = previewPlannerChanges as jest.MockedFunction<
    typeof previewPlannerChanges
>;
const applyMock = applyPlannerChanges as jest.MockedFunction<
    typeof applyPlannerChanges
>;
const context = (
    overrides: Partial<PlannerContextEnvelope> = {}
): PlannerContextEnvelope => ({
    contract_version: 1,
    from: '2026-08-31',
    to: '2026-09-06',
    context_etag: 'c'.repeat(64),
    etag: `"context:${'c'.repeat(64)}"`,
    tasks: [],
    blocks: [],
    virtual_containers: [],
    areas: [],
    goals: [],
    projects: [],
    balance: { weeks: [] },
    warnings: [],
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
    ...overrides,
});
const readyContext = (): PlannerContextEnvelope => {
    const base = context();
    return {
        ...base,
        agreement: {
            uid: '00000000-0000-4000-8000-000000000703',
            content: 'Protect family dinner.',
            etag: 'f'.repeat(64),
        },
        settings: {
            ...base.settings,
            life_planner: {
                ...base.settings.life_planner,
                agreements_note_uid: '00000000-0000-4000-8000-000000000703',
                weekly_availability: {
                    ...base.settings.life_planner.weekly_availability,
                    mon: [['09:00', '18:00']],
                },
                default_max_load_minutes: 360,
                today_override: {
                    local_date: '2026-09-01',
                    windows: [['09:00', '18:00']],
                    max_load_minutes: 360,
                },
            },
        },
    };
};
const committedContext = (current: PlannerContextEnvelope) => {
    const exact = applyMock.mock.calls[0][0],
        day = exact.changes.find(
            (row) => row.type === 'day_constraints'
        ) as Extract<
            (typeof exact.changes)[number],
            { type: 'day_constraints' }
        >;
    return {
        ...current,
        context_etag: '9'.repeat(64),
        etag: `"context:${'9'.repeat(64)}"`,
        agreement: { ...current.agreement!, etag: '8'.repeat(64) },
        settings: {
            ...current.settings,
            timezone: day.timezone!,
            etag: '7'.repeat(64),
            life_planner: {
                ...current.settings.life_planner,
                weekly_availability: day.weekly_availability as any,
                default_max_load_minutes: day.default_max_load_minutes!,
                today_override: {
                    ...day.today_override!,
                    confirmed_at: new Date().toISOString(),
                },
            },
        },
    };
};
const render = (element: React.ReactElement) =>
    rtlRender(
        <MemoryRouter>
            <LifecycleTestBoundary>{element}</LifecycleTestBoundary>
        </MemoryRouter>
    );
let ownerSequence = 0;
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    previewMock.mockReset();
    applyMock.mockReset();
    contextMock.mockReset().mockImplementation(async () => freshDayContext());
    fetchMock.mockReset().mockImplementation(async (url: unknown) =>
        response(
            String(url).includes('/projects')
                ? { projects: [] }
                : {
                      tasks: [],
                      tasks_today_plan: [],
                      tasks_due_today: [],
                      tasks_overdue: [],
                      suggested_tasks: [],
                      tasks_completed_today: [],
                  }
        )
    );
    useStore.getState().tasksStore.setTasks([]);
    localStorage.setItem(
        'currentUser',
        JSON.stringify({
            uid: `setup-owner-${++ownerSequence}`,
            timezone: 'UTC',
        })
    );
    jest.spyOn(crypto, 'randomUUID').mockReturnValue(
        '00000000-0000-4000-8000-000000000702'
    );
    previewMock.mockResolvedValue({
        summary: { operation_count: 2, effect_count: 2 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {},
        normalized_effects: [],
    });
    applyMock.mockImplementation(async (input) => {
        const day = input.changes.find(
            (row) => row.type === 'day_constraints'
        ) as Extract<
            (typeof input.changes)[number],
            { type: 'day_constraints' }
        >;
        const note = input.changes.find(
            (row) =>
                row.type === 'agreement_update' ||
                row.type === 'agreement_ensure'
        ) as Extract<
            (typeof input.changes)[number],
            { type: 'agreement_update' | 'agreement_ensure' }
        >;
        const life = {
            ...readyContext().settings.life_planner,
            weekly_availability: day.weekly_availability,
            default_max_load_minutes: day.default_max_load_minutes,
            today_override: day.today_override,
            agreements_note_uid: note.note_uid,
        };
        return {
            contract_version: 1,
            request_id: input.idempotencyKey,
            context_etag: '9'.repeat(64),
            effects: [
                {
                    type: 'settings_replace',
                    target_type: 'settings',
                    uid: JSON.parse(localStorage.getItem('currentUser')!).uid,
                    expected_etag: day.expected_settings_etag,
                    before: {
                        ownerUid: JSON.parse(
                            localStorage.getItem('currentUser')!
                        ).uid,
                        timezone: JSON.parse(
                            localStorage.getItem('currentUser')!
                        ).timezone,
                        lifePlanner: readyContext().settings.life_planner,
                    },
                    after: {
                        timezone: day.timezone,
                        lifePlanner: life,
                        confirmed_at: '2026-09-01T08:00:00.000Z',
                    },
                },
                {
                    type: note.type,
                    target_type: 'agreement',
                    uid: note.note_uid,
                    ...(note.type === 'agreement_update'
                        ? { expected_etag: note.expected_note_etag }
                        : { expected_absent: true }),
                    before:
                        note.type === 'agreement_update'
                            ? { ...readyContext().agreement }
                            : null,
                    after: {
                        uid: note.note_uid,
                        title: 'Life Planner agreements',
                        content:
                            note.type === 'agreement_update'
                                ? note.content
                                : note.initial_content,
                        pin_to_sidebar: true,
                        etag: '8'.repeat(64),
                    },
                },
            ],
        };
    });
});

it('cannot finish before all first-day facts are previewed', async () => {
    const current = context({ from: '2026-08-30', to: '2026-09-05' });
    render(
        <LifePlannerSetupPanel
            now={new Date('2026-08-30T21:30:00.000Z')}
            context={current}
            onComplete={jest.fn().mockResolvedValue({
                ...current,
                agreement: {
                    uid: '00000000-0000-4000-8000-000000000701',
                    content: 'Family dinner stays protected.',
                    etag: 'f'.repeat(64),
                },
                settings: {
                    ...current.settings,
                    timezone: 'Europe/Moscow',
                    life_planner: {
                        ...current.settings.life_planner,
                        agreements_note_uid:
                            '00000000-0000-4000-8000-000000000701',
                        default_max_load_minutes: 360,
                        weekly_availability: {
                            ...current.settings.life_planner
                                .weekly_availability,
                            mon: [['09:00', '18:00']],
                        },
                        today_override: {
                            local_date: '2026-08-31',
                            windows: [['09:00', '18:00']],
                            max_load_minutes: 360,
                        },
                    },
                },
            })}
        />
    );
    expect(
        screen.getByRole('button', { name: 'Preview first day' })
    ).toBeDisabled();
    await action.selectOptions(
        screen.getByLabelText('Timezone'),
        'Europe/Moscow'
    );
    await action.type(screen.getByLabelText('Monday start'), '09:00');
    await action.type(screen.getByLabelText('Monday end'), '18:00');
    await action.type(
        screen.getByLabelText('Maximum planned minutes per day'),
        '360'
    );
    await action.click(screen.getByLabelText('Use normal hours today'));
    await action.type(
        screen.getByLabelText('Life Planner agreements'),
        'Family dinner stays protected.'
    );
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    expect(previewMock).toHaveBeenCalledWith(
        expect.objectContaining({
            changes: [
                expect.objectContaining({
                    type: 'day_constraints',
                    timezone: 'Europe/Moscow',
                    default_max_load_minutes: 360,
                    today_override: expect.objectContaining({
                        local_date: '2026-08-31',
                        windows: [['09:00', '18:00']],
                    }),
                }),
                expect.objectContaining({
                    type: 'agreement_ensure',
                    expected_pointer_absent: true,
                }),
            ],
        })
    );
});
it('claims a same-turn first-day preview before React busy state renders', async () => {
    let release!: (value: any) => void;
    previewMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    render(
        <LifePlannerSetupPanel
            now={new Date('2026-09-01T08:00:00.000Z')}
            context={readyContext()}
            onComplete={jest.fn()}
        />
    );
    const preview = screen.getByRole('button', { name: 'Preview first day' });
    act(() => {
        preview.click();
        preview.click();
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
    await act(async () => {
        release({
            summary: { operation_count: 2, effect_count: 2 },
            preview_hash: 'b'.repeat(64),
            impact_hash: null,
            protected_options: {},
            normalized_effects: [],
        });
    });
    expect(await screen.findByRole('dialog')).toBeVisible();
});
it('claims a same-turn explicit first-day reload', async () => {
    let release!: (value: PlannerContextEnvelope) => void;
    const current = readyContext(),
        onComplete = jest
            .fn()
            .mockRejectedValueOnce(new Error('owner offline'))
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    })
            );
    render(
        <LifePlannerSetupPanel
            now={new Date('2026-09-01T08:00:00.000Z')}
            context={current}
            onComplete={onComplete}
        />
    );
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    const reload = await screen.findByRole('button', {
        name: 'Reload planner data',
    });
    act(() => {
        reload.click();
        reload.click();
    });
    expect(onComplete).toHaveBeenCalledTimes(2);
    await act(async () => {
        release({
            ...current,
            context_etag: '9'.repeat(64),
            etag: `"context:${'9'.repeat(64)}"`,
            agreement: { ...current.agreement!, etag: '8'.repeat(64) },
            settings: {
                ...current.settings,
                etag: '7'.repeat(64),
                life_planner: {
                    ...current.settings.life_planner,
                    today_override: {
                        ...current.settings.life_planner.today_override!,
                        confirmed_at: '2026-09-01T08:00:00.000Z',
                    },
                },
            },
        });
    });
});
it('generates a Today context loader sealed to the route owner UID before and after the request', () => {
    const source = fs.readFileSync(
        path.resolve(__dirname, '../../Task/TasksToday.tsx'),
        'utf8'
    );
    const file = ts.createSourceFile(
            'TasksToday.tsx',
            source,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TSX
        ),
        nodes: ts.Node[] = [],
        compact = (node: ts.Node) => node.getText(file).replace(/\s+/g, ''),
        visit = (node: ts.Node) => {
            nodes.push(node);
            ts.forEachChild(node, visit);
        },
        hasExactNode = (text: string) =>
            nodes.some((node) => compact(node) === text);
    visit(file);

    expect(
        hasExactNode(
            'plannerContextOwnerUid=useRef<string|null>(getCurrentUser()?.uid??null)'
        )
    ).toBe(true);
    expect(
        hasExactNode(
            'if(plannerContextOwnerUid.current===null)plannerContextOwnerUid.current=ownerUid;'
        )
    ).toBe(true);
    expect(
        hasExactNode(
            'plannerContextOwnerUid.current===ownerUid&&getCurrentUser()?.uid===ownerUid&&getCurrentUser()?.timezone===owner?.timezone'
        )
    ).toBe(true);
    expect(
        nodes.some(
            (node) =>
                ts.isArrowFunction(node) &&
                compact(node.body) ===
                    'plannerContextOwnerUid.current===ownerUid&&getCurrentUser()?.uid===ownerUid'
        )
    ).toBe(false);

    const ownerChangedGuards = nodes.filter(
            (node): node is ts.IfStatement =>
                ts.isIfStatement(node) &&
                compact(node) ===
                    "if(!sameOwner())thrownewError('PLANNER_CONTEXT_OWNER_CHANGED');"
        ),
        plannerRequest = nodes.find(
            (node): node is ts.VariableDeclaration =>
                ts.isVariableDeclaration(node) &&
                compact(node).startsWith('next=awaitgetPlannerContext(')
        );
    expect(ownerChangedGuards).toHaveLength(2);
    expect(plannerRequest).toBeDefined();
    expect(nodes.indexOf(ownerChangedGuards[1])).toBeGreaterThan(
        nodes.indexOf(plannerRequest!)
    );
    expect(
        hasExactNode(
            'plannerContextMounted.current&&request===plannerContextGeneration.current&&sameOwner()'
        )
    ).toBe(true);
});

describe('real Today first-day integration', () => {
    it('hides already loaded owner context and native Tasks when the same route rerenders for another owner', async () => {
        const loaded = freshDayContext();
        loaded.settings.life_planner.today_override = null;
        loaded.agreement!.content = 'Owner A private agreement';
        contextMock.mockResolvedValue(loaded);
        const task = {
            uid: 'owner-a-private-task',
            name: 'Owner A private task',
            status: 'open',
            completed_at: null,
        };
        fetchMock.mockImplementation(async (url: unknown) =>
            response(
                String(url).includes('/tasks?')
                    ? { tasks: [task], tasks_due_today: [task] }
                    : { projects: [] }
            )
        );
        const view = () => (
            <MemoryRouter initialEntries={['/today?setup=1']}>
                <LifecycleTestBoundary>
                    <TasksToday />
                </LifecycleTestBoundary>
            </MemoryRouter>
        );
        const mounted = rtlRender(view());
        expect(
            await screen.findByDisplayValue('Owner A private agreement')
        ).toBeVisible();
        expect(await screen.findByText('Owner A private task')).toBeVisible();
        localStorage.setItem(
            'currentUser',
            JSON.stringify({ uid: 'loaded-replacement-owner', timezone: 'UTC' })
        );
        mounted.rerender(view());
        expect(
            screen.queryByDisplayValue('Owner A private agreement')
        ).not.toBeInTheDocument();
        expect(
            screen.queryByText('Owner A private task')
        ).not.toBeInTheDocument();
        expect(
            screen.queryByRole('button', { name: 'Preview first day' })
        ).not.toBeInTheDocument();
        expect(previewMock).not.toHaveBeenCalled();
        expect(applyMock).not.toHaveBeenCalled();
        expect(contextMock).toHaveBeenCalledTimes(1);
    });
    it('claims one same-turn explicit planner context reload', async () => {
        let release!: (value: PlannerContextEnvelope) => void;
        contextMock
            .mockRejectedValueOnce(new Error('context offline'))
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    })
            );
        render(<TasksToday />);
        const reload = await screen.findByRole('button', {
            name: 'Reload planner context',
        });
        act(() => {
            reload.click();
            reload.click();
        });
        expect(contextMock).toHaveBeenCalledTimes(2);
        await act(async () => {
            release(freshDayContext());
        });
    });
    it.each(['uid', 'timezone'] as const)(
        'rejects a pending context after current owner %s changes',
        async (field) => {
            let release!: (value: PlannerContextEnvelope) => void;
            contextMock.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    })
            );
            render(<TasksToday />);
            await waitFor(() => expect(contextMock).toHaveBeenCalledTimes(1));
            const user = JSON.parse(localStorage.getItem('currentUser')!);
            localStorage.setItem(
                'currentUser',
                JSON.stringify({
                    ...user,
                    [field]:
                        field === 'uid'
                            ? 'replacement-setup-owner'
                            : 'America/New_York',
                })
            );
            const incoming = freshDayContext();
            incoming.settings.life_planner.weekly_availability = {
                mon: [],
                tue: [],
                wed: [],
                thu: [],
                fri: [],
                sat: [],
                sun: [],
            };
            incoming.agreement = {
                ...incoming.agreement!,
                content: 'Prior owner private agreements',
            };
            await act(async () => {
                release(incoming);
            });
            expect(
                screen.queryByDisplayValue('Prior owner private agreements')
            ).not.toBeInTheDocument();
        }
    );
    it('reads native Today Tasks without the hard-redirecting auth helper on401', async () => {
        const auth = jest.spyOn(authUtils, 'handleAuthResponse');
        fetchMock.mockImplementation(async (url: unknown) =>
            response(
                String(url).includes('/projects')
                    ? { projects: [] }
                    : { error: 'expired' },
                String(url).includes('/tasks') ? 401 : 200
            )
        );
        render(<TasksToday />);
        await waitFor(() =>
            expect(screen.queryByText('Loading today…')).not.toBeInTheDocument()
        );
        expect(auth).not.toHaveBeenCalled();
        expect(
            fetchMock.mock.calls.some(([url]) =>
                String(url).includes('/tasks/metrics')
            )
        ).toBe(false);
    });
});
it('never rebinds a standalone setup context to a replacement owner on rerender', async () => {
    const loaded = freshDayContext(),
        originalOwner = localStorage.getItem('currentUser')!;
    loaded.agreement!.content = 'Bound owner private agreement';
    const view = () => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                <LifePlannerSetupPanel
                    context={loaded}
                    onComplete={jest.fn()}
                />
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const mounted = rtlRender(view());
    expect(
        screen.getByDisplayValue('Bound owner private agreement')
    ).toBeVisible();
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'standalone-replacement-owner', timezone: 'UTC' })
    );
    mounted.rerender(view());
    expect(
        screen.queryByDisplayValue('Bound owner private agreement')
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Preview first day' })
    ).not.toBeInTheDocument();
    expect(previewMock).not.toHaveBeenCalled();
    localStorage.setItem('currentUser', originalOwner);
    mounted.rerender(view());
    expect(
        screen.getByDisplayValue('Bound owner private agreement')
    ).toBeVisible();
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    expect(previewMock).toHaveBeenCalledTimes(1);
});
it('restores owner A exact unknown attempt after a same-instance A to B to A switch', async () => {
    const loaded = freshDayContext(),
        originalOwner = localStorage.getItem('currentUser')!,
        success = applyMock.getMockImplementation()!,
        outside = jest.fn(),
        onComplete = jest.fn(async () => committedContext(loaded));
    loaded.agreement!.content = 'Held owner A agreement';
    applyMock
        .mockRejectedValueOnce(new Error('unknown response'))
        .mockImplementation(success);
    const view = () => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                <LifePlannerSetupPanel
                    context={loaded}
                    onComplete={onComplete}
                />
                <button onClick={outside}>Create for current owner</button>
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const mounted = rtlRender(view());
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    const exact = applyMock.mock.calls[0][0];
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'held-replacement-owner', timezone: 'UTC' })
    );
    mounted.rerender(view());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
        screen.queryByDisplayValue('Held owner A agreement')
    ).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Preview first day' })
    ).not.toBeInTheDocument();
    await action.click(
        screen.getByRole('button', { name: 'Create for current owner' })
    );
    expect(outside).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
    localStorage.setItem('currentUser', originalOwner);
    mounted.rerender(view());
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    await action.click(
        screen.getByRole('button', { name: 'Create for current owner' })
    );
    expect(outside).toHaveBeenCalledTimes(1);
    await action.click(screen.getByRole('button', { name: 'Apply changes' }));
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[1][0]).toEqual(exact);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});
it('seals the first-day draft and retains the exact attempt across context refresh and remount', async () => {
    const current = readyContext(),
        onComplete = jest.fn().mockResolvedValue({
            ...current,
            context_etag: '9'.repeat(64),
            etag: `"context:${'9'.repeat(64)}"`,
            agreement: { ...current.agreement!, etag: '8'.repeat(64) },
            settings: { ...current.settings, etag: '7'.repeat(64) },
        });
    const success = applyMock.getMockImplementation()!;
    applyMock
        .mockRejectedValueOnce(new Error('unknown setup outcome'))
        .mockImplementation(success);
    const view = (show: boolean, next = current) => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                {show && (
                    <LifePlannerSetupPanel
                        now={new Date('2026-09-01T08:00:00Z')}
                        context={next}
                        onComplete={onComplete}
                    />
                )}
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const mounted = rtlRender(view(true));
    await act(async () => {
        await action.click(
            screen.getByRole('button', { name: 'Preview first day' })
        );
    });
    await act(async () => {
        await action.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
    });
    const exact = applyMock.mock.calls[0][0];
    expect(screen.getByLabelText('Timezone')).toBeDisabled();
    mounted.rerender(
        view(true, {
            ...current,
            context_etag: '6'.repeat(64),
            etag: `"context:${'6'.repeat(64)}"`,
        })
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    mounted.rerender(view(false));
    mounted.rerender(view(true));
    await act(async () => {
        await action.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
    });
    await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[1][0]).toEqual(exact);
    expect(previewMock).toHaveBeenCalledTimes(1);
});

it('recovers an unknown setup in loading Today and reloads Tasks once for the committed new timezone', async () => {
    const current = freshDayContext(),
        instant = new Date(),
        success = applyMock.getMockImplementation()!;
    applyMock
        .mockRejectedValueOnce(new Error('unknown setup'))
        .mockImplementation(success);
    const source = render(
        <LifePlannerSetupPanel
            context={current}
            now={instant}
            onComplete={jest.fn()}
        />
    );
    await action.selectOptions(
        screen.getByLabelText('Timezone'),
        'Europe/Moscow'
    );
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(screen.getByRole('button', { name: 'Apply changes' }));
    const exact = applyMock.mock.calls[0][0];
    expect(JSON.parse(localStorage.getItem('currentUser')!).timezone).toBe(
        'UTC'
    );
    source.unmount();
    let releaseOld!: (value: unknown) => void,
        nativeCalls = 0;
    const native = (name: string) => ({
        tasks: [
            {
                uid: 'native-today-task',
                name,
                status: 'open',
                planner_revision: 1,
                etag: `"task:${'a'.repeat(64)}:1"`,
                completed_at: null,
                archived_at: null,
            },
        ],
        tasks_due_today: [
            {
                uid: 'native-today-task',
                name,
                status: 'open',
                planner_revision: 1,
                etag: `"task:${'a'.repeat(64)}:1"`,
                completed_at: null,
                archived_at: null,
            },
        ],
    });
    fetchMock.mockImplementation((url: unknown) =>
        String(url).includes('/tasks?')
            ? ++nativeCalls === 1
                ? new Promise((resolve) => {
                      releaseOld = resolve;
                  })
                : Promise.resolve(response(native('New timezone task')))
            : Promise.resolve(response({ projects: [] }))
    );
    contextMock.mockImplementation(async (input) => {
        const owner = JSON.parse(localStorage.getItem('currentUser')!),
            day = exact.changes.find(
                (row) => row.type === 'day_constraints'
            ) as Extract<
                (typeof exact.changes)[number],
                { type: 'day_constraints' }
            >;
        if (owner.timezone === 'UTC')
            return { ...current, from: input.from, to: input.to };
        return {
            ...current,
            from: input.from,
            to: input.to,
            context_etag: '9'.repeat(64),
            etag: `"context:${'9'.repeat(64)}"`,
            agreement: { ...current.agreement!, etag: '8'.repeat(64) },
            settings: {
                ...current.settings,
                timezone: owner.timezone,
                etag: '7'.repeat(64),
                life_planner: {
                    ...current.settings.life_planner,
                    weekly_availability: day.weekly_availability as any,
                    today_override: {
                        ...day.today_override!,
                        confirmed_at: new Date().toISOString(),
                    },
                },
            },
        };
    });
    render(<TasksToday />);
    expect(await screen.findByText('Loading today…')).toBeInTheDocument();
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() => expect(nativeCalls).toBe(2));
    expect(await screen.findByText('New timezone task')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await act(async () => {
        releaseOld(response(native('Old timezone task')));
    });
    expect(screen.queryByText('Old timezone task')).not.toBeInTheDocument();
    expect(screen.getByText('New timezone task')).toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[1][0]).toEqual(exact);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(contextMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
            from: ownerLocalDate(instant, 'Europe/Moscow'),
            to: ownerLocalDate(instant, 'Europe/Moscow'),
        })
    );
});

it('recovers a committed setup through Today native and context read errors with reads only', async () => {
    const current = freshDayContext(),
        source = render(
            <LifePlannerSetupPanel
                context={current}
                onComplete={jest
                    .fn()
                    .mockRejectedValue(new Error('context offline'))}
            />
        );
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(
        await screen.findByRole('button', { name: 'Reload planner data' })
    ).toBeVisible();
    source.unmount();
    fetchMock.mockImplementation(async (url: unknown) =>
        String(url).includes('/tasks?')
            ? response({ error: 'offline' }, 503)
            : response({ projects: [] })
    );
    contextMock
        .mockRejectedValueOnce(new Error('initial context offline'))
        .mockImplementation(async () => committedContext(current));
    render(<TasksToday />);
    expect(
        await screen.findByText('Unable to load today tasks.')
    ).toBeVisible();
    expect(await screen.findByText('initial context offline')).toBeVisible();
    await action.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    await waitFor(() =>
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    );
    expect(
        screen.queryByText('initial context offline')
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Today' })).toBeVisible();
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(contextMock).toHaveBeenCalledTimes(2);
});

it('settles after real Today removes its setup editor during successful publication', async () => {
    const current = freshDayContext();
    current.settings.life_planner.today_override = null;
    contextMock
        .mockResolvedValueOnce(current)
        .mockImplementation(async () => committedContext(current));
    const outside = jest.fn();
    rtlRender(
        <MemoryRouter initialEntries={['/today?setup=1']}>
            <LifecycleTestBoundary>
                <TasksToday />
                <button onClick={outside}>Create after setup</button>
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    await action.click(await screen.findByLabelText('Plan nothing today'));
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Timezone')).not.toBeInTheDocument();
    await action.click(
        screen.getByRole('button', { name: 'Create after setup' })
    );
    expect(outside).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(contextMock).toHaveBeenCalledTimes(2);
});

it('retains a committed receipt after owner loss without changing the replacement owner timezone or publishing', async () => {
    const current = freshDayContext(),
        originalOwner = localStorage.getItem('currentUser')!,
        success = applyMock.getMockImplementation()!,
        onComplete = jest.fn(async () => committedContext(current));
    let release!: (receipt: any) => void, receipt: any;
    applyMock.mockImplementation(async (input) => {
        receipt = await success(input);
        return new Promise((resolve) => {
            release = resolve;
        });
    });
    const view = (visible = true) => (
        <MemoryRouter>
            <LifecycleTestBoundary>
                {visible && (
                    <LifePlannerSetupPanel
                        context={current}
                        onComplete={onComplete}
                    />
                )}
            </LifecycleTestBoundary>
        </MemoryRouter>
    );
    const mounted = rtlRender(view());
    await action.selectOptions(
        screen.getByLabelText('Timezone'),
        'Europe/Moscow'
    );
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'replacement-owner', timezone: 'Asia/Tokyo' })
    );
    mounted.rerender(view(false));
    await act(async () => {
        release(receipt);
    });
    expect(onComplete).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('currentUser')!).timezone).toBe(
        'Asia/Tokyo'
    );
    localStorage.setItem('currentUser', originalOwner);
    mounted.rerender(view());
    await action.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('currentUser')!).timezone).toBe(
        'Europe/Moscow'
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

it('retains the committed receipt when a fresh context has an invalid today load and recovers by reading only', async () => {
    const current = freshDayContext(),
        onComplete = jest
            .fn()
            .mockImplementationOnce(async () => {
                const fresh = committedContext(current);
                fresh.settings.life_planner.today_override.max_load_minutes =
                    -1;
                return fresh;
            })
            .mockImplementation(async () => committedContext(current));
    render(<LifePlannerSetupPanel context={current} onComplete={onComplete} />);
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Reload planner data' })
    );
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

it('treats a first-day Apply 401 as definitive and never offers its replay', async () => {
    const current = freshDayContext(),
        onComplete = jest.fn();
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(401, 'AUTH_REQUIRED', 'Sign in required')
    );
    render(<LifePlannerSetupPanel context={current} onComplete={onComplete} />);
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Sign in required');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
        screen.queryByRole('button', { name: 'Apply changes' })
    ).not.toBeInTheDocument();
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
    expect(
        window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    ).toBe(true);
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(applyMock).toHaveBeenCalledTimes(1);
    await action.click(screen.getByRole('button', { name: 'Back' }));
});

it('accepts a canonical settings receipt whose owner is in the effect and preimage', async () => {
    const current = freshDayContext(),
        onComplete = jest.fn(async () => committedContext(current));
    render(<LifePlannerSetupPanel context={current} onComplete={onComplete} />);
    await action.click(
        screen.getByRole('button', { name: 'Preview first day' })
    );
    await action.click(
        await screen.findByRole('button', { name: 'Apply changes' })
    );
    const result = await applyMock.mock.results[0].value,
        settings = result.effects.find(
            (effect) => effect.type === 'settings_replace'
        )!;
    expect(settings.before).toEqual(
        expect.objectContaining({ ownerUid: settings.uid })
    );
    expect(settings.after).not.toHaveProperty('ownerUid');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each(['effect UID', 'preimage owner'])(
    'rejects a receipt with another settings %s and retries only the same sealed request',
    async (mismatch) => {
        const current = freshDayContext(),
            success = applyMock.getMockImplementation()!,
            onComplete = jest.fn(async () => committedContext(current));
        applyMock
            .mockImplementationOnce(async (input) => {
                const result = await success(input);
                const settings = result.effects.find(
                    (effect) => effect.type === 'settings_replace'
                )!;
                if (mismatch === 'effect UID')
                    settings.uid = 'other-settings-owner';
                else
                    (settings.before as Record<string, unknown>).ownerUid =
                        'other-settings-owner';
                return result;
            })
            .mockImplementation(success);
        render(
            <LifePlannerSetupPanel context={current} onComplete={onComplete} />
        );
        await action.click(
            screen.getByRole('button', { name: 'Preview first day' })
        );
        await action.click(
            await screen.findByRole('button', { name: 'Apply changes' })
        );
        const exact = applyMock.mock.calls[0][0];
        expect(onComplete).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
        expect(screen.getByLabelText('Timezone')).toBeDisabled();
        await action.click(
            screen.getByRole('button', { name: 'Apply changes' })
        );
        expect(onComplete).toHaveBeenCalledTimes(1);
        expect(applyMock).toHaveBeenCalledTimes(2);
        expect(applyMock.mock.calls[1][0]).toEqual(exact);
        expect(previewMock).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
);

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

import React from 'react';
import { serialize, deserialize } from 'node:v8';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    MemoryRouter,
    Route,
    Routes,
    useNavigate,
    useLocation,
} from 'react-router-dom';
import GoalDetails from '../GoalDetails';
import PreparedScopeRequestHost, {
    __resetPreparedScopeRequestsForTests,
} from '../../Planner/PreparedScopeRequestHost';
import { useStore } from '../../../store/useStore';
import { clearCsrfToken } from '../../../utils/csrfService';
import type { Goal } from '../../../entities/Goal';

jest.mock('react-i18next', () => {
    const t = (_key: string, fallback: string) => fallback;
    return { useTranslation: () => ({ t }) };
});
jest.mock('../../Shared/ToastContext', () => ({
    useToast: () => ({
        showSuccessToast: jest.fn(),
        showErrorToast: jest.fn(),
    }),
}));
jest.mock('../../Task/TaskList', () => ({
    __esModule: true,
    default: () => null,
}));

const AREA_UID = '00000000-0000-4000-8000-000000001302';
const GOAL_UID = '00000000-0000-4000-8000-000000001301';
const REQUEST_UID = '00000000-0000-4000-8000-000000001303';
const HASH = 'c'.repeat(64);
const area = {
    uid: AREA_UID,
    name: 'Health',
    description: null,
    color: null,
    archived_at: null,
    scope_etag: 'a'.repeat(64),
};
const context = (patch: Record<string, unknown> = {}) => ({
    contract_version: 1,
    from: '2026-09-15',
    to: '2026-09-15',
    context_etag: HASH,
    settings: {
        timezone: 'UTC',
        etag: 'b'.repeat(64),
        life_planner: { area_balance_targets: {}, goal_cadences: {} },
    },
    areas: [area],
    goals: [],
    projects: [],
    tasks: [],
    blocks: [],
    virtual_containers: [],
    warnings: [],
    agreement: null,
    ...patch,
});
const response = (body: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
        get: (name: string) =>
            name.toLowerCase() === 'etag' ? `"context:${HASH}"` : null,
    },
    json: async () => body,
    text: async () => JSON.stringify(body),
});
function Navigation() {
    const navigate = useNavigate(),
        location = useLocation();
    return (
        <>
            <button onClick={() => navigate('/elsewhere')}>Leave goal</button>
            <output aria-label="Current route">{location.pathname}</output>
        </>
    );
}
function renderPage(state?: unknown) {
    return render(
        <MemoryRouter initialEntries={[{ pathname: '/goal/new', state }]}>
            <Navigation />
            <PreparedScopeRequestHost />
            <Routes>
                <Route path="/goal/:uidSlug" element={<GoalDetails />} />
                <Route path="/elsewhere" element={<p>Elsewhere</p>} />
            </Routes>
        </MemoryRouter>
    );
}
const originalClone = globalThis.structuredClone;
beforeEach(() => {
    __resetPreparedScopeRequestsForTests();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-15T12:00:00.000Z'));
    globalThis.structuredClone = (value) => deserialize(serialize(value));
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
    );
    useStore.getState().goalsStore.setGoals([]);
    useStore
        .getState()
        .areasStore.setAreas([
            { uid: 'stale-area', name: 'Unsafe stale area' },
        ]);
    clearCsrfToken();
    global.fetch = jest.fn().mockResolvedValue(response(context()));
});

it.each(['owner', 'timezone', 'route'] as const)(
    'never exposes a late Area context after %s changes',
    async (change) => {
        let finish!: (value: ReturnType<typeof response>) => void;
        global.fetch = jest
            .fn()
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            )
            .mockResolvedValue(response(context({ areas: [] })));
        renderPage();
        expect(screen.getByRole('combobox', { name: 'Area' })).toBeDisabled();
        if (change === 'route') {
            const user = userEvent.setup({
                advanceTimers: jest.advanceTimersByTime,
            });
            await act(async () => {
                await user.click(
                    screen.getByRole('button', { name: 'Leave goal' })
                );
            });
        } else {
            const timezone = change === 'timezone' ? 'Europe/Moscow' : 'UTC';
            (global.fetch as jest.Mock).mockResolvedValue(
                response(
                    context({
                        areas: [],
                        settings: {
                            timezone,
                            etag: 'b'.repeat(64),
                            life_planner: {
                                area_balance_targets: {},
                                goal_cadences: {},
                            },
                        },
                    })
                )
            );
            act(() => {
                localStorage.setItem(
                    'currentUser',
                    JSON.stringify({
                        uid: change === 'owner' ? 'owner-b' : 'owner-a',
                        timezone,
                    })
                );
                window.dispatchEvent(new Event('currentUserChanged'));
            });
            await waitFor(() =>
                expect(
                    screen.getByRole('button', { name: 'Create Goal' })
                ).toBeEnabled()
            );
        }
        await act(async () => {
            finish(response(context()));
        });
        expect(
            screen.queryByRole('option', { name: 'Health' })
        ).not.toBeInTheDocument();
        expect(
            screen.queryByRole('option', { name: 'Unsafe stale area' })
        ).not.toBeInTheDocument();
        expect(useStore.getState().goalsStore.goals).toEqual([]);
        if (change === 'route')
            expect(
                screen.getByRole('status', { name: 'Current route' })
            ).toHaveTextContent('/elsewhere');
    }
);

it.each([
    ['wrong day', context({ from: '2026-09-14' }), 200],
    ['duplicate Area UID', context({ areas: [area, area] }), 200],
    [
        'missing Area CAS',
        context({ areas: [{ ...area, scope_etag: undefined }] }),
        200,
    ],
    ['missing goal projection', context({ goals: undefined }), 200],
    [
        'authentication failure',
        { code: 'AUTH_REQUIRED', message: 'Sign in required' },
        401,
    ],
])(
    'denies malformed or unauthorized context: %s',
    async (_label, body, status) => {
        global.fetch = jest
            .fn()
            .mockResolvedValue(response(body, status as number));
        renderPage();
        await screen.findByRole('alert');
        expect(screen.getByRole('combobox', { name: 'Area' })).toBeDisabled();
        expect(
            screen.getByRole('button', { name: 'Create Goal' })
        ).toBeDisabled();
        expect(
            screen.queryByRole('option', { name: 'Health' })
        ).not.toBeInTheDocument();
    }
);

it('rejects an unknown prefilled Area and reloads a failed context without losing the Goal draft', async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    global.fetch = jest
        .fn()
        .mockRejectedValueOnce(new Error('Network unavailable'))
        .mockResolvedValue(response(context()));
    renderPage({ area_uid: 'unverified-area' });
    await screen.findByRole('alert');
    await act(async () => {
        await user.type(
            screen.getByRole('textbox', { name: 'Goal title' }),
            'Preserved draft'
        );
    });
    await act(async () => {
        await user.click(
            screen.getByRole('button', { name: 'Reload planner context' })
        );
    });
    await screen.findByRole('option', { name: 'Health' });
    expect(screen.getByRole('textbox', { name: 'Goal title' })).toHaveValue(
        'Preserved draft'
    );
    await act(async () => {
        await user.click(screen.getByRole('button', { name: 'Create Goal' }));
    });
    expect(screen.getByText('GOAL_AREA_CONTEXT_MISMATCH')).toBeInTheDocument();
    expect(
        (global.fetch as jest.Mock).mock.calls.every(([input]) =>
            String(input).includes('planner/context')
        )
    ).toBe(true);
});
afterEach(() => {
    jest.useRealTimers();
    globalThis.structuredClone = originalClone;
    localStorage.clear();
});

it('loads current owner-day Areas on the new Goal route without stale-store fallback', async () => {
    renderPage();
    expect(await screen.findByRole('option', { name: 'Health' })).toHaveValue(
        AREA_UID
    );
    expect(
        screen.queryByRole('option', { name: 'Unsafe stale area' })
    ).not.toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(
            'planner/context?from=2026-09-15&to=2026-09-15&include_archived=false'
        ),
        expect.objectContaining({ credentials: 'include' })
    );
});

it('denies Area selection and creation until validated context is available, including failures', async () => {
    let fail!: (error: Error) => void;
    global.fetch = jest.fn().mockImplementation(
        () =>
            new Promise((_resolve, reject) => {
                fail = reject;
            })
    );
    renderPage();
    expect(screen.getByRole('combobox', { name: 'Area' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create Goal' })).toBeDisabled();
    await act(async () => {
        fail(new Error('Network unavailable'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');
    expect(screen.getByRole('combobox', { name: 'Area' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create Goal' })).toBeDisabled();
    expect(
        screen.queryByRole('option', { name: 'Unsafe stale area' })
    ).not.toBeInTheDocument();
});

it('replaces Area choices with fresh owner context after a stale create preview', async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const randomUUID = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
    Object.defineProperty(crypto, 'randomUUID', {
        configurable: true,
        value: () => GOAL_UID,
    });
    let stale = false;
    global.fetch = jest.fn().mockImplementation(async (input) => {
        const path = String(input);
        if (path.includes('csrf-token'))
            return response({ csrfToken: 'csrf-fixture' });
        if (path.includes('changes/preview')) {
            stale = true;
            return response(
                { code: 'PLANNER_STALE', message: 'Planner changed' },
                409
            );
        }
        if (path.includes('planner/context'))
            return response(context({ areas: stale ? [] : [area] }));
        throw new Error(`Unexpected request ${path}`);
    });
    try {
        renderPage();
        await screen.findByRole('option', { name: 'Health' });
        await act(async () => {
            await user.type(
                screen.getByRole('textbox', { name: 'Goal title' }),
                'Keep draft'
            );
        });
        await act(async () => {
            await user.click(
                screen.getByRole('button', { name: 'Create Goal' })
            );
        });
        await waitFor(() =>
            expect(
                screen.getByRole('button', { name: 'Create Goal' })
            ).toBeEnabled()
        );
        expect(
            screen.queryByRole('option', { name: 'Health' })
        ).not.toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Goal title' })).toHaveValue(
            'Keep draft'
        );
        expect(useStore.getState().goalsStore.goals).toEqual([]);
        expect(
            (global.fetch as jest.Mock).mock.calls.some(([input]) =>
                String(input).includes('changes/apply')
            )
        ).toBe(false);
    } finally {
        if (randomUUID) Object.defineProperty(crypto, 'randomUUID', randomUUID);
        else delete (crypto as any).randomUUID;
    }
});

it.each([false, true])(
    'preserves exact Area/native Goal publication and concurrent CAS (race=%s)',
    async (race) => {
        const user = userEvent.setup({
            advanceTimers: jest.advanceTimersByTime,
        });
        const plannerGoal = {
            uid: GOAL_UID,
            title: 'Strong year',
            why: '',
            horizon: 'season',
            strategy_horizon_years: null,
            status: 'active',
            target_date: null,
            area_uid: AREA_UID,
            color: null,
            archived_at: null,
            scope_etag: 'd'.repeat(64),
        };
        const native = {
            id: 91,
            ...plannerGoal,
            Area: { id: 12, ...area },
            Tasks: [],
            Projects: [],
        };
        const effects = [
            {
                type: 'scope_create',
                target_type: 'goal',
                uid: GOAL_UID,
                before: null,
                after: { ...plannerGoal, etag: plannerGoal.scope_etag },
            },
        ];
        const requests: { path: string; options?: RequestInit; body?: any }[] =
            [];
        let applied = false;
        const randomUUID = Object.getOwnPropertyDescriptor(
            crypto,
            'randomUUID'
        );
        Object.defineProperty(crypto, 'randomUUID', {
            configurable: true,
            value: jest
                .fn()
                .mockReturnValueOnce(GOAL_UID)
                .mockReturnValue(REQUEST_UID),
        });
        global.fetch = jest
            .fn()
            .mockImplementation(async (input, options?: RequestInit) => {
                const path = String(input),
                    body = options?.body
                        ? JSON.parse(String(options.body))
                        : undefined;
                requests.push({ path, options, body });
                if (path.includes('csrf-token'))
                    return response({ csrfToken: 'csrf-fixture' });
                if (path.includes('planner/context'))
                    return response(
                        context({ goals: applied ? [plannerGoal] : [] })
                    );
                if (path.includes('changes/preview'))
                    return response({
                        preview_hash: 'e'.repeat(64),
                        impact_hash: null,
                        summary: { operation_count: 1, effect_count: 1 },
                        protected_options: {},
                        normalized_effects: effects,
                    });
                if (path.includes('changes/apply')) {
                    applied = true;
                    return response({
                        contract_version: 1,
                        request_id: REQUEST_UID,
                        effects,
                        context_etag: HASH,
                    });
                }
                if (path.includes(`/goals/${GOAL_UID}`)) {
                    if (race)
                        useStore.getState().goalsStore.setGoals([
                            {
                                ...native,
                                title: 'Independently updated',
                                scope_etag: 'f'.repeat(64),
                            } as unknown as Goal,
                        ]);
                    return response({ goal: native });
                }
                throw new Error(`Unexpected request ${path}`);
            });
        try {
            renderPage();
            await screen.findByRole('option', { name: 'Health' });
            await act(async () => {
                await user.type(
                    screen.getByRole('textbox', { name: 'Goal title' }),
                    'Strong year'
                );
            });
            await act(async () => {
                await user.selectOptions(
                    screen.getByRole('combobox', { name: 'Area' }),
                    AREA_UID
                );
            });
            await act(async () => {
                await user.click(
                    screen.getByRole('button', { name: 'Create Goal' })
                );
            });
            const applyButton = await screen.findByRole('button', {
                name: 'Apply changes',
            });
            await act(async () => {
                await user.click(applyButton);
            });
            if (race) {
                expect(
                    await screen.findByRole('alertdialog')
                ).toHaveTextContent('SCOPE_CLIENT_CAS_FAILED');
                expect(useStore.getState().goalsStore.goals).toEqual([
                    {
                        ...native,
                        title: 'Independently updated',
                        scope_etag: 'f'.repeat(64),
                    },
                ]);
                expect(
                    screen.getByRole('status', { name: 'Current route' })
                ).toHaveTextContent('/goal/new');
            } else {
                await waitFor(() =>
                    expect(
                        screen.getByRole('status', { name: 'Current route' })
                    ).toHaveTextContent(GOAL_UID)
                );
            }
            const preview = requests.filter((row) =>
                row.path.includes('changes/preview')
            );
            const apply = requests.filter((row) =>
                row.path.includes('changes/apply')
            );
            expect(preview).toHaveLength(1);
            expect(apply).toHaveLength(1);
            expect(preview[0].body.operations).toEqual([
                expect.objectContaining({
                    type: 'scope_create',
                    scope_type: 'goal',
                    uid: GOAL_UID,
                    area_uid: AREA_UID,
                }),
            ]);
            expect(apply[0].body.operations).toEqual(
                preview[0].body.operations
            );
            expect(apply[0].options?.headers).toEqual(
                expect.objectContaining({ 'Idempotency-Key': REQUEST_UID })
            );
            if (!race)
                expect(useStore.getState().goalsStore.goals).toEqual([
                    expect.objectContaining({
                        ...plannerGoal,
                        id: 91,
                        Area: native.Area,
                        Tasks: native.Tasks,
                        Projects: native.Projects,
                    }),
                ]);
        } finally {
            if (randomUUID)
                Object.defineProperty(crypto, 'randomUUID', randomUUID);
            else delete (crypto as any).randomUUID;
        }
    }
);

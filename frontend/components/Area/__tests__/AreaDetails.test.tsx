import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AreaDetails from '../AreaDetails';
import { useStore } from '../../../store/useStore';
import type { Goal } from '../../../entities/Goal';
import { ownerLocalDate } from '../../../utils/ownerTime';

jest.mock('../../../utils/userUtils', () => ({
    getCurrentUser: () => ({ uid: 'owner-1', timezone: 'UTC' }),
}));

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (_key: string, fallback: string) => fallback,
    }),
}));

const area = {
    id: 1,
    uid: '00000000-0000-4000-8000-000000001401',
    name: 'Work',
    description: '',
    color: null,
    scope_etag: 'a'.repeat(64),
    archived_at: null,
};

const goals: Goal[] = [
    {
        uid: '00000000-0000-4000-8000-000000001402',
        title: 'Goal one',
        horizon: 'year',
        area_id: 1,
        area_uid: area.uid,
        status: 'active',
        color: null,
        why: null,
        strategy_horizon_years: null,
        target_date: null,
        scope_etag: 'b'.repeat(64),
        archived_at: null,
    },
    {
        uid: '00000000-0000-4000-8000-000000001403',
        title: 'Goal two',
        horizon: 'year',
        area_id: 1,
        area_uid: area.uid,
        status: 'active',
        color: null,
        why: null,
        strategy_horizon_years: null,
        target_date: null,
        scope_etag: 'c'.repeat(64),
        archived_at: null,
    },
];

const tasks = [
    { uid: 'task-1', name: 'Active task', status: 'open' },
    { uid: 'task-2', name: 'Done task', status: 'done' },
    {
        uid: 'task-3',
        name: 'Archived task',
        status: 'cancelled',
        archived_at: '2026-09-01T00:00:00.000Z',
    },
];

jest.mock('../../Task/TaskList', () => ({
    __esModule: true,
    default: () => null,
}));

jest.mock('../AreaModal', () => ({
    __esModule: true,
    default: () => null,
}));

beforeEach(() => {
    useStore.setState((state) => ({
        areasStore: {
            ...state.areasStore,
            areas: [area],
            isLoading: false,
            hasLoaded: true,
            loadAreas: jest.fn(),
        },
        projectsStore: {
            ...state.projectsStore,
            projects: [],
            hasLoaded: true,
            isLoading: false,
            loadProjects: jest.fn(),
        },
        tasksStore: {
            ...state.tasksStore,
            tasks: [],
            setTasks: jest.fn(),
        },
        goalsStore: {
            ...state.goalsStore,
            goals,
            hasLoaded: true,
            isLoading: false,
            loadGoals: jest.fn(),
            setGoals: jest.fn(),
        },
    }));
    const date = ownerLocalDate(new Date(), 'UTC');
    const context = {
        contract_version: 1,
        from: date,
        to: date,
        context_etag: 'd'.repeat(64),
        settings: {
            timezone: 'UTC',
            etag: 'e'.repeat(64),
            life_planner: { area_balance_targets: {}, goal_cadences: {} },
        },
        areas: [area],
        goals,
        projects: [],
        tasks: [],
        blocks: [],
        virtual_containers: [],
        warnings: [],
        agreement: null,
    };
    global.fetch = jest.fn(
        async (url) =>
            ({
                ok: true,
                status: 200,
                headers: {
                    get: (name: string) =>
                        name.toLowerCase() === 'etag'
                            ? `"context:${context.context_etag}"`
                            : null,
                },
                text: async () => JSON.stringify(context),
                json: async () =>
                    String(url).startsWith('/api/tasks?')
                        ? { tasks }
                        : String(url).startsWith('/api/planner/context?')
                          ? context
                          : String(url) === `/api/areas/${area.uid}`
                            ? area
                            : { code: 'UNEXPECTED_TEST_ROUTE' },
            }) as Response
    );
});

const renderPage = () =>
    render(
        <MemoryRouter initialEntries={[`/area/${area.uid}-work`]}>
            <Routes>
                <Route path="/area/:uidSlug" element={<AreaDetails />} />
            </Routes>
        </MemoryRouter>
    );

describe('AreaDetails header stats', () => {
    it('shows the total task count (active + completed), matching the tasks list below', async () => {
        renderPage();

        await waitFor(() => {
            expect(screen.getByText('3 tasks')).toBeInTheDocument();
        });

        expect(await screen.findByText('2 goals')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

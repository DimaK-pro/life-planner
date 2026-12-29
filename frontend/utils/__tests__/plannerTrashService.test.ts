import {
    fetchPlannerTrashPage,
    hydratePlannerTrashRow,
} from '../plannerTrashService';
import { fetchProjects } from '../projectsService';
import { fetchGoals } from '../goalsService';
import { fetchAreas } from '../areasService';
import { fetchTasks } from '../tasksService';
import { getPlannerContext } from '../plannerService';
import { ownerLocalDate } from '../ownerTime';
import { getCurrentUser } from '../userUtils';
jest.mock('../projectsService');
jest.mock('../goalsService');
jest.mock('../areasService');
jest.mock('../tasksService');
jest.mock('../plannerService', () => ({
    ...jest.requireActual('../plannerService'),
    getPlannerContext: jest.fn(),
}));
jest.mock('../userUtils', () => ({ getCurrentUser: jest.fn() }));
const context = (native: any) => {
    const date = ownerLocalDate(new Date(), 'UTC');
    return {
        contract_version: 1,
        context_etag: 'c'.repeat(64),
        etag: '"context:' + 'c'.repeat(64) + '"',
        from: date,
        to: date,
        settings: {
            timezone: 'UTC',
            life_planner: { area_balance_targets: {}, goal_cadences: {} },
        },
        projects: [
            {
                description: null,
                priority: null,
                due_date_at: null,
                area_uid: null,
                goal_uid: null,
                color: null,
                status: 'planned',
                ...native,
                scope_etag: 'a'.repeat(64),
            },
        ],
        goals: [],
        areas: [],
        tasks: [],
        blocks: [],
        virtual_containers: [],
        warnings: [],
    };
};
const UID = '00000000-0000-4000-8000-000000000602';
beforeEach(() => {
    jest.clearAllMocks();
    (
        getCurrentUser as jest.MockedFunction<typeof getCurrentUser>
    ).mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
});
it('paginates native rows and hydrates canonical CAS by exact archived UID only when requested', async () => {
    const native = {
        uid: UID,
        name: 'Old project',
        archived_at: '2026-09-01T00:00:00.000Z',
    } as any;
    (
        fetchProjects as jest.MockedFunction<typeof fetchProjects>
    ).mockResolvedValue([native]);
    (
        getPlannerContext as jest.MockedFunction<typeof getPlannerContext>
    ).mockResolvedValue(context(native) as any);
    await expect(fetchPlannerTrashPage('projects', 0, 25)).resolves.toEqual({
        rows: [native],
        nextOffset: null,
    });
    expect(fetchProjects).toHaveBeenCalledWith('all', '', 'only', {
        offset: 0,
        limit: 26,
    });
    expect(getPlannerContext).not.toHaveBeenCalled();
    await expect(
        hydratePlannerTrashRow('projects', native)
    ).resolves.toMatchObject({ uid: UID, scope_etag: 'a'.repeat(64) });
    expect(getPlannerContext).toHaveBeenCalledWith(
        expect.objectContaining({
            scope: { type: 'project', uid: UID, archived: true },
        })
    );
    expect(
        (getPlannerContext as jest.MockedFunction<typeof getPlannerContext>)
            .mock.calls[0][0]
    ).not.toHaveProperty('query');
    expect(
        (getPlannerContext as jest.MockedFunction<typeof getPlannerContext>)
            .mock.calls[0][0]
    ).not.toHaveProperty('limit');
});
it('exposes a stable next offset without dropping the twenty-sixth row', async () => {
    const rows = Array.from({ length: 26 }, (_, index) => ({
        uid: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        name: `P${index}`,
    })) as any;
    (
        fetchProjects as jest.MockedFunction<typeof fetchProjects>
    ).mockResolvedValue(rows);
    await expect(
        fetchPlannerTrashPage('projects', 0, 25)
    ).resolves.toMatchObject({ rows: rows.slice(0, 25), nextOffset: 25 });
});
it('rejects a same-timezone archived-scope response after the authenticated owner changes', async () => {
    const native = {
        uid: UID,
        name: 'Old project',
        archived_at: '2026-09-01T00:00:00.000Z',
    } as any;
    let release!: (value: any) => void;
    (
        getPlannerContext as jest.MockedFunction<typeof getPlannerContext>
    ).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const pending = hydratePlannerTrashRow('projects', native);
    (
        getCurrentUser as jest.MockedFunction<typeof getCurrentUser>
    ).mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    release(context(native));
    await expect(pending).rejects.toThrow('TRASH_OWNER_CHANGED');
});

it('reads native Task pages without metrics, a second offset slice, or auth redirects', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({
        uid: `task-${25 + i}`,
        name: `Task ${25 + i}`,
        planner_revision: 1,
        archived_at: '2026-09-01T00:00:00Z',
    }));
    const nativeFetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ tasks: rows }),
    });
    Object.defineProperty(global, 'fetch', {
        configurable: true,
        value: nativeFetch,
    });
    await expect(fetchPlannerTrashPage('tasks', 25, 25)).resolves.toEqual({
        rows: rows.slice(0, 25),
        nextOffset: 50,
    });
    expect(nativeFetch).toHaveBeenCalledTimes(1);
    expect(nativeFetch.mock.calls[0][0]).toBe(
        '/api/tasks?archive=only&offset=25&limit=26'
    );
    expect(fetchTasks).not.toHaveBeenCalled();
    jest.useFakeTimers();
    try {
        nativeFetch.mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({ code: 'AUTH_REQUIRED' }),
        });
        await expect(fetchPlannerTrashPage('tasks')).rejects.toMatchObject({
            status: 401,
        });
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
it.each(['projects', 'goals', 'areas'] as const)(
    'rejects an owner change during a %s page read',
    async (kind) => {
        let release!: (value: any) => void;
        const reader =
            kind === 'projects'
                ? fetchProjects
                : kind === 'goals'
                  ? fetchGoals
                  : fetchAreas;
        (reader as jest.Mock).mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    release = resolve;
                })
        );
        const pending = fetchPlannerTrashPage(kind);
        (getCurrentUser as jest.Mock).mockReturnValue({
            uid: 'owner-2',
            timezone: 'UTC',
        });
        release([]);
        await expect(pending).rejects.toThrow('TRASH_OWNER_CHANGED');
    }
);
it('rejects missing owner and non-archived or invalid-revision Task before exposing CAS', async () => {
    const native = {
        uid: UID,
        name: 'Old',
        planner_revision: 4,
        archived_at: '2026-09-01T00:00:00Z',
    } as any;
    (getCurrentUser as jest.Mock).mockReturnValue(null);
    await expect(hydratePlannerTrashRow('tasks', native)).rejects.toThrow(
        'TRASH_OWNER_REQUIRED'
    );
    (getCurrentUser as jest.Mock).mockReturnValue({
        uid: 'owner-1',
        timezone: 'UTC',
    });
    await expect(
        hydratePlannerTrashRow('tasks', { ...native, archived_at: null })
    ).rejects.toThrow('ARCHIVED_ROW_REQUIRED');
    for (const revision of [0, -1, 1.5, undefined])
        await expect(
            hydratePlannerTrashRow('tasks', {
                ...native,
                planner_revision: revision,
            })
        ).rejects.toThrow('ARCHIVED_TASK_CAS_REQUIRED');
    expect(getPlannerContext).not.toHaveBeenCalled();
});
it('rejects late timezone change and malformed canonical scope before exposing an ETag', async () => {
    const native = {
        uid: UID,
        name: 'Old',
        archived_at: '2026-09-01T00:00:00Z',
    } as any;
    let release!: (value: any) => void;
    (getPlannerContext as jest.Mock).mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const pending = hydratePlannerTrashRow('projects', native);
    (getCurrentUser as jest.Mock).mockReturnValue({
        uid: 'owner-1',
        timezone: 'Europe/Moscow',
    });
    release(context(native));
    await expect(pending).rejects.toThrow('OWNER_TIMEZONE_CONTEXT_MISMATCH');
    (getCurrentUser as jest.Mock).mockReturnValue({
        uid: 'owner-1',
        timezone: 'UTC',
    });
    const malformed = context(native);
    malformed.projects[0].scope_etag = 'bad';
    (getPlannerContext as jest.Mock).mockResolvedValue(malformed);
    await expect(hydratePlannerTrashRow('projects', native)).rejects.toThrow(
        'PLANNER_CONTEXT_INVALID'
    );
    (getPlannerContext as jest.Mock).mockResolvedValue(
        context({ ...native, archived_at: null })
    );
    await expect(
        hydratePlannerTrashRow('projects', native)
    ).rejects.toMatchObject({ status: 409, code: 'STALE_VERSION' });
});

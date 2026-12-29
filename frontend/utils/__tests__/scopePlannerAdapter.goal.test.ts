import { serialize, deserialize } from 'node:v8';
Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
import {
    ScopePostCommitError,
    ScopeRouteOwnerUnavailable,
    afterScopeCommit,
    goalScopeOperation,
    withMountedScopeOwner,
} from '../scopePlannerAdapter';
import { getPlannerContext } from '../plannerService';
import { getCurrentUser } from '../userUtils';
import * as goalService from '../goalsService';
import type { Goal } from '../../entities/Goal';

jest.mock('../plannerService', () => ({
    ...jest.requireActual('../plannerService'),
    getPlannerContext: jest.fn(),
}));
jest.mock('../userUtils', () => ({ getCurrentUser: jest.fn() }));

const GOAL_UID = '00000000-0000-4000-8000-000000001301';
const AREA_UID = '00000000-0000-4000-8000-000000001302';
const ETAG = 'd'.repeat(64);
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const goal = (patch: Partial<Goal>): Goal => ({
    uid: GOAL_UID,
    title: 'Durable studio',
    why: null,
    horizon: 'season',
    strategy_horizon_years: null,
    target_date: null,
    area_uid: null,
    color: null,
    status: 'active',
    scope_etag: ETAG,
    archived_at: null,
    ...patch,
});
const plannerContext = (plannerGoal: Goal) => ({
    contract_version: 1,
    from: '2026-09-15',
    to: '2026-09-15',
    context_etag: 'c'.repeat(64),
    etag: `"context:${'c'.repeat(64)}"`,
    settings: {
        timezone: 'UTC',
        life_planner: { area_balance_targets: {}, goal_cadences: {} },
    },
    projects: [],
    goals: [plannerGoal],
    areas: [],
    tasks: [],
    blocks: [],
    virtual_containers: [],
    warnings: [],
});

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-15T12:00:00.000Z'));
    jest.clearAllMocks();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
});

afterEach(() => {
    jest.useRealTimers();
});

it.each([1, 3, 5] as const)(
    'forces native year for %i-year strategy',
    (years) => {
        expect(
            goalScopeOperation(goal({}), {
                uid: GOAL_UID,
                title: 'Durable studio',
                why: 'Autonomy',
                horizon: 'season',
                strategy_horizon_years: years,
                target_date: '2031-01-01',
                area_uid: AREA_UID,
                color: '#0f766e',
                status: 'active',
            })
        ).toEqual({
            type: 'scope_update',
            scope_type: 'goal',
            uid: GOAL_UID,
            expected_etag: ETAG,
            title: 'Durable studio',
            why: 'Autonomy',
            horizon: 'year',
            strategy_horizon_years: years,
            target_date: '2031-01-01',
            area_uid: AREA_UID,
            color: '#0f766e',
            status: 'active',
        });
    }
);

it('restores the explicitly selected native horizon when strategy is cleared', () => {
    expect(
        goalScopeOperation(goal({}), {
            uid: GOAL_UID,
            title: 'Durable studio',
            why: null,
            horizon: 'season',
            strategy_horizon_years: null,
            target_date: null,
            area_uid: null,
            color: null,
            status: 'active',
        })
    ).toMatchObject({ horizon: 'season', strategy_horizon_years: null });
});

it('retains the exact sealed Goal-create UID and bypasses a permanently broken effect materializer', async () => {
    const canonical = { goal: goal({}) };
    const materialize = jest
        .fn()
        .mockRejectedValue(new Error('effect mismatch'));
    const reconcileExact = jest.fn().mockResolvedValue(canonical);
    let failure: ScopePostCommitError<typeof canonical> | null = null;
    try {
        await afterScopeCommit([GOAL_UID], materialize, reconcileExact);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof canonical>;
    }
    expect(failure).not.toBeNull();
    expect(failure!.targetUids).toEqual([GOAL_UID]);
    await expect(failure!.reconcile()).resolves.toEqual(canonical);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(reconcileExact).toHaveBeenCalledTimes(1);
});

it('publishes the rich native Goal projection with authoritative planner fields', async () => {
    const native = {
            id: 91,
            uid: GOAL_UID,
            title: 'Native title',
            horizon: 'season',
            status: 'active',
            area_id: 12,
            Area: { id: 12, uid: AREA_UID, name: 'Work', color: '#2563eb' },
            Tasks: [{ id: 21, uid: 'task-21', name: 'Draft launch' }],
            Projects: [{ id: 31, uid: 'project-31', name: 'Studio' }],
        },
        planner = goal({
            title: 'Edited title',
            horizon: 'year',
            strategy_horizon_years: 3,
            area_uid: AREA_UID,
            scope_etag: 'e'.repeat(64),
        });
    global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ goal: native }),
    });
    (getPlannerContext as jest.Mock).mockResolvedValue(plannerContext(planner));

    await expect(goalService.fetchPlannerGoalByUid(GOAL_UID)).resolves.toEqual(
        expect.objectContaining({
            id: native.id,
            uid: GOAL_UID,
            title: 'Edited title',
            horizon: 'year',
            strategy_horizon_years: 3,
            scope_etag: 'e'.repeat(64),
            Area: native.Area,
            Tasks: native.Tasks,
            Projects: native.Projects,
        })
    );
    expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/goals/${GOAL_UID}`),
        expect.objectContaining({ credentials: 'include' })
    );
    expect(getPlannerContext).toHaveBeenCalledWith(
        {
            from: '2026-09-15',
            to: '2026-09-15',
            scope: { type: 'goal', uid: GOAL_UID, archived: false },
        },
        'owner-1'
    );
});

it.each([
    { from: '2026-09-14', to: '2026-09-15' },
    { from: '2026-09-15', to: '2026-09-16' },
    { from: '2026-09-14', to: '2026-09-14' },
])(
    'rejects a Goal context with mismatched owner-day range %j',
    async (range) => {
        global.fetch = jest.fn();
        (getPlannerContext as jest.Mock).mockResolvedValue({
            ...plannerContext(goal({})),
            ...range,
        });

        await expect(
            goalService.fetchPlannerGoalByUid(GOAL_UID)
        ).rejects.toThrow('PLANNER_CONTEXT_INVALID');
        expect(global.fetch).not.toHaveBeenCalled();
        expect(getPlannerContext).toHaveBeenCalledWith(
            {
                from: '2026-09-15',
                to: '2026-09-15',
                scope: { type: 'goal', uid: GOAL_UID, archived: false },
            },
            'owner-1'
        );
    }
);

it('rejects a stale Goal reconciliation that finishes after its route unmounts', async () => {
    const mounted = { current: true };
    let release!: () => void;
    const reconciliation = withMountedScopeOwner(
        'owner-1',
        mounted,
        () => new Promise<void>((resolve) => (release = resolve))
    );
    mounted.current = false;
    release();

    await expect(reconciliation).rejects.toBeInstanceOf(
        ScopeRouteOwnerUnavailable
    );
});

import {
    ScopePostCommitError,
    afterScopeCommit,
    areaWithGoalLinksOperations,
    withScopeOwnerCommit,
} from '../scopePlannerAdapter';
import type { Area } from '../../entities/Area';
import type { Goal } from '../../entities/Goal';
import { getCurrentUser } from '../userUtils';
import { upsertAreasByUid } from '../areasService';

jest.mock('../userUtils', () => ({ getCurrentUser: jest.fn() }));
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;

const AREA_UID = '00000000-0000-4000-8000-000000001401';
const GOAL_A = '00000000-0000-4000-8000-000000001402';
const GOAL_B = '00000000-0000-4000-8000-000000001403';
const area = (patch: Partial<Area>): Area => ({
    uid: AREA_UID,
    name: 'Craft',
    scope_etag: 'a'.repeat(64),
    archived_at: null,
    ...patch,
});
const goal = (patch: Partial<Goal>): Goal => ({
    uid: GOAL_A,
    title: 'Goal',
    horizon: 'year',
    status: 'active',
    scope_etag: 'b'.repeat(64),
    archived_at: null,
    ...patch,
});

beforeEach(() => {
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
});

it('fails closed before apply when no authenticated scope owner exists', async () => {
    ownerMock.mockReturnValue(null);
    const runApply = jest.fn().mockResolvedValue(area({}));

    await expect(
        withScopeOwnerCommit([AREA_UID], runApply, jest.fn())
    ).rejects.toThrow('SCOPE_OWNER_REQUIRED');
    expect(runApply).not.toHaveBeenCalled();
});

it('publishes planner fields without dropping native Area card metadata', () => {
    const existing = area({
        id: 14,
        name: 'Old name',
        projects_count: 2,
        goals_count: 3,
        tasks_count: 4,
    });
    const saved = area({ name: 'Canonical name', color: '#7c3aed' });

    expect(upsertAreasByUid([existing], saved)).toEqual([
        expect.objectContaining({
            id: 14,
            name: 'Canonical name',
            color: '#7c3aed',
            projects_count: 2,
            goals_count: 3,
            tasks_count: 4,
        }),
    ]);
});

it('updates one Area and both changed Goal links in raw UID order', () => {
    expect(
        areaWithGoalLinksOperations(
            area({}),
            {
                uid: AREA_UID,
                name: 'Craft',
                description: 'Making',
                color: '#7c3aed',
            },
            [
                goal({
                    uid: GOAL_B,
                    scope_etag: 'c'.repeat(64),
                    area_uid: null,
                }),
                goal({ uid: GOAL_A, area_uid: AREA_UID }),
            ],
            [GOAL_B]
        )
    ).toEqual([
        {
            type: 'scope_update',
            scope_type: 'area',
            uid: AREA_UID,
            expected_etag: 'a'.repeat(64),
            name: 'Craft',
            description: 'Making',
            color: '#7c3aed',
        },
        {
            type: 'scope_update',
            scope_type: 'goal',
            uid: GOAL_A,
            expected_etag: 'b'.repeat(64),
            area_uid: null,
        },
        {
            type: 'scope_update',
            scope_type: 'goal',
            uid: GOAL_B,
            expected_etag: 'c'.repeat(64),
            area_uid: AREA_UID,
        },
    ]);
});

it('fails closed when any changed canonical Goal lacks a scope ETag', () => {
    expect(() =>
        areaWithGoalLinksOperations(
            area({}),
            { uid: AREA_UID, name: 'Craft' },
            [goal({ uid: GOAL_B, scope_etag: undefined, area_uid: null })],
            [GOAL_B]
        )
    ).toThrow('GOAL_ETAG_REQUIRED');
});

it('retains the exact sealed Area-create UID and bypasses a permanently broken effect materializer', async () => {
    const canonical = area({});
    const materialize = jest
        .fn()
        .mockRejectedValue(new Error('effect mismatch'));
    const reconcileExact = jest.fn().mockResolvedValue(canonical);
    let failure: ScopePostCommitError<typeof canonical> | null = null;
    try {
        await afterScopeCommit([AREA_UID], materialize, reconcileExact);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof canonical>;
    }
    expect(failure).not.toBeNull();
    expect(failure!.targetUids).toEqual([AREA_UID]);
    await expect(failure!.reconcile()).resolves.toEqual(canonical);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(reconcileExact).toHaveBeenCalledTimes(1);
});

it('retains one committed Area and retries only its owner publication after callback failure', async () => {
    const saved = area({});
    const runApply = jest.fn().mockResolvedValue(saved);
    const onCommitted = jest
        .fn()
        .mockRejectedValueOnce(new Error('owner offline'))
        .mockResolvedValueOnce(undefined);
    let failure: ScopePostCommitError<Area> | null = null;
    try {
        await withScopeOwnerCommit([AREA_UID], runApply, onCommitted);
    } catch (caught) {
        failure = caught as ScopePostCommitError<Area>;
    }
    expect(failure).toMatchObject({
        targetUids: [AREA_UID],
        deferReconcile: true,
    });
    expect(onCommitted).toHaveBeenNthCalledWith(1, saved);
    await expect(failure!.reconcile()).resolves.toBe(saved);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(onCommitted.mock.calls).toEqual([[saved], [saved]]);
});

it('caches the exact reconciled Area before retrying a failed owner callback', async () => {
    const canonical = area({});
    const exactRead = jest.fn().mockResolvedValue(canonical);
    const adapterError = new ScopePostCommitError(
        new Error('effect mismatch'),
        [AREA_UID],
        exactRead
    );
    const runApply = jest.fn().mockRejectedValue(adapterError);
    const onCommitted = jest
        .fn()
        .mockRejectedValueOnce(new Error('publish offline'))
        .mockResolvedValueOnce(undefined);
    let failure: ScopePostCommitError<Area> | null = null;
    try {
        await withScopeOwnerCommit([AREA_UID], runApply, onCommitted);
    } catch (caught) {
        failure = caught as ScopePostCommitError<Area>;
    }
    await expect(failure!.reconcile()).rejects.toThrow('publish offline');
    await expect(failure!.reconcile()).resolves.toBe(canonical);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(exactRead).toHaveBeenCalledTimes(1);
    expect(onCommitted.mock.calls).toEqual([[canonical], [canonical]]);
});

import { serialize, deserialize } from 'node:v8';
Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
import {
    prepareScopeOperations,
    applyPreparedScopeOperations,
    ScopeOwnerChanged,
    ScopePostCommitError,
    afterScopeCommit,
    loadPlannerOwnerContext,
    projectScopeOperation,
    withScopeOwnerCommit,
} from '../scopePlannerAdapter';
import {
    getPlannerContext,
    previewPlannerChanges,
    applyPlannerChanges,
    PlannerHttpError,
} from '../plannerService';
import { ownerLocalDate } from '../ownerTime';
import { getCurrentUser } from '../userUtils';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import * as projectService from '../projectsService';
import { upsertProjectsByUid } from '../projectsService';
import { requestPreparedScope } from '../../components/Planner/PreparedScopeRequestHost';
jest.mock('../../components/Planner/PreparedScopeRequestHost', () => ({
    requestPreparedScope: jest.fn(),
}));
jest.mock('../csrfService', () => ({
    getCsrfToken: jest.fn().mockResolvedValue('synthetic-csrf'),
}));
jest.mock('../plannerService', () => ({
    ...jest.requireActual('../plannerService'),
    getPlannerContext: jest.fn(),
    previewPlannerChanges: jest.fn(),
    applyPlannerChanges: jest.fn(),
}));
jest.mock('../userUtils', () => ({ getCurrentUser: jest.fn() }));
const ownerMock = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
const PROJECT_UID = '00000000-0000-4000-8000-000000001201',
    AREA_UID = '00000000-0000-4000-8000-000000001202',
    GOAL_UID = '00000000-0000-4000-8000-000000001203';
const ETAG = 'a'.repeat(64);
const canonicalProject = (extra: any = {}) => ({
    uid: PROJECT_UID,
    name: 'Studio',
    description: null,
    priority: null,
    due_date_at: null,
    area_uid: null,
    goal_uid: null,
    color: null,
    status: 'not_started',
    archived_at: null,
    scope_etag: ETAG,
    ...extra,
});
const contextFixture = (extra: any = {}) => {
    const day = ownerLocalDate(new Date(), 'UTC');
    return {
        contract_version: 1,
        from: day,
        to: day,
        context_etag: 'c'.repeat(64),
        etag: `"context:${'c'.repeat(64)}"`,
        settings: {
            timezone: 'UTC',
            life_planner: { area_balance_targets: {}, goal_cadences: {} },
        },
        projects: [canonicalProject()],
        goals: [],
        areas: [],
        tasks: [],
        blocks: [],
        virtual_containers: [],
        warnings: [],
        ...extra,
    } as unknown as PlannerContextEnvelope;
};
beforeEach(() => {
    jest.clearAllMocks();
    ownerMock.mockReturnValue({ uid: 'owner-1', timezone: 'UTC' } as any);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const uid = decodeURIComponent(String(input).split('/').pop()!);
        return {
            ok: true,
            json: async () => ({
                id: 73,
                uid,
                name: 'Native project',
                area_id: null,
                goal_id: null,
                Area: null,
                Goal: null,
                tags: [],
            }),
        } as Response;
    });
});
it.each([
    [
        null,
        {
            type: 'scope_create',
            scope_type: 'project',
            uid: PROJECT_UID,
            expected_absent: true,
            name: 'Studio',
            description: 'Launch',
            priority: 2,
            due_date_at: '2026-11-30T21:00:00.000Z',
            area_uid: AREA_UID,
            goal_uid: GOAL_UID,
            color: '#2563eb',
        },
    ],
    [
        { uid: PROJECT_UID, scope_etag: ETAG },
        {
            type: 'scope_update',
            scope_type: 'project',
            uid: PROJECT_UID,
            expected_etag: ETAG,
            name: 'Studio',
            description: 'Launch',
            priority: 2,
            due_date_at: '2026-11-30T21:00:00.000Z',
            area_uid: AREA_UID,
            goal_uid: GOAL_UID,
            color: '#2563eb',
            status: 'planned',
        },
    ],
])('builds exact Project create/update operation', (current, expected) => {
    const draft = {
        uid: PROJECT_UID,
        name: 'Studio',
        description: 'Launch',
        priority: 2,
        due_date_at: '2026-12-01',
        area_uid: AREA_UID,
        goal_uid: GOAL_UID,
        color: '#2563eb',
        status: 'planned' as const,
    };
    expect(
        projectScopeOperation(current as any, draft, 'Europe/Moscow')
    ).toEqual(expected);
});
it('uses active-only default context and exact UID/type for archived detail hydration', async () => {
    const read = getPlannerContext as jest.MockedFunction<
            typeof getPlannerContext
        >,
        context = contextFixture();
    read.mockResolvedValue(context);
    await loadPlannerOwnerContext();
    expect(read).toHaveBeenLastCalledWith(
        expect.objectContaining({ includeArchived: false }),
        'owner-1'
    );
    expect(read.mock.calls[0][0]).not.toHaveProperty('query');
    const target = {
        type: 'project' as const,
        uid: PROJECT_UID,
        archived: true,
    };
    await loadPlannerOwnerContext(target);
    expect(read).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: target }),
        'owner-1'
    );
    expect(read.mock.calls[1][0]).not.toHaveProperty('query');
    expect(read.mock.calls[1][0]).not.toHaveProperty('limit');
});
it('retains the exact sealed Project-create UID and bypasses a permanently broken effect materializer', async () => {
    const canonical = { uid: PROJECT_UID, name: 'Studio' },
        materialize = jest.fn().mockRejectedValue(new Error('effect mismatch')),
        reconcileExact = jest.fn().mockResolvedValue(canonical);
    let failure: ScopePostCommitError<typeof canonical> | null = null;
    try {
        await afterScopeCommit([PROJECT_UID], materialize, reconcileExact);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof canonical>;
    }
    expect(failure).not.toBeNull();
    expect(failure!.targetUids).toEqual([PROJECT_UID]);
    await expect(failure!.reconcile()).resolves.toEqual(canonical);
    expect(materialize).toHaveBeenCalledTimes(1);
    expect(reconcileExact).toHaveBeenCalledTimes(1);
});
it('turns an owner publication failure into a deferred committed latch that retries only the same saved value', async () => {
    const saved = { uid: PROJECT_UID, name: 'Studio' },
        runApply = jest.fn().mockResolvedValue(saved),
        publish = jest
            .fn()
            .mockRejectedValueOnce(new Error('owner offline'))
            .mockResolvedValueOnce(undefined);
    let failure: ScopePostCommitError<typeof saved> | null = null;
    try {
        await withScopeOwnerCommit([PROJECT_UID], runApply, publish);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof saved>;
    }
    expect(failure?.deferReconcile).toBe(true);
    await expect(failure!.reconcile()).resolves.toBe(saved);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls).toEqual([[saved], [saved]]);
    expect(publish.mock.calls[0][0]).toBe(publish.mock.calls[1][0]);
});
it('memoizes the exact canonical row before retrying a failed owner callback', async () => {
    const canonical = { uid: PROJECT_UID, name: 'Canonical' },
        exact = jest.fn().mockResolvedValue(canonical),
        adapterFailure = new ScopePostCommitError(
            new Error('effect mismatch'),
            [PROJECT_UID],
            exact
        ),
        runApply = jest.fn().mockRejectedValue(adapterFailure),
        publish = jest
            .fn()
            .mockRejectedValueOnce(new Error('owner offline'))
            .mockResolvedValueOnce(undefined);
    let failure: ScopePostCommitError<typeof canonical> | null = null;
    try {
        await withScopeOwnerCommit([PROJECT_UID], runApply, publish);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof canonical>;
    }
    expect(failure?.deferReconcile).toBe(false);
    await expect(failure!.reconcile()).rejects.toThrow('owner offline');
    await expect(failure!.reconcile()).resolves.toBe(canonical);
    expect(exact).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls).toEqual([[canonical], [canonical]]);
});
it('delegates nested committed recovery to the fresh authoritative owner before any route-bound exact read', async () => {
    const canonical = { uid: PROJECT_UID, name: 'Canonical' },
        routeRead = jest
            .fn()
            .mockRejectedValue(new Error('PLANNER_CONTEXT_LOAD_SUPERSEDED')),
        freshRead = jest.fn(async (reload: () => Promise<void>) => {
            await reload();
            return canonical;
        }),
        inner = new ScopePostCommitError(
            new Error('effect mismatch'),
            [PROJECT_UID],
            routeRead,
            { reconcileAuthoritatively: freshRead }
        ),
        runApply = jest.fn().mockRejectedValue(inner);
    let failure: ScopePostCommitError<typeof canonical> | null = null;
    try {
        await withScopeOwnerCommit([PROJECT_UID], runApply, jest.fn());
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof canonical>;
    }
    const reload = jest.fn().mockResolvedValue(undefined);
    await expect(failure!.reconcileAuthoritatively!(reload)).resolves.toBe(
        canonical
    );
    await expect(failure!.reconcileAuthoritatively!(reload)).resolves.toBe(
        canonical
    );
    expect(routeRead).not.toHaveBeenCalled();
    expect(freshRead).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(2);
});
it('captures the apply owner and blocks every canonical read and publication during an auth switch', async () => {
    let current = 'owner-1';
    ownerMock.mockImplementation(
        () => ({ uid: current, timezone: 'UTC' }) as any
    );
    const saved = { uid: PROJECT_UID, name: 'Committed' },
        publish = jest.fn(),
        runApply = jest.fn().mockImplementation(async () => {
            current = 'owner-2';
            return saved;
        });
    let failure: ScopePostCommitError<typeof saved> | null = null;
    try {
        await withScopeOwnerCommit([PROJECT_UID], runApply, publish);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof saved>;
    }
    expect(failure?.cause).toBeInstanceOf(ScopeOwnerChanged);
    expect(publish).not.toHaveBeenCalled();
    current = 'owner-1';
    await expect(failure!.reconcile()).resolves.toBe(saved);
    expect(runApply).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
});
it('memoizes an exact post-commit read before an owner switch blocks publication', async () => {
    let current = 'owner-1';
    ownerMock.mockImplementation(
        () => ({ uid: current, timezone: 'UTC' }) as any
    );
    const canonical = { uid: PROJECT_UID, name: 'Canonical' },
        exact = jest.fn().mockImplementation(async () => {
            current = 'owner-2';
            return canonical;
        }),
        adapterFailure = new ScopePostCommitError(
            new Error('effect mismatch'),
            [PROJECT_UID],
            exact
        ),
        publish = jest.fn(),
        runApply = jest.fn().mockRejectedValue(adapterFailure);
    let failure: ScopePostCommitError<typeof canonical> | null = null;
    try {
        await withScopeOwnerCommit([PROJECT_UID], runApply, publish);
    } catch (caught) {
        failure = caught as ScopePostCommitError<typeof canonical>;
    }
    await expect(failure!.reconcile()).rejects.toBeInstanceOf(
        ScopeOwnerChanged
    );
    expect(exact).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    current = 'owner-1';
    await expect(failure!.reconcile()).resolves.toBe(canonical);
    expect(exact).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
});
it('upserts a committed Project missing from a lagging list exactly once across callback replay', () => {
    const saved = { uid: PROJECT_UID, name: 'Committed' } as any,
        first = upsertProjectsByUid([], saved),
        second = upsertProjectsByUid(first, saved);
    expect(first).toEqual([saved]);
    expect(second).toEqual([saved]);
    expect(second[0]).toBe(saved);
});

it('rejects a context response obtained after the captured owner changed', async () => {
    const read = getPlannerContext as jest.MockedFunction<
        typeof getPlannerContext
    >;
    read.mockImplementation(async () => {
        ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
        return contextFixture();
    });
    await expect(loadPlannerOwnerContext()).rejects.toBeInstanceOf(
        ScopeOwnerChanged
    );
    expect(read).toHaveBeenCalledWith(expect.anything(), 'owner-1');
});
it('rejects a context response after a timezone change within one owner', async () => {
    const read = getPlannerContext as jest.MockedFunction<
        typeof getPlannerContext
    >;
    read.mockImplementation(async () => {
        ownerMock.mockReturnValue({
            uid: 'owner-1',
            timezone: 'Europe/Moscow',
        } as any);
        return contextFixture();
    });
    await expect(loadPlannerOwnerContext()).rejects.toThrow(
        'OWNER_TIMEZONE_CONTEXT_MISMATCH'
    );
});
it('rejects an incomplete canonical context before exposing a scope CAS', async () => {
    (
        getPlannerContext as jest.MockedFunction<typeof getPlannerContext>
    ).mockResolvedValue({ settings: { timezone: 'UTC' } } as any);
    await expect(loadPlannerOwnerContext()).rejects.toThrow(
        'PLANNER_CONTEXT_INVALID'
    );
});
it('freezes protected choices and refuses changed or invalid values on exact retry', async () => {
    const preview = jest.fn().mockResolvedValue({
            preview_hash: ETAG,
            impact_hash: ETAG,
            protected_options: { block: ['keep', 'cancel'] },
            summary: { operation_count: 1, effect_count: 1 },
            normalized_effects: [],
        }),
        apply = jest.fn().mockRejectedValue(new Error('timeout')),
        deps: any = { preview, apply, newRequestId: () => PROJECT_UID };
    const prepared = await prepareScopeOperations(
        [
            {
                type: 'scope_create',
                scope_type: 'project',
                uid: PROJECT_UID,
                expected_absent: true,
                name: 'Studio',
            },
        ],
        deps
    );
    await expect(
        applyPreparedScopeOperations(prepared, { block: 'keep' }, deps)
    ).rejects.toThrow('timeout');
    await expect(
        applyPreparedScopeOperations(prepared, { block: 'cancel' }, deps)
    ).rejects.toThrow('PROTECTED_CHOICES_CHANGED');
    await expect(
        applyPreparedScopeOperations(
            prepared,
            { block: 'invalid' } as any,
            deps
        )
    ).rejects.toThrow('PROTECTED_CHOICES_INCOMPLETE');
    expect(apply).toHaveBeenCalledTimes(1);
});
it('runs durable post-reload owner work once and remembers completion before an auth switch', async () => {
    let current = 'owner-1';
    ownerMock.mockImplementation(
        () => ({ uid: current, timezone: 'UTC' }) as any
    );
    const saved = { uid: PROJECT_UID, name: 'Committed' },
        durable = jest.fn(async () => {
            current = 'owner-2';
        }),
        publish = Object.assign(
            jest.fn().mockRejectedValue(new Error('unmounted')),
            { afterAuthoritativeReload: durable }
        );
    const failure = (await withScopeOwnerCommit(
        [PROJECT_UID],
        async () => saved,
        publish
    ).catch((error) => error)) as ScopePostCommitError<typeof saved>;
    const reload = jest.fn().mockResolvedValue(undefined);
    await expect(
        failure.reconcileAuthoritatively!(reload)
    ).rejects.toBeInstanceOf(ScopeOwnerChanged);
    expect(durable).toHaveBeenCalledWith(saved);
    current = 'owner-1';
    await expect(failure.reconcileAuthoritatively!(reload)).resolves.toBe(
        saved
    );
    expect(durable).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
});

it('captures the default preview owner and refuses an Apply by another owner', async () => {
    (previewPlannerChanges as jest.Mock).mockResolvedValue({
        preview_hash: ETAG,
        impact_hash: ETAG,
        protected_options: {},
        summary: {},
        normalized_effects: [],
    });
    const operation: any = {
        type: 'scope_create',
        scope_type: 'project',
        uid: PROJECT_UID,
        expected_absent: true,
        name: 'Original',
    };
    const promise = prepareScopeOperations([operation]);
    operation.name = 'Changed';
    const prepared = await promise;
    expect(prepared.changes[0]).toMatchObject({ name: 'Original' });
    expect(Object.isFrozen(prepared.changes[0])).toBe(true);
    expect(previewPlannerChanges).toHaveBeenCalledWith(
        expect.objectContaining({
            changes: [expect.objectContaining({ name: 'Original' })],
        }),
        'owner-1'
    );
    ownerMock.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    await expect(
        applyPreparedScopeOperations(prepared, {})
    ).rejects.toBeInstanceOf(ScopeOwnerChanged);
    expect(applyPlannerChanges).not.toHaveBeenCalled();
});
it('prepares Project fields from frozen inputs and the displayed CAS before the owner context resolves', async () => {
    let resolve!: (value: PlannerContextEnvelope) => void;
    (getPlannerContext as jest.Mock).mockReturnValue(
        new Promise((done) => {
            resolve = done;
        })
    );
    (previewPlannerChanges as jest.Mock).mockResolvedValue({
        preview_hash: ETAG,
        impact_hash: ETAG,
        protected_options: {},
        summary: {},
        normalized_effects: [],
    });
    const current: any = canonicalProject(),
        patch: any = { name: 'Edited', description: null };
    const prepare = (projectService as any).prepareUpdateProject;
    expect(typeof prepare).toBe('function');
    const pending = prepare(current, patch);
    current.scope_etag = 'b'.repeat(64);
    patch.name = 'Rebound';
    resolve(contextFixture());
    const prepared = await pending;
    expect(prepared.changes[0]).toMatchObject({
        type: 'scope_update',
        uid: PROJECT_UID,
        expected_etag: ETAG,
        name: 'Edited',
        description: null,
    });
    expect(prepared.targets[0].current.scope_etag).toBe(ETAG);
    expect(Object.isFrozen(prepared.targets[0].current)).toBe(true);
});

const previewFixture = () => ({
    preview_hash: ETAG,
    impact_hash: ETAG,
    protected_options: {},
    summary: { operation_count: 1, effect_count: 1 },
    normalized_effects: [],
});
const projectReceipt = (prepared: any, extra: any = {}) => ({
    contract_version: 1,
    request_id: prepared.idempotencyKey,
    context_etag: null,
    effects: prepared.targets.map((target: any, index: number) => ({
        type: target.expectedEtag === null ? 'scope_create' : 'scope_update',
        target_type: 'project',
        uid: target.uid,
        ...(target.expectedEtag === null
            ? { expected_absent: true }
            : { expected_etag: target.expectedEtag }),
        before: target.current ? { ...target.current } : null,
        after: {
            ...canonicalProject({
                uid: target.uid,
                name: prepared.changes[index].name,
                scope_etag: undefined,
            }),
            etag: 'b'.repeat(64),
        },
        ...extra,
    })),
});
it.each(['request', 'precondition', 'target', 'afterUid', 'etag'])(
    'refuses a malformed %s receipt without treating it as a committed read failure',
    async (kind) => {
        (getPlannerContext as jest.Mock).mockResolvedValue(contextFixture());
        (previewPlannerChanges as jest.Mock).mockResolvedValue(
            previewFixture()
        );
        const prepared = await projectService.prepareUpdateProject(
                canonicalProject() as any,
                { name: 'Edited' }
            ),
            receipt = projectReceipt(prepared);
        if (kind === 'request') receipt.request_id = AREA_UID;
        if (kind === 'precondition')
            receipt.effects[0].expected_etag = 'd'.repeat(64);
        if (kind === 'target') receipt.effects[0].uid = AREA_UID;
        if (kind === 'afterUid') receipt.effects[0].after.uid = AREA_UID;
        if (kind === 'etag') receipt.effects[0].after.etag = ETAG;
        (applyPlannerChanges as jest.Mock).mockResolvedValue(receipt);
        (getPlannerContext as jest.Mock).mockClear();
        const error = await projectService
            .applyPreparedProject(prepared, {})
            .catch((caught) => caught);
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(ScopePostCommitError);
        expect(getPlannerContext).not.toHaveBeenCalled();
    }
);
it('recovers a valid committed Project by exact canonical read without another Apply', async () => {
    (getPlannerContext as jest.Mock).mockResolvedValue(contextFixture());
    (previewPlannerChanges as jest.Mock).mockResolvedValue(previewFixture());
    const prepared = await projectService.prepareUpdateProject(
        canonicalProject() as any,
        { name: 'Edited' }
    );
    (applyPlannerChanges as jest.Mock).mockResolvedValue(
        projectReceipt(prepared)
    );
    (getPlannerContext as jest.Mock).mockRejectedValueOnce(
        new Error('offline')
    );
    const error = (await projectService
        .applyPreparedProject(prepared, {})
        .catch((caught) => caught)) as ScopePostCommitError<any[]>;
    expect(error).toBeInstanceOf(ScopePostCommitError);
    (getPlannerContext as jest.Mock).mockResolvedValue(
        contextFixture({
            projects: [
                canonicalProject({
                    name: 'Edited',
                    scope_etag: 'b'.repeat(64),
                }),
            ],
        })
    );
    await expect(error.reconcile()).resolves.toEqual([
        expect.objectContaining({
            uid: PROJECT_UID,
            name: 'Edited',
            scope_etag: 'b'.repeat(64),
        }),
    ]);
    expect(applyPlannerChanges).toHaveBeenCalledTimes(1);
    expect(getPlannerContext).toHaveBeenLastCalledWith(
        expect.objectContaining({
            scope: { type: 'project', uid: PROJECT_UID, archived: false },
        }),
        'owner-1'
    );
});
it('does not replace changed Project cache rows or drop unrelated concurrent rows', () => {
    const baseline = [canonicalProject()],
        current = [
            canonicalProject({ name: 'Newer', scope_etag: 'd'.repeat(64) }),
            canonicalProject({ uid: AREA_UID, name: 'Concurrent' }),
        ],
        saved = canonicalProject({ name: 'Saved', scope_etag: 'b'.repeat(64) });
    expect((upsertProjectsByUid as any)(current, saved, baseline)).toEqual(
        current
    );
});
it('rejects a native Project read after the captured owner changes during body parsing', async () => {
    global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => {
            ownerMock.mockReturnValue({
                uid: 'owner-2',
                timezone: 'UTC',
            } as any);
            return canonicalProject();
        },
    });
    await expect(
        (projectService.fetchProjectBySlug as any)(PROJECT_UID, 'owner-1')
    ).rejects.toBeInstanceOf(ScopeOwnerChanged);
});

it('routes native Project creation into the owner-captured prepared host with no legacy POST', async () => {
    const saved = canonicalProject();
    (requestPreparedScope as jest.Mock).mockResolvedValue(saved);
    global.fetch = jest
        .fn()
        .mockResolvedValue({ ok: true, json: async () => saved });
    const stale = jest.fn(),
        published = jest.fn();
    await expect(
        (projectService.createProject as any)(
            { name: 'Studio' },
            stale,
            published
        )
    ).resolves.toEqual(saved);
    expect(requestPreparedScope).toHaveBeenCalledWith(
        expect.any(Function),
        expect.any(Function),
        stale,
        'owner-1'
    );
    expect(global.fetch).not.toHaveBeenCalled();
});

it('preserves a Project removed from the live cache after its publication baseline was captured', () => {
    const baseline = [canonicalProject()],
        saved = canonicalProject({ name: 'Saved', scope_etag: 'b'.repeat(64) });
    expect(upsertProjectsByUid([], saved as any, baseline as any)).toEqual([]);
});
it('keeps a two-Project batch UID, context seal and request UUID exact across an unknown retry', async () => {
    (getPlannerContext as jest.Mock).mockResolvedValue(contextFixture());
    (previewPlannerChanges as jest.Mock).mockResolvedValue({
        ...previewFixture(),
        summary: { operation_count: 2, effect_count: 2 },
    });
    const drafts: any[] = [
            { name: 'One', area_uid: null },
            { name: 'Two', goal_uid: null },
        ],
        pending = projectService.prepareCreateProjects(drafts);
    drafts[0].name = 'Mutated';
    const prepared = await pending;
    expect(prepared.targets).toHaveLength(2);
    expect(new Set(prepared.targets.map((row) => row.uid)).size).toBe(2);
    expect(prepared.context).toMatchObject({ context_etag: 'c'.repeat(64) });
    expect(prepared.changes[0]).toMatchObject({ name: 'One', area_uid: null });
    expect(Object.isFrozen(prepared.context)).toBe(true);
    (applyPlannerChanges as jest.Mock).mockRejectedValue(new Error('timeout'));
    await expect(
        projectService.applyPreparedProjects(prepared, {})
    ).rejects.toThrow('timeout');
    await expect(
        projectService.applyPreparedProjects(prepared, {})
    ).rejects.toThrow('timeout');
    const calls = (applyPlannerChanges as jest.Mock).mock.calls;
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0][0].idempotencyKey).toBe(prepared.idempotencyKey);
    expect(calls[0][1]).toBe('owner-1');
});
it('materializes a fresh created Project from its exact receipt and canonical scope row', async () => {
    (getPlannerContext as jest.Mock).mockResolvedValue(contextFixture());
    (previewPlannerChanges as jest.Mock).mockResolvedValue(previewFixture());
    const prepared = await projectService.prepareCreateProject({
            name: 'Studio',
            area_uid: null,
            goal_uid: null,
        }),
        uid = prepared.targets[0].uid;
    (applyPlannerChanges as jest.Mock).mockResolvedValue(
        projectReceipt(prepared)
    );
    (getPlannerContext as jest.Mock).mockResolvedValue(
        contextFixture({
            projects: [canonicalProject({ uid, scope_etag: 'b'.repeat(64) })],
        })
    );
    await expect(
        projectService.applyPreparedProject(prepared, {})
    ).resolves.toMatchObject({ uid, scope_etag: 'b'.repeat(64) });
    expect(applyPlannerChanges).toHaveBeenCalledTimes(1);
});
it('publishes the rich native Project projection with authoritative planner fields', async () => {
    const native = {
        id: 73,
        uid: PROJECT_UID,
        name: 'Edited',
        description: 'Native detail',
        area_id: 12,
        goal_id: 13,
        Area: { id: 12, uid: AREA_UID, name: 'Work' },
        Goal: { id: 13, uid: GOAL_UID, title: 'Publish' },
        Tags: [{ id: 14, uid: 'tag-14', name: 'launch' }],
        tags: [{ id: 14, uid: 'tag-14', name: 'launch' }],
        image_url: '/project-banner.png',
        task_sort_order: 'created_at:desc',
    };
    global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => native,
    });
    (getPlannerContext as jest.Mock).mockResolvedValue(contextFixture());
    (previewPlannerChanges as jest.Mock).mockResolvedValue(previewFixture());
    const prepared = await projectService.prepareUpdateProject(
        canonicalProject({
            id: native.id,
            description: native.description,
            Area: native.Area,
            Goal: native.Goal,
            tags: native.tags,
            image_url: native.image_url,
        }) as any,
        {
            name: 'Edited',
            area_uid: AREA_UID,
            goal_uid: GOAL_UID,
        }
    );
    const receipt = projectReceipt(prepared);
    Object.assign(receipt.effects[0].after, {
        name: 'Edited',
        description: 'Native detail',
        area_uid: AREA_UID,
        goal_uid: GOAL_UID,
    });
    (applyPlannerChanges as jest.Mock).mockResolvedValue(receipt);
    (getPlannerContext as jest.Mock).mockResolvedValue(
        contextFixture({
            projects: [
                canonicalProject({
                    name: 'Edited',
                    description: 'Native detail',
                    area_uid: AREA_UID,
                    goal_uid: GOAL_UID,
                    scope_etag: 'b'.repeat(64),
                }),
            ],
        })
    );

    await expect(
        projectService.applyPreparedProject(prepared, {})
    ).resolves.toMatchObject({
        id: 73,
        uid: PROJECT_UID,
        name: 'Edited',
        area_uid: AREA_UID,
        goal_uid: GOAL_UID,
        scope_etag: 'b'.repeat(64),
        Area: native.Area,
        Goal: native.Goal,
        tags: native.tags,
        image_url: native.image_url,
        task_sort_order: native.task_sort_order,
    });
    expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/project/${PROJECT_UID}`),
        expect.objectContaining({ credentials: 'include' })
    );
});
it('uses an auth-safe owner-bound native Project read without scheduling a document redirect', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ code: 'UNAUTHENTICATED' }),
    });
    try {
        await expect(
            projectService.fetchProjectBySlug(PROJECT_UID, 'owner-1')
        ).rejects.toBeInstanceOf(PlannerHttpError);
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
it.each(['scope_etag', 'uid'])(
    'refuses Project update without its displayed %s before preview',
    async (field) => {
        const input: any = canonicalProject();
        delete input[field];
        await expect(
            projectService.prepareUpdateProject(input, { name: 'Edit' })
        ).rejects.toThrow(
            field === 'uid'
                ? 'PROJECT_UID_REQUIRED'
                : 'DISPLAYED_PROJECT_ETAG_REQUIRED'
        );
        expect(previewPlannerChanges).not.toHaveBeenCalled();
        expect(getPlannerContext).not.toHaveBeenCalled();
    }
);

it('reads a superseding same-target canonical row only after explicit committed CAS recovery', async () => {
    const before = { uid: PROJECT_UID, scope_etag: ETAG },
        current = { uid: PROJECT_UID, scope_etag: 'b'.repeat(64) },
        read = jest.fn().mockResolvedValue(current),
        run = jest.fn().mockResolvedValue(before),
        publish = jest
            .fn()
            .mockRejectedValueOnce(
                new ScopePostCommitError(
                    new Error('SCOPE_CLIENT_CAS_FAILED'),
                    [PROJECT_UID],
                    read,
                    { deferReconcile: true }
                )
            )
            .mockResolvedValue(undefined);
    const failure = (await withScopeOwnerCommit(
        [PROJECT_UID],
        run,
        publish
    ).catch((error) => error)) as ScopePostCommitError<typeof before>;
    expect(failure.deferReconcile).toBe(true);
    expect(read).not.toHaveBeenCalled();
    await expect(failure.reconcile()).resolves.toBe(current);
    expect(read).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls).toEqual([[before], [current]]);
});
it('does not adopt a CAS recovery closure for a different committed target', async () => {
    const saved = { uid: PROJECT_UID },
        read = jest.fn().mockResolvedValue({ uid: AREA_UID }),
        publish = jest
            .fn()
            .mockRejectedValue(
                new ScopePostCommitError(
                    new Error('SCOPE_CLIENT_CAS_FAILED'),
                    [AREA_UID],
                    read,
                    { deferReconcile: true }
                )
            );
    const failure = (await withScopeOwnerCommit(
        [PROJECT_UID],
        async () => saved,
        publish
    ).catch((error) => error)) as ScopePostCommitError<typeof saved>;
    await expect(failure.reconcile()).rejects.toBeInstanceOf(
        ScopePostCommitError
    );
    expect(read).not.toHaveBeenCalled();
});

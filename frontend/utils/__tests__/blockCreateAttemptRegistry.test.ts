import { deserialize, serialize } from 'node:v8';
import {
    PlannerHttpError,
    applyPlannerChanges,
    previewPlannerChanges,
} from '../plannerService';
import {
    __resetBlockCreateAttemptsForTests,
    applyBlockCreateAttempt,
    beginBlockCreateAttempt,
    BlockCreateAttemptLocked,
    getBlockCreateAttemptSnapshot,
    recoverBlockCreateAttempt,
    setBlockCreateChoice,
    type BlockCreateDraft,
} from '../blockCreateAttemptRegistry';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import { getCurrentUser } from '../userUtils';
Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: (value: unknown) => deserialize(serialize(value)),
});
jest.mock('../plannerService', () => {
    const actual = jest.requireActual('../plannerService');
    return {
        ...actual,
        previewPlannerChanges: jest.fn(),
        applyPlannerChanges: jest.fn(),
    };
});
jest.mock('../userUtils', () => ({ getCurrentUser: jest.fn() }));
const previewMock = previewPlannerChanges as jest.MockedFunction<
        typeof previewPlannerChanges
    >,
    applyMock = applyPlannerChanges as jest.MockedFunction<
        typeof applyPlannerChanges
    >,
    OWNER = 'owner-1',
    UID = '00000000-0000-4000-8000-000000001811',
    TASK = '00000000-0000-4000-8000-000000001812';
const draft = (patch: Partial<BlockCreateDraft> = {}): BlockCreateDraft => ({
    uid: UID,
    initialDate: '2026-09-01',
    ownerTimezone: 'UTC',
    context: {
        from: '2026-09-01',
        to: '2026-09-07',
        context_etag: 'c'.repeat(64),
    },
    kind: 'task',
    taskUid: TASK,
    startLocal: '2026-09-01T09:00',
    endLocal: '2026-09-01T09:30',
    startAt: '2026-09-01T09:00:00.000Z',
    endAt: '2026-09-01T09:30:00.000Z',
    lockPolicy: 'flexible',
    startDisambiguation: 'reject',
    endDisambiguation: 'reject',
    ...patch,
});
const block = (uid = UID): ScheduleBlock => ({
    uid,
    task_uid: TASK,
    task: {
        uid: TASK,
        name: 'Task',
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
    start_at: '2026-09-01T09:00:00.000Z',
    end_at: '2026-09-01T09:30:00.000Z',
    state: 'scheduled',
    lock_policy: 'flexible',
    notification_mode: 'default',
    outcome: null,
    version: 1,
});
const preview = {
        summary: { operation_count: 1, effect_count: 1 },
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        protected_options: {
            gate: { expected_version: 1, choices: ['keep', 'cancel'] as const },
        },
        normalized_effects: [],
    },
    applied = {
        contract_version: 1 as const,
        request_id: '00000000-0000-4000-8000-000000001813',
        context_etag: null,
        effects: [],
    };
beforeEach(() => {
    jest.clearAllMocks();
    __resetBlockCreateAttemptsForTests();
    (
        getCurrentUser as jest.MockedFunction<typeof getCurrentUser>
    ).mockReturnValue({ uid: OWNER, timezone: 'UTC' } as any);
    previewMock.mockResolvedValue(preview as any);
    applyMock.mockResolvedValue(applied as any);
});
it('coalesces only the same draft and replays an ambiguous cross-date Apply with identical context, bytes, UID, choices, and key after no component remains', async () => {
    let releasePreview!: (value: any) => void;
    previewMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                releasePreview = resolve;
            })
    );
    const sealed = draft({
            startLocal: '2026-09-02T09:00',
            endLocal: '2026-09-02T09:30',
            startAt: '2026-09-02T09:00:00.000Z',
            endAt: '2026-09-02T09:30:00.000Z',
        }),
        first = beginBlockCreateAttempt(OWNER, sealed),
        second = beginBlockCreateAttempt(OWNER, sealed);
    expect(first).toBe(second);
    expect(() =>
        beginBlockCreateAttempt(
            OWNER,
            draft({ startLocal: '2026-09-03T09:00' })
        )
    ).toThrow(BlockCreateAttemptLocked);
    releasePreview(preview);
    const prepared = await first;
    setBlockCreateChoice(OWNER, 'gate', 'keep');
    applyMock
        .mockRejectedValueOnce(new TypeError('response lost'))
        .mockResolvedValueOnce(applied as any);
    await expect(applyBlockCreateAttempt(OWNER)).rejects.toThrow(
        'response lost'
    );
    expect(getBlockCreateAttemptSnapshot(OWNER).entry).toMatchObject({
        phase: 'ambiguous',
        dispatched: true,
        draft: { uid: UID, startLocal: '2026-09-02T09:00' },
    });
    const exact = jest.fn().mockResolvedValue(block());
    await expect(
        recoverBlockCreateAttempt(OWNER, exact)
    ).resolves.toMatchObject({ kind: 'committed', block: { uid: UID } });
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[1][0]).toEqual(applyMock.mock.calls[0][0]);
    expect(applyMock.mock.calls[1][0].context).toBe(
        applyMock.mock.calls[0][0].context
    );
    expect(applyMock.mock.calls[1][0].context).toEqual(sealed.context);
    expect(applyMock.mock.calls[1][0].idempotencyKey).toBe(
        prepared.idempotencyKey
    );
    expect((applyMock.mock.calls[1][0].changes[0] as any).uid).toBe(UID);
    expect(applyMock.mock.calls[1][0].protectedChoices).toEqual({
        gate: 'keep',
    });
    expect(exact).toHaveBeenCalledWith(UID, '2026-09-02');
    expect(getBlockCreateAttemptSnapshot(OWNER).entry).toBeNull();
});
it('retains a committed UID through failed publication and retries only the exact reload', async () => {
    await beginBlockCreateAttempt(OWNER, draft());
    setBlockCreateChoice(OWNER, 'gate', 'keep');
    await applyBlockCreateAttempt(OWNER);
    const exact = jest
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(block());
    await expect(recoverBlockCreateAttempt(OWNER, exact)).rejects.toThrow(
        'offline'
    );
    expect(getBlockCreateAttemptSnapshot(OWNER).entry).toMatchObject({
        phase: 'committed-reload',
        draft: { uid: UID },
    });
    await expect(
        recoverBlockCreateAttempt(OWNER, exact)
    ).resolves.toMatchObject({ kind: 'committed', block: { uid: UID } });
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(exact.mock.calls).toEqual([
        [UID, '2026-09-01'],
        [UID, '2026-09-01'],
    ]);
});
it.each([409, 412])(
    'never freshens an Apply-time %i identity and clears only after authoritative reload',
    async (status) => {
        await beginBlockCreateAttempt(OWNER, draft());
        setBlockCreateChoice(OWNER, 'gate', 'keep');
        applyMock.mockRejectedValueOnce(
            new PlannerHttpError(status, 'STALE_VERSION', 'stale')
        );
        await expect(applyBlockCreateAttempt(OWNER)).rejects.toBeInstanceOf(
            PlannerHttpError
        );
        const exact = jest
            .fn()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(null);
        await expect(recoverBlockCreateAttempt(OWNER, exact)).rejects.toThrow(
            'offline'
        );
        expect(getBlockCreateAttemptSnapshot(OWNER).entry).toMatchObject({
            phase: 'definitive-reload',
            draft: { uid: UID },
            collisionBeforeApply: false,
        });
        await expect(
            recoverBlockCreateAttempt(OWNER, exact)
        ).resolves.toMatchObject({
            kind: 'definitive-no-commit',
            draft: { uid: UID },
        });
        expect(previewMock).toHaveBeenCalledTimes(1);
        expect(applyMock).toHaveBeenCalledTimes(1);
    }
);
it.each([408, 503])(
    'retries an Apply-time %i with the exact frozen request before exact publication reload',
    async (status) => {
        await beginBlockCreateAttempt(OWNER, draft());
        setBlockCreateChoice(OWNER, 'gate', 'keep');
        applyMock
            .mockRejectedValueOnce(
                new PlannerHttpError(status, 'TRANSIENT_FAILURE', 'retry')
            )
            .mockResolvedValueOnce(applied as any);
        await expect(applyBlockCreateAttempt(OWNER)).rejects.toBeInstanceOf(
            PlannerHttpError
        );
        const original = structuredClone(applyMock.mock.calls[0][0]);
        const exact = jest.fn().mockResolvedValue(block());
        await expect(
            recoverBlockCreateAttempt(OWNER, exact)
        ).resolves.toMatchObject({ kind: 'committed', block: { uid: UID } });
        expect(applyMock).toHaveBeenCalledTimes(2);
        expect(applyMock.mock.calls[1][0]).toEqual(original);
        expect((applyMock.mock.calls[1][0].changes[0] as any).uid).toBe(UID);
        expect(exact).toHaveBeenCalledWith(UID, '2026-09-01');
    }
);
it('allows a fresh UID only after a preview-time expected-absent collision and successful reload', async () => {
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(409, 'BLOCK_UID_EXISTS', 'collision')
    );
    await expect(
        beginBlockCreateAttempt(OWNER, draft())
    ).rejects.toBeInstanceOf(PlannerHttpError);
    const exact = jest.fn().mockResolvedValue(null),
        result = await recoverBlockCreateAttempt(OWNER, exact);
    expect(result).toMatchObject({
        kind: 'preview-collision',
        draft: { initialDate: '2026-09-01' },
    });
    expect(
        result?.kind === 'preview-collision' ? result.draft.uid : null
    ).not.toBe(UID);
    expect(applyMock).not.toHaveBeenCalled();
    expect(exact).toHaveBeenCalledWith(UID, '2026-09-01');
});
it('retains the same UID after a preview-time 412 reload and requires a new preview', async () => {
    previewMock.mockRejectedValueOnce(
        new PlannerHttpError(412, 'CONTEXT_CHANGED', 'stale')
    );
    await expect(
        beginBlockCreateAttempt(OWNER, draft())
    ).rejects.toBeInstanceOf(PlannerHttpError);
    const exact = jest.fn().mockResolvedValue(null),
        result = await recoverBlockCreateAttempt(OWNER, exact);
    expect(result).toMatchObject({
        kind: 'preview-stale',
        draft: { uid: UID },
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(applyMock).not.toHaveBeenCalled();
});
it('treats Apply-time 422 as definitive no-commit and never exposes exact replay', async () => {
    await beginBlockCreateAttempt(OWNER, draft());
    setBlockCreateChoice(OWNER, 'gate', 'keep');
    applyMock.mockRejectedValueOnce(
        new PlannerHttpError(422, 'VALIDATION_FAILED', 'invalid')
    );
    await expect(applyBlockCreateAttempt(OWNER)).rejects.toBeInstanceOf(
        PlannerHttpError
    );
    expect(getBlockCreateAttemptSnapshot(OWNER).entry).toMatchObject({
        phase: 'definitive-reload',
        draft: { uid: UID },
    });
    const exact = jest.fn().mockResolvedValue(null);
    await expect(
        recoverBlockCreateAttempt(OWNER, exact)
    ).resolves.toMatchObject({
        kind: 'definitive-no-commit',
        draft: { uid: UID },
    });
    expect(applyMock).toHaveBeenCalledTimes(1);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(getBlockCreateAttemptSnapshot(OWNER).entry).toBeNull();
});
it('isolates attempts by authenticated owner and rejects a stale owner before transport', async () => {
    const owner = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
    await beginBlockCreateAttempt('owner-1', draft());
    owner.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    await beginBlockCreateAttempt(
        'owner-2',
        draft({ uid: '00000000-0000-4000-8000-000000001814' })
    );
    expect(() => applyBlockCreateAttempt('owner-1')).toThrow(
        'BLOCK_CREATE_OWNER_CHANGED'
    );
    expect(getBlockCreateAttemptSnapshot('owner-1').entry?.draft.uid).toBe(UID);
    expect(getBlockCreateAttemptSnapshot('owner-2').entry?.draft.uid).toBe(
        '00000000-0000-4000-8000-000000001814'
    );
    expect(applyMock).not.toHaveBeenCalled();
});
it('stores a late prepared object only under its captured owner and never exposes it to the new owner', async () => {
    const owner = getCurrentUser as jest.MockedFunction<typeof getCurrentUser>;
    let release!: (value: any) => void;
    previewMock.mockImplementationOnce(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const pending = beginBlockCreateAttempt(OWNER, draft());
    owner.mockReturnValue({ uid: 'owner-2', timezone: 'UTC' } as any);
    release(preview);
    await expect(pending).rejects.toThrow('BLOCK_CREATE_OWNER_CHANGED');
    expect(getBlockCreateAttemptSnapshot(OWNER).entry).toMatchObject({
        phase: 'ready',
        draft: { uid: UID },
    });
    expect(getBlockCreateAttemptSnapshot('owner-2').entry).toBeNull();
    owner.mockReturnValue({ uid: OWNER, timezone: 'UTC' } as any);
    await expect(
        beginBlockCreateAttempt(OWNER, draft())
    ).resolves.toMatchObject({ preview });
    expect(previewMock).toHaveBeenCalledTimes(1);
});

import fs from 'node:fs';
import path from 'node:path';
import {
    materializeAgreementEffect,
    materializeScopeEffect,
    materializeTaskEffect,
    terminalEffect,
} from '../plannerEffectMapper';
const TASK_UID = '00000000-0000-4000-8000-000000000111',
    AREA_UID = '00000000-0000-4000-8000-000000000112',
    NOTE_UID = '00000000-0000-4000-8000-000000000113';
const TASK_ETAG_4 =
    '"task:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:4"';
const TASK_ETAG_5 =
    '"task:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:5"';
const TASK_ETAG_8 =
    '"task:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc:8"';
const TASK_ETAG_2 =
    '"task:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd:2"';
it('maps a real partial native task effect and copies the authoritative opaque ETag', async () => {
    const current: any[] = [
        {
            uid: TASK_UID,
            name: 'Before',
            status: 0,
            planner_revision: 4,
            etag: TASK_ETAG_4,
        },
    ];
    const read = jest.fn(
        async () =>
            ({
                uid: TASK_UID,
                name: 'After',
                status: 4,
                priority: 2,
                completed_at: null,
                planner_revision: 5,
                etag: TASK_ETAG_5,
            }) as any
    );
    const result: any = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000114',
        context_etag: null,
        effects: [
            {
                type: 'task_update',
                target_type: 'task',
                uid: TASK_UID,
                before: null,
                after: { status: 4 },
            },
        ],
    };
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['task_update'],
            expectedRevision: 4,
            current,
            read,
        })
    ).resolves.toMatchObject({
        uid: TASK_UID,
        name: 'After',
        status: 'waiting',
        priority: 2,
        planner_revision: 5,
        etag: TASK_ETAG_5,
    });
    expect(read).toHaveBeenCalledWith(TASK_UID);
    await expect(
        materializeTaskEffect({
            ...{
                result,
                uid: TASK_UID,
                types: ['task_update'],
                expectedRevision: 3,
                current,
                read,
            },
        })
    ).rejects.toThrow('TASK_CLIENT_CAS_FAILED');
});
it('maps public lifecycle state, rejects a partial-effect/refetch disagreement, and never invents after.uid', async () => {
    const current: any[] = [
        { uid: TASK_UID, status: 'waiting', planner_revision: 7 },
    ];
    const result: any = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000117',
        context_etag: null,
        effects: [
            {
                type: 'task_lifecycle',
                target_type: 'task',
                uid: TASK_UID,
                before: { status: 4 },
                after: { state: 'done', planner_revision: 8 },
            },
        ],
    };
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['task_lifecycle'],
            expectedRevision: 7,
            current,
            read: async () =>
                ({
                    uid: TASK_UID,
                    name: 'Done',
                    status: 2,
                    completed_at: '2026-09-01T10:00:00.000Z',
                    planner_revision: 8,
                    etag: TASK_ETAG_8,
                }) as any,
        })
    ).resolves.toMatchObject({
        status: 'done',
        planner_revision: 8,
        etag: TASK_ETAG_8,
    });
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['task_lifecycle'],
            expectedRevision: 7,
            current,
            read: async () =>
                ({
                    uid: TASK_UID,
                    status: 4,
                    planner_revision: 8,
                    etag: TASK_ETAG_8,
                }) as any,
        })
    ).rejects.toThrow('TASK_EFFECT_STATE_MISMATCH');
});
it('enforces an explicit terminal revision for an ordered create batch', async () => {
    const result: any = {
            contract_version: 1,
            request_id: '00000000-0000-4000-8000-000000000118',
            context_etag: null,
            effects: [
                {
                    type: 'recurrence_change',
                    target_type: 'task',
                    uid: TASK_UID,
                    before: { planner_revision: 1 },
                    after: { planner_revision: 2 },
                },
            ],
        },
        read = jest.fn(
            async () =>
                ({
                    uid: TASK_UID,
                    name: 'Series',
                    status: 0,
                    planner_revision: 2,
                    etag: TASK_ETAG_2,
                }) as any
        );
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['recurrence_change'],
            expectedRevision: null,
            expectedTerminalRevision: 2,
            current: [],
            read,
        })
    ).resolves.toMatchObject({ planner_revision: 2, etag: TASK_ETAG_2 });
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['recurrence_change'],
            expectedRevision: null,
            current: [],
            read,
        })
    ).rejects.toThrow('TASK_REFETCH_CAS_FAILED');
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['recurrence_change'],
            expectedRevision: null,
            expectedTerminalRevision: 0,
            current: [],
            read,
        })
    ).rejects.toThrow('TASK_TERMINAL_REVISION_INVALID');
});
it.each([
    undefined,
    '"task:raw-uid:5"',
    'W/"task:' + 'a'.repeat(64) + ':5"',
    '"task:' + 'A'.repeat(64) + ':5"',
    '"task:' + 'a'.repeat(64) + ':6"',
    '"task:' + 'a'.repeat(64) + ':5\r\nX:yes"',
])(
    'rejects missing, reconstructed, weak, malformed, or wrong-revision authoritative Task ETag',
    async (etag) => {
        const result: any = {
            contract_version: 1,
            effects: [
                {
                    type: 'task_update',
                    target_type: 'task',
                    uid: TASK_UID,
                    after: { status: 4 },
                },
            ],
        };
        await expect(
            materializeTaskEffect({
                result,
                uid: TASK_UID,
                types: ['task_update'],
                expectedRevision: 4,
                current: [{ uid: TASK_UID, planner_revision: 4 }] as any,
                read: async () =>
                    ({
                        uid: TASK_UID,
                        status: 4,
                        planner_revision: 5,
                        etag,
                    }) as any,
            })
        ).rejects.toThrow(/TASK_REFETCH_ETAG_/);
    }
);
it('rejects an unsafe authoritative Task revision before accepting its matching ETag suffix', async () => {
    const revision = Number.MAX_SAFE_INTEGER + 1,
        result: any = {
            contract_version: 1,
            effects: [
                {
                    type: 'task_update',
                    target_type: 'task',
                    uid: TASK_UID,
                    after: { status: 4 },
                },
            ],
        };
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['task_update'],
            expectedRevision: 4,
            expectedTerminalRevision: revision,
            current: [{ uid: TASK_UID, planner_revision: 4 }] as any,
            read: async () =>
                ({
                    uid: TASK_UID,
                    status: 4,
                    planner_revision: revision,
                    etag: `"task:${'a'.repeat(64)}:${revision}"`,
                }) as any,
        })
    ).rejects.toThrow('TASK_REFETCH_REVISION_MISSING');
});
it('rejects an unsafe explicit terminal revision before comparing CAS', async () => {
    const result: any = {
        contract_version: 1,
        effects: [
            {
                type: 'task_update',
                target_type: 'task',
                uid: TASK_UID,
                after: { status: 4 },
            },
        ],
    };
    await expect(
        materializeTaskEffect({
            result,
            uid: TASK_UID,
            types: ['task_update'],
            expectedRevision: 1,
            expectedTerminalRevision: Number.MAX_SAFE_INTEGER + 1,
            current: [{ uid: TASK_UID, planner_revision: 1 }] as any,
            read: async () =>
                ({
                    uid: TASK_UID,
                    status: 4,
                    planner_revision: 2,
                    etag: TASK_ETAG_2,
                }) as any,
        })
    ).rejects.toThrow('TASK_TERMINAL_REVISION_INVALID');
});
it('never reconstructs a Task ETag in the browser', () => {
    const source = fs.readFileSync(
        path.resolve(__dirname, '../plannerEffectMapper.ts'),
        'utf8'
    );
    expect(source).not.toMatch(
        /sha256Jcs|crypto\.subtle|const\s+taskEtag\s*=|task:\$\{[^}]*uid/i
    );
});
it('maps effect etag to scope_etag only after an authoritative complete native read', async () => {
    const next = 'c'.repeat(64);
    const result: any = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000115',
        context_etag: null,
        effects: [
            {
                type: 'scope_update',
                target_type: 'area',
                uid: AREA_UID,
                before: {},
                after: { description: 'Making', etag: next },
            },
        ],
    };
    const read = jest.fn(
        async () =>
            ({
                uid: AREA_UID,
                name: 'Work',
                description: 'Making',
                color: '#2563eb',
                scope_etag: next,
            }) as any
    );
    await expect(
        materializeScopeEffect({
            result,
            target: 'area',
            uid: AREA_UID,
            types: ['scope_update'],
            expectedEtag: 'a'.repeat(64),
            current: [{ uid: AREA_UID, scope_etag: 'a'.repeat(64) }] as any,
            read,
        })
    ).resolves.toMatchObject({
        uid: AREA_UID,
        name: 'Work',
        description: 'Making',
        color: '#2563eb',
        scope_etag: next,
    });
});
it('uses agreement target_type and verifies the authoritative refetch etag', async () => {
    const agreement = {
            uid: NOTE_UID,
            content: 'Before',
            etag: 'a'.repeat(64),
        },
        fresh = { uid: NOTE_UID, content: 'After', etag: 'd'.repeat(64) };
    const result: any = {
        contract_version: 1,
        request_id: '00000000-0000-4000-8000-000000000116',
        context_etag: null,
        effects: [
            {
                type: 'agreement_update',
                target_type: 'agreement',
                uid: NOTE_UID,
                before: null,
                after: { etag: fresh.etag },
            },
        ],
    };
    await expect(
        materializeAgreementEffect({
            result,
            uid: NOTE_UID,
            expectedEtag: agreement.etag,
            current: agreement,
            read: async () => fresh,
        })
    ).resolves.toEqual(fresh);
    expect(() =>
        terminalEffect(result, 'task', NOTE_UID, ['agreement_update'])
    ).toThrow('PLANNER_EFFECT_MISSING');
});

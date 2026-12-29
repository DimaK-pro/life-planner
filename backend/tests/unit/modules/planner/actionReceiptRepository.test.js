'use strict';

jest.mock('../../../../models', () => ({
    Action: {
        findOne: jest.fn(),
        create: jest.fn(),
    },
}));

const { Action } = require('../../../../models');
const {
    canonicalize,
} = require('../../../../modules/planner/domain/canonical-json');
const {
    buildApplyReceiptSeal,
    computeApplyRequestHash,
} = require('../../../../modules/planner/domain/apply-receipt-seal');
const repository = require('../../../../modules/planner/repositories/actionReceiptRepository');

const {
    RECEIPT_METADATA_VERSION,
    MAX_RECEIPT_METADATA_BYTES,
    findReceipt,
    readReceiptMetadata,
    buildIncomingReplaySeal,
    assertReplayOrConflict,
    createReceipt,
} = repository;

const REQUEST_ID = '00000000-0000-4000-8000-000000001301';
const TASK_UID = '00000000-0000-4000-8000-000000001302';
const TRANSACTION_NOW_MS = Date.parse('2026-09-01T08:00:00.000Z');
const transaction = Object.freeze({ id: 'receipt-tx' });

function sealInput(patch = {}) {
    return {
        contract_version: 1,
        request_id: REQUEST_ID,
        actor_kind: 'ui',
        principal_record_id: 'owner-receipt',
        context_from: '2026-09-01',
        context_to: '2026-09-07',
        context_etag: 'c'.repeat(64),
        preview_hash: 'a'.repeat(64),
        impact_hash: null,
        normalized_operations: [
            {
                type: 'task_update',
                uid: TASK_UID,
                expected_revision: 1,
                name: 'After',
            },
        ],
        preconditions: [
            {
                kind: 'row',
                target_type: 'task',
                uid: TASK_UID,
                expected_revision: 1,
            },
        ],
        protected_choices: {},
        ...patch,
    };
}

function receiptMetadata({
    seal = buildApplyReceiptSeal(sealInput()),
    ...patch
} = {}) {
    return {
        receipt_version: RECEIPT_METADATA_VERSION,
        request_hash: computeApplyRequestHash(seal),
        receipt_seal: seal,
        terminal_response: { ok: true },
        terminal_effects: [],
        ...patch,
    };
}

function receipt(metadata = receiptMetadata(), patch = {}) {
    return { metadata, ...patch };
}

function expectPlannerError(call, status, code) {
    expect.hasAssertions();
    try {
        call();
    } catch (error) {
        expect(error).toMatchObject({
            name: 'PlannerError',
            status,
            code,
        });
        return;
    }
    throw new Error(`EXPECTED_${code}`);
}

async function expectRejectedPlannerError(promise, status, code) {
    expect.hasAssertions();
    await expect(promise).rejects.toMatchObject({
        name: 'PlannerError',
        status,
        code,
    });
}

function metadataWithCanonicalSize(targetBytes) {
    const seal = buildApplyReceiptSeal(sealInput());
    const base = receiptMetadata({
        seal,
        terminal_response: { padding: '' },
    });
    const baseBytes = Buffer.byteLength(canonicalize(base), 'utf8');
    const remaining = targetBytes - baseBytes;
    if (remaining < 0) throw new Error('TARGET_TOO_SMALL');

    const multibyteCount = Math.floor(remaining / 2);
    const asciiCount = remaining - multibyteCount * 2;
    const metadata = {
        ...base,
        terminal_response: {
            padding: `${'é'.repeat(multibyteCount)}${'x'.repeat(asciiCount)}`,
        },
    };
    expect(Buffer.byteLength(canonicalize(metadata), 'utf8')).toBe(targetBytes);
    return metadata;
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('actionReceiptRepository public contract', () => {
    test('exports only the immutable receipt operations and exact limits', () => {
        expect(RECEIPT_METADATA_VERSION).toBe(1);
        expect(MAX_RECEIPT_METADATA_BYTES).toBe(262144);
        expect(Object.keys(repository).sort()).toEqual(
            [
                'MAX_RECEIPT_METADATA_BYTES',
                'RECEIPT_METADATA_VERSION',
                'assertReplayOrConflict',
                'buildIncomingReplaySeal',
                'createReceipt',
                'findReceipt',
                'readReceiptMetadata',
            ].sort()
        );
        expect(repository.updateReceipt).toBeUndefined();
        expect(repository.deleteReceipt).toBeUndefined();
    });
});

describe('findReceipt', () => {
    test('uses the actor-namespaced partial-index key inside the caller transaction', async () => {
        Action.findOne.mockResolvedValue(null);

        await expect(
            findReceipt({ actorUserId: 7, requestId: REQUEST_ID, transaction })
        ).resolves.toBeNull();

        expect(Action.findOne).toHaveBeenCalledTimes(1);
        expect(Action.findOne).toHaveBeenCalledWith({
            where: {
                actor_user_id: 7,
                resource_type: 'life_planner_receipt',
                resource_uid: REQUEST_ID,
            },
            transaction,
        });
    });

    test.each([
        ['missing transaction', { actorUserId: 7, requestId: REQUEST_ID }],
        [
            'zero actor ID',
            { actorUserId: 0, requestId: REQUEST_ID, transaction },
        ],
        [
            'unsafe actor ID',
            {
                actorUserId: Number.MAX_SAFE_INTEGER + 1,
                requestId: REQUEST_ID,
                transaction,
            },
        ],
        [
            'malformed request ID',
            { actorUserId: 7, requestId: 'not-a-request-id', transaction },
        ],
    ])('rejects %s before the ORM lookup', async (_label, input) => {
        await expectRejectedPlannerError(
            findReceipt(input),
            500,
            'INVALID_RECEIPT_INPUT'
        );
        expect(Action.findOne).not.toHaveBeenCalled();
    });

    test('does not translate a database lookup failure', async () => {
        const failure = new Error('database unavailable');
        Action.findOne.mockRejectedValue(failure);

        await expect(
            findReceipt({ actorUserId: 7, requestId: REQUEST_ID, transaction })
        ).rejects.toBe(failure);
    });
});

describe('readReceiptMetadata', () => {
    test.each([
        ['parsed JSON', (value) => value],
        ['JSON string', (value) => JSON.stringify(value)],
    ])('validates, detaches, and freezes %s metadata', (_label, encode) => {
        const source = receiptMetadata({
            terminal_response: { ok: true, nested: { value: 1 } },
            terminal_effects: [{ type: 'task_updated', uid: TASK_UID }],
        });
        const value = readReceiptMetadata(receipt(encode(source)));

        expect(value).toEqual(source);
        expect(value).not.toBe(source);
        expect(Object.isFrozen(value)).toBe(true);
        expect(Object.isFrozen(value.receipt_seal)).toBe(true);
        expect(Object.isFrozen(value.receipt_seal.normalized_operations)).toBe(
            true
        );
        expect(Object.isFrozen(value.terminal_response.nested)).toBe(true);
        expect(Object.isFrozen(value.terminal_effects)).toBe(true);

        source.terminal_response.nested.value = 99;
        source.terminal_effects.push({ type: 'mutated' });
        expect(value.terminal_response.nested.value).toBe(1);
        expect(value.terminal_effects).toHaveLength(1);
    });

    test.each([
        ['missing receipt', undefined],
        ['null metadata', receipt(null)],
        ['malformed JSON text', receipt('{')],
        ['JSON scalar', receipt('true')],
        ['array root', receipt([])],
        [
            'missing top-level key',
            receipt(
                (() => {
                    const value = receiptMetadata();
                    delete value.terminal_effects;
                    return value;
                })()
            ),
        ],
        ['extra top-level key', receipt({ ...receiptMetadata(), extra: true })],
        [
            'wrong receipt version',
            receipt(receiptMetadata({ receipt_version: 2 })),
        ],
        [
            'non-array terminal effects',
            receipt(receiptMetadata({ terminal_effects: {} })),
        ],
        [
            'malformed request hash',
            receipt(receiptMetadata({ request_hash: '0'.repeat(63) })),
        ],
        [
            'request hash mismatch',
            receipt(receiptMetadata({ request_hash: '0'.repeat(64) })),
        ],
        [
            'invalid stored seal',
            receipt(
                receiptMetadata({
                    seal: buildApplyReceiptSeal(sealInput()),
                    receipt_seal: { ...sealInput(), extra: true },
                })
            ),
        ],
        [
            'indexed request ID that disagrees with the sealed identity',
            receipt(receiptMetadata(), { resource_uid: TASK_UID }),
        ],
    ])('maps %s to stable persisted-data corruption', (_label, value) => {
        expect.hasAssertions();
        expectPlannerError(
            () => readReceiptMetadata(value),
            500,
            'CORRUPT_RECEIPT'
        );
    });

    test('rejects hidden, symbolic, accessor, proxy, cyclic, and non-JSON metadata without invoking user code', () => {
        let getterCalls = 0;
        let proxyTraps = 0;
        const hidden = receiptMetadata();
        Object.defineProperty(hidden, 'hidden', {
            value: true,
            enumerable: false,
        });
        const symbolic = receiptMetadata();
        symbolic[Symbol('extra')] = true;
        const accessor = receiptMetadata();
        Object.defineProperty(accessor, 'terminal_response', {
            enumerable: true,
            get() {
                getterCalls += 1;
                return { ok: true };
            },
        });
        const proxied = new Proxy(receiptMetadata(), {
            get(target, key, receiver) {
                proxyTraps += 1;
                return Reflect.get(target, key, receiver);
            },
            ownKeys(target) {
                proxyTraps += 1;
                return Reflect.ownKeys(target);
            },
        });
        const cyclic = receiptMetadata();
        cyclic.terminal_response.self = cyclic.terminal_response;
        const nonJson = receiptMetadata({ terminal_response: { value: 1n } });

        for (const metadata of [
            hidden,
            symbolic,
            accessor,
            proxied,
            cyclic,
            nonJson,
        ]) {
            expectPlannerError(
                () => readReceiptMetadata(receipt(metadata)),
                500,
                'CORRUPT_RECEIPT'
            );
        }
        expect(getterCalls).toBe(0);
        expect(proxyTraps).toBe(0);
    });

    test('reports secret-bearing keys distinctly and recursively', () => {
        expect.hasAssertions();
        for (const terminal_response of [
            { access_token: 'forbidden' },
            { nested: [{ PaSsWoRdHint: 'forbidden' }] },
            { deeply: { clientSecretValue: 'forbidden' } },
        ]) {
            expectPlannerError(
                () =>
                    readReceiptMetadata(
                        receipt(receiptMetadata({ terminal_response }))
                    ),
                500,
                'RECEIPT_SECRET_KEY'
            );
        }
    });

    test('allows safe credential descriptors that do not carry secret-key names', () => {
        const value = readReceiptMetadata(
            receipt(
                receiptMetadata({
                    terminal_response: {
                        credential: {
                            id: 41,
                            credential_prefix: 'abcd1234',
                            name: 'Hermes desktop',
                        },
                    },
                })
            )
        );

        expect(value.terminal_response.credential).toEqual({
            id: 41,
            credential_prefix: 'abcd1234',
            name: 'Hermes desktop',
        });
    });

    test('accepts the exact canonical UTF-8 limit and rejects one byte more', () => {
        expect(() =>
            readReceiptMetadata(
                receipt(metadataWithCanonicalSize(MAX_RECEIPT_METADATA_BYTES))
            )
        ).not.toThrow();

        expectPlannerError(
            () =>
                readReceiptMetadata(
                    receipt(
                        metadataWithCanonicalSize(
                            MAX_RECEIPT_METADATA_BYTES + 1
                        )
                    )
                ),
            500,
            'CORRUPT_RECEIPT'
        );
    });
});

describe('replay', () => {
    function normalized(patch = {}) {
        return {
            contract_version: 1,
            request_id: REQUEST_ID,
            context_from: '2026-09-01',
            context_to: '2026-09-07',
            context_etag: 'c'.repeat(64),
            preview_hash: 'a'.repeat(64),
            impact_hash: null,
            operations: sealInput().normalized_operations,
            protected_choices: {},
            ...patch,
        };
    }

    test.each([
        [
            'UI owner',
            {
                kind: 'ui',
                userId: 7,
                ownerUid: 'owner-receipt',
                ownerTimeZone: 'Europe/Moscow',
                apiTokenId: null,
            },
            'owner-receipt',
        ],
        [
            'Hermes token record',
            {
                kind: 'hermes',
                userId: 7,
                ownerUid: 'owner-receipt',
                ownerTimeZone: 'Europe/Moscow',
                apiTokenId: 31,
            },
            '31',
        ],
    ])(
        'rebuilds every incoming %s field but keeps stored preconditions only',
        (_label, actor, principalRecordId) => {
            const storedSeal = buildApplyReceiptSeal(
                sealInput({
                    actor_kind: actor.kind,
                    principal_record_id: principalRecordId,
                    preconditions: [
                        {
                            kind: 'credential_set',
                            owner_uid: 'owner-receipt',
                            expected_set_etag: 'b'.repeat(64),
                        },
                    ],
                })
            );
            const storedReceipt = receipt(
                receiptMetadata({ seal: storedSeal })
            );

            const incoming = buildIncomingReplaySeal({
                receipt: storedReceipt,
                normalized: normalized(),
                actor,
            });

            expect(incoming).toEqual({
                ...sealInput(),
                actor_kind: actor.kind,
                principal_record_id: principalRecordId,
                preconditions: storedSeal.preconditions,
            });
            expect(incoming.preconditions).toEqual(storedSeal.preconditions);
            expect(Object.isFrozen(incoming)).toBe(true);
        }
    );

    test('returns a detached frozen terminal result for an exact replay', () => {
        const seal = buildApplyReceiptSeal(sealInput());
        const source = receiptMetadata({
            seal,
            terminal_response: { ok: true, effects: [{ ordinal: 0 }] },
            terminal_effects: [{ ordinal: 0 }],
        });

        const replay = assertReplayOrConflict({
            receipt: receipt(source),
            incomingReceiptSeal: { ...sealInput() },
        });

        expect(replay).toEqual({
            response: { ok: true, effects: [{ ordinal: 0 }] },
            effects: [{ ordinal: 0 }],
        });
        expect(Object.isFrozen(replay)).toBe(true);
        expect(Object.isFrozen(replay.response.effects)).toBe(true);
        expect(Object.isFrozen(replay.effects)).toBe(true);
        expect(replay.response).not.toBe(source.terminal_response);
        expect(replay.effects).not.toBe(source.terminal_effects);
    });

    test('returns 409 for a valid but divergent incoming request', () => {
        expect.hasAssertions();
        const storedSeal = buildApplyReceiptSeal(sealInput());

        expectPlannerError(
            () =>
                assertReplayOrConflict({
                    receipt: receipt(receiptMetadata({ seal: storedSeal })),
                    incomingReceiptSeal: sealInput({
                        context_to: '2026-09-08',
                    }),
                }),
            409,
            'IDEMPOTENCY_CONFLICT'
        );
    });

    test('never returns a terminal result from corrupt persisted metadata', () => {
        expect.hasAssertions();
        expectPlannerError(
            () =>
                assertReplayOrConflict({
                    receipt: receipt(
                        receiptMetadata({ request_hash: '0'.repeat(64) })
                    ),
                    incomingReceiptSeal: sealInput(),
                }),
            500,
            'CORRUPT_RECEIPT'
        );
    });
});

describe('createReceipt', () => {
    function validInput(patch = {}) {
        return {
            actorUserId: 7,
            targetUserId: 7,
            requestId: REQUEST_ID,
            receiptSeal: sealInput(),
            terminalResponse: { ok: true },
            terminalEffects: [],
            transactionNowMs: TRANSACTION_NOW_MS,
            transaction,
            ...patch,
        };
    }

    test('writes one immutable owner receipt last with the caller transaction and DB time', async () => {
        Action.create.mockImplementation(async (payload) => payload);
        const input = validInput({
            terminalResponse: {
                ok: true,
                effects: [{ type: 'task_updated', uid: TASK_UID }],
            },
            terminalEffects: [{ type: 'task_updated', uid: TASK_UID }],
        });

        await createReceipt(input);

        expect(Action.create).toHaveBeenCalledTimes(1);
        const [payload, options] = Action.create.mock.calls[0];
        expect(options).toEqual({ transaction, silent: true });
        expect(payload).toEqual({
            actor_user_id: 7,
            target_user_id: 7,
            verb: 'life_planner_apply',
            resource_type: 'life_planner_receipt',
            resource_uid: REQUEST_ID,
            access_level: null,
            metadata: {
                receipt_version: 1,
                request_hash: computeApplyRequestHash(
                    buildApplyReceiptSeal(sealInput())
                ),
                receipt_seal: buildApplyReceiptSeal(sealInput()),
                terminal_response: input.terminalResponse,
                terminal_effects: input.terminalEffects,
            },
            created_at: '2026-09-01T08:00:00.000Z',
            updated_at: '2026-09-01T08:00:00.000Z',
        });
        expect(payload.created_at).toBe(payload.updated_at);
        expect(Object.isFrozen(payload.metadata)).toBe(true);
        expect(Object.isFrozen(payload.metadata.terminal_response)).toBe(true);
        expect(Object.isFrozen(payload.metadata.terminal_effects)).toBe(true);

        input.terminalResponse.ok = false;
        input.terminalEffects.push({ type: 'mutated' });
        expect(payload.metadata.terminal_response.ok).toBe(true);
        expect(payload.metadata.terminal_effects).toHaveLength(1);
    });

    test.each([
        ['missing transaction', { transaction: undefined }],
        ['null transaction', { transaction: null }],
        ['zero actor ID', { actorUserId: 0 }],
        ['fractional actor ID', { actorUserId: 7.5 }],
        ['unsafe actor ID', { actorUserId: Number.MAX_SAFE_INTEGER + 1 }],
        ['different target owner', { targetUserId: 8 }],
        ['zero target owner', { targetUserId: 0 }],
        ['different indexed request ID', { requestId: TASK_UID }],
        ['zero DB clock', { transactionNowMs: 0 }],
        ['negative DB clock', { transactionNowMs: -1 }],
        ['fractional DB clock', { transactionNowMs: 1.5 }],
        ['unsafe DB clock', { transactionNowMs: Number.MAX_SAFE_INTEGER + 1 }],
        ['out-of-Date DB clock', { transactionNowMs: 8640000000000001 }],
        ['non-array effects', { terminalEffects: {} }],
        ['undefined response', { terminalResponse: undefined }],
        ['non-JSON response', { terminalResponse: { value: 1n } }],
    ])('rejects %s with zero writes', async (_label, patch) => {
        await expectRejectedPlannerError(
            createReceipt(validInput(patch)),
            500,
            'INVALID_RECEIPT_INPUT'
        );
        expect(Action.create).not.toHaveBeenCalled();
    });

    test('accepts the largest valid positive DB instant', async () => {
        Action.create.mockImplementation(async (payload) => payload);

        const result = await createReceipt(
            validInput({ transactionNowMs: 8640000000000000 })
        );

        expect(result.created_at).toBe('+275760-09-13T00:00:00.000Z');
        expect(Action.create).toHaveBeenCalledTimes(1);
    });

    test('rejects unsafe structures without invoking accessors or Proxy traps', async () => {
        let getterCalls = 0;
        let proxyTraps = 0;
        const accessor = {};
        Object.defineProperty(accessor, 'ok', {
            enumerable: true,
            get() {
                getterCalls += 1;
                return true;
            },
        });
        const proxy = new Proxy(
            { ok: true },
            {
                get(target, key, receiver) {
                    proxyTraps += 1;
                    return Reflect.get(target, key, receiver);
                },
                ownKeys(target) {
                    proxyTraps += 1;
                    return Reflect.ownKeys(target);
                },
            }
        );

        for (const terminalResponse of [accessor, proxy]) {
            await expectRejectedPlannerError(
                createReceipt(validInput({ terminalResponse })),
                500,
                'INVALID_RECEIPT_INPUT'
            );
        }
        expect(getterCalls).toBe(0);
        expect(proxyTraps).toBe(0);
        expect(Action.create).not.toHaveBeenCalled();
    });

    test('rejects secret-bearing keys with zero writes', async () => {
        await expectRejectedPlannerError(
            createReceipt(
                validInput({
                    terminalResponse: {
                        nested: { refreshToken: 'forbidden' },
                    },
                })
            ),
            500,
            'RECEIPT_SECRET_KEY'
        );
        expect(Action.create).not.toHaveBeenCalled();
    });

    test('accepts exactly the canonical UTF-8 limit and rejects one byte more before writing', async () => {
        Action.create.mockImplementation(async (payload) => payload);
        const exact = metadataWithCanonicalSize(MAX_RECEIPT_METADATA_BYTES);

        await expect(
            createReceipt(
                validInput({
                    receiptSeal: exact.receipt_seal,
                    terminalResponse: exact.terminal_response,
                    terminalEffects: exact.terminal_effects,
                })
            )
        ).resolves.toBeDefined();
        expect(Action.create).toHaveBeenCalledTimes(1);

        Action.create.mockClear();
        const oversized = metadataWithCanonicalSize(
            MAX_RECEIPT_METADATA_BYTES + 1
        );
        await expectRejectedPlannerError(
            createReceipt(
                validInput({
                    receiptSeal: oversized.receipt_seal,
                    terminalResponse: oversized.terminal_response,
                    terminalEffects: oversized.terminal_effects,
                })
            ),
            413,
            'RECEIPT_TOO_LARGE'
        );
        expect(Action.create).not.toHaveBeenCalled();
    });

    test('propagates the Action.create failure unchanged for caller rollback', async () => {
        const failure = new Error('unique receipt constraint');
        Action.create.mockRejectedValue(failure);

        await expect(createReceipt(validInput())).rejects.toBe(failure);
        expect(Action.create).toHaveBeenCalledTimes(1);
    });
});

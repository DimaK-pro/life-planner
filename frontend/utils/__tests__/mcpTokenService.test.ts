/** @jest-environment node */
import {
    issueMcpToken,
    probeMcpToken,
    revokeMcpToken,
    listMcpTokens,
} from '../mcpTokenService';
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
beforeEach(() => {
    fetchMock.mockReset();
    jest.clearAllMocks();
    (getCurrentUser as jest.Mock).mockReturnValue({ uid: 'token-test-owner' });
    (getCsrfToken as jest.Mock).mockReset().mockResolvedValue('csrf');
});
it('sends CAS/idempotency and no caller abilities', async () => {
    fetchMock.mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                token: `tt_${'a'.repeat(64)}`,
                credential: {
                    id: 2,
                    name: 'Hermes',
                    credential_prefix: 'tt_aaaaaaaaa',
                    created_at: '2026-09-01T00:00:00.000Z',
                    expires_at: null,
                    revoked_at: null,
                },
            }),
            { status: 201 }
        )
    );
    await issueMcpToken({
        name: 'Hermes',
        expiresAt: null,
        tokenSetEtag: 'b'.repeat(64),
        idempotencyKey: '00000000-0000-4000-8000-000000000008',
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers['If-Match']).toBe('b'.repeat(64));
    expect(init.headers['Idempotency-Key']).toBe(
        '00000000-0000-4000-8000-000000000008'
    );
    expect(JSON.parse(init.body)).toEqual({ name: 'Hermes', expires_at: null });
});
it('revokes with CAS/idempotency and no request body', async () => {
    fetchMock.mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                credential: {
                    id: 2,
                    name: 'Hermes',
                    credential_prefix: 'tt_000000002',
                    created_at: '2026-09-01T00:00:00.000Z',
                    expires_at: null,
                    revoked_at: '2026-09-01T01:00:00.000Z',
                },
            }),
            { status: 200 }
        )
    );
    await revokeMcpToken({
        id: 2,
        tokenSetEtag: 'b'.repeat(64),
        idempotencyKey: '00000000-0000-4000-8000-000000000009',
    });
    const [, init] = fetchMock.mock.calls[0];
    expect(init).toMatchObject({ method: 'DELETE', credentials: 'include' });
    expect(init.headers['If-Match']).toBe('b'.repeat(64));
    expect(init.headers['Idempotency-Key']).toBe(
        '00000000-0000-4000-8000-000000000009'
    );
    expect(init).not.toHaveProperty('body');
});
it('decodes the bounded SSE tools/list response in registry order', async () => {
    const payload = {
        jsonrpc: '2.0',
        id: 1,
        result: {
            tools: [
                { name: 'get_planner_context' },
                { name: 'preview_planner_changes' },
                { name: 'apply_planner_changes' },
            ],
        },
    };
    fetchMock.mockResolvedValueOnce(
        new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
            status: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        })
    );
    await expect(probeMcpToken(`tt_${'c'.repeat(64)}`)).resolves.toEqual([
        'get_planner_context',
        'preview_planner_changes',
        'apply_planner_changes',
    ]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
        method: 'POST',
        redirect: 'error',
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
    });
});
it('rejects a non-SSE/non-JSON response and never accepts a partial registry', async () => {
    fetchMock.mockResolvedValueOnce(
        new Response('nope', {
            status: 200,
            headers: { 'content-type': 'text/plain' },
        })
    );
    await expect(probeMcpToken(`tt_${'d'.repeat(64)}`)).rejects.toThrow(
        'MCP_CONTENT_TYPE'
    );
    fetchMock.mockResolvedValueOnce(
        new Response(
            JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                result: { tools: [{ name: 'get_planner_context' }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    await expect(probeMcpToken(`tt_${'e'.repeat(64)}`)).rejects.toThrow(
        'MCP_TOOL_SET_MISMATCH'
    );
});
Object.defineProperty(global, 'window', {
    configurable: true,
    value: {
        location: { origin: 'http://localhost' },
        setTimeout,
        clearTimeout,
    },
});
jest.mock('../csrfService', () => ({
    getCsrfToken: jest.fn(async () => 'csrf'),
}));
jest.mock('../userUtils', () => ({
    getCurrentUser: jest.fn(() => ({ uid: 'token-test-owner' })),
}));

import { getCurrentUser } from '../userUtils';
import { getCsrfToken } from '../csrfService';
const input = {
    name: 'Hermes',
    expiresAt: null,
    tokenSetEtag: 'b'.repeat(64),
    idempotencyKey: '00000000-0000-4000-8000-000000000008',
};
const credential = (id = 2) => ({
    id,
    name: 'Hermes',
    credential_prefix: 'tt_aaaaaaaaa',
    created_at: '2026-09-01T00:00:00.000Z',
    expires_at: null,
    revoked_at: null,
});
const summary = () => ({
    id: 2,
    name: 'Hermes',
    token_prefix: 'tt_aaaaaaaaa',
    created_at: '2026-09-01T00:00:00.000Z',
    expires_at: null,
    revoked_at: null,
});
it('does not dispatch an issue under a replacement owner after CSRF resolves', async () => {
    let release!: (value: string) => void;
    (getCsrfToken as jest.Mock).mockReturnValue(
        new Promise((resolve) => {
            release = resolve;
        })
    );
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                token: `tt_${'a'.repeat(64)}`,
                credential: credential(),
            })
        )
    );
    const pending = issueMcpToken(input);
    (getCurrentUser as jest.Mock).mockReturnValue({ uid: 'other-owner' });
    release('csrf');
    await expect(pending).rejects.toThrow('MCP_OWNER_CHANGED');
    expect(fetchMock).not.toHaveBeenCalled();
});
it('keeps valid late issue identity available to the captured owner cleanup controller', async () => {
    let release!: (value: Response) => void;
    fetchMock.mockImplementation(
        () =>
            new Promise((resolve) => {
                release = resolve;
            })
    );
    const pending = issueMcpToken(input);
    await new Promise((resolve) => setTimeout(resolve, 0));
    (getCurrentUser as jest.Mock).mockReturnValue({ uid: 'other-owner' });
    release(
        new Response(
            JSON.stringify({
                token: `tt_${'a'.repeat(64)}`,
                credential: credential(),
            })
        )
    );
    await expect(pending).resolves.toMatchObject({
        credential: { id: 2, credential_prefix: 'tt_aaaaaaaaa' },
    });
});
it('rejects a raw issue secret whose prefix does not match its credential', async () => {
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                token: `tt_${'b'.repeat(64)}`,
                credential: credential(),
            })
        )
    );
    await expect(issueMcpToken(input)).rejects.toThrow(
        'MCP_ISSUE_RECEIPT_INVALID'
    );
});
it('rejects a revoke receipt for a different selected ID', async () => {
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                credential: {
                    ...credential(3),
                    revoked_at: '2026-09-01T01:00:00Z',
                },
            })
        )
    );
    await expect(
        revokeMcpToken({
            id: 2,
            tokenSetEtag: input.tokenSetEtag,
            idempotencyKey: input.idempotencyKey,
        })
    ).rejects.toThrow('MCP_REVOKE_RECEIPT_INVALID');
});
it.each(['duplicate', 'raw-name', 'unsafe-id', 'invalid-time', 'bad-set-hash'])(
    'rejects malformed redacted lists: %s',
    async (kind) => {
        const row: any = summary();
        if (kind === 'raw-name') row.name = `tt_${'c'.repeat(64)}`;
        if (kind === 'unsafe-id') row.id = Number.MAX_SAFE_INTEGER + 1;
        if (kind === 'invalid-time') row.created_at = 'yesterday';
        const hash = kind === 'bad-set-hash' ? 'not-a-hash' : 'b'.repeat(64);
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    api_keys: kind === 'duplicate' ? [row, row] : [row],
                    mcp_token_set_etag: hash,
                }),
                { headers: { ETag: hash } }
            )
        );
        await expect(listMcpTokens()).rejects.toThrow('MCP_TOKEN_LIST_INVALID');
    }
);
it('projects a redacted list without transporting extra secret-bearing fields to UI state', async () => {
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                api_keys: [
                    {
                        ...summary(),
                        token: `tt_${'d'.repeat(64)}`,
                        nested: { password: 'disposable' },
                    },
                ],
                mcp_token_set_etag: input.tokenSetEtag,
                secret: 'disposable',
            }),
            { headers: { ETag: input.tokenSetEtag } }
        )
    );
    const list = await listMcpTokens();
    expect(list).toEqual({
        api_keys: [summary()],
        mcp_token_set_etag: input.tokenSetEtag,
    });
});
it('preserves only exact cleanup identity from a non-replayable error', async () => {
    const raw = `tt_${'e'.repeat(64)}`;
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                code: 'SECRET_NOT_REPLAYABLE',
                message: raw,
                details: {
                    credential: {
                        id: 2,
                        credential_prefix: 'tt_aaaaaaaaa',
                        token: raw,
                    },
                    secret: raw,
                },
            }),
            { status: 409 }
        )
    );
    let caught: any;
    try {
        await issueMcpToken(input);
    } catch (error) {
        caught = error;
    }
    expect(caught).toMatchObject({
        code: 'SECRET_NOT_REPLAYABLE',
        details: { credential: { id: 2, credential_prefix: 'tt_aaaaaaaaa' } },
    });
    expect(caught.message).not.toContain(raw);
    expect(JSON.stringify(caught)).not.toContain(raw);
});
it.each([
    { ...input, tokenSetEtag: 'bad' },
    { ...input, idempotencyKey: 'not-a-uuid' },
])('rejects malformed mutation CAS before CSRF or HTTP', async (value) => {
    await expect(issueMcpToken(value)).rejects.toThrow(
        'MCP_MUTATION_CAS_INVALID'
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getCsrfToken).not.toHaveBeenCalled();
});
it('rejects duplicate matching tools-list response frames', async () => {
    const payload = {
        jsonrpc: '2.0',
        id: 1,
        result: {
            tools: [
                'get_planner_context',
                'preview_planner_changes',
                'apply_planner_changes',
            ].map((name) => ({ name })),
        },
    };
    fetchMock.mockResolvedValue(
        new Response(
            `data: ${JSON.stringify(payload)}\n\ndata: ${JSON.stringify(payload)}\n\n`,
            { headers: { 'content-type': 'text/event-stream' } }
        )
    );
    await expect(probeMcpToken(`tt_${'a'.repeat(64)}`)).rejects.toThrow(
        'MCP_RESPONSE_ID'
    );
});
it('cancels an oversized strict MCP stream', async () => {
    const cancel = jest.fn(),
        body = new ReadableStream({
            start(controller) {
                controller.enqueue(new Uint8Array(262145));
            },
            cancel,
        });
    fetchMock.mockResolvedValue(
        new Response(body, { headers: { 'content-type': 'application/json' } })
    );
    await expect(probeMcpToken(`tt_${'a'.repeat(64)}`)).rejects.toThrow(
        'MCP_RESPONSE_TOO_LARGE'
    );
    expect(cancel).toHaveBeenCalledTimes(1);
});
it('does not echo a token-bearing MCP RPC error into the handoff controller', async () => {
    const raw = `tt_${'f'.repeat(64)}`;
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                error: { code: raw, message: raw },
            }),
            { headers: { 'content-type': 'application/json' } }
        )
    );
    let caught: any;
    try {
        await probeMcpToken(`tt_${'a'.repeat(64)}`);
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).not.toContain(raw);
});

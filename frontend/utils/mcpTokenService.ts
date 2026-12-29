import { getApiPath } from '../config/paths';
import { getDefaultHeaders, getPostHeadersWithCsrf } from './authUtils';
import { PlannerHttpError } from './plannerService';
import { getCurrentUser } from './userUtils';
export interface McpTokenSummary {
    id: number;
    name: string;
    token_prefix: string;
    created_at: string;
    expires_at: string | null;
    revoked_at: string | null;
}
export interface McpTokenList {
    api_keys: McpTokenSummary[];
    mcp_token_set_etag: string;
}
export interface McpCredential {
    id: number;
    name: string;
    credential_prefix: string;
    created_at: string;
    expires_at: string | null;
    revoked_at: string | null;
}
export interface McpIssueResult {
    token: string;
    credential: McpCredential;
}
const TOOLS = [
    'get_planner_context',
    'preview_planner_changes',
    'apply_planner_changes',
] as const;
const MAX_MCP_BYTES = 262144;
const HASH = /^[0-9a-f]{64}$/,
    PREFIX = /^tt_[0-9a-f]{9}$/,
    RAW = /^tt_[0-9a-f]{64}$/,
    RAW_FRAGMENT = /tt_[0-9a-f]{64}/,
    UUID =
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const object = (value: unknown): Record<string, any> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, any>)
        : null;
const validId = (value: unknown): value is number =>
    Number.isSafeInteger(value) && Number(value) > 0;
const instant = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() ===
        (value.length === 20 ? value.replace('Z', '.000Z') : value);
const nullableInstant = (value: unknown) => value === null || instant(value);
const currentOwner = () => {
    const owner = getCurrentUser()?.uid;
    if (!owner) throw new Error('MCP_OWNER_CHANGED');
    return owner;
};
const assertOwner = (owner: string) => {
    if (getCurrentUser()?.uid !== owner) throw new Error('MCP_OWNER_CHANGED');
};
const assertCas = (input: { tokenSetEtag: string; idempotencyKey: string }) => {
    if (!HASH.test(input.tokenSetEtag) || !UUID.test(input.idempotencyKey))
        throw new Error('MCP_MUTATION_CAS_INVALID');
};
function credential(value: unknown, code: string): McpCredential {
    const row = object(value);
    if (
        !row ||
        !validId(row.id) ||
        typeof row.name !== 'string' ||
        !row.name.trim() ||
        row.name.length > 100 ||
        RAW_FRAGMENT.test(row.name) ||
        !PREFIX.test(row.credential_prefix) ||
        !instant(row.created_at) ||
        !nullableInstant(row.expires_at) ||
        !nullableInstant(row.revoked_at)
    )
        throw new Error(code);
    return {
        id: row.id,
        name: row.name,
        credential_prefix: row.credential_prefix,
        created_at: row.created_at,
        expires_at: row.expires_at,
        revoked_at: row.revoked_at,
    };
}
async function json(response: Response): Promise<Record<string, any>> {
    let value: Record<string, any> | null = null;
    try {
        value = object(JSON.parse(await response.text()));
    } catch {
        /* Never echo an untrusted response body. */
    }
    if (!response.ok) {
        const code =
            typeof value?.code === 'string' &&
            /^[A-Z][A-Z0-9_]{0,79}$/.test(value.code)
                ? value.code
                : 'PLANNER_HTTP_ERROR';
        let details: unknown;
        if (code === 'SECRET_NOT_REPLAYABLE') {
            const item = object(object(value?.details)?.credential);
            details =
                validId(item?.id) && PREFIX.test(item?.credential_prefix)
                    ? {
                          credential: {
                              id: item!.id,
                              credential_prefix: item!.credential_prefix,
                          },
                      }
                    : { credential: {} };
        }
        throw new PlannerHttpError(response.status, code, code, details);
    }
    if (!value) throw new Error('MCP_RESPONSE_INVALID');
    return value;
}
export async function listMcpTokens(): Promise<McpTokenList> {
    const owner = currentOwner(),
        response = await fetch(getApiPath('planner/mcp-token'), {
            credentials: 'include',
            headers: getDefaultHeaders(),
        });
    const value = await json(response);
    assertOwner(owner);
    if (response.headers.get('etag') !== value.mcp_token_set_etag)
        throw new Error('MCP_TOKEN_SET_ETAG_MISMATCH');
    if (!HASH.test(value.mcp_token_set_etag) || !Array.isArray(value.api_keys))
        throw new Error('MCP_TOKEN_LIST_INVALID');
    const seen = new Set<number>();
    const api_keys = value.api_keys.map((item: unknown) => {
        const row = object(item),
            safe = credential(
                row ? { ...row, credential_prefix: row.token_prefix } : null,
                'MCP_TOKEN_LIST_INVALID'
            );
        if (seen.has(safe.id)) throw new Error('MCP_TOKEN_LIST_INVALID');
        seen.add(safe.id);
        return {
            id: safe.id,
            name: safe.name,
            token_prefix: safe.credential_prefix,
            created_at: safe.created_at,
            expires_at: safe.expires_at,
            revoked_at: safe.revoked_at,
        };
    });
    return { api_keys, mcp_token_set_etag: value.mcp_token_set_etag };
}
export async function issueMcpToken(input: {
    name: string;
    expiresAt: string | null;
    tokenSetEtag: string;
    idempotencyKey: string;
}): Promise<McpIssueResult> {
    assertCas(input);
    const owner = currentOwner(),
        headers = await getPostHeadersWithCsrf();
    assertOwner(owner);
    headers['If-Match'] = input.tokenSetEtag;
    headers['Idempotency-Key'] = input.idempotencyKey;
    const result = await json(
        await fetch(getApiPath('planner/mcp-token'), {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
                name: input.name,
                expires_at: input.expiresAt,
            }),
        })
    );
    const saved = credential(result.credential, 'MCP_ISSUE_RECEIPT_INVALID');
    if (
        typeof result.token !== 'string' ||
        !RAW.test(result.token) ||
        saved.credential_prefix !== result.token.slice(0, 12) ||
        saved.revoked_at !== null
    )
        throw new Error('MCP_ISSUE_RECEIPT_INVALID');
    // A late valid result must reach the captured owner's non-secret cleanup controller.
    return { token: result.token, credential: saved };
}
export async function revokeMcpToken(input: {
    id: number;
    tokenSetEtag: string;
    idempotencyKey: string;
}): Promise<{ credential: McpCredential }> {
    assertCas(input);
    if (!validId(input.id)) throw new Error('MCP_MUTATION_CAS_INVALID');
    const owner = currentOwner(),
        headers = await getPostHeadersWithCsrf();
    assertOwner(owner);
    headers['If-Match'] = input.tokenSetEtag;
    headers['Idempotency-Key'] = input.idempotencyKey;
    const result = await json(
        await fetch(getApiPath(`planner/mcp-token/${input.id}`), {
            method: 'DELETE',
            credentials: 'include',
            headers,
        })
    );
    const saved = credential(result.credential, 'MCP_REVOKE_RECEIPT_INVALID');
    if (saved.id !== input.id || saved.revoked_at === null)
        throw new Error('MCP_REVOKE_RECEIPT_INVALID');
    return { credential: saved };
}
async function readBounded(response: Response): Promise<string> {
    if (!response.body) throw new Error('MCP_EMPTY_BODY');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                size += value.byteLength;
                if (size > MAX_MCP_BYTES) {
                    await reader.cancel();
                    throw new Error('MCP_RESPONSE_TOO_LARGE');
                }
                chunks.push(value);
            }
        }
    } finally {
        reader.releaseLock();
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
}
const decodeJson = (text: string): any => {
    try {
        return JSON.parse(text);
    } catch {
        throw new Error('MCP_RESPONSE_INVALID');
    }
};
export function decodeMcpResponse(
    contentType: string,
    text: string,
    id: number
): any {
    let events: any[] = [];
    if (/^text\/event-stream(?:;|$)/i.test(contentType)) {
        for (const frame of text.replace(/\r\n/g, '\n').split('\n\n')) {
            const lines = frame.split('\n');
            const data = lines
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).replace(/^ /, ''))
                .join('\n');
            if (data && data !== '[DONE]') events.push(decodeJson(data));
        }
    } else if (/^application\/json(?:;|$)/i.test(contentType))
        events = [decodeJson(text)];
    else throw new Error('MCP_CONTENT_TYPE');
    const matching = events.filter(
        (event) => event?.jsonrpc === '2.0' && event.id === id
    );
    if (matching.length !== 1) throw new Error('MCP_RESPONSE_ID');
    const response = matching[0];
    if (response.error)
        throw new Error(
            Number.isSafeInteger(response.error.code)
                ? `MCP_RPC_${response.error.code}`
                : 'MCP_RPC_ERROR'
        );
    return response;
}
export async function probeMcpToken(rawToken: string): Promise<string[]> {
    currentOwner();
    if (!RAW.test(rawToken)) throw new Error('MCP_TOKEN_INVALID');
    const id = 1,
        controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch(getApiPath('mcp/life-planner'), {
            method: 'POST',
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            headers: {
                Authorization: `Bearer ${rawToken}`,
                Accept: 'application/json, text/event-stream',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id,
                method: 'tools/list',
                params: {},
            }),
        });
        const text = await readBounded(response);
        if (!response.ok) throw new Error(`MCP_HTTP_${response.status}`);
        const decoded = decodeMcpResponse(
            response.headers.get('content-type') ?? '',
            text,
            id
        );
        const names = decoded.result?.tools?.map(
            (tool: { name: string }) => tool.name
        );
        if (JSON.stringify(names) !== JSON.stringify(TOOLS))
            throw new Error('MCP_TOOL_SET_MISMATCH');
        return names;
    } finally {
        window.clearTimeout(timeout);
    }
}

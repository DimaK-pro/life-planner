import { getApiPath } from '../config/paths';
import { getCsrfToken } from './csrfService';
import { getCurrentUser } from './userUtils';
import { getDefaultHeaders } from './authUtils';
export interface ApiKeySummary {
    id: number;
    name: string;
    token_prefix: string;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
    expires_at: string | null;
    revoked_at: string | null;
    etag: string;
}
const HASH = /^[0-9a-f]{64}$/,
    RAW = /tt_[0-9a-f]{64}/;
const object = (value: unknown): Record<string, any> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, any>)
        : null;
const instant = (value: unknown): value is string =>
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() ===
        (value.length === 20 ? value.replace('Z', '.000Z') : value);
const nullable = (value: unknown) => value === null || instant(value);
const owner = () => {
    const uid = getCurrentUser()?.uid;
    if (!uid) throw new Error('API_KEY_OWNER_CHANGED');
    return uid;
};
const assertOwner = (uid: string) => {
    if (getCurrentUser()?.uid !== uid) throw new Error('API_KEY_OWNER_CHANGED');
};
function project(value: unknown, code: string): ApiKeySummary {
    const row = object(value);
    if (
        !row ||
        !Number.isSafeInteger(row.id) ||
        row.id < 1 ||
        typeof row.name !== 'string' ||
        !row.name.trim() ||
        RAW.test(row.name) ||
        !/^tt_[0-9a-f]{9}$/.test(row.token_prefix) ||
        !instant(row.created_at) ||
        !instant(row.updated_at) ||
        ![row.last_used_at, row.expires_at, row.revoked_at].every(nullable) ||
        !HASH.test(row.etag)
    )
        throw new Error(code);
    return {
        id: row.id,
        name: row.name,
        token_prefix: row.token_prefix,
        created_at: row.created_at,
        updated_at: row.updated_at,
        last_used_at: row.last_used_at,
        expires_at: row.expires_at,
        revoked_at: row.revoked_at,
        etag: row.etag,
    };
}
async function handleResponse(response: Response): Promise<unknown> {
    let value: unknown;
    try {
        value = await response.json();
    } catch {
        throw new Error(`API_KEY_HTTP_${response.status}`);
    }
    if (!response.ok) {
        const code = object(value)?.code;
        throw new Error(
            typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(code)
                ? code
                : `API_KEY_HTTP_${response.status}`
        );
    }
    return value;
}
export async function fetchApiKeys(): Promise<ApiKeySummary[]> {
    const uid = owner(),
        value = await handleResponse(
            await fetch(getApiPath('profile/api-keys'), {
                credentials: 'include',
                headers: getDefaultHeaders(),
            })
        );
    assertOwner(uid);
    if (!Array.isArray(value)) throw new Error('API_KEY_LIST_INVALID');
    const seen = new Set<number>();
    return value.map((item) => {
        const row = project(item, 'API_KEY_LIST_INVALID');
        if (seen.has(row.id)) throw new Error('API_KEY_LIST_INVALID');
        seen.add(row.id);
        return row;
    });
}
export async function revokeApiKey(input: {
    id: number;
    etag: string;
}): Promise<ApiKeySummary> {
    const { id, etag } = input;
    if (!etag) throw new Error('API_KEY_ETAG_REQUIRED');
    if (!HASH.test(etag) || !Number.isSafeInteger(id) || id < 1)
        throw new Error('API_KEY_CAS_INVALID');
    const uid = owner(),
        csrf = await getCsrfToken();
    assertOwner(uid);
    const value = await handleResponse(
        await fetch(getApiPath(`profile/api-keys/${id}/revoke`), {
            method: 'POST',
            credentials: 'include',
            headers: {
                ...getDefaultHeaders(),
                'x-csrf-token': csrf,
                'If-Match': etag,
            },
        })
    );
    const row = project(value, 'API_KEY_RECEIPT_INVALID');
    if (row.id !== id || row.revoked_at === null)
        throw new Error('API_KEY_RECEIPT_INVALID');
    return row;
}

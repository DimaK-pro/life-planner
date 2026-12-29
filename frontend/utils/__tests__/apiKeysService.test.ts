/** @jest-environment node */
import { revokeApiKey, fetchApiKeys } from '../apiKeysService';
const fetchMock = jest.fn();
Object.defineProperty(global, 'fetch', {
    configurable: true,
    value: fetchMock,
});
jest.mock('../csrfService', () => ({
    getCsrfToken: jest.fn(async () => 'csrf'),
}));
beforeEach(() => {
    fetchMock.mockReset();
    (getCsrfToken as jest.Mock).mockReset().mockResolvedValue('csrf');
    (getCurrentUser as jest.Mock).mockReturnValue({ uid: 'legacy-owner' });
});
it('revokes with the exact displayed row ETag', async () => {
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                ...legacyRow(),
                etag: 'b'.repeat(64),
                revoked_at: '2026-09-01T01:00:00Z',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    await revokeApiKey({ id: 7, etag: 'a'.repeat(64) });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
        method: 'POST',
        headers: { 'x-csrf-token': 'csrf', 'If-Match': 'a'.repeat(64) },
    });
});
it('rejects a missing ETag before any request', async () => {
    await expect(revokeApiKey({ id: 7, etag: '' })).rejects.toThrow(
        'API_KEY_ETAG_REQUIRED'
    );
    expect(fetchMock).not.toHaveBeenCalled();
});
it('surfaces stale legacy-row CAS without retry', async () => {
    fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ code: 'STALE_VERSION' }), {
            status: 412,
            headers: { 'content-type': 'application/json' },
        })
    );
    await expect(revokeApiKey({ id: 7, etag: 'a'.repeat(64) })).rejects.toThrow(
        'STALE_VERSION'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
});
Object.defineProperty(global, 'window', {
    configurable: true,
    value: { location: { origin: 'http://localhost' } },
});

import { getCsrfToken } from '../csrfService';
import { getCurrentUser } from '../userUtils';
jest.mock('../userUtils', () => ({
    getCurrentUser: jest.fn(() => ({ uid: 'legacy-owner' })),
}));
const legacyRow = (id = 7) => ({
    id,
    name: 'Legacy Hermes',
    token_prefix: 'tt_aaaaaaaaa',
    created_at: '2026-09-01T00:00:00Z',
    updated_at: '2026-09-01T00:00:00Z',
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
    etag: 'a'.repeat(64),
});
it('does not revoke another owner session after a delayed CSRF read', async () => {
    let release!: (value: string) => void;
    (getCsrfToken as jest.Mock).mockReturnValue(
        new Promise((resolve) => {
            release = resolve;
        })
    );
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                ...legacyRow(),
                revoked_at: '2026-09-01T01:00:00Z',
            })
        )
    );
    const pending = revokeApiKey({ id: 7, etag: 'a'.repeat(64) });
    (getCurrentUser as jest.Mock).mockReturnValue({ uid: 'other-owner' });
    release('csrf');
    await expect(pending).rejects.toThrow('API_KEY_OWNER_CHANGED');
    expect(fetchMock).not.toHaveBeenCalled();
});
it('rejects a receipt for a different selected legacy row', async () => {
    fetchMock.mockResolvedValue(
        new Response(
            JSON.stringify({
                ...legacyRow(8),
                revoked_at: '2026-09-01T01:00:00Z',
            })
        )
    );
    await expect(revokeApiKey({ id: 7, etag: 'a'.repeat(64) })).rejects.toThrow(
        'API_KEY_RECEIPT_INVALID'
    );
});
it('projects redacted legacy rows and refuses duplicate identities', async () => {
    fetchMock
        .mockResolvedValueOnce(
            new Response(
                JSON.stringify([
                    { ...legacyRow(), token: `tt_${'a'.repeat(64)}` },
                ])
            )
        )
        .mockResolvedValueOnce(
            new Response(JSON.stringify([legacyRow(), legacyRow()]))
        );
    await expect(fetchApiKeys()).resolves.toEqual([legacyRow()]);
    await expect(fetchApiKeys()).rejects.toThrow('API_KEY_LIST_INVALID');
});
it('requires a valid row CAS and ID before a legacy mutation', async () => {
    await expect(revokeApiKey({ id: 0, etag: 'not-a-hash' })).rejects.toThrow(
        'API_KEY_CAS_INVALID'
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getCsrfToken).not.toHaveBeenCalled();
});
it('does not echo a token-bearing legacy error response', async () => {
    const raw = `tt_${'d'.repeat(64)}`;
    fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ error: raw }), { status: 500 })
    );
    let caught: any;
    try {
        await revokeApiKey({ id: 7, etag: 'a'.repeat(64) });
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).not.toContain(raw);
});

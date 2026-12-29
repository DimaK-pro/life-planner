process.env.LIFE_PLANNER_ENABLED = 'true';
const request = require('supertest');
const bcrypt = require('bcrypt');
const app = require('../../../app');
const { ApiToken, Action } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const {
    computeLegacyApiTokenEtag,
    findValidTokenByValue,
    revokeApiToken,
} = require('../../../modules/users/apiTokenService');

const ISSUE = '00000000-0000-4000-8000-000000000962';
const ISSUE_REPLAY = ISSUE;
const ISSUE_STALE = '00000000-0000-4000-8000-000000000963';
const REVOKE = '00000000-0000-4000-8000-000000000964';
const REVOKE_AGAIN = '00000000-0000-4000-8000-000000000965';
const REVOKE_STALE = '00000000-0000-4000-8000-000000000966';
let owner;
let agent;
let csrf;

function assertNoCredentialSecrets(value) {
    if (Array.isArray(value)) return value.forEach(assertNoCredentialSecrets);
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
        expect(key).not.toMatch(/token|secret|password/i);
        assertNoCredentialSecrets(child);
    }
}

beforeEach(async () => {
    owner = await createTestUser({
        email: 'token-boundary@example.com',
        uid: '00000000-0000-4000-8000-000000000940',
        timezone: 'Europe/Moscow',
    });
    global.seedLifePlannerReadinessForOwner(owner);
    agent = request.agent(app);
    // eslint-disable-next-line jest/no-standalone-expect
    expect(
        (
            await agent
                .post('/api/login')
                .send({ email: owner.email, password: 'password123' })
        ).status
    ).toBe(200);
    const csrfResponse = await agent.get('/api/csrf-token');
    // eslint-disable-next-line jest/no-standalone-expect
    expect(csrfResponse.status).toBe(200);
    csrf = csrfResponse.body.csrfToken;
});

async function getSet() {
    const response = await agent.get('/api/planner/mcp-token');
    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe(response.body.mcp_token_set_etag);
    expect(response.body.mcp_token_set_etag).toMatch(/^[0-9a-f]{64}$/);
    return response;
}

function issue(headers = {}, body = { name: 'Hermes', expires_at: null }) {
    let call = agent.post('/api/planner/mcp-token').set('x-csrf-token', csrf);
    for (const [name, value] of Object.entries(headers))
        call = call.set(name, value);
    return call.send(body);
}

function revoke(id, headers = {}) {
    let call = agent
        .delete(`/api/planner/mcp-token/${id}`)
        .set('x-csrf-token', csrf);
    for (const [name, value] of Object.entries(headers))
        call = call.set(name, value);
    return call.send();
}

test('purpose routes enforce CSRF, idempotency, ETag, and expiry validation', async () => {
    const etag = (await getSet()).body.mcp_token_set_etag;
    expect(
        (
            await agent
                .post('/api/planner/mcp-token')
                .set('If-Match', etag)
                .set('Idempotency-Key', ISSUE)
                .send({ name: 'Hermes', expires_at: null })
        ).status
    ).toBe(403);
    await expect(issue({ 'If-Match': etag })).resolves.toMatchObject({
        status: 428,
        body: { code: 'IDEMPOTENCY_KEY_REQUIRED' },
    });
    await expect(
        issue({ 'If-Match': etag, 'Idempotency-Key': 'not-a-uuid' })
    ).resolves.toMatchObject({
        status: 422,
        body: { code: 'INVALID_IDEMPOTENCY_KEY' },
    });
    await expect(issue({ 'Idempotency-Key': ISSUE })).resolves.toMatchObject({
        status: 428,
        body: { code: 'IF_MATCH_REQUIRED' },
    });
    await expect(
        issue({ 'If-Match': 'not-an-etag', 'Idempotency-Key': ISSUE })
    ).resolves.toMatchObject({
        status: 422,
        body: { code: 'INVALID_SET_ETAG' },
    });
    await expect(
        issue(
            { 'If-Match': etag, 'Idempotency-Key': ISSUE },
            { name: 'Hermes', expires_at: 'not-an-instant' }
        )
    ).resolves.toMatchObject({ status: 422, body: { code: 'INVALID_EXPIRY' } });
    await expect(
        issue(
            { 'If-Match': etag, 'Idempotency-Key': ISSUE },
            { name: 'Hermes', expires_at: '2020-01-01T00:00:00.000Z' }
        )
    ).resolves.toMatchObject({
        status: 422,
        body: { code: 'TOKEN_EXPIRY_IN_PAST' },
    });
    const rawCredential = `tt_${'f'.repeat(64)}`;
    for (const [name, requestId] of [
        [rawCredential, '00000000-0000-4000-8000-000000000967'],
        [`backup ${rawCredential}`, '00000000-0000-4000-8000-000000000968'],
        [`${rawCredential} backup`, '00000000-0000-4000-8000-000000000969'],
    ])
        await expect(
            issue(
                { 'If-Match': etag, 'Idempotency-Key': requestId },
                { name, expires_at: null }
            )
        ).resolves.toMatchObject({
            status: 422,
            body: { code: 'INVALID_TOKEN_NAME' },
        });
    expect(await ApiToken.count({ where: { user_id: owner.id } })).toBe(0);
    expect(await Action.count({ where: { actor_user_id: owner.id } })).toBe(0);
});

test('issue returns the secret once, replay is redacted, stale ETag fails, and audit is safe', async () => {
    const initial = (await getSet()).body.mcp_token_set_etag;
    const issued = await issue({
        'If-Match': initial,
        'Idempotency-Key': ISSUE,
    });
    expect(issued.status).toBe(201);
    expect(issued.body.token).toMatch(/^tt_[0-9a-f]{64}$/);
    expect(issued.body.credential.credential_prefix).toBe(
        issued.body.token.slice(0, 12)
    );
    const replay = await issue({
        'If-Match': initial,
        'Idempotency-Key': ISSUE_REPLAY,
    });
    expect(replay.status).toBe(409);
    expect(replay.body).toMatchObject({
        code: 'SECRET_NOT_REPLAYABLE',
        details: {
            credential: {
                id: issued.body.credential.id,
                credential_prefix: issued.body.credential.credential_prefix,
            },
        },
    });
    expect(JSON.stringify(replay.body)).not.toContain(issued.body.token);
    const stale = await issue(
        { 'If-Match': initial, 'Idempotency-Key': ISSUE_STALE },
        { name: 'Stale', expires_at: null }
    );
    expect(stale).toMatchObject({
        status: 412,
        body: { code: 'STALE_VERSION' },
    });
    const receipt = await Action.findOne({
        where: {
            actor_user_id: owner.id,
            resource_type: 'life_planner_receipt',
            resource_uid: ISSUE,
        },
    });
    expect(receipt).not.toBeNull();
    assertNoCredentialSecrets(receipt.metadata);
    expect(JSON.stringify(receipt.metadata)).not.toContain(issued.body.token);
    expect(
        receipt.metadata.terminal_response.credential.credential_prefix
    ).toBe(issued.body.credential.credential_prefix);
});

test('revoke is CSRF/CAS/idempotent, a new request reports already revoked, and audit is safe', async () => {
    const initial = (await getSet()).body.mcp_token_set_etag;
    const issued = await issue({
        'If-Match': initial,
        'Idempotency-Key': ISSUE,
    });
    const beforeRevoke = (await getSet()).body.mcp_token_set_etag;
    expect(
        (
            await agent
                .delete(`/api/planner/mcp-token/${issued.body.credential.id}`)
                .set('If-Match', beforeRevoke)
                .set('Idempotency-Key', REVOKE)
        ).status
    ).toBe(403);
    const framedBody = await agent
        .delete(`/api/planner/mcp-token/${issued.body.credential.id}`)
        .set('x-csrf-token', csrf)
        .set('If-Match', beforeRevoke)
        .set('Idempotency-Key', REVOKE)
        .send({ unexpected: true });
    expect(framedBody).toMatchObject({
        status: 422,
        body: { code: 'INVALID_BODY' },
    });
    expect(
        (await ApiToken.findByPk(issued.body.credential.id)).revoked_at
    ).toBeNull();
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
                resource_uid: REVOKE,
            },
        })
    ).toBe(0);
    await expect(
        revoke('not-an-id', {
            'If-Match': beforeRevoke,
            'Idempotency-Key': REVOKE,
        })
    ).resolves.toMatchObject({
        status: 422,
        body: { code: 'INVALID_CREDENTIAL_ID' },
    });
    await expect(
        revoke(issued.body.credential.id, { 'If-Match': beforeRevoke })
    ).resolves.toMatchObject({
        status: 428,
        body: { code: 'IDEMPOTENCY_KEY_REQUIRED' },
    });
    await expect(
        revoke(issued.body.credential.id, { 'Idempotency-Key': REVOKE })
    ).resolves.toMatchObject({
        status: 428,
        body: { code: 'IF_MATCH_REQUIRED' },
    });
    await expect(
        revoke(issued.body.credential.id, {
            'If-Match': initial,
            'Idempotency-Key': REVOKE_STALE,
        })
    ).resolves.toMatchObject({ status: 412, body: { code: 'STALE_VERSION' } });
    const first = await revoke(issued.body.credential.id, {
        'If-Match': beforeRevoke,
        'Idempotency-Key': REVOKE,
    });
    expect(first.status).toBe(200);
    expect(first.body.credential.revoked_at).toEqual(expect.any(String));
    expect(first.body).not.toHaveProperty('token');
    const replay = await revoke(issued.body.credential.id, {
        'If-Match': beforeRevoke,
        'Idempotency-Key': REVOKE,
    });
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);
    const current = (await getSet()).body.mcp_token_set_etag;
    const again = await revoke(issued.body.credential.id, {
        'If-Match': current,
        'Idempotency-Key': REVOKE_AGAIN,
    });
    expect(again).toMatchObject({
        status: 409,
        body: { code: 'TOKEN_ALREADY_REVOKED' },
    });
    const receipt = await Action.findOne({
        where: {
            actor_user_id: owner.id,
            resource_type: 'life_planner_receipt',
            resource_uid: REVOKE,
        },
    });
    assertNoCredentialSecrets(receipt.metadata);
});

test('an existing broad credential is owner-listed redacted and conditionally revoked', async () => {
    const rawBroad = `tt_${'b'.repeat(64)}`;
    const token = await ApiToken.create({
        user_id: owner.id,
        name: 'Imported legacy',
        token_hash: await bcrypt.hash(rawBroad, 4),
        token_prefix: rawBroad.slice(0, 12),
        abilities: null,
        expires_at: null,
        revoked_at: null,
    });
    const listed = await agent.get('/api/profile/api-keys');
    expect(listed.status).toBe(200);
    const projection = listed.body.find(({ id }) => id === token.id);
    expect(projection).toMatchObject({
        id: token.id,
        name: 'Imported legacy',
        token_prefix: rawBroad.slice(0, 12),
        etag: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(JSON.stringify(projection)).not.toContain(rawBroad);
    expect(projection).not.toHaveProperty('token_hash');

    const missing = await agent
        .post(`/api/profile/api-keys/${token.id}/revoke`)
        .set('x-csrf-token', csrf)
        .send();
    expect(missing).toMatchObject({
        status: 428,
        body: { code: 'IF_MATCH_REQUIRED' },
    });
    const stale = await agent
        .post(`/api/profile/api-keys/${token.id}/revoke`)
        .set('x-csrf-token', csrf)
        .set('If-Match', '0'.repeat(64))
        .send();
    expect(stale).toMatchObject({
        status: 412,
        body: { code: 'STALE_VERSION' },
    });
    const revoked = await agent
        .post(`/api/profile/api-keys/${token.id}/revoke`)
        .set('x-csrf-token', csrf)
        .set('If-Match', projection.etag)
        .send();
    expect(revoked.status).toBe(200);
    expect(revoked.body).toMatchObject({
        id: token.id,
        revoked_at: expect.any(String),
        etag: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(await findValidTokenByValue(rawBroad)).toBeNull();
});

test('an exact-purpose credential is invisible and unreachable through the legacy adapter', async () => {
    const initial = (await getSet()).body.mcp_token_set_etag;
    const issued = await issue({
        'If-Match': initial,
        'Idempotency-Key': ISSUE,
    });
    expect(issued.status).toBe(201);
    const tokenId = issued.body.credential.id;
    const legacyList = await agent.get('/api/profile/api-keys');
    expect(legacyList.status).toBe(200);
    expect(legacyList.body.some(({ id }) => id === tokenId)).toBe(false);

    const token = await ApiToken.findByPk(tokenId);
    const validLegacyEtag = computeLegacyApiTokenEtag({
        ownerUid: owner.uid,
        token,
    });
    const actionCount = await Action.count({
        where: { actor_user_id: owner.id },
    });
    const legacyRevoke = await agent
        .post(`/api/profile/api-keys/${tokenId}/revoke`)
        .set('x-csrf-token', csrf)
        .set('If-Match', validLegacyEtag)
        .send();
    expect(legacyRevoke.status).toBe(404);
    expect((await ApiToken.findByPk(tokenId)).revoked_at).toBeNull();
    expect(await Action.count({ where: { actor_user_id: owner.id } })).toBe(
        actionCount
    );

    await expect(
        Promise.resolve().then(() => revokeApiToken(tokenId, owner.id))
    ).rejects.toMatchObject({
        status: 403,
        code: 'ABILITY_DENIED',
        capability: 'api_token.general.delete',
    });
    expect((await ApiToken.findByPk(tokenId)).revoked_at).toBeNull();
    expect(await Action.count({ where: { actor_user_id: owner.id } })).toBe(
        actionCount
    );

    const purposeSetEtag = (await getSet()).body.mcp_token_set_etag;
    const purposeRevoke = await revoke(tokenId, {
        'If-Match': purposeSetEtag,
        'Idempotency-Key': REVOKE,
    });
    expect(purposeRevoke.status).toBe(200);
    expect(purposeRevoke.body.credential.revoked_at).toEqual(
        expect.any(String)
    );
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
                resource_uid: REVOKE,
            },
        })
    ).toBe(1);
});

test('broad creation, broad authentication, and hard delete remain denied', async () => {
    const rawBroad = `tt_${'c'.repeat(64)}`;
    const existing = await ApiToken.create({
        user_id: owner.id,
        name: 'Broad',
        token_hash: await bcrypt.hash(rawBroad, 4),
        token_prefix: rawBroad.slice(0, 12),
        abilities: null,
        expires_at: null,
        revoked_at: null,
    });
    expect(await findValidTokenByValue(rawBroad)).toBeNull();
    expect(
        (
            await agent
                .post('/api/profile/api-keys')
                .set('x-csrf-token', csrf)
                .send({ name: 'broad' })
        ).status
    ).toBe(403);
    expect(
        (
            await agent
                .delete(`/api/profile/api-keys/${existing.id}`)
                .set('x-csrf-token', csrf)
        ).status
    ).toBe(403);
    expect(await ApiToken.count({ where: { id: existing.id } })).toBe(1);
});

const { ApiToken, Action } = require('../../../models');
const { createPlannerOwner } = require('../../helpers/plannerTestUtils');
const {
    listMcpTokens,
    issueMcpToken,
    revokeMcpToken,
} = require('../../../modules/planner/services/mcpTokenService');

const LOST = '00000000-0000-4000-8000-000000000943';
const DIVERGENT = '00000000-0000-4000-8000-000000000955';
const RACE_A = '00000000-0000-4000-8000-000000000959';
const RACE_B = '00000000-0000-4000-8000-000000000960';
const REVOKE = '00000000-0000-4000-8000-000000000961';
const RAW_CREDENTIAL = `tt_${'f'.repeat(64)}`;
const SECRET_NAME_CASES = Object.freeze([
    ['exact', RAW_CREDENTIAL, '00000000-0000-4000-8000-000000000967'],
    [
        'prefix',
        `backup ${RAW_CREDENTIAL}`,
        '00000000-0000-4000-8000-000000000968',
    ],
    [
        'suffix',
        `${RAW_CREDENTIAL} backup`,
        '00000000-0000-4000-8000-000000000969',
    ],
]);
let owner;
let actor;

beforeEach(async () => {
    owner = await createPlannerOwner({
        email: 'mcp-token-owner@example.com',
        uid: '00000000-0000-4000-8000-000000000939',
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
});

async function setEtag() {
    return (await listMcpTokens({ actor, transaction: null }))
        .mcp_token_set_etag;
}

test.each(SECRET_NAME_CASES)(
    '%s raw credential fragment in a display name is rejected before any write',
    async (_case, name, requestId) => {
        const before = [await ApiToken.count(), await Action.count()];
        await expect(
            issueMcpToken({
                actor,
                name,
                expiresAt: null,
                expectedSetEtag: await setEtag(),
                requestId,
            })
        ).rejects.toMatchObject({ status: 422, code: 'INVALID_TOKEN_NAME' });
        expect([await ApiToken.count(), await Action.count()]).toEqual(before);
    }
);

test('issue exposes raw secret once and exact replay is redacted', async () => {
    const etag = await setEtag();
    const first = await issueMcpToken({
        actor,
        name: 'Hermes',
        expiresAt: null,
        expectedSetEtag: etag,
        requestId: LOST,
    });
    expect(first.token).toMatch(/^tt_[0-9a-f]{64}$/);
    await expect(
        issueMcpToken({
            actor,
            name: 'Hermes',
            expiresAt: null,
            expectedSetEtag: etag,
            requestId: LOST,
        })
    ).rejects.toMatchObject({
        status: 409,
        code: 'SECRET_NOT_REPLAYABLE',
        details: {
            credential: {
                id: first.credential.id,
                credential_prefix: first.credential.credential_prefix,
            },
        },
    });
    const tokens = await ApiToken.findAll({ where: { user_id: owner.id } });
    expect(tokens).toHaveLength(1);
    expect(tokens[0].abilities).toEqual(['life-planner:mcp']);
    expect(JSON.stringify(await Action.findAll())).not.toContain(first.token);
});

test('a tampered replay terminal cannot smuggle a raw credential through a safe field', async () => {
    const etag = await setEtag();
    await issueMcpToken({
        actor,
        name: 'Hermes',
        expiresAt: null,
        expectedSetEtag: etag,
        requestId: LOST,
    });
    const receiptRow = await Action.findOne({
        where: {
            actor_user_id: owner.id,
            resource_type: 'life_planner_receipt',
            resource_uid: LOST,
        },
    });
    const metadata = JSON.parse(JSON.stringify(receiptRow.metadata));
    const poisoned = {
        ...metadata.terminal_response.credential,
        name: RAW_CREDENTIAL,
    };
    metadata.terminal_response.credential = poisoned;
    metadata.terminal_effects[0].after = poisoned;
    await receiptRow.update({ metadata });

    await expect(
        issueMcpToken({
            actor,
            name: 'Hermes',
            expiresAt: null,
            expectedSetEtag: etag,
            requestId: LOST,
        })
    ).rejects.toMatchObject({
        status: 500,
        code: 'INVALID_CREDENTIAL_RECEIPT',
    });
    expect(await ApiToken.count({ where: { user_id: owner.id } })).toBe(1);
});

test('divergent replay conflicts and two stale-set issuers create exactly one row', async () => {
    const initial = await setEtag();
    await issueMcpToken({
        actor,
        name: 'Hermes A',
        expiresAt: null,
        expectedSetEtag: initial,
        requestId: DIVERGENT,
    });
    await expect(
        issueMcpToken({
            actor,
            name: 'Hermes B',
            expiresAt: null,
            expectedSetEtag: initial,
            requestId: DIVERGENT,
        })
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    const current = await setEtag();
    const settled = await Promise.allSettled([
        issueMcpToken({
            actor,
            name: 'Race A',
            expiresAt: null,
            expectedSetEtag: current,
            requestId: RACE_A,
        }),
        issueMcpToken({
            actor,
            name: 'Race B',
            expiresAt: null,
            expectedSetEtag: current,
            requestId: RACE_B,
        }),
    ]);
    expect(settled.filter(({ status }) => status === 'fulfilled')).toHaveLength(
        1
    );
    expect(
        settled.filter(({ status }) => status === 'rejected')[0].reason
    ).toMatchObject({ status: 412, code: 'STALE_VERSION' });
    expect(await ApiToken.count({ where: { user_id: owner.id } })).toBe(2);
});

test('revoke is CAS, redacted, and exact replay returns the stored result', async () => {
    const issued = await issueMcpToken({
        actor,
        name: 'Revoke me',
        expiresAt: null,
        expectedSetEtag: await setEtag(),
        requestId: LOST,
    });
    const beforeRevoke = await setEtag();
    const first = await revokeMcpToken({
        actor,
        tokenId: issued.credential.id,
        expectedSetEtag: beforeRevoke,
        requestId: REVOKE,
    });
    const replay = await revokeMcpToken({
        actor,
        tokenId: issued.credential.id,
        expectedSetEtag: beforeRevoke,
        requestId: REVOKE,
    });
    expect(replay).toEqual(first);
    expect(first.credential.revoked_at).toEqual(expect.any(String));
    expect(first).not.toHaveProperty('token');
});

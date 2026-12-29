const { sequelize, Area } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const { computeScopeEtag } = require('../../../modules/planner/domain/scopes');
const {
    previewScopeMutation,
    applyScopeEffect,
} = require('../../../modules/planner/services/scopeService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
let owner;
let actor;
beforeEach(async () => {
    owner = await createTestUser({
        email: 'scope-owner@example.com',
        uid: '00000000-0000-4000-8000-000000000470',
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
});
test('scope create and update use stable UID and CAS', async () => {
    const createEffect = await sequelize.transaction((transaction) =>
        previewScopeMutation({
            actor,
            operation: {
                type: 'scope_create',
                scope_type: 'area',
                uid: '00000000-0000-4000-8000-000000000471',
                expected_absent: true,
                name: 'Health',
            },
            transaction,
        })
    );
    const created = await sequelize.transaction((transaction) =>
        applyScopeEffect({
            actor,
            effect: createEffect,
            transaction,
            transactionNowMs: Date.now(),
        })
    );
    expect(created.after.etag).toMatch(/^[0-9a-f]{64}$/);
    const row = await Area.findOne({ where: { uid: createEffect.uid } });
    const updateEffect = await sequelize.transaction((transaction) =>
        previewScopeMutation({
            actor,
            operation: {
                type: 'scope_update',
                scope_type: 'area',
                uid: row.uid,
                expected_etag: computeScopeEtag({
                    ownerUid: owner.uid,
                    scopeType: 'area',
                    row,
                }),
                name: 'Health 2',
            },
            transaction,
        })
    );
    await sequelize.transaction((transaction) =>
        applyScopeEffect({
            actor,
            effect: updateEffect,
            transaction,
            transactionNowMs: Date.now(),
        })
    );
    expect((await row.reload()).name).toBe('Health 2');
});
test('foreign owner cannot preview a scope mutation', async () => {
    const area = await Area.create({
        uid: '00000000-0000-4000-8000-000000000472',
        name: 'Private',
        user_id: owner.id,
    });
    const other = await createTestUser({ email: 'scope-other@example.com' });
    await expect(
        sequelize.transaction((transaction) =>
            previewScopeMutation({
                actor: { ...actor, userId: other.id, ownerUid: other.uid },
                operation: {
                    type: 'scope_update',
                    scope_type: 'area',
                    uid: area.uid,
                    expected_etag: 'e'.repeat(64),
                    name: 'Stolen',
                },
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
test('public planner receipt replays the created scope projection', async () => {
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'scope_create',
                scope_type: 'area',
                uid: '00000000-0000-4000-8000-000000000473',
                expected_absent: true,
                name: 'Focus',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000474',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    const first = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    expect(first.effects[0].after.etag).toMatch(/^[0-9a-f]{64}$/);
});

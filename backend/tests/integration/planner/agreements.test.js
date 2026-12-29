process.env.LIFE_PLANNER_ENABLED = 'true';
const { sequelize, User, Note } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const {
    normalizeSettingsAggregate,
    computeSettingsEtag,
} = require('../../../modules/planner/domain/settings');
const {
    computeAgreementEtag,
} = require('../../../modules/planner/domain/etag');
const {
    previewAgreementOperation,
    applyAgreementEffect,
} = require('../../../modules/planner/services/agreementService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');

const NOTE_UID = '00000000-0000-4000-8000-000000000396';
const APPLY_NOW = Date.parse('2026-09-01T10:00:00.000Z');
let owner;
let actor;
beforeEach(async () => {
    owner = await createTestUser({
        email: 'agreement-owner@example.com',
        uid: '00000000-0000-4000-8000-000000000390',
        timezone: 'UTC',
        ui_settings: { life_planner: {} },
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
});
async function settingsEtag() {
    const row = await User.findByPk(owner.id);
    return computeSettingsEtag({
        ownerUid: owner.uid,
        timezone: row.timezone,
        lifePlanner: normalizeSettingsAggregate(row),
    });
}

test('ensure uses supplied UID and creates one owned pinned note', async () => {
    const expectedSettingsEtag = await settingsEtag();
    const effect = await sequelize.transaction((transaction) =>
        previewAgreementOperation({
            actor,
            operation: {
                type: 'agreement_ensure',
                expected_settings_etag: expectedSettingsEtag,
                expected_pointer_absent: true,
                note_uid: NOTE_UID,
                initial_content: 'Protected.',
            },
            transaction,
        })
    );
    const applied = await sequelize.transaction((transaction) =>
        applyAgreementEffect({
            actor,
            effect,
            transaction,
            transactionNowMs: APPLY_NOW,
        })
    );
    expect(applied.after).toMatchObject({
        uid: NOTE_UID,
        title: 'Life Planner agreements',
        content: 'Protected.',
        pin_to_sidebar: true,
    });
    expect(await Note.count({ where: { user_id: owner.id } })).toBe(1);
});

test('update is clock-free and enforces note CAS', async () => {
    const note = await Note.create({
        uid: NOTE_UID,
        user_id: owner.id,
        title: 'Life Planner agreements',
        content: 'before',
        pin_to_sidebar: true,
    });
    owner.ui_settings = { life_planner: { agreements_note_uid: note.uid } };
    await owner.save();
    const effect = await sequelize.transaction((transaction) =>
        previewAgreementOperation({
            actor,
            operation: {
                type: 'agreement_update',
                note_uid: note.uid,
                expected_note_etag: computeAgreementEtag(note),
                content: 'after',
            },
            transaction,
        })
    );
    expect(effect.after).not.toHaveProperty('etag');
    note.content = 'concurrent';
    await note.save();
    await expect(
        sequelize.transaction((transaction) =>
            applyAgreementEffect({
                actor,
                effect,
                transaction,
                transactionNowMs: APPLY_NOW,
            })
        )
    ).rejects.toMatchObject({ code: 'STALE_VERSION' });
    expect((await note.reload()).content).toBe('concurrent');
});

test('public planner seals and applies agreement update with a canonical note precondition', async () => {
    const note = await Note.create({
        uid: NOTE_UID,
        user_id: owner.id,
        title: 'Life Planner agreements',
        content: 'before',
        pin_to_sidebar: true,
    });
    owner.ui_settings = { life_planner: { agreements_note_uid: note.uid } };
    await owner.save();
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'agreement_update',
                note_uid: note.uid,
                expected_note_etag: computeAgreementEtag(note),
                content: 'after',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const response = await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000398',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    expect(response.effects).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                type: 'agreement_update',
                target_type: 'agreement',
                uid: NOTE_UID,
            }),
        ])
    );
    expect((await note.reload()).content).toBe('after');
});

test('exact already-bound ensure is an idempotent replay', async () => {
    const note = await Note.create({
        uid: NOTE_UID,
        user_id: owner.id,
        title: 'Life Planner agreements',
        content: 'bound',
        pin_to_sidebar: true,
    });
    owner.ui_settings = { life_planner: { agreements_note_uid: note.uid } };
    await owner.save();
    const effect = await sequelize.transaction((transaction) =>
        previewAgreementOperation({
            actor,
            operation: {
                type: 'agreement_ensure',
                expected_settings_etag: 'f'.repeat(64),
                expected_pointer_absent: true,
                note_uid: note.uid,
                initial_content: 'ignored',
            },
            transaction,
        })
    );
    expect(effect).toMatchObject({
        expected_absent: false,
        before: { uid: NOTE_UID },
    });
    await sequelize.transaction((transaction) =>
        applyAgreementEffect({
            actor,
            effect,
            transaction,
            transactionNowMs: APPLY_NOW,
        })
    );
    expect(await Note.count({ where: { user_id: owner.id } })).toBe(1);
});

test('public planner atomically seals and applies note plus settings pointer', async () => {
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'agreement_ensure',
                expected_settings_etag: await settingsEtag(),
                expected_pointer_absent: true,
                note_uid: NOTE_UID,
                initial_content: 'Atomic.',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects.map(({ type }) => type).sort()).toEqual([
        'agreement_ensure',
        'settings_replace',
    ]);
    const response = await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000399',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    expect(
        response.effects.find(({ type }) => type === 'agreement_ensure').after
            .etag
    ).toBeTruthy();
    const reloaded = await User.findByPk(owner.id);
    expect(reloaded.ui_settings.life_planner.agreements_note_uid).toBe(
        NOTE_UID
    );
});

const { sequelize, User } = require('../../../models');
const { createTestUser } = require('../../helpers/testUtils');
const {
    normalizeSettingsAggregate,
    computeSettingsEtag,
} = require('../../../modules/planner/domain/settings');
const {
    APPLY_TRANSACTION_TIME_V1,
    materializeApplyTimestamps,
} = require('../../../modules/planner/domain/effect-timestamps');
const {
    previewCoalescedSettings,
    applyCoalescedSettings,
} = require('../../../modules/planner/services/settingsService');

const APPLY_NOW = Date.parse('2026-09-01T09:17:00.000Z');
let owner;
let actor;
let currentEtagValue;

beforeEach(async () => {
    owner = await createTestUser({
        email: 'settings-owner@example.com',
        uid: '00000000-0000-4000-8000-000000000301',
        timezone: 'UTC',
        ui_settings: {
            project: { details: { showMetrics: false } },
            life_planner: {},
        },
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    currentEtagValue = await currentEtag();
});
afterEach(() => jest.restoreAllMocks());

function operationsFor(etag) {
    return [
        {
            type: 'day_constraints',
            expected_settings_etag: etag,
            timezone: 'Europe/Moscow',
            weekly_availability: { mon: [['09:00', '18:00']] },
            default_max_load_minutes: 360,
            today_override: {
                local_date: '2026-09-01',
                windows: [['09:00', '18:00']],
                max_load_minutes: 360,
            },
        },
        {
            type: 'planning_settings',
            expected_settings_etag: etag,
            area_balance_targets: {},
            goal_cadences: {},
            weekly_rhythm: [],
            active_mode: null,
        },
    ];
}

async function currentEtag() {
    const row = await User.findByPk(owner.id);
    return computeSettingsEtag({
        ownerUid: owner.uid,
        timezone: row.timezone,
        lifePlanner: normalizeSettingsAggregate(row),
    });
}

test('preview is symbolic and apply uses its later transaction clock once', async () => {
    const before = await User.findByPk(owner.id);
    const updateSpy = jest.spyOn(User, 'update');
    const effect = await sequelize.transaction((transaction) =>
        previewCoalescedSettings({
            actor,
            operations: operationsFor(currentEtagValue),
            transaction,
        })
    );
    expect(effect.after.confirmed_at).toEqual(APPLY_TRANSACTION_TIME_V1);
    expect(JSON.stringify(effect)).not.toContain('2026-09-01T09:17:00.000Z');
    const [concrete] = materializeApplyTimestamps({
        effects: [effect],
        transactionNowMs: APPLY_NOW,
    });
    await sequelize.transaction((transaction) =>
        applyCoalescedSettings({
            actor,
            effect: concrete,
            transaction,
            transactionNowMs: APPLY_NOW,
        })
    );
    const after = await User.findByPk(owner.id);
    expect(after.timezone).toBe('Europe/Moscow');
    expect(after.ui_settings.project).toEqual(before.ui_settings.project);
    expect(after.ui_settings.life_planner.today_override.confirmed_at).toBe(
        '2026-09-01T09:17:00.000Z'
    );
    expect(updateSpy).toHaveBeenCalledTimes(1);
});

test.each([
    [
        'different ETags',
        () => [
            {
                type: 'day_constraints',
                expected_settings_etag: currentEtagValue,
                timezone: 'UTC',
            },
            {
                type: 'planning_settings',
                expected_settings_etag: 'b'.repeat(64),
                weekly_rhythm: [],
            },
        ],
    ],
    [
        'duplicate section',
        () => [
            {
                type: 'day_constraints',
                expected_settings_etag: currentEtagValue,
                timezone: 'UTC',
            },
            {
                type: 'day_constraints',
                expected_settings_etag: currentEtagValue,
                timezone: 'Europe/Moscow',
            },
        ],
    ],
])('%s fails before a write', async (_label, makeOperations) => {
    const before = (await User.findByPk(owner.id)).toJSON();
    await expect(
        sequelize.transaction((transaction) =>
            previewCoalescedSettings({
                actor,
                operations: makeOperations(),
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'SETTINGS_CONFLICT' });
    expect((await User.findByPk(owner.id)).toJSON()).toEqual(before);
});

const {
    Action: SettingsAction,
    Area: SettingsArea,
    Goal: SettingsGoal,
} = require('../../../models');
const {
    createTestUser: createSettingsReferenceUser,
} = require('../../helpers/testUtils');
const {
    previewPlannerChanges: previewProgressiveSettings,
    applyPlannerChanges: applyProgressiveSettings,
} = require('../../../modules/planner/services/plannerService');
const {
    computeScopeEtag: computeSettingsReferenceScopeEtag,
} = require('../../../modules/planner/domain/scopes');
const {
    getPlannerContext: getSettingsReferenceContext,
} = require('../../../modules/planner/services/contextService');

async function progressiveSettingsEnvelope(operations) {
    const context = await getSettingsReferenceContext({
        actor,
        from: '2026-09-01',
        to: '2026-09-08',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    return {
        contract_version: 1,
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
        operations,
    };
}

function progressiveSettingsApplyEnvelope(base, preview, requestId) {
    return {
        ...base,
        request_id: requestId,
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
}

test('earlier Area and strategic Goal creates coalesce from one User preimage', async () => {
    const settingsEtag = await currentEtag();
    const areaUid = '00000000-0000-4000-8000-000000000870';
    const goalUid = '00000000-0000-4000-8000-000000000871';
    const operations = [
        {
            type: 'scope_create',
            scope_type: 'area',
            uid: areaUid,
            expected_absent: true,
            name: 'Earlier settings Area',
        },
        {
            type: 'scope_create',
            scope_type: 'goal',
            uid: goalUid,
            expected_absent: true,
            title: 'Earlier strategic Goal',
            area_uid: areaUid,
            strategy_horizon_years: 3,
        },
        {
            type: 'day_constraints',
            expected_settings_etag: settingsEtag,
            today_override: {
                local_date: '2026-09-01',
                windows: [['09:00', '12:00']],
                max_load_minutes: 120,
                rhythm_override: [
                    {
                        weekday: 'tue',
                        start_local: '09:00',
                        end_local: '10:00',
                        primary_area_uid: areaUid,
                    },
                ],
            },
        },
        {
            type: 'planning_settings',
            expected_settings_etag: settingsEtag,
            area_balance_targets: {
                [areaUid]: {
                    min_sessions_per_week: 1,
                },
            },
            goal_cadences: {
                [goalUid]: {
                    target_minutes_per_week: 120,
                },
            },
            weekly_rhythm: [
                {
                    weekday: 'tue',
                    start_local: '09:00',
                    end_local: '11:00',
                    primary_area_uid: areaUid,
                },
            ],
            active_mode: null,
        },
    ];
    const base = await progressiveSettingsEnvelope(operations);
    const findOneSpy = jest.spyOn(User, 'findOne');
    const preview = await previewProgressiveSettings({ actor, envelope: base });
    expect(findOneSpy).toHaveBeenCalledTimes(1);
    findOneSpy.mockRestore();
    expect(
        preview.normalized_effects.filter(
            ({ type }) => type === 'settings_replace'
        )
    ).toHaveLength(1);
    const updateSpy = jest.spyOn(User, 'update');
    const response = await applyProgressiveSettings({
        actor,
        envelope: progressiveSettingsApplyEnvelope(
            base,
            preview,
            '00000000-0000-4000-8000-000000000872'
        ),
    });
    expect(
        response.effects.filter(({ type }) => type === 'settings_replace')
    ).toHaveLength(1);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    const reloaded = await User.findByPk(owner.id);
    const settings = normalizeSettingsAggregate(reloaded);
    expect(settings.area_balance_targets).toEqual({
        [areaUid]: {
            min_sessions_per_week: 1,
        },
    });
    expect(settings.goal_cadences).toEqual({
        [goalUid]: {
            target_minutes_per_week: 120,
        },
    });
    expect(settings.weekly_rhythm[0].primary_area_uid).toBe(areaUid);
    expect(
        await SettingsAction.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000872' },
        })
    ).toBe(1);
});

test('earlier reactivate is visible and the reverse declaration order is rejected', async () => {
    const archivedArea = await SettingsArea.create({
        uid: '00000000-0000-4000-8000-000000000873',
        user_id: owner.id,
        name: 'Reactivate for rhythm',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const settingsEtag = await currentEtag();
    const reactivate = {
        type: 'scope_lifecycle',
        scope_type: 'area',
        uid: archivedArea.uid,
        action: 'reactivate',
        expected_etag: computeSettingsReferenceScopeEtag({
            ownerUid: owner.uid,
            scopeType: 'area',
            row: archivedArea,
        }),
    };
    const planning = {
        type: 'planning_settings',
        expected_settings_etag: settingsEtag,
        weekly_rhythm: [
            {
                weekday: 'mon',
                start_local: '09:00',
                end_local: '10:00',
                primary_area_uid: archivedArea.uid,
            },
        ],
    };
    await expect(
        previewProgressiveSettings({
            actor,
            envelope: await progressiveSettingsEnvelope([reactivate, planning]),
        })
    ).resolves.toMatchObject({
        normalized_effects: expect.arrayContaining([
            expect.objectContaining({
                type: 'settings_replace',
            }),
        ]),
    });

    const laterAreaUid = '00000000-0000-4000-8000-000000000874';
    await expect(
        previewProgressiveSettings({
            actor,
            envelope: await progressiveSettingsEnvelope([
                {
                    type: 'planning_settings',
                    expected_settings_etag: settingsEtag,
                    area_balance_targets: {
                        [laterAreaUid]: {
                            min_sessions_per_week: 1,
                        },
                    },
                },
                {
                    type: 'scope_create',
                    scope_type: 'area',
                    uid: laterAreaUid,
                    expected_absent: true,
                    name: 'Declared later',
                },
            ]),
        })
    ).rejects.toMatchObject({ code: 'INVALID_BATCH_ORDER' });
});

test('foreign, archived, and non-strategic progressive settings refs are rejected', async () => {
    const foreignOwner = await createSettingsReferenceUser({
        email: 'settings-foreign@example.com',
        uid: '00000000-0000-4000-8000-000000000875',
        timezone: 'UTC',
    });
    const foreignArea = await SettingsArea.create({
        uid: '00000000-0000-4000-8000-000000000876',
        user_id: foreignOwner.id,
        name: 'Foreign Area',
    });
    const archivedArea = await SettingsArea.create({
        uid: '00000000-0000-4000-8000-000000000877',
        user_id: owner.id,
        name: 'Archived Area',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const nonStrategicGoal = await SettingsGoal.create({
        uid: '00000000-0000-4000-8000-000000000878',
        user_id: owner.id,
        title: 'No strategy horizon',
        strategy_horizon_years: null,
    });
    const settingsEtag = await currentEtag();
    const rows = [
        {
            area_balance_targets: {
                [foreignArea.uid]: {
                    min_sessions_per_week: 1,
                },
            },
        },
        {
            weekly_rhythm: [
                {
                    weekday: 'wed',
                    start_local: '09:00',
                    end_local: '10:00',
                    primary_area_uid: archivedArea.uid,
                },
            ],
        },
        {
            goal_cadences: {
                [nonStrategicGoal.uid]: {
                    target_minutes_per_week: 60,
                },
            },
        },
    ];
    for (const patch of rows) {
        const taskWrites = jest.spyOn(User, 'update');
        await expect(
            previewProgressiveSettings({
                actor,
                envelope: await progressiveSettingsEnvelope([
                    {
                        type: 'planning_settings',
                        expected_settings_etag: settingsEtag,
                        ...patch,
                    },
                ]),
            })
        ).rejects.toMatchObject({ code: 'INVALID_SETTINGS' });
        expect(taskWrites).not.toHaveBeenCalled();
        taskWrites.mockRestore();
    }
});

test('a persisted Goal cadence must be cleared before removing its strategic horizon', async () => {
    const strategicGoal = await SettingsGoal.create({
        uid: '00000000-0000-4000-8000-000000000879',
        user_id: owner.id,
        title: 'Cadenced strategic Goal',
        horizon: 'year',
        strategy_horizon_years: 3,
    });
    const settingsOwner = await User.findByPk(owner.id);
    const seededLifePlanner = normalizeSettingsAggregate(settingsOwner);
    settingsOwner.ui_settings = {
        ...settingsOwner.ui_settings,
        life_planner: {
            ...seededLifePlanner,
            goal_cadences: {
                [strategicGoal.uid]: { target_minutes_per_week: 90 },
            },
        },
    };
    await settingsOwner.save();
    const deStrategize = {
        type: 'scope_update',
        scope_type: 'goal',
        uid: strategicGoal.uid,
        expected_etag: computeSettingsReferenceScopeEtag({
            ownerUid: owner.uid,
            scopeType: 'goal',
            row: strategicGoal,
        }),
        strategy_horizon_years: null,
    };
    const loneBase = await progressiveSettingsEnvelope([deStrategize]);
    const actionCount = await SettingsAction.count({
        where: {
            resource_type: 'life_planner_receipt',
        },
    });
    await expect(
        previewProgressiveSettings({ actor, envelope: loneBase })
    ).rejects.toMatchObject({ code: 'INVALID_SETTINGS' });
    await expect(
        applyProgressiveSettings({
            actor,
            envelope: {
                ...loneBase,
                request_id: '00000000-0000-4000-8000-000000000880',
                preview_hash: 'a'.repeat(64),
                impact_hash: null,
                protected_choices: {},
            },
        })
    ).rejects.toMatchObject({ code: 'INVALID_SETTINGS' });
    expect((await strategicGoal.reload()).strategy_horizon_years).toBe(3);
    expect(
        await SettingsAction.count({
            where: {
                resource_type: 'life_planner_receipt',
            },
        })
    ).toBe(actionCount);

    const settingsEtag = await currentEtag();
    const orderedBase = await progressiveSettingsEnvelope([
        {
            type: 'planning_settings',
            expected_settings_etag: settingsEtag,
            goal_cadences: {},
        },
        deStrategize,
    ]);
    const orderedPreview = await previewProgressiveSettings({
        actor,
        envelope: orderedBase,
    });
    await applyProgressiveSettings({
        actor,
        envelope: progressiveSettingsApplyEnvelope(
            orderedBase,
            orderedPreview,
            '00000000-0000-4000-8000-000000000881'
        ),
    });
    expect((await strategicGoal.reload()).strategy_horizon_years).toBeNull();
    expect(
        await SettingsAction.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000881' },
        })
    ).toBe(1);

    strategicGoal.horizon = 'year';
    strategicGoal.strategy_horizon_years = 3;
    await strategicGoal.save();
    const reverseOwner = await User.findByPk(owner.id);
    reverseOwner.ui_settings = {
        ...reverseOwner.ui_settings,
        life_planner: {
            ...normalizeSettingsAggregate(reverseOwner),
            goal_cadences: {
                [strategicGoal.uid]: {
                    target_minutes_per_week: 90,
                },
            },
        },
    };
    await reverseOwner.save();
    const reverseUpdate = {
        ...deStrategize,
        expected_etag: computeSettingsReferenceScopeEtag({
            ownerUid: owner.uid,
            scopeType: 'goal',
            row: strategicGoal,
        }),
    };
    await expect(
        previewProgressiveSettings({
            actor,
            envelope: await progressiveSettingsEnvelope([
                reverseUpdate,
                {
                    type: 'planning_settings',
                    expected_settings_etag: await currentEtag(),
                    goal_cadences: {},
                },
            ]),
        })
    ).rejects.toMatchObject({ code: 'INVALID_SETTINGS' });
});

test('timezone replacement returns the new-zone context ETag', async () => {
    const before = await getSettingsReferenceContext({
        actor,
        from: '2026-09-01',
        to: '2026-09-08',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    const base = {
        contract_version: 1,
        context_from: before.from,
        context_to: before.to,
        context_etag: before.context_etag,
        operations: [
            {
                type: 'day_constraints',
                expected_settings_etag: await currentEtag(),
                timezone: 'America/New_York',
                weekly_availability: { mon: [['09:00', '17:00']] },
                default_max_load_minutes: 360,
            },
        ],
    };
    const preview = await previewProgressiveSettings({ actor, envelope: base });
    const envelope = progressiveSettingsApplyEnvelope(
        base,
        preview,
        '00000000-0000-4000-8000-000000000904'
    );
    const applied = await applyProgressiveSettings({ actor, envelope });
    const refreshedOwner = await User.findByPk(owner.id);
    const refreshedActor = { ...actor, ownerTimeZone: refreshedOwner.timezone };
    const immediate = await getSettingsReferenceContext({
        actor: refreshedActor,
        from: before.from,
        to: before.to,
        query: null,
        includeArchived: false,
        transaction: null,
    });
    expect(refreshedOwner.timezone).toBe('America/New_York');
    expect(applied.context_etag).toBe(immediate.context_etag);
    expect(await applyProgressiveSettings({ actor, envelope })).toEqual(
        applied
    );
});

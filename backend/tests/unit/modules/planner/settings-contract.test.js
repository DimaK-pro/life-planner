const {
    normalizeSettingsAggregate,
    validateDayConstraints,
    validatePlanningSettings,
} = require('../../../../modules/planner/domain/settings');
const {
    operationJsonSchema,
    normalizeOperation,
} = require('../../../../modules/planner/contracts/schemas');
const {
    OPERATION_TYPES,
    getOperationContract,
} = require('../../../../modules/planner/contracts/operations');

const AREA_UID = '00000000-0000-4000-8000-000000000111';
const GOAL_UID = '00000000-0000-4000-8000-000000000112';
const ETAG = 'a'.repeat(64);
const areaRefs = new Map([
    [
        AREA_UID,
        {
            uid: AREA_UID,
            user_id: 7,
            archived_at: null,
        },
    ],
]);
const goalRefs = new Map([
    [
        GOAL_UID,
        {
            uid: GOAL_UID,
            user_id: 7,
            archived_at: null,
            strategy_horizon_years: 3,
        },
    ],
]);

test('normalizes the complete settings aggregate without touching unrelated UI settings', () => {
    const user = {
        timezone: 'Europe/Moscow',
        ui_settings: {
            project: { details: { showMetrics: false } },
        },
    };
    expect(normalizeSettingsAggregate(user)).toEqual({
        agreements_note_uid: null,
        weekly_availability: {},
        default_max_load_minutes: 0,
        area_balance_targets: {},
        goal_cadences: {},
        weekly_rhythm: [],
        active_mode: null,
        today_override: null,
    });
    expect(user.ui_settings.project.details.showMetrics).toBe(false);
});

test('validates bounded day constraints and closed planning references', () => {
    expect(
        validateDayConstraints(
            {
                type: 'day_constraints',
                expected_settings_etag: ETAG,
                timezone: 'Europe/Moscow',
                weekly_availability: { mon: [['09:00', '18:00']] },
                default_max_load_minutes: 480,
            },
            { areaRefs, ownerUserId: 7, isIanaZone: () => true }
        )
    ).toMatchObject({ default_max_load_minutes: 480 });
    expect(
        validatePlanningSettings(
            {
                type: 'planning_settings',
                expected_settings_etag: ETAG,
                area_balance_targets: {
                    [AREA_UID]: { min_sessions_per_week: 2 },
                },
                goal_cadences: { [GOAL_UID]: { target_minutes_per_week: 180 } },
            },
            { areaRefs, goalRefs, ownerUserId: 7 }
        )
    ).toMatchObject({
        goal_cadences: {
            [GOAL_UID]: {
                target_minutes_per_week: 180,
            },
        },
    });
});

test('rejects overlapping rhythm and invalid calendar dates', () => {
    expect(() =>
        validatePlanningSettings(
            {
                type: 'planning_settings',
                expected_settings_etag: ETAG,
                weekly_rhythm: [
                    {
                        weekday: 'mon',
                        start_local: '09:00',
                        end_local: '11:00',
                        primary_area_uid: AREA_UID,
                    },
                    {
                        weekday: 'mon',
                        start_local: '10:00',
                        end_local: '12:00',
                        primary_area_uid: AREA_UID,
                    },
                ],
            },
            { areaRefs, goalRefs, ownerUserId: 7 }
        )
    ).toThrow(
        expect.objectContaining({
            code: 'INVALID_SETTINGS',
        })
    );
    expect(() =>
        validateDayConstraints(
            {
                type: 'day_constraints',
                expected_settings_etag: ETAG,
                today_override: {
                    local_date: '2026-02-29',
                    windows: [],
                    max_load_minutes: 0,
                },
            },
            { areaRefs, ownerUserId: 7, isIanaZone: () => true }
        )
    ).toThrow(expect.objectContaining({ code: 'INVALID_SETTINGS' }));
});

test('publishes one recursively closed schema from the runtime registry', () => {
    expect(OPERATION_TYPES).toHaveLength(21);
    expect(OPERATION_TYPES).toEqual(
        expect.arrayContaining(['occurrence_complete', 'inbox_capture'])
    );
    for (const type of OPERATION_TYPES) {
        expect(operationJsonSchema(type).additionalProperties).toBe(false);
    }
    const contract = getOperationContract('day_constraints');
    const schema = operationJsonSchema('day_constraints');
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties)).toEqual(contract.allowedKeys);
    expect(Object.isFrozen(contract.jsonSchemaByKey.today_override.anyOf)).toBe(
        true
    );
});

test('normalizes extended operations and keeps Hermes away from locked blocks', () => {
    expect(
        normalizeOperation(
            {
                type: 'scope_create',
                scope_type: 'goal',
                uid: AREA_UID,
                expected_absent: true,
                title: '  Cafe\u0301  ',
                why: 'De\u0301ja\u0300 vu',
            },
            { actorKind: 'ui', ownerTimeZone: 'UTC' }
        )
    ).toMatchObject({
        title: 'Café',
        why: 'Déjà vu',
    });
    expect(() =>
        normalizeOperation(
            {
                type: 'block_create',
                uid: AREA_UID,
                task_uid: GOAL_UID,
                kind: 'task',
                start_at: '2026-09-01T08:00:00.000Z',
                end_at: '2026-09-01T09:00:00.000Z',
                lock_policy: 'locked',
                expected_absent: true,
            },
            { actorKind: 'hermes', ownerTimeZone: 'UTC' }
        )
    ).toThrow(expect.objectContaining({ code: 'LOCKED_BY_POLICY' }));
});

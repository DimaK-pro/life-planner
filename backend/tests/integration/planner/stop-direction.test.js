const {
    assertBottomUpBatch,
} = require('../../../modules/planner/domain/scopes');

test('clears precede a UID-sorted terminal archive suffix', () => {
    expect(() =>
        assertBottomUpBatch([
            {
                type: 'scope_lifecycle',
                scope_type: 'area',
                uid: '00000000-0000-4000-8000-000000000501',
                action: 'archive',
            },
            { type: 'planning_settings', area_balance_targets: {} },
        ])
    ).toThrow(expect.objectContaining({ code: 'INVALID_BATCH_ORDER' }));
    expect(() =>
        assertBottomUpBatch([
            {
                type: 'planning_settings',
                area_balance_targets: {},
                weekly_rhythm: [],
                active_mode: null,
            },
            { type: 'day_constraints', today_override: null },
            {
                type: 'scope_lifecycle',
                scope_type: 'project',
                uid: '00000000-0000-4000-8000-000000000503',
                action: 'archive',
            },
            {
                type: 'scope_lifecycle',
                scope_type: 'goal',
                uid: '00000000-0000-4000-8000-000000000504',
                action: 'archive',
            },
            {
                type: 'scope_lifecycle',
                scope_type: 'area',
                uid: '00000000-0000-4000-8000-000000000501',
                action: 'archive',
            },
            {
                type: 'scope_lifecycle',
                scope_type: 'area',
                uid: '00000000-0000-4000-8000-000000000502',
                action: 'archive',
            },
        ])
    ).not.toThrow();
    expect(() =>
        assertBottomUpBatch([
            {
                type: 'scope_lifecycle',
                scope_type: 'area',
                uid: '00000000-0000-4000-8000-000000000501',
                action: 'archive',
            },
            {
                type: 'scope_lifecycle',
                scope_type: 'project',
                uid: '00000000-0000-4000-8000-000000000503',
                action: 'archive',
            },
        ])
    ).toThrow(expect.objectContaining({ code: 'INVALID_BATCH_ORDER' }));
});

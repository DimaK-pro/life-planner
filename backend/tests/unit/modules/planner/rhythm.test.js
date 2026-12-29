const {
    resolveRhythmForDate,
} = require('../../../../modules/planner/domain/rhythm');

test('resolves today, then inclusive dated mode, then baseline', () => {
    const area = '00000000-0000-4000-8000-000000000113';
    const row = (weekday, start) => [
        {
            weekday,
            start_local: start,
            end_local: '13:00',
            primary_area_uid: area,
        },
    ];
    const settings = {
        weekly_rhythm: row('thu', '09:00'),
        active_mode: {
            scope: 'dated_mode',
            starts_on: '2026-09-01',
            ends_on: '2026-09-02',
            rhythm_override: row('wed', '10:00'),
        },
        today_override: {
            local_date: '2026-09-01',
            windows: [],
            max_load_minutes: 0,
            rhythm_override: row('tue', '11:00'),
        },
    };
    expect(
        resolveRhythmForDate({ localDate: '2026-09-01', settings })[0]
    ).toMatchObject({ start_local: '11:00' });
    expect(
        resolveRhythmForDate({ localDate: '2026-09-02', settings })[0]
    ).toMatchObject({ start_local: '10:00' });
    expect(
        resolveRhythmForDate({ localDate: '2026-09-03', settings })[0]
    ).toMatchObject({ start_local: '09:00' });
});

test('filters mismatched weekdays and rejects invalid local dates', () => {
    const settings = {
        weekly_rhythm: [
            {
                weekday: 'wed',
                start_local: '09:00',
                end_local: '10:00',
                primary_area_uid: 'area',
            },
        ],
        active_mode: null,
        today_override: null,
    };
    expect(resolveRhythmForDate({ localDate: '2026-09-01', settings })).toEqual(
        []
    );
    expect(() =>
        resolveRhythmForDate({ localDate: '2026-02-29', settings })
    ).toThrow(expect.objectContaining({ code: 'INVALID_LOCAL_DATE' }));
});

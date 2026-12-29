import { hydratePlannerSettings } from '../plannerSettings';
it('preserves positive partial settings and hydrates every omitted aggregate', () => {
    expect(
        hydratePlannerSettings({
            default_max_load_minutes: 420,
            weekly_availability: {
                mon: [
                    ['08:00', '12:00'],
                    ['13:00', '17:00'],
                ],
            } as any,
        })
    ).toEqual({
        agreements_note_uid: null,
        default_max_load_minutes: 420,
        weekly_availability: {
            mon: [
                ['08:00', '12:00'],
                ['13:00', '17:00'],
            ],
            tue: [],
            wed: [],
            thu: [],
            fri: [],
            sat: [],
            sun: [],
        },
        today_override: null,
        weekly_rhythm: [],
        active_mode: null,
        area_balance_targets: {},
        goal_cadences: {},
    });
});
it('provides independent weekday arrays without mutating the stored positive windows', () => {
    const source = {
        weekly_availability: { mon: [['08:00', '12:00']] },
        default_max_load_minutes: 420,
    } as any;
    const hydrated = hydratePlannerSettings(source);
    hydrated.weekly_availability.mon[0][0] = '09:00';
    hydrated.weekly_availability.tue.push(['10:00', '11:00']);
    expect(source.weekly_availability.mon).toEqual([['08:00', '12:00']]);
    expect(hydrated.weekly_availability.wed).toEqual([]);
});
it('hydrates the canonical empty state while retaining an explicit zero load and empty day', () => {
    expect(hydratePlannerSettings(undefined)).toEqual(
        hydratePlannerSettings(null)
    );
    const off = {
        local_date: '2026-09-01',
        windows: [],
        max_load_minutes: 0,
        confirmed_at: '2026-09-01T08:00:00Z',
    };
    expect(
        hydratePlannerSettings({
            default_max_load_minutes: 0,
            today_override: off,
        })
    ).toMatchObject({ default_max_load_minutes: 0, today_override: off });
});

import {
    validateAvailability,
    type Availability,
} from '../../components/PlannerSettings/AvailabilityEditor';
const week = (): Availability => ({
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
});
it('sorts available windows without mutating stored input and accepts an end at midnight', () => {
    const value = {
        ...week(),
        mon: [
            ['13:00', '17:00'],
            ['08:00', '12:00'],
            ['17:00', '24:00'],
        ] as Array<[string, string]>,
    };
    expect(validateAvailability(value).mon).toEqual([
        ['08:00', '12:00'],
        ['13:00', '17:00'],
        ['17:00', '24:00'],
    ]);
    expect(value.mon[0]).toEqual(['13:00', '17:00']);
});
it.each(
    [
        [['09:00', '08:00']],
        [['24:00', '24:00']],
        [
            ['09:00', '12:00'],
            ['11:00', '13:00'],
        ],
    ].map((windows) => ({ windows }))
)(
    'rejects reversed, zero, and overlapping availability $windows',
    ({ windows }) => {
        expect(() =>
            validateAvailability({
                ...week(),
                mon: windows as Array<[string, string]>,
            })
        ).toThrow('OVERLAPPING_AVAILABILITY_WINDOWS');
    }
);
it('rejects malformed clocks and more than eight windows', () => {
    expect(() =>
        validateAvailability({ ...week(), mon: [['9:00', '12:00']] })
    ).toThrow('INVALID_AVAILABILITY_TIME');
    expect(() =>
        validateAvailability({
            ...week(),
            mon: Array.from({ length: 9 }, () => ['09:00', '10:00']),
        })
    ).toThrow('TOO_MANY_AVAILABILITY_WINDOWS');
});

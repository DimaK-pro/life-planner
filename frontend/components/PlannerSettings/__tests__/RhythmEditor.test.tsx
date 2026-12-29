import {
    effectiveRhythmForDate,
    rhythmOperation,
    type RhythmDraft,
} from '../RhythmEditor';
import type {
    PlannerSettings,
    RhythmWindow,
} from '../../../entities/PlannerContext';
const AREA_UID = '00000000-0000-4000-8000-000000002014';
const monday: RhythmWindow = {
    weekday: 'mon',
    start_local: '09:00',
    end_local: '10:00',
    primary_area_uid: AREA_UID,
};
const tuesday: RhythmWindow = {
    weekday: 'tue',
    start_local: '11:00',
    end_local: '12:00',
    primary_area_uid: AREA_UID,
};
const settings: PlannerSettings = {
    agreements_note_uid: null,
    weekly_availability: {
        mon: [],
        tue: [],
        wed: [],
        thu: [],
        fri: [],
        sat: [],
        sun: [],
    },
    default_max_load_minutes: 480,
    today_override: null,
    weekly_rhythm: [monday, tuesday],
    active_mode: null,
    area_balance_targets: {},
    goal_cadences: {},
};
const draft: RhythmDraft = {
    todayOverride: {
        local_date: '2026-09-01',
        windows: [],
        max_load_minutes: 0,
        rhythm_override: [tuesday],
    },
    activeMode: {
        scope: 'dated_mode',
        starts_on: '2026-09-01',
        ends_on: '2026-09-07',
        rhythm_override: [tuesday],
    },
    weeklyRhythm: [monday, tuesday],
};
it('projects only the owner weekday and keeps all three write scopes distinct', () => {
    expect(effectiveRhythmForDate(settings, '2026-09-01')).toEqual([tuesday]);
    expect(rhythmOperation('today', draft, 'a'.repeat(64))).toEqual({
        type: 'day_constraints',
        expected_settings_etag: 'a'.repeat(64),
        today_override: draft.todayOverride,
    });
    expect(rhythmOperation('dated_mode', draft, 'a'.repeat(64))).toEqual({
        type: 'planning_settings',
        expected_settings_etag: 'a'.repeat(64),
        active_mode: draft.activeMode,
    });
    expect(rhythmOperation('baseline', draft, 'a'.repeat(64))).toEqual({
        type: 'planning_settings',
        expected_settings_etag: 'a'.repeat(64),
        weekly_rhythm: draft.weeklyRhythm,
    });
});

const { canonicalize, sha256Jcs } = require('./canonical-json');
const { PlannerError } = require('./errors');
const { strictGregorianLocalDate } = require('../contracts/operations');

const EMPTY_SETTINGS = Object.freeze({
    agreements_note_uid: null,
    weekly_availability: Object.freeze({}),
    default_max_load_minutes: 0,
    area_balance_targets: Object.freeze({}),
    goal_cadences: Object.freeze({}),
    weekly_rhythm: Object.freeze([]),
    active_mode: null,
    today_override: null,
});
const WEEKDAYS = Object.freeze([
    'mon',
    'tue',
    'wed',
    'thu',
    'fri',
    'sat',
    'sun',
]);
const DAY_KEYS = Object.freeze([
    'type',
    'expected_settings_etag',
    'timezone',
    'weekly_availability',
    'default_max_load_minutes',
    'today_override',
]);
const PLANNING_KEYS = Object.freeze([
    'type',
    'expected_settings_etag',
    'area_balance_targets',
    'goal_cadences',
    'weekly_rhythm',
    'active_mode',
]);
const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const jsonClone = (value) => JSON.parse(canonicalize(value));

function fail(code = 'INVALID_SETTINGS', details = undefined) {
    throw new PlannerError(422, code, details);
}
function assertClosed(value, keys) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail();
    const unknown = Object.keys(value).find((key) => !keys.includes(key));
    if (unknown) fail('UNKNOWN_FIELD', { field: unknown });
}
function normalizeWindows(windows) {
    if (!Array.isArray(windows) || windows.length > 8) fail();
    const result = windows
        .map((window) => {
            if (
                !Array.isArray(window) ||
                window.length !== 2 ||
                !/^([01]\d|2[0-3]):[0-5]\d$/.test(window[0]) ||
                !/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(window[1]) ||
                window[0] >= window[1]
            )
                fail();
            return [window[0], window[1]];
        })
        .sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]));
    if (
        result.some(
            (window, index) => index > 0 && result[index - 1][1] > window[0]
        )
    )
        fail();
    return result;
}
function normalizeAvailability(value) {
    assertClosed(value, WEEKDAYS);
    return Object.fromEntries(
        WEEKDAYS.filter((day) => Object.hasOwn(value, day)).map((day) => [
            day,
            normalizeWindows(value[day]),
        ])
    );
}
function windowMinutes(windows) {
    const minutes = (clock) =>
        clock
            .split(':')
            .map(Number)
            .reduce((hours, mins) => hours * 60 + mins);
    return windows.reduce(
        (sum, [start, end]) => sum + minutes(end) - minutes(start),
        0
    );
}
function assertOwnedActive(reference, ownerUserId, strategic = false) {
    if (
        !reference ||
        reference.user_id !== ownerUserId ||
        reference.archived_at !== null ||
        (strategic &&
            (!Number.isInteger(reference.strategy_horizon_years) ||
                reference.strategy_horizon_years < 1))
    )
        fail();
}
function normalizeRhythm(value, areaRefs, ownerUserId) {
    if (!Array.isArray(value)) fail();
    const rows = value
        .map((row) => {
            assertClosed(row, [
                'weekday',
                'start_local',
                'end_local',
                'primary_area_uid',
            ]);
            if (
                !WEEKDAYS.includes(row.weekday) ||
                !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.start_local) ||
                !/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(row.end_local) ||
                row.start_local >= row.end_local
            )
                fail();
            assertOwnedActive(areaRefs.get(row.primary_area_uid), ownerUserId);
            return {
                weekday: row.weekday,
                start_local: row.start_local,
                end_local: row.end_local,
                primary_area_uid: row.primary_area_uid,
            };
        })
        .sort(
            (a, b) =>
                WEEKDAYS.indexOf(a.weekday) - WEEKDAYS.indexOf(b.weekday) ||
                compare(a.start_local, b.start_local) ||
                compare(a.end_local, b.end_local) ||
                compare(a.primary_area_uid, b.primary_area_uid)
        );
    if (
        rows.some(
            (row, index) =>
                index > 0 &&
                rows[index - 1].weekday === row.weekday &&
                rows[index - 1].end_local > row.start_local
        )
    )
        fail();
    return rows;
}
function normalizeSettingsAggregate(user) {
    const stored = user?.ui_settings?.life_planner;
    const source =
        stored && Object.getPrototypeOf(stored) === Object.prototype
            ? stored
            : {};
    return JSON.parse(
        canonicalize(
            Object.fromEntries(
                Object.keys(EMPTY_SETTINGS).map((key) => [
                    key,
                    Object.hasOwn(source, key)
                        ? source[key]
                        : EMPTY_SETTINGS[key],
                ])
            )
        )
    );
}
function computeSettingsEtag({ ownerUid, timezone, lifePlanner }) {
    return sha256Jcs({
        owner_uid: ownerUid,
        timezone,
        life_planner: lifePlanner,
    });
}
function validateDayConstraints(
    operation,
    { areaRefs = new Map(), ownerUserId, isIanaZone }
) {
    assertClosed(operation, DAY_KEYS);
    if (
        operation.type !== 'day_constraints' ||
        !/^[0-9a-f]{64}$/.test(operation.expected_settings_etag || '') ||
        !DAY_KEYS.slice(2).some((key) => Object.hasOwn(operation, key))
    )
        fail();
    const output = {
        type: operation.type,
        expected_settings_etag: operation.expected_settings_etag,
    };
    if (Object.hasOwn(operation, 'timezone')) {
        if (
            typeof operation.timezone !== 'string' ||
            !isIanaZone(operation.timezone)
        )
            fail();
        output.timezone = operation.timezone;
    }
    if (Object.hasOwn(operation, 'weekly_availability'))
        output.weekly_availability = normalizeAvailability(
            operation.weekly_availability
        );
    if (Object.hasOwn(operation, 'default_max_load_minutes')) {
        if (
            !Number.isInteger(operation.default_max_load_minutes) ||
            operation.default_max_load_minutes < 0 ||
            operation.default_max_load_minutes > 1440
        )
            fail();
        output.default_max_load_minutes = operation.default_max_load_minutes;
    }
    if (
        output.weekly_availability &&
        output.default_max_load_minutes !== undefined &&
        output.default_max_load_minutes >
            Math.max(
                0,
                ...Object.values(output.weekly_availability).map(windowMinutes)
            )
    )
        fail();
    if (Object.hasOwn(operation, 'today_override')) {
        if (operation.today_override === null) output.today_override = null;
        else {
            assertClosed(operation.today_override, [
                'local_date',
                'windows',
                'max_load_minutes',
                'rhythm_override',
            ]);
            if (
                !strictGregorianLocalDate(
                    operation.today_override.local_date
                ) ||
                !Number.isInteger(operation.today_override.max_load_minutes) ||
                operation.today_override.max_load_minutes < 0 ||
                operation.today_override.max_load_minutes > 1440
            )
                fail();
            output.today_override = {
                local_date: operation.today_override.local_date,
                windows: normalizeWindows(operation.today_override.windows),
                max_load_minutes: operation.today_override.max_load_minutes,
            };
            if (
                output.today_override.max_load_minutes >
                windowMinutes(output.today_override.windows)
            )
                fail();
            if (Object.hasOwn(operation.today_override, 'rhythm_override'))
                output.today_override.rhythm_override = normalizeRhythm(
                    operation.today_override.rhythm_override,
                    areaRefs,
                    ownerUserId
                );
        }
    }
    return Object.freeze(output);
}
function normalizeTargetMap(
    value,
    refs,
    ownerUserId,
    contract,
    strategic = false
) {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail();
    const output = {};
    for (const uid of Object.keys(value).sort()) {
        assertOwnedActive(refs.get(uid), ownerUserId, strategic);
        assertClosed(value[uid], Object.keys(contract));
        const supplied = Object.keys(contract).filter((field) =>
            Object.hasOwn(value[uid], field)
        );
        if (!supplied.length) fail();
        for (const field of supplied)
            if (
                !Number.isInteger(value[uid][field]) ||
                value[uid][field] < 0 ||
                value[uid][field] > contract[field]
            )
                fail();
        const ordered = [
            'min_minutes_per_week',
            'target_min_minutes_per_week',
            'target_max_minutes_per_week',
            'max_minutes_per_week',
        ]
            .filter((field) => Object.hasOwn(value[uid], field))
            .map((field) => value[uid][field]);
        if (
            ordered.some(
                (amount, index) => index > 0 && ordered[index - 1] > amount
            )
        )
            fail();
        output[uid] = jsonClone(value[uid]);
    }
    return output;
}
function validatePlanningSettings(
    operation,
    { areaRefs, goalRefs, ownerUserId }
) {
    assertClosed(operation, PLANNING_KEYS);
    if (
        operation.type !== 'planning_settings' ||
        !/^[0-9a-f]{64}$/.test(operation.expected_settings_etag || '') ||
        !PLANNING_KEYS.slice(2).some((key) => Object.hasOwn(operation, key))
    )
        fail();
    const output = {
        type: operation.type,
        expected_settings_etag: operation.expected_settings_etag,
    };
    if (Object.hasOwn(operation, 'area_balance_targets'))
        output.area_balance_targets = normalizeTargetMap(
            operation.area_balance_targets,
            areaRefs,
            ownerUserId,
            {
                min_minutes_per_week: 10080,
                target_min_minutes_per_week: 10080,
                target_max_minutes_per_week: 10080,
                max_minutes_per_week: 10080,
                min_sessions_per_week: 14,
            }
        );
    if (Object.hasOwn(operation, 'goal_cadences'))
        output.goal_cadences = normalizeTargetMap(
            operation.goal_cadences,
            goalRefs,
            ownerUserId,
            { min_sessions_per_week: 14, target_minutes_per_week: 10080 },
            true
        );
    if (Object.hasOwn(operation, 'weekly_rhythm'))
        output.weekly_rhythm = normalizeRhythm(
            operation.weekly_rhythm,
            areaRefs,
            ownerUserId
        );
    if (Object.hasOwn(operation, 'active_mode')) {
        if (operation.active_mode === null) output.active_mode = null;
        else {
            assertClosed(operation.active_mode, [
                'scope',
                'starts_on',
                'ends_on',
                'rhythm_override',
            ]);
            if (
                operation.active_mode.scope !== 'dated_mode' ||
                !strictGregorianLocalDate(operation.active_mode.starts_on) ||
                !strictGregorianLocalDate(operation.active_mode.ends_on) ||
                operation.active_mode.starts_on > operation.active_mode.ends_on
            )
                fail();
            output.active_mode = {
                ...operation.active_mode,
                rhythm_override: normalizeRhythm(
                    operation.active_mode.rhythm_override,
                    areaRefs,
                    ownerUserId
                ),
            };
        }
    }
    return Object.freeze(output);
}
function normalizeFinalSettings({ lifePlanner, refs }) {
    const planning = validatePlanningSettings(
        {
            type: 'planning_settings',
            expected_settings_etag: '0'.repeat(64),
            area_balance_targets: lifePlanner.area_balance_targets,
            goal_cadences: lifePlanner.goal_cadences,
            weekly_rhythm: lifePlanner.weekly_rhythm,
            active_mode: lifePlanner.active_mode,
        },
        refs
    );
    const confirmedAt = lifePlanner.today_override?.confirmed_at;
    const todayOverride =
        lifePlanner.today_override === null
            ? null
            : {
                  ...lifePlanner.today_override,
              };
    if (todayOverride) delete todayOverride.confirmed_at;
    const day = validateDayConstraints(
        {
            type: 'day_constraints',
            expected_settings_etag: '0'.repeat(64),
            weekly_availability: lifePlanner.weekly_availability,
            default_max_load_minutes: lifePlanner.default_max_load_minutes,
            today_override: todayOverride,
        },
        refs
    );
    if (day.today_override && confirmedAt !== undefined)
        day.today_override.confirmed_at = confirmedAt;
    return {
        ...lifePlanner,
        weekly_availability: day.weekly_availability,
        default_max_load_minutes: day.default_max_load_minutes,
        today_override: day.today_override,
        area_balance_targets: planning.area_balance_targets,
        goal_cadences: planning.goal_cadences,
        weekly_rhythm: planning.weekly_rhythm,
        active_mode: planning.active_mode,
    };
}
function coalesceSettingsOperations(operations, preimage, refs) {
    const day = operations.filter(({ type }) => type === 'day_constraints');
    const planning = operations.filter(
        ({ type }) => type === 'planning_settings'
    );
    if (
        day.length > 1 ||
        planning.length > 1 ||
        day.length + planning.length === 0
    )
        throw new PlannerError(422, 'SETTINGS_CONFLICT');
    const etags = [
        ...new Set(
            [...day, ...planning].map(
                ({ expected_settings_etag }) => expected_settings_etag
            )
        ),
    ];
    if (etags.length !== 1) throw new PlannerError(422, 'SETTINGS_CONFLICT');
    const lifePlanner = jsonClone(preimage.lifePlanner);
    let timezone = preimage.timezone;
    for (const operation of [...day, ...planning])
        for (const [key, value] of Object.entries(operation)) {
            if (['type', 'expected_settings_etag'].includes(key)) continue;
            if (key === 'timezone') timezone = value;
            else lifePlanner[key] = jsonClone(value);
        }
    return Object.freeze({
        expectedSettingsEtag: etags[0],
        after: {
            timezone,
            lifePlanner: normalizeFinalSettings({ lifePlanner, refs }),
        },
    });
}

module.exports = {
    EMPTY_SETTINGS,
    normalizeSettingsAggregate,
    computeSettingsEtag,
    validateDayConstraints,
    validatePlanningSettings,
    normalizeFinalSettings,
    coalesceSettingsOperations,
};

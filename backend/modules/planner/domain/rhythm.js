const { PlannerError } = require('./errors');
const { strictGregorianLocalDate } = require('../contracts/operations');

function resolveRhythmForDate({ localDate, settings }) {
    if (!strictGregorianLocalDate(localDate))
        throw new PlannerError(422, 'INVALID_LOCAL_DATE');
    const weekday = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][
        new Date(`${localDate}T12:00:00.000Z`).getUTCDay()
    ];
    let resolved;
    if (
        settings.today_override?.local_date === localDate &&
        Object.hasOwn(settings.today_override, 'rhythm_override')
    )
        resolved = settings.today_override.rhythm_override;
    else {
        const mode = settings.active_mode;
        resolved =
            mode?.scope === 'dated_mode' &&
            mode.starts_on <= localDate &&
            localDate <= mode.ends_on
                ? mode.rhythm_override
                : settings.weekly_rhythm;
    }
    return resolved.filter((row) => row.weekday === weekday);
}

module.exports = { resolveRhythmForDate };

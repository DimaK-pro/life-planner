const { formatInTimeZone } = require('date-fns-tz');
const { PlannerError } = require('./errors');

const DAY_MS = 86_400_000;
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INTERVAL_MAX = Object.freeze({
    daily: 30,
    weekly: 52,
    monthly: 24,
    monthly_weekday: 24,
    monthly_last_day: 24,
});

function recurrenceError(code, details = {}) {
    return new PlannerError(422, code, details);
}

function utcDate(year, month, day) {
    const value = new Date(0);
    value.setUTCHours(0, 0, 0, 0);
    value.setUTCFullYear(year, month - 1, day);
    return value;
}

function parseLocalDate(value, field = 'local_date') {
    const match = typeof value === 'string' ? LOCAL_DATE.exec(value) : null;
    if (!match) throw recurrenceError('INVALID_LOCAL_DATE', { field });
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const instant = utcDate(year, month, day);
    if (
        year < 1 ||
        year > 9999 ||
        instant.getUTCFullYear() !== year ||
        instant.getUTCMonth() !== month - 1 ||
        instant.getUTCDate() !== day
    ) {
        throw recurrenceError('INVALID_LOCAL_DATE', { field });
    }
    return Object.freeze({
        year,
        month,
        day,
        epochDay: instant.getTime() / DAY_MS,
    });
}

function localDateFromEpochDay(epochDay) {
    const instant = new Date(epochDay * DAY_MS);
    return Object.freeze({
        year: instant.getUTCFullYear(),
        month: instant.getUTCMonth() + 1,
        day: instant.getUTCDate(),
        epochDay,
    });
}

function formatLocalDate(localDate) {
    return `${String(localDate.year).padStart(4, '0')}-${String(localDate.month).padStart(2, '0')}-${String(localDate.day).padStart(2, '0')}`;
}

function instantToLocalDate(value, timezone, field) {
    if (value === null || value === undefined || value === '')
        throw recurrenceError('INVALID_RECURRENCE', { field });
    if (
        !(value instanceof Date) &&
        (typeof value !== 'string' ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
            !Number.isFinite(Date.parse(value)) ||
            new Date(value).toISOString() !== value)
    ) {
        throw recurrenceError('INVALID_RECURRENCE', { field });
    }
    const instant =
        value instanceof Date ? new Date(value.getTime()) : new Date(value);
    if (Number.isNaN(instant.getTime()))
        throw recurrenceError('INVALID_RECURRENCE', { field });
    let formatted;
    try {
        formatted = formatInTimeZone(instant, timezone, 'yyyy-MM-dd');
    } catch {
        throw recurrenceError('INVALID_RECURRENCE_TIMEZONE', {
            field: 'timezone',
        });
    }
    return parseLocalDate(formatted, field);
}

function weekday(localDate) {
    const value = (localDate.epochDay + 4) % 7;
    return value < 0 ? value + 7 : value;
}

function monthIndex(localDate) {
    return localDate.year * 12 + localDate.month - 1;
}

function daysInMonth(year, month) {
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    return (
        (utcDate(nextYear, nextMonth, 1).getTime() -
            utcDate(year, month, 1).getTime()) /
        DAY_MS
    );
}

function parseWeekdays(task, anchor) {
    let values = task.recurrence_weekdays;
    if (typeof values === 'string') {
        try {
            values = JSON.parse(values);
        } catch {
            throw recurrenceError('INVALID_RECURRENCE');
        }
    }
    if (!Array.isArray(values) || values.length === 0) {
        values = Number.isInteger(task.recurrence_weekday)
            ? [task.recurrence_weekday]
            : [weekday(anchor)];
    }
    if (
        values.some(
            (value) => !Number.isInteger(value) || value < 0 || value > 6
        ) ||
        new Set(values).size !== values.length
    ) {
        throw recurrenceError('INVALID_RECURRENCE');
    }
    return Object.freeze([...values].sort((left, right) => left - right));
}

function buildRule(task, anchor) {
    const type = task.recurrence_type;
    const max = INTERVAL_MAX[type];
    const interval = task.recurrence_interval ?? 1;
    if (!max || !Number.isInteger(interval) || interval < 1 || interval > max)
        throw recurrenceError('INVALID_RECURRENCE');
    if (type === 'daily') return Object.freeze({ type, interval });
    if (type === 'weekly')
        return Object.freeze({
            type,
            interval,
            weekdays: parseWeekdays(task, anchor),
        });
    if (type === 'monthly') {
        const monthDay = task.recurrence_month_day ?? anchor.day;
        if (!Number.isInteger(monthDay) || monthDay < 1 || monthDay > 31)
            throw recurrenceError('INVALID_RECURRENCE');
        return Object.freeze({ type, interval, monthDay });
    }
    if (type === 'monthly_weekday') {
        const targetWeekday = task.recurrence_weekday;
        const weekOfMonth = task.recurrence_week_of_month;
        if (
            !Number.isInteger(targetWeekday) ||
            targetWeekday < 0 ||
            targetWeekday > 6 ||
            ![1, 2, 3, 4, 5, -1].includes(weekOfMonth)
        ) {
            throw recurrenceError('INVALID_RECURRENCE');
        }
        return Object.freeze({ type, interval, targetWeekday, weekOfMonth });
    }
    return Object.freeze({ type, interval });
}

function selectedMonthDay(rule, candidate) {
    if (rule.type === 'monthly')
        return Math.min(
            rule.monthDay,
            daysInMonth(candidate.year, candidate.month)
        );
    if (rule.type === 'monthly_last_day')
        return daysInMonth(candidate.year, candidate.month);
    if (rule.type !== 'monthly_weekday')
        throw recurrenceError('INVALID_RECURRENCE');
    if (rule.weekOfMonth === 5 || rule.weekOfMonth === -1) {
        const lastDay = daysInMonth(candidate.year, candidate.month);
        const last = parseLocalDate(
            `${String(candidate.year).padStart(4, '0')}-${String(candidate.month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
        );
        return lastDay - ((weekday(last) - rule.targetWeekday + 7) % 7);
    }
    const first = parseLocalDate(
        `${String(candidate.year).padStart(4, '0')}-${String(candidate.month).padStart(2, '0')}-01`
    );
    return (
        1 +
        ((rule.targetWeekday - weekday(first) + 7) % 7) +
        (rule.weekOfMonth - 1) * 7
    );
}

function matchesRule(rule, anchor, candidate) {
    if (candidate.epochDay < anchor.epochDay) return false;
    if (rule.type === 'daily')
        return (candidate.epochDay - anchor.epochDay) % rule.interval === 0;
    if (rule.type === 'weekly') {
        const anchorSunday = anchor.epochDay - weekday(anchor);
        const weekOffset = Math.floor((candidate.epochDay - anchorSunday) / 7);
        return (
            weekOffset >= 0 &&
            weekOffset % rule.interval === 0 &&
            rule.weekdays.includes(weekday(candidate))
        );
    }
    const offset = monthIndex(candidate) - monthIndex(anchor);
    return (
        offset >= 0 &&
        offset % rule.interval === 0 &&
        candidate.day === selectedMonthDay(rule, candidate)
    );
}

function deriveOccurrenceKey(taskUid, localDate) {
    parseLocalDate(localDate, 'occurrence_local_date');
    return `${taskUid}:${localDate}`;
}

function enumerateOccurrenceLocalDates({ task, todayLocalDate, from, to, timezone }) {
    const explicitRange = from !== undefined || to !== undefined;
    const start = explicitRange
        ? parseLocalDate(from, 'from')
        : parseLocalDate(todayLocalDate, 'today_local_date');
    const endExclusive = explicitRange
        ? parseLocalDate(to, 'to').epochDay + 1
        : start.epochDay + 14;
    if (endExclusive <= start.epochDay || endExclusive - start.epochDay > 366)
        throw recurrenceError('INVALID_RECURRENCE_RANGE');
    const anchor = instantToLocalDate(task.due_date, timezone, 'due_date');
    const rule = buildRule(task, anchor);
    const recurrenceEnd = task.recurrence_end_date
        ? instantToLocalDate(
              task.recurrence_end_date,
              timezone,
              'recurrence_end_date'
          )
        : null;
    if (recurrenceEnd && recurrenceEnd.epochDay < anchor.epochDay)
        throw recurrenceError('INVALID_RECURRENCE_END');
    const firstCandidate = Math.max(start.epochDay, anchor.epochDay);
    const lastExclusive = recurrenceEnd
        ? Math.min(endExclusive, recurrenceEnd.epochDay + 1)
        : endExclusive;
    const result = [];
    for (
        let epochDay = firstCandidate;
        epochDay < lastExclusive;
        epochDay += 1
    ) {
        const candidate = localDateFromEpochDay(epochDay);
        if (matchesRule(rule, anchor, candidate))
            result.push(formatLocalDate(candidate));
    }
    return result;
}

module.exports = { deriveOccurrenceKey, enumerateOccurrenceLocalDates };

export type LocalDisambiguation = 'earlier' | 'later' | 'reject';
const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/,
    LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const formatters = new Map<string, Intl.DateTimeFormat>();
let formatCalls = 0,
    formatterConstructions = 0;
const formatter = (timeZone: string) => {
    let value = formatters.get(timeZone);
    if (!value) {
        value = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
        });
        formatters.set(timeZone, value);
        formatterConstructions++;
    }
    return value;
};
const parts = (instant: Date, timeZone: string) => {
    formatCalls++;
    return Object.fromEntries(
        formatter(timeZone)
            .formatToParts(instant)
            .filter((part) => part.type !== 'literal')
            .map((part) => [part.type, part.value])
    );
};
export const __ownerTimeMetricsForTests = () => ({
    formatCalls,
    formatterConstructions,
});
export const __resetOwnerTimeMetricsForTests = () => {
    formatCalls = 0;
    formatterConstructions = 0;
    formatters.clear();
};
const parseDate = (value: string): [number, number, number] => {
    const match = LOCAL_DATE.exec(value);
    if (!match) throw new Error('INVALID_LOCAL_DATE');
    const result: [number, number, number] = [
            Number(match[1]),
            Number(match[2]),
            Number(match[3]),
        ],
        round = new Date(Date.UTC(result[0], result[1] - 1, result[2]));
    if (
        round.getUTCFullYear() !== result[0] ||
        round.getUTCMonth() !== result[1] - 1 ||
        round.getUTCDate() !== result[2]
    )
        throw new Error('INVALID_LOCAL_DATE');
    return result;
};
export function addOwnerLocalDays(value: string, days: number): string {
    const [year, month, day] = parseDate(value),
        next = new Date(Date.UTC(year, month - 1, day + days));
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}
export function addOwnerLocalMonths(value: string, months: number): string {
    const [year, month, day] = parseDate(value),
        last = new Date(Date.UTC(year, month + months, 0)).getUTCDate(),
        next = new Date(
            Date.UTC(year, month - 1 + months, Math.min(day, last))
        );
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}
export function ownerLocalDate(instant: Date, timeZone: string): string {
    const value = parts(instant, timeZone);
    return `${value.year}-${value.month}-${value.day}`;
}
export function ownerLocalWeekday(
    localDate: string
): 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun' {
    const [year, month, day] = parseDate(localDate);
    return (['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const)[
        new Date(Date.UTC(year, month - 1, day)).getUTCDay()
    ];
}
function wallCandidates(value: string, timeZone: string): Date[] {
    const match = LOCAL_DATE_TIME.exec(value);
    if (!match) throw new Error('INVALID_LOCAL_DATE_TIME');
    const fields = match.slice(1).map(Number),
        wall = Date.UTC(
            fields[0],
            fields[1] - 1,
            fields[2],
            fields[3],
            fields[4]
        ),
        round = new Date(wall);
    if (
        round.getUTCFullYear() !== fields[0] ||
        round.getUTCMonth() !== fields[1] - 1 ||
        round.getUTCDate() !== fields[2] ||
        round.getUTCHours() !== fields[3] ||
        round.getUTCMinutes() !== fields[4]
    )
        throw new Error('INVALID_LOCAL_DATE_TIME');
    const wanted = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}`,
        offsets = new Set<number>();
    for (let hours = -36; hours <= 36; hours += 6) {
        const probe = new Date(wall + hours * 3600000),
            rendered = parts(probe, timeZone);
        offsets.add(
            Date.UTC(
                Number(rendered.year),
                Number(rendered.month) - 1,
                Number(rendered.day),
                Number(rendered.hour),
                Number(rendered.minute),
                Number(rendered.second)
            ) - probe.getTime()
        );
    }
    const found = [...offsets]
        .map((offset) => new Date(wall - offset))
        .filter((candidate) => {
            const rendered = parts(candidate, timeZone);
            return (
                `${rendered.year}-${rendered.month}-${rendered.day}T${rendered.hour}:${rendered.minute}` ===
                wanted
            );
        })
        .sort((a, b) => a.getTime() - b.getTime());
    return found.filter(
        (row, index, all) =>
            index === 0 || row.getTime() !== all[index - 1].getTime()
    );
}
export function ownerWallTimeToInstant(
    value: string,
    timeZone: string,
    disambiguation: LocalDisambiguation = 'reject'
): string {
    const candidates = wallCandidates(value, timeZone).sort(
        (a, b) => a.getTime() - b.getTime()
    );
    if (candidates.length === 0) throw new Error('OWNER_TIME_DST_GAP');
    if (candidates.length > 1 && disambiguation === 'reject')
        throw new Error('OWNER_TIME_DST_AMBIGUOUS');
    const selected =
        disambiguation === 'later'
            ? candidates[candidates.length - 1]
            : candidates[0];
    return selected.toISOString();
}
export function ownerDateStartInstant(date: string, timeZone: string): string {
    parseDate(date);
    for (let minute = 0; minute <= 180; minute++) {
        const value = `${date}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
        try {
            return ownerWallTimeToInstant(value, timeZone, 'earlier');
        } catch (caught) {
            if (
                !(caught instanceof Error) ||
                caught.message !== 'OWNER_TIME_DST_GAP'
            )
                throw caught;
        }
    }
    throw new Error('OWNER_DATE_HAS_NO_VALID_START');
}
export function ownerDateRangeInstants(
    from: string,
    to: string,
    timeZone: string
): { startAt: string; endAt: string } {
    parseDate(from);
    parseDate(to);
    if (from > to) throw new Error('INVALID_LOCAL_DATE_RANGE');
    return {
        startAt: ownerDateStartInstant(from, timeZone),
        endAt: ownerDateStartInstant(addOwnerLocalDays(to, 1), timeZone),
    };
}
export function ownerNextDateBoundaryDelay(
    now: Date,
    timeZone: string
): number {
    const today = ownerLocalDate(now, timeZone),
        next = ownerDateStartInstant(addOwnerLocalDays(today, 1), timeZone),
        delay = Date.parse(next) - now.getTime();
    if (!Number.isFinite(delay) || delay < 0)
        throw new Error('INVALID_OWNER_DATE_BOUNDARY');
    return delay;
}
export function ownerNextScheduleBoundaryDelay(
    now: Date,
    timeZone: string,
    instants: readonly string[]
): number {
    const nowMs = now.getTime(),
        midnight = ownerNextDateBoundaryDelay(now, timeZone),
        future = instants
            .map(Date.parse)
            .filter((value) => Number.isFinite(value) && value > nowMs)
            .map((value) => value - nowMs);
    return Math.min(midnight, ...future);
}
export function ownerMinuteOfDay(instant: Date, timeZone: string): number {
    const value = parts(instant, timeZone);
    return (Number(value.hour) % 24) * 60 + Number(value.minute);
}
export type FirstDayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export function ownerCalendarRange(
    view: 'month' | 'week' | 'day',
    anchor: string,
    firstDayOfWeek: FirstDayOfWeek = 1
): { from: string; to: string } {
    const [year, month] = parseDate(anchor);
    if (view === 'day') return { from: anchor, to: anchor };
    if (view === 'week') {
        const weekday = [
                'sun',
                'mon',
                'tue',
                'wed',
                'thu',
                'fri',
                'sat',
            ].indexOf(ownerLocalWeekday(anchor)),
            offset = (weekday - firstDayOfWeek + 7) % 7,
            from = addOwnerLocalDays(anchor, -offset);
        return { from, to: addOwnerLocalDays(from, 6) };
    }
    const from = `${year}-${String(month).padStart(2, '0')}-01`,
        next =
            month === 12
                ? `${year + 1}-01-01`
                : `${year}-${String(month + 1).padStart(2, '0')}-01`;
    return { from, to: addOwnerLocalDays(next, -1) };
}
export const supportedOwnerTimezones = (): string[] => {
    const supported = (
            Intl as typeof Intl & {
                supportedValuesOf?: (key: 'timeZone') => string[];
            }
        ).supportedValuesOf,
        values =
            typeof supported === 'function' ? supported('timeZone') : ['UTC'];
    return [...new Set(['UTC', ...values])].sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0
    );
};

import type {
    PlannerContextEnvelope as Context,
    PlannerContextTask as Entry,
    PlannerAgreement,
} from '../entities/PlannerContext';
import type { ScheduleBlock } from '../entities/ScheduleBlock';
import {
    addOwnerLocalDays,
    ownerLocalDate,
    ownerMinuteOfDay,
} from './ownerTime';
import { freeWindows, plannerTone } from './plannerVisuals';

export const groups = {
    work: 'Работа',
    self: 'Для себя',
    people: 'Близкие',
    home: 'Быт',
};
export type Group = keyof typeof groups;
export type Links = {
    backlog?: boolean;
    projectGoals: Record<string, string[]>;
    taskProjects: Record<string, string[]>;
    after: Record<string, string[]>;
    group: Record<string, Group>;
    pinned: string[];
    daily?: string[];
};
const marker = '<!-- lp-links-v1 ';
const cache = new WeakMap<PlannerAgreement, Links>();
const end = ' -->';
export function prose(s: string) {
    const where = s.lastIndexOf(marker);
    return where < 0 || !s.trimEnd().endsWith(end)
        ? s
        : s.slice(0, where).trimEnd();
}
export function keepLinks(s: string, body: string) {
    const i = s.lastIndexOf(marker);
    if (body.includes(marker))
        throw new Error('В тексте обнаружен служебный раздел связей');
    return i < 0 ? body : body.trimEnd() + '\n\n' + s.slice(i);
}
export function recordLinks(s: string, v: Links) {
    const result = prose(s) + '\n\n' + marker + JSON.stringify(v) + end;
    if (result.length > 20000)
        throw new Error(
            'Для новых связей недостаточно места в записи планировщика'
        );
    return result;
}
const empty = (): Links => ({
    projectGoals: {},
    taskProjects: {},
    after: {},
    group: {},
    pinned: [],
});
const id = (s: unknown) =>
    typeof s === 'string' &&
    /^[\w-]{1,255}$/.test(s) &&
    !(s in Object.prototype);
const array = (a: unknown) => Array.isArray(a) && a.every(id);
function parseLinks(a: PlannerAgreement): Links | null {
    const raw = a.content.trimEnd();
    if (!raw.includes(marker)) return empty();
    if (!raw.endsWith(end) || raw.lastIndexOf(marker) !== raw.indexOf(marker))
        return null;
    try {
        const v = JSON.parse(
            raw.slice(raw.indexOf(marker) + marker.length, -end.length)
        );
        if (
            !array(v.pinned) ||
            (v.daily !== undefined && !array(v.daily)) ||
            !['after', 'projectGoals', 'taskProjects', 'group'].every(
                (k) =>
                    v[k] &&
                    typeof v[k] === 'object' &&
                    !Array.isArray(v[k]) &&
                    Object.entries(v[k]).every(
                        ([uid, values]) =>
                            id(uid) &&
                            (k === 'group'
                                ? Object.prototype.hasOwnProperty.call(
                                      groups,
                                      String(values)
                                  )
                                : array(values))
                    )
            )
        )
            return null;
        return v;
    } catch {
        return null;
    }
}
export function links(ctx?: Context | null, strict = false): Links {
    const a = ctx?.agreement;
    if (!a) return empty();
    const v = cache.get(a) ?? parseLinks(a);
    if (!v) {
        if (strict)
            throw new Error(
                'Проверь раздел связей. Исходная запись сохранена.'
            );
        return empty();
    }
    cache.set(a, v);
    return v;
}
export function member(c: Context, t: Entry, p: string) {
    return t.project_uid === p || !!links(c).taskProjects[t.uid]?.includes(p);
}
export function contributes(c: Context, p: string, g: string) {
    return c.projects.some(
        (x) =>
            x.uid === p &&
            !x.archived_at &&
            (x.goal_uid === g || links(c).projectGoals[p]?.includes(g))
    );
}
export function serves(c: Context, t: Entry, g: string) {
    if (t.goal_uid === g) return true;
    const v = links(c);
    return (
        // The server has already resolved primary inheritance, including direct overrides.
        !!(
            t.project_uid &&
            v.projectGoals[t.project_uid]?.includes(g) &&
            contributes(c, t.project_uid, g)
        ) || !!v.taskProjects[t.uid]?.some((p) => contributes(c, p, g))
    );
}
export function category(c: Context, t: Entry): Group {
    const manual = links(c).group[t.uid];
    if (manual) return manual;
    const name = c.areas.find((a) => a.uid === t.area_uid)?.name ?? '';
    if (/дети|семь|друз|общен|relationship|family/i.test(name)) return 'people';
    if (/быт|платеж|платёж|обязательств|дом|home/i.test(name)) return 'home';
    if (
        /здоров|музык|творч|собственн|личные практики|хобби|health|personal/i.test(
            name
        )
    )
        return 'self';
    if (/доход|работ|бизнес|бренд|work/i.test(name)) return 'work';
    return (
        {
            rest: 'self',
            move: 'self',
            food: 'self',
            family: 'people',
            home: 'home',
            work: 'work',
        } as const
    )[plannerTone(t.name, name)];
}
export function tone(c: Context, t: Entry) {
    const g = category(c, t);
    if (g === 'work') return 'work';
    if (g === 'home') return 'home';
    if (g === 'people') return 'family';
    const hint = plannerTone(t.name);
    return hint === 'food' || hint === 'rest' ? hint : 'move';
}
export function nextBlocks(blocks: ScheduleBlock[], now: number) {
    const result = new Map<string, ScheduleBlock>();
    for (const b of blocks) {
        if (b.state !== 'scheduled' || b.outcome || Date.parse(b.end_at) <= now)
            continue;
        const old = result.get(b.task_uid);
        if (!old || b.start_at < old.start_at) result.set(b.task_uid, b);
    }
    return result;
}
export function focusInfo(c: Context, t: Entry, now: number) {
    const v = links(c),
        scheduled = c.blocks.filter(
            (b) => b.state === 'scheduled' && b.task_uid === t.uid
        );
    const past = scheduled.filter((b) => Date.parse(b.end_at) <= now);
    const next = scheduled.some(
        (b) => !b.outcome && Date.parse(b.end_at) > now
    );
    const open = (x: Entry) =>
        !x.archived_at && ['open', 'waiting'].includes(x.state);
    const before = v.after[t.uid]
        ?.map((uid) => c.tasks.find((x) => x.uid === uid))
        .find((x) => x && open(x));
    const stalled =
        t.state === 'waiting' ||
        !!(t.defer_until && Date.parse(t.defer_until) > now);
    const due = t.due_date ? Date.parse(t.due_date) : Infinity;
    const urgent = due <= now + 3 * 86400000;
    const pinned = v.pinned.includes(t.uid);
    const last = past.sort(
        (a, b) => Date.parse(b.end_at) - Date.parse(a.end_at)
    )[0];
    const missed = !next && last?.outcome === 'not_done';
    const unknown = !next && !!last && !last.outcome;
    const unblocks = c.tasks.some(
        (x) => open(x) && v.after[x.uid]?.includes(t.uid)
    );
    const step =
        !next &&
        t.priority === 2 &&
        category(c, t) === 'work' &&
        (!t.due_date || urgent);
    const reason = before
        ? 'Сначала · ' + before.name
        : stalled
          ? 'На паузе'
          : due < now
            ? 'Срок прошёл'
            : missed
              ? 'Нужно новое время'
              : unblocks
                ? 'Открывает следующий шаг'
                : pinned
                  ? 'В фокусе'
                  : urgent
                    ? 'Близкий срок'
                    : step
                      ? 'Важная задача'
                      : unknown
                        ? 'Уточнить результат'
                        : '';
    const score =
        (before || stalled ? 0 : 1) *
        (due < now
            ? 120
            : unblocks
              ? 110
              : urgent
                ? 100
                : pinned
                  ? 90
                  : missed
                    ? 80
                    : step
                      ? 60
                      : 0);
    return { score, reason, due, blocked: !!before || stalled, unknown };
}
export function startLink(c: Context, t: Entry, now: Date, limit = 0) {
    const zone = c.settings.timezone,
        date = ownerLocalDate(now, zone);
    const start = Math.ceil(ownerMinuteOfDay(now, zone) / 5) * 5;
    const length = Math.min(t.estimated_minutes || 30, limit || 90);
    const options = freeWindows(c, date)
        .map((w) => ({ start: Math.max(w.start, start), end: w.end }))
        .filter((w) => w.end - w.start >= 5);
    const slot = options.find((w) => w.end - w.start >= length) ?? options[0];
    // A full day should open a new draft on a later date rather than
    // suggest an occupied interval. Recheck the day in the calendar editor.
    let target = date,
        window = slot;
    for (let i = 1; !window && i <= 7; ++i) {
        target = addOwnerLocalDays(date, i);
        const gaps = freeWindows(c, target).filter((w) => w.end - w.start >= 5);
        window = gaps.find((w) => w.end - w.start >= length) ?? gaps[0];
    }
    const m = window?.start ?? 600;
    const hhmm =
        String(Math.floor(m / 60)).padStart(2, '0') +
        ':' +
        String(m % 60).padStart(2, '0');
    return (
        '/calendar?' +
        new URLSearchParams({
            view: 'day',
            date: window ? target : addOwnerLocalDays(date, 1),
            start: hhmm,
            task: t.uid,
            minutes: String(
                Math.min(length, window ? window.end - m : 1440 - m)
            ),
        }).toString()
    );
}

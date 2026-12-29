import type { PlannerContextEnvelope } from '../entities/PlannerContext';
import {
    ownerLocalDate,
    ownerLocalWeekday,
    ownerMinuteOfDay,
} from './ownerTime';

export type PlannerTone = 'food' | 'move' | 'family' | 'rest' | 'home' | 'work';

// Visual hints only. Never change a task, area, lock or scheduling policy.
const hints: [PlannerTone, RegExp][] = [
    [
        'move',
        /зарядк|трениров|разминк|спорт|йог[ауи]|пробежк|фитнес|прогулк|\b(workout|exercise|gym|stretch|walk)\b/iu,
    ],
    [
        'food',
        /завтрак|обед|ужин|перекус|(?:^|[^\p{L}])готовк|приготовить|кофе|\b(breakfast|lunch|dinner|meal|food)\b/iu,
    ],
    ['rest', /отдых|пауз[уаы]|перерыв|медитац|отдохн|\b(rest|break|sleep)\b/iu],
    [
        'family',
        /семь[яёеию]|семейн|дет[иьея]|реб[её]н|родител|жен[ауой]|\b(family|kids|children)\b/iu,
    ],
    [
        'home',
        /уборк|домашн|быт|ремонт|покупк|хозяйств|^дом$|\b(home|chores|house)\b/iu,
    ],
    ['work', /работ[аыеу]|клиент|проект|презентац|\b(work|project|client)\b/iu],
];
export function plannerTone(
    name: string,
    area?: string | null,
    kind?: string
): PlannerTone {
    const hint = (s: string) => hints.find(([, match]) => match.test(s))?.[0];
    return (
        hint(name) ?? (kind === 'rest' ? 'rest' : (hint(area ?? '') ?? 'work'))
    );
}

// Same scale and legend for both calendar views. Visual only, independent
// of lock_policy, task priority and the agent's scheduling decisions.
export const calendarToneLabels = {
    rest: 'Rest',
    food: 'Food',
    move: 'Movement',
    home: 'Household',
    family: 'Family',
    personal: 'Personal projects',
    work: 'Work',
} as const;

export function calendarTone(
    name: string,
    area?: string | null,
    kind?: string
): keyof typeof calendarToneLabels {
    const group = area?.trim() ?? '';
    // A client brief can mention housework or food. Use its actual area.
    if (kind !== 'rest') {
        if (
            /^(доход и работа|бизнес и партн[её]рства|income and work|business and partnerships)$/iu.test(
                group
            )
        )
            return 'work';
        if (
            /^(собственные продукты|личные проекты|свои проекты|личный бренд|музыка и творчество|развитие и личные практики|personal projects|personal brand|own products)$/iu.test(
                group
            )
        )
            return 'personal';
    }
    const tone = plannerTone(name, group, kind);
    if (tone === 'move' || tone === 'food' || tone === 'rest') return tone;
    if (/^(семья и дети|друзья, поездки и впечатления)$/iu.test(group))
        return 'family';
    if (/^(быт, техника и личные дела|платежи и обязательства)$/iu.test(group))
        return 'home';
    if (/^здоровье и энергия$/iu.test(group)) return 'move';
    return tone;
}

export function shortTitle(name: string): string {
    const full = name.trim().replace(/\s+/gu, ' ');
    if (full.length <= 20) return full;
    const phrase = full.split(/[,;:!?]|\s+[·—–]\s+/u)[0].trim();
    const words: string[] = [];
    for (const word of phrase.split(' ')) {
        if ([...words, word].join(' ').length > 20) break;
        words.push(word);
    }
    while (
        words.length > 1 &&
        /^(в|на|и|к|с|со|о|об|по|для|до|за|или|у|из|от|во|про|to|in|a|an|the|of|for|and)$/iu.test(
            words[words.length - 1]
        )
    )
        words.pop();
    return words.join(' ') || Array.from(full).slice(0, 19).join('') + '…';
}

interface Interval {
    start: number;
    end: number;
}
function minutes(time: string) {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
}

// Intersect availability with this owner's calendar date. A confirmed empty
// override or a day off must stay empty. Touching and overlapping blocks
// contribute one continuous occupied span, including across midnight.
function daySchedule(
    context: Pick<PlannerContextEnvelope, 'settings' | 'blocks'>,
    date: string
) {
    const { timezone, life_planner } = context.settings;
    const weekly = life_planner?.weekly_availability ?? {};
    const special = life_planner?.today_override;
    const windows =
        special?.local_date === date
            ? special.windows
            : Object.values(weekly).some(
                    (day) => Array.isArray(day) && day.length > 0
                )
              ? (weekly[ownerLocalWeekday(date)] ?? [])
              : [['07:30', '22:00']];
    const busy: Interval[] = [];
    for (const block of context.blocks) {
        if (block.state === 'cancelled') continue;
        const start = new Date(block.start_at),
            end = new Date(block.end_at);
        const first = ownerLocalDate(start, timezone),
            last = ownerLocalDate(end, timezone);
        if (first > date || last < date) continue;
        busy.push({
            start: first < date ? 0 : ownerMinuteOfDay(start, timezone),
            end:
                last > date
                    ? 1440
                    : ownerMinuteOfDay(end, timezone) +
                      (end.getUTCSeconds() || end.getUTCMilliseconds() ? 1 : 0),
        });
    }
    busy.sort((a, b) => a.start - b.start);
    const gaps: Interval[] = [];
    let available = 0;
    for (const [from, to] of windows) {
        let start = minutes(from);
        const limit = minutes(to);
        available += limit - start;
        for (const slot of busy) {
            if (slot.start >= limit) break;
            if (slot.end <= start) continue;
            if (slot.start > start) gaps.push({ start, end: slot.start });
            start = Math.max(start, slot.end);
            if (start >= limit) break;
        }
        if (start < limit) gaps.push({ start, end: limit });
    }
    return { gaps, available };
}

export function freeWindows(
    context: PlannerContextEnvelope,
    date: string
): Interval[] {
    return daySchedule(context, date).gaps;
}

// Use the full day's availability even after an event ends. Reserve zero
// and ten for genuinely empty and completely booked days respectively.
export function monthWorkload(
    context: Pick<PlannerContextEnvelope, 'settings' | 'blocks'>,
    date: string
) {
    const { gaps, available } = daySchedule(context, date);
    const free = gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0);
    const occupied = available - free;
    const lines =
        occupied <= 0
            ? 0
            : free === 0
              ? 10
              : Math.min(
                    9,
                    Math.max(1, Math.round((10 * occupied) / available))
                );
    return { available, occupied, lines };
}

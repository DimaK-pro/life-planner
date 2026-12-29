import { ParentPath } from '../Task/ParentPath';
import React from 'react';
import { Link } from 'react-router-dom';
import { FlagIcon } from '@heroicons/react/24/outline';
import type {
    PlannerContextEnvelope as Context,
    PlannerContextTask as Entry,
} from '../../entities/PlannerContext';
import type { Task } from '../../entities/Task';
import { visibleLifePlannerState } from '../../constants/taskStatus';
import {
    tone,
    groups,
    category,
    focusInfo,
    nextBlocks,
    type Group,
} from '../../utils/plannerFocus';
import { freeWindows } from '../../utils/plannerVisuals';
import { links, serves } from '../../utils/plannerFocus';
import {
    ownerLocalDate,
    ownerMinuteOfDay,
    addOwnerLocalDays,
} from '../../utils/ownerTime';
import { BlockTick, ScheduleLink } from './FocusActions';

export const views = {
    focus: 'В фокусе',
    scheduled: 'Запланировано',
    backlog: 'Бэклог',
    journal: 'Журнал',
};
type View = keyof typeof views;
export function taskView(requested: string | null): View {
    if (requested === 'all' || requested === 'free') return 'backlog';
    return requested && Object.prototype.hasOwnProperty.call(views, requested)
        ? (requested as View)
        : 'focus';
}
export type Selection = {
    view: View;
    group: Group | 'all';
    minutes: number;
    due: boolean;
};
export const initial: Selection = {
    view: 'focus',
    group: 'all',
    minutes: 0,
    due: false,
};
export function TaskViews({
    value,
    onChange,
}: {
    value: Selection;
    onChange: (s: Selection) => void;
}) {
    const set = (p: Partial<Selection>) => onChange({ ...value, ...p });
    return (
        <div className="lp-task-views">
            <div
                role="group"
                aria-label="Список задач"
                className="lp-filters lp-switch"
            >
                {Object.entries(views).map(([v, label]) => (
                    <button
                        type="button"
                        key={v}
                        aria-pressed={value.view === v}
                        onClick={() => set({ view: v as View, minutes: 0 })}
                    >
                        {label}
                    </button>
                ))}
                {(value.view === 'focus' || value.view === 'backlog') && (
                    <select
                        aria-label="Сколько времени есть"
                        value={value.minutes}
                        onChange={(e) =>
                            set({ minutes: Number(e.target.value) })
                        }
                    >
                        <option value="0">Любое время</option>
                        {[15, 30, 45, 60, 90].map((m) => (
                            <option key={m} value={m}>
                                Есть {m} мин
                            </option>
                        ))}
                    </select>
                )}
            </div>
            <div
                role="group"
                aria-label="Группа задач"
                className="lp-task-groups"
            >
                {Object.entries({ all: 'Все', ...groups }).map(([g, label]) => (
                    <button
                        key={g}
                        type="button"
                        aria-pressed={value.group === g}
                        onClick={() => set({ group: g as Selection['group'] })}
                    >
                        {label}
                    </button>
                ))}
                <button
                    type="button"
                    aria-pressed={value.due}
                    onClick={() => set({ due: !value.due })}
                >
                    <FlagIcon />
                    Со сроком
                </button>
            </div>
        </div>
    );
}
export function fits(c: Context, t: Entry, s: Selection) {
    return (
        (!s.due || !!t.due_date) &&
        (s.group === 'all' || category(c, t) === s.group)
    );
}
export function libraryRows(
    rows: Task[],
    c: Context,
    now: number,
    s: Selection
) {
    const byId = new Map(c.tasks.map((t) => [t.uid, t]));
    const schedule = nextBlocks(c.blocks, now);
    const ranked = rows.flatMap((row) => {
        const t = byId.get(row.uid!),
            state = visibleLifePlannerState(row);
        if (row.archived_at || !state || state === 'cancelled') return [];
        if (s.view === 'journal') {
            if (state !== 'done' || (s.due && !row.due_date)) return [];
            if (
                s.group !== 'all' &&
                category(
                    c,
                    t ??
                        ({
                            uid: row.uid!,
                            name: row.name,
                            area_uid: row.area_uid ?? row.Area?.uid ?? null,
                        } as Entry)
                ) !== s.group
            )
                return [];
            return [
                {
                    row,
                    key: 0,
                    when: -Date.parse(
                        row.completed_at || row.updated_at || '1970-01-01'
                    ),
                },
            ];
        }
        if (state === 'done') return [];
        if (!t)
            return s.view === 'backlog' &&
                !s.minutes &&
                s.group === 'all' &&
                (!s.due || row.due_date)
                ? [{ row, key: 0, when: Infinity }]
                : [];
        if (!fits(c, t, s)) return [];
        const b = schedule.get(t.uid),
            r = focusInfo(c, t, now);
        if (s.view === 'scheduled' && !b) return [];
        if (s.view === 'focus' && !r.score && !r.blocked && !r.reason)
            return [];
        if (
            s.view === 'focus' &&
            r.blocked &&
            (!r.reason || r.reason === 'На паузе') &&
            r.due > now + 259200000
        )
            return [];
        if (s.view === 'focus' && r.unknown && !r.score && !r.blocked)
            return [];
        // The inventory is searchable even when a task has already been scheduled.
        if (s.view === 'backlog' && b)
            return s.minutes
                ? []
                : [{ row, key: -1, when: Date.parse(b.start_at) }];
        const piece =
            !!s.minutes &&
            !!t.estimated_minutes &&
            t.estimated_minutes > s.minutes;
        if (
            s.minutes &&
            (b ||
                r.blocked ||
                !t.estimated_minutes ||
                !t.scheduling_eligible ||
                (piece &&
                    (category(c, t) !== 'work' || t.estimated_minutes < 60)))
        )
            return [];
        return [
            {
                row,
                key:
                    (piece ? -1000 : 0) +
                    (s.view === 'scheduled' ? 0 : r.score),
                when: s.view === 'scheduled' ? Date.parse(b!.start_at) : r.due,
            },
        ];
    });
    return ranked
        .sort((a, b) => b.key - a.key || a.when - b.when)
        .map((x) => x.row);
}
export function BlockJournal({
    context: c,
    refresh,
    value,
    search,
    week,
    shift,
}: {
    context: Context;
    refresh: () => Promise<unknown>;
    value: Selection;
    search: string;
    week: number;
    shift: (week: number) => void;
}) {
    const history = c.blocks
        .filter(
            (b) =>
                b.state === 'scheduled' &&
                (b.outcome || Date.parse(b.end_at) <= Date.now()) &&
                b.task.name
                    .toLocaleLowerCase()
                    .includes(search.toLocaleLowerCase().trim()) &&
                c.tasks.some((t) => t.uid === b.task_uid && fits(c, t, value))
        )
        .sort((a, b) => b.start_at.localeCompare(a.start_at));
    const items = history.filter((b) => b.outcome),
        unmarked = history.filter((b) => !b.outcome);
    const fmt = new Intl.DateTimeFormat('ru-RU', {
        timeZone: c.settings.timezone,
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
    });
    const day = (d: string) =>
        new Date(d + 'T12:00Z').toLocaleDateString('ru-RU', {
            timeZone: 'UTC',
            day: 'numeric',
            month: 'short',
        });
    const line = (b: Context['blocks'][number]) => (
        <div key={b.uid} className="lp-related">
            <Link
                to={
                    '/calendar?view=day&date=' +
                    ownerLocalDate(new Date(b.start_at), c.settings.timezone) +
                    '&block=' +
                    b.uid
                }
            >
                <ParentPath context={c} uid={b.task_uid} />
                {b.task.name}
                <small>
                    {fmt.format(new Date(b.start_at))} ·{' '}
                    {b.outcome === 'done'
                        ? 'Блок выполнен'
                        : b.outcome === 'not_done'
                          ? 'Не выполнен'
                          : 'Без отметки'}
                </small>
            </Link>
            <BlockTick
                tone={tone(c, c.tasks.find((t) => t.uid === b.task_uid)!)}
                review={!b.outcome || b.outcome === 'not_done'}
                block={b}
                now={new Date()}
                refresh={refresh}
            />
        </div>
    );
    return (
        <section className="lp-history">
            <div className="lp-history-top">
                <h2>Отметки в календаре</h2>
                <button
                    aria-label="Предыдущая неделя"
                    onClick={() => shift(week - 1)}
                >
                    ‹
                </button>
                <span>
                    {day(c.from)} — {day(c.to)}
                </span>
                <button
                    aria-label="Следующая неделя"
                    disabled={week >= 0}
                    onClick={() => shift(week + 1)}
                >
                    ›
                </button>
            </div>
            {!items.length && (
                <p className="lp-empty">
                    На этой неделе ещё нет отмеченных блоков.
                </p>
            )}
            {items.map((b) => line(b))}
            {!!unmarked.length && (
                <details className="lp-unmarked">
                    <summary>Без отметки · {unmarked.length}</summary>
                    {unmarked.map((b) => line(b))}
                </details>
            )}
            <h2>Завершённые задачи · за всё время</h2>
        </section>
    );
}

// Read-only. A suggestion becomes a reservation only via the calendar editor.
export function PlanCheck({
    context: c,
    now,
}: {
    context: Context;
    now: Date;
}) {
    const [mode, choose] = React.useState<'day' | 'week' | 'rest'>('day');
    const ms = now.getTime(),
        zone = c.settings.timezone,
        today = ownerLocalDate(now, zone);
    const day = (stamp: string) => ownerLocalDate(new Date(stamp), zone);
    const yesterday = addOwnerLocalDays(today, -1);
    const week = mode === 'week',
        rest = mode === 'rest';
    const until = week ? c.to : today;
    const clock = ownerMinuteOfDay(now, zone);
    const gap = freeWindows(c, today)
        .map((w) => ({ start: Math.max(clock, w.start), end: w.end }))
        .find((w) => w.end - w.start >= 10);
    const time = (m: number) =>
        String(Math.floor(m / 60)).padStart(2, '0') +
        ':' +
        String(m % 60).padStart(2, '0');
    const dateTime = (d: string) =>
        new Date(d).toLocaleString('ru-RU', {
            timeZone: zone,
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
        });
    const blocks = c.blocks.filter((b) => b.state === 'scheduled');
    const before = blocks.filter(
        (b) =>
            day(b.start_at) === yesterday &&
            !b.outcome &&
            Date.parse(b.end_at) <= ms
    );
    const holds = blocks
        .filter(
            (b) =>
                b.lock_policy !== 'flexible' &&
                !b.outcome &&
                Date.parse(b.end_at) > ms &&
                day(b.start_at) <= until
        )
        .sort((a, b) => a.start_at.localeCompare(b.start_at));
    const open = c.tasks.filter((t) => !t.archived_at && t.state === 'open');
    const reserved = nextBlocks(blocks, ms);
    const due = open
        .filter(
            (t) =>
                t.due_date && day(t.due_date) <= until && !reserved.has(t.uid)
        )
        .sort((a, b) => Date.parse(a.due_date!) - Date.parse(b.due_date!));
    const ready = open
        .filter(
            (t) =>
                !reserved.has(t.uid) &&
                t.scheduling_eligible &&
                !links(c).daily?.includes(t.uid) &&
                !open.some((child) => child.parent_task_uid === t.uid)
        )
        .map((t) => ({ t, info: focusInfo(c, t, ms), group: category(c, t) }))
        .filter(({ info }) => !info.blocked);
    const choices = rest
        ? ['self', 'people'].flatMap((g) =>
              ready
                  .filter(
                      ({ group, t }) =>
                          group === g &&
                          !t.due_date &&
                          !blocks.some((b) => b.task_uid === t.uid)
                  )
                  .slice(0, 1)
          )
        : ready
              .filter(
                  ({ info, t }) =>
                      info.score > 0 ||
                      (week && t.due_date && day(t.due_date) <= until)
              )
              .sort(
                  (a, b) =>
                      b.info.score - a.info.score || a.info.due - b.info.due
              )
              .slice(0, week ? 3 : 1);
    return (
        <details className="lp-checkin" data-rest={rest}>
            <summary>
                Сверить план
                {gap
                    ? ' · свободно ' + time(gap.start) + '–' + time(gap.end)
                    : ''}
            </summary>
            <div
                className="lp-task-groups"
                role="group"
                aria-label="Режим сверки"
            >
                {(['day', 'week', 'rest'] as const).map((key) => (
                    <button
                        type="button"
                        key={key}
                        aria-pressed={mode === key}
                        onClick={() => choose(key)}
                    >
                        {
                            {
                                day: 'Сегодня',
                                week: 'До конца недели',
                                rest: 'Для души',
                            }[key]
                        }
                    </button>
                ))}
            </div>
            {before.length > 0 && (
                <p>
                    <Link to="/tasks?plan=journal">
                        Вчера без отметки · {before.length}
                    </Link>
                </p>
            )}
            {holds.map((b) => (
                <p key={b.uid}>
                    {b.lock_policy === 'locked' ? 'Фиксировано' : 'С защитой'} ·{' '}
                    {dateTime(b.start_at)} · {b.task.name}
                </p>
            ))}
            {due.length > 0 && (
                <p>
                    Ближайший срок без времени в плане ·{' '}
                    <Link to={'/task/' + due[0].uid}>{due[0].name}</Link> ·{' '}
                    {dateTime(due[0].due_date!)}
                </p>
            )}
            <p>
                {!gap ? 'Свободных окон от 10 минут сегодня не осталось. ' : ''}
                {rest
                    ? 'Что хочется сделать для себя или с близкими?'
                    : week
                      ? 'Какой результат хочется получить до конца недели?'
                      : 'Что стоит взять следующим?'}
            </p>
            {choices.map(({ t, info }) => {
                const goal = c.goals.find(
                    (g) =>
                        !g.archived_at &&
                        g.status === 'active' &&
                        serves(c, t, g.uid)
                );
                return (
                    <div key={t.uid} className="lp-related">
                        <Link to={'/task/' + t.uid}>
                            <ParentPath context={c} uid={t.uid} />
                            {t.name}
                            <small>
                                {[
                                    rest ? groups[category(c, t)] : info.reason,
                                    goal?.title,
                                    t.estimated_minutes
                                        ? t.estimated_minutes + ' мин'
                                        : 'Без оценки',
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </small>
                        </Link>
                        {gap && (
                            <ScheduleLink
                                context={c}
                                entry={t}
                                minutes={gap.end - gap.start}
                            />
                        )}
                    </div>
                );
            })}
            {!choices.length && (
                <p>
                    {rest
                        ? 'Можно просто оставить время свободным.'
                        : 'Нет свободных задач в фокусе. '}{' '}
                    <Link to="/tasks?plan=backlog">Открыть бэклог</Link>
                </p>
            )}
        </details>
    );
}

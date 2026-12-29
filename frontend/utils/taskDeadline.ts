import type { Task } from '../entities/Task';
import type { PlannerContextTask } from '../entities/PlannerContext';
import { ownerLocalDate, addOwnerLocalDays } from './ownerTime';

// Native project lists trim a deadline to a date. Recover its clock from
// the matching planner revision for display without changing the edit draft.
export function displayDeadline(task: Task, entry?: PlannerContextTask) {
    return entry &&
        entry.planner_revision === task.planner_revision &&
        entry.due_date
        ? entry.due_date
        : task.due_date;
}

export function taskDeadline(
    value: string | null | undefined,
    timezone: string | undefined,
    now: number
) {
    if (!value || !Number.isFinite(Date.parse(value))) return;
    const zone = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const date = new Date(value),
        timed = value.includes('T');
    const day = timed ? ownerLocalDate(date, zone) : value;
    const today = ownerLocalDate(new Date(now), zone);
    const overdue = timed ? date.getTime() < now : day < today;
    const label =
        day === today
            ? 'Сегодня'
            : day === addOwnerLocalDays(today, 1)
              ? 'Завтра'
              : new Date(day + 'T12:00Z').toLocaleDateString('ru-RU', {
                    timeZone: 'UTC',
                    day: 'numeric',
                    month: 'short',
                    year:
                        Math.abs(Date.parse(day) - Date.parse(today)) >
                        180 * 86400000
                            ? 'numeric'
                            : undefined,
                });
    const clock = timed
        ? date.toLocaleTimeString('ru-RU', {
              timeZone: zone,
              hour: '2-digit',
              minute: '2-digit',
              hourCycle: 'h23',
          })
        : '';
    return {
        day,
        label,
        clock,
        overdue,
        today: today === day,
        text: [label, clock].filter(Boolean).join(' · '),
    };
}

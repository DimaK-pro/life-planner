import type { Branch } from '../../utils/taskTree';
import { taskDeadline, displayDeadline } from '../../utils/taskDeadline';
import { BlockTick, ScheduleLink } from '../Planner/FocusActions';
import { tone as groupTone, focusInfo, links } from '../../utils/plannerFocus';
import React, { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    BoltIcon,
    BriefcaseIcon,
    CheckIcon,
    EllipsisHorizontalIcon,
    HeartIcon,
    HomeIcon,
    MoonIcon,
} from '@heroicons/react/24/outline';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import type { Task } from '../../entities/Task';
import { visibleLifePlannerState } from '../../constants/taskStatus';
import { plannerText } from '../../utils/plannerTranslation';
import { taskHasReminder } from '../../utils/dueReminders';
import { plannerTone } from '../../utils/plannerVisuals';
import i18n from 'i18next';
import './plannerRows.css';

export const minutesLabel = (minutes: number) => {
    const m = Math.max(0, Math.ceil(minutes));
    return [
        m >= 60 && Math.floor(m / 60) + ' ' + plannerText('h'),
        (m % 60 > 0 || !m) && (m % 60) + ' ' + plannerText('min'),
    ]
        .filter(Boolean)
        .join(' ');
};
export const clockLabel = (m: number) =>
    String(Math.floor(m / 60)).padStart(2, '0') +
    ':' +
    String(m % 60).padStart(2, '0');
export const dateLabel = (localDay: string, full = false) => {
    const date = new Date(localDay.slice(0, 10) + 'T12:00:00Z');
    if (!Number.isFinite(date.getTime())) return '';
    const label = date.toLocaleDateString(i18n.language || 'en', {
        timeZone: 'UTC',
        day: 'numeric',
        month: full ? 'long' : 'short',
        ...(full ? { weekday: 'long' } : {}),
    });
    return full ? label.charAt(0).toUpperCase() + label.slice(1) : label;
};
const Cup = () => (
    <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >
        <path d="M3 8h14v5a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6zM17 9h1.5a3 3 0 0 1 0 6H17M3 21h16M7 3v2m4-3v3" />
    </svg>
);
const icons = {
    work: BriefcaseIcon,
    family: HeartIcon,
    home: HomeIcon,
    rest: MoonIcon,
    food: Cup,
    move: BoltIcon,
};
const tones = {
    work: 'Work',
    family: 'Family',
    home: 'Household',
    rest: 'Rest',
    food: 'Food',
    move: 'Movement',
};
export function Category({
    tone,
    label = false,
    caption,
    current = false,
}: {
    tone: ReturnType<typeof plannerTone>;
    label?: boolean;
    caption?: string;
    current?: boolean;
}) {
    const Icon = icons[tone],
        name = caption ?? plannerText(tones[tone]);
    return (
        <span
            className={
                'lp-category ' +
                tone +
                (label ? ' tagged' : '') +
                (current ? ' in-focus' : '')
            }
            title={name}
        >
            <Icon aria-hidden="true" />
            {label ? name : <span className="sr-only">{name}</span>}
        </span>
    );
}
export type PlannerFilter = 'free' | 'scheduled' | 'due' | 'all';
export function taskSchedule(blocks: readonly ScheduleBlock[], now: number) {
    // Prefer a live block, then the next one. Keep the last finished block
    // when the task has no remaining slots in this date range.
    const schedule = new Map<string, ScheduleBlock>();
    for (const block of [...blocks]
        .filter((b) => b.state === 'scheduled')
        .sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))) {
        const previous = schedule.get(block.task_uid);
        if (!previous || Date.parse(previous.end_at) <= now)
            schedule.set(block.task_uid, block);
    }
    return schedule;
}
export function activeBlock(block: ScheduleBlock | undefined, now: number) {
    return (
        !!block &&
        !block.outcome &&
        block.state === 'scheduled' &&
        Date.parse(block.start_at) <= now &&
        Date.parse(block.end_at) > now
    );
}
export function filterPlannerTasks(
    tasks: Task[],
    filter: PlannerFilter,
    schedule: Map<string, ScheduleBlock>,
    now: number
) {
    const rows = tasks.filter((t) => visibleLifePlannerState(t) !== null);
    if (filter === 'due')
        return rows
            .filter((t) => !!t.due_date)
            .sort((a, b) => Date.parse(a.due_date!) - Date.parse(b.due_date!));
    if (filter === 'scheduled')
        return rows
            .filter((t) => schedule.has(t.uid!))
            .sort(
                (a, b) =>
                    Number(activeBlock(schedule.get(b.uid!), now)) -
                    Number(activeBlock(schedule.get(a.uid!), now))
            );
    if (filter === 'free')
        return rows.filter(
            (t) =>
                !schedule.has(t.uid!) &&
                ['open', 'waiting'].includes(visibleLifePlannerState(t)!)
        );
    return rows;
}
export type RowPlan = {
    projectUid?: string;
    groupProjects?: boolean;
    minutes?: number;
    view?: string;
    refresh?: () => Promise<unknown>;
    context: PlannerContextEnvelope | null;
    schedule: Map<string, ScheduleBlock>;
    now: number;
};
export function PlannerRow({
    task,
    plan,
    branch,
    disabled,
    requiresReload,
    onTaskUpdate,
    children,
}: {
    task: Task;
    plan: RowPlan;
    branch?: Branch;
    disabled?: boolean;
    requiresReload?: boolean;
    onTaskUpdate?: (task: Task) => Promise<void>;
    children?: React.ReactNode;
}) {
    const navigate = useNavigate();
    const [expanded, setExpanded] = useState(false),
        [busy, setBusy] = useState(false),
        [error, setError] = useState(''),
        pending = useRef(false);
    const { context, schedule, now } = plan,
        state = visibleLifePlannerState(task),
        done = state === 'done';
    const block = schedule.get(task.uid!),
        area = context?.areas.find(
            (a) => a.uid === (task.area_uid || block?.task?.area_uid)
        );
    const entry = context?.tasks?.find((t) => t.uid === task.uid);
    const info = entry && context ? focusInfo(context, entry, now) : null;
    const routine =
        !!entry && !!context && !!links(context).daily?.includes(entry.uid);
    const tone =
            entry && context
                ? groupTone(context, entry)
                : plannerTone(
                      task.name,
                      area?.name || task.Area?.name,
                      block?.kind
                  ),
        current = !done && state !== 'cancelled' && activeBlock(block, now);
    const range =
        block && context
            ? new Date(
                  current ? block.end_at : block.start_at
              ).toLocaleTimeString(i18n.language || 'en', {
                  timeZone: context.settings.timezone,
                  hour: '2-digit',
                  minute: '2-digit',
                  hourCycle: 'h23',
                  weekday: current ? undefined : 'short',
              })
            : '';
    const isSeries = Boolean(
        task.recurrence_type && task.recurrence_type !== 'none'
    );
    const managedSeries = isSeries && taskHasReminder(task);
    const due =
        !isSeries &&
        taskDeadline(
            displayDeadline(task, entry),
            context?.settings.timezone,
            now
        );
    const depth = branch?.depth ?? 0;
    const project = plan.view === 'project';
    const meta = [
        done && task.completed_at
            ? new Date(task.completed_at).toLocaleString('ru-RU', {
                  timeZone: context?.settings.timezone,
                  dateStyle: 'short',
                  timeStyle: 'short',
              })
            : '',
        project
            ? entry &&
              entry.project_uid &&
              plan.projectUid !== entry.project_uid &&
              'Связанная задача'
            : !depth &&
              context?.projects?.find((p) => p.uid === entry?.project_uid)
                  ?.name,
        isSeries && plannerText('Repeating'),
        state === 'waiting' && plannerText('Waiting'),
        state === 'cancelled' && plannerText('Cancelled'),
        current
            ? plannerText('Now') + ' · ' + plannerText('until') + ' ' + range
            : range,
        !current &&
            (task.estimated_minutes
                ? minutesLabel(task.estimated_minutes)
                : project || depth
                  ? ''
                  : plannerText('No estimate')),
    ]
        .filter(Boolean)
        .join(' · ');
    const toggle = async () => {
        if (pending.current || disabled || !onTaskUpdate) return;
        pending.current = true;
        setBusy(true);
        setError('');
        try {
            // The same versioned update as TaskStatusControl. A list snapshot
            // never owns the complete subtask graph.
            const next: Task = {
                ...task,
                name: task.original_name || task.name,
                status: done ? 'open' : 'done',
            };
            delete next.subtasks;
            await onTaskUpdate(next);
        } catch (e) {
            setError(
                e instanceof Error
                    ? e.message
                    : plannerText('Unable to change task state')
            );
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };
    return (
        <div
            data-testid={task.id ? `task-item-${task.id}` : undefined}
            className={[
                'lp-task-row',
                tone,
                done ? 'is-done' : '',
                depth ? 'lp-branch' : '',
                branch?.last ? 'lp-last' : '',
                branch?.count ? 'lp-parent' : '',
            ].join(' ')}
            style={
                depth
                    ? ({ '--depth': Math.min(depth, 3) } as React.CSSProperties)
                    : undefined
            }
        >
            <div className="lp-task-line">
                {entry && context && !done && (
                    <ScheduleLink
                        compact
                        context={context}
                        entry={entry}
                        minutes={plan.minutes}
                    />
                )}
                {(routine || isSeries) && block && plan.refresh ? (
                    <BlockTick
                        block={block}
                        now={new Date(now)}
                        refresh={plan.refresh}
                    />
                ) : (
                    onTaskUpdate &&
                    !isSeries &&
                    !routine &&
                    state !== 'cancelled' && (
                        <button
                            type="button"
                            className="lp-task-tick"
                            disabled={disabled || busy}
                            aria-label={
                                plannerText(
                                    done ? 'Reopen task' : 'Complete task'
                                ) +
                                ' · ' +
                                task.name
                            }
                            onClick={() => void toggle()}
                        >
                            {done && <CheckIcon />}
                        </button>
                    )
                )}
                <button
                    type="button"
                    className="lp-task-title"
                    onClick={() =>
                        task.uid
                            ? navigate('/task/' + task.uid)
                            : setExpanded(true)
                    }
                >
                    {branch?.parent && (!depth || depth > 3) && (
                        <span className="lp-parent-path">
                            <span aria-hidden="true">↳</span> {branch.parent}
                        </span>
                    )}
                    {branch?.parent && depth > 0 && depth <= 3 ? (
                        <span className="sr-only">
                            Подзадача · {branch.parent}
                        </span>
                    ) : null}
                    <b>{task.name}</b>
                    <small>
                        <Category
                            tone={tone}
                            label
                            current={current}
                            caption={
                                entry &&
                                context &&
                                !routine &&
                                tone === 'move' &&
                                plannerTone(task.name) !== 'move'
                                    ? 'Для себя'
                                    : undefined
                            }
                        />
                        {meta && <span>{meta}</span>}
                        {!!branch?.count && (
                            <span className="lp-child-count">
                                Подзадачи · {branch.count}
                            </span>
                        )}
                        {due && (
                            <span
                                className={
                                    'lp-task-due' +
                                    (!done && (due.overdue || due.today)
                                        ? ' soon'
                                        : '')
                                }
                            >
                                {!done && due.overdue
                                    ? 'Просрочено · '
                                    : 'Срок · '}
                                {due.text}
                            </span>
                        )}
                        {!done &&
                            info?.reason &&
                            (plan.view === 'focus' ||
                                ((project || plan.view === 'backlog') &&
                                    info.blocked)) && (
                                <span className="lp-reason">{info.reason}</span>
                            )}
                        {!!plan.minutes &&
                        entry?.estimated_minutes &&
                        entry.estimated_minutes > plan.minutes ? (
                            <span className="lp-reason">
                                Можно начать · {plan.minutes} мин
                            </span>
                        ) : null}
                    </small>
                </button>
                {children && !managedSeries && (
                    <button
                        type="button"
                        className="lp-task-more"
                        aria-label={
                            plannerText('Task actions') + ' · ' + task.name
                        }
                        aria-expanded={expanded || !!requiresReload}
                        disabled={busy}
                        onClick={() => setExpanded(!expanded)}
                    >
                        <EllipsisHorizontalIcon />
                    </button>
                )}
            </div>
            {error && <p role="alert">{error}</p>}
            {children && (expanded || requiresReload) && (
                <div className="lp-task-details">{children}</div>
            )}
        </div>
    );
}

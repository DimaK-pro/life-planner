import { ParentPath } from './ParentPath';
import { BlockTick } from '../Planner/FocusActions';
import React, { useContext, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    ArrowsRightLeftIcon,
    ChevronDownIcon,
    ChevronRightIcon,
    ClockIcon,
    PlusIcon,
} from '@heroicons/react/24/outline';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import { ownerLocalDate, ownerMinuteOfDay } from '../../utils/ownerTime';
import { freeWindows, plannerTone } from '../../utils/plannerVisuals';
import { plannerText as p } from '../../utils/plannerTranslation';
import { Category, clockLabel, minutesLabel } from './PlannerRows';
import LockBadge from '../Calendar/LockBadge';
import './todayAgenda.css';

const control =
    'rounded-lg border px-3 py-1.5 text-sm focus-visible:ring-2 disabled:opacity-50 dark:border-gray-600 ';
export const TodayQueue = React.createContext<
    { total: number; rows: React.ReactNode } | undefined
>(undefined);

export function TodayAgenda({
    context,
    localDate,
    blocks,
    now,
    actions,
    refresh,
}: {
    refresh?: () => Promise<unknown>;
    context: PlannerContextEnvelope;
    localDate: string;
    blocks: ScheduleBlock[];
    now: Date;
    actions: (block: ScheduleBlock, label: string) => React.ReactNode;
}) {
    const queue = useContext(TodayQueue);
    const navigate = useNavigate();

    const [opened, setOpened] = useState<string | null>(null);
    const zone = context.settings.timezone;
    const timestamp = now.getTime();
    const relativeMinute = (at: Date) => {
        const date = ownerLocalDate(at, zone);
        return date < localDate
            ? 0
            : date > localDate
              ? 1440
              : ownerMinuteOfDay(at, zone);
    };
    const minute = relativeMinute(now);
    const intervals = blocks.map((block) => {
        const start = new Date(block.start_at),
            end = new Date(block.end_at);
        const area = context.areas.find((a) => a.uid === block.task?.area_uid);
        const kind = p(
            block.kind === 'task'
                ? 'Task'
                : block.kind === 'rest'
                  ? 'Rest'
                  : 'Event'
        );
        const label = block.task?.name ?? kind;
        return {
            block,
            label,
            kind,
            start: relativeMinute(start),
            end: relativeMinute(end),
            tone: plannerTone(label, area?.name, block.kind),
            active:
                block.state === 'scheduled' &&
                start.getTime() <= timestamp &&
                end.getTime() > timestamp,
            earlier: block.state === 'cancelled' || end.getTime() <= timestamp,
        };
    });
    const scheduled = intervals.filter((b) => b.block.state === 'scheduled');
    const active = scheduled.find((b) => b.active);
    const previous = intervals.filter((b) => b.earlier);
    const free = freeWindows(context, localDate);
    const slots = free
        .filter((f) => f.end > minute)
        .map((f) => ({ ...f, start: Math.max(f.start, minute) }));
    const gap = slots.find((f) => f.start === minute);
    const next: Array<(typeof intervals)[number] | (typeof slots)[number]> = [
        ...intervals.filter((b) => !b.earlier && b !== active),
        ...slots.filter((f) => f !== gap),
    ].sort((a, b) => a.start - b.start);
    const bounds = [...free, ...scheduled];
    const start = Math.min(...bounds.map((f) => f.start)),
        end = Math.max(...bounds.map((f) => f.end));
    const pos = (m: number) =>
        (100 * (m - start)) / Math.max(1, end - start) + '%';
    type Slot = { start: number; end: number };
    const range = (f: Slot) => clockLabel(f.start) + '–' + clockLabel(f.end);
    const create = (f: Slot) =>
        navigate(
            '/calendar?view=day&date=' +
                localDate +
                '&start=' +
                clockLabel(f.start)
        );
    const status = (block: ScheduleBlock) =>
        p(
            block.state === 'cancelled'
                ? 'Cancelled'
                : block.outcome === 'done'
                  ? 'Done'
                  : block.outcome === 'not_done'
                    ? 'Not done'
                    : 'Unconfirmed'
        );
    const showPast = previous.length > 0;
    const expanded = (uid: string) => queue === undefined || opened === uid;
    const toggle = (uid: string) => setOpened(opened === uid ? null : uid);
    const row = (item: (typeof intervals)[number]) => {
        const { block, earlier, kind, label, tone } = item;
        const duration =
            (Date.parse(block.end_at) - Date.parse(block.start_at)) / 60000;
        const dayLabel = (instant: string) => {
            const d = new Date(instant);
            return clockLabel(ownerMinuteOfDay(d, zone));
        };
        return (
            <div
                key={block.uid}
                className={
                    'lp-event ' +
                    tone +
                    (earlier ? ' previous' : '') +
                    (block.outcome === 'done' ? ' lp-finished' : '')
                }
            >
                <button
                    type="button"
                    className={control + 'lp-event-line'}
                    onClick={() => toggle(block.uid)}
                    aria-expanded={expanded(block.uid)}
                >
                    <span className="lp-time">
                        {dayLabel(block.start_at)}
                        <small>{dayLabel(block.end_at)}</small>
                    </span>
                    <Category tone={tone} />
                    <span className="lp-event-title">
                        <ParentPath context={context} uid={block.task_uid} />
                        <b>{label}</b>
                        <small>
                            {earlier || block.outcome ? status(block) : kind} ·{' '}
                            {minutesLabel(duration)}
                        </small>
                    </span>
                    {block.lock_policy !== 'flexible' && (
                        <span className="lp-lock">
                            <LockBadge policy={block.lock_policy} />
                        </span>
                    )}
                </button>
                {refresh && (
                    <BlockTick block={block} now={now} refresh={refresh} />
                )}
                {expanded(block.uid) && actions(block, label)}
            </div>
        );
    };
    const live = () => {
        if (!active && !gap)
            return (
                <div className="lp-live lp-idle">
                    <b className="lp-live-title">
                        {next.length
                            ? p('Next up') + ' · ' + clockLabel(next[0].start)
                            : p('No more plans today')}
                    </b>
                </div>
            );
        const part = active
            ? scheduled.filter(
                  (b) => b.block.task_uid === active.block.task_uid
              )
            : [];
        const result = active?.block.outcome;
        const remain = active
            ? (Date.parse(active.block.end_at) - timestamp) / 60000
            : gap!.end - minute;
        const length = active
            ? (Date.parse(active.block.end_at) -
                  Date.parse(active.block.start_at)) /
              60000
            : 0;
        return (
            <>
                <div
                    className={
                        'lp-live-wrap ' +
                        (active?.tone ?? 'rest') +
                        (result === 'done' ? ' lp-finished' : '')
                    }
                >
                    <button
                        type="button"
                        className={
                            control + 'lp-live' + (active ? '' : ' lp-idle')
                        }
                        onClick={() =>
                            active ? toggle(active.block.uid) : create(gap!)
                        }
                        aria-expanded={
                            active ? expanded(active.block.uid) : undefined
                        }
                    >
                        <span className="lp-live-meta">
                            <i />
                            {p('Now')} <span>{range(active ?? gap!)}</span>
                        </span>
                        <span className="lp-live-title">
                            <ParentPath
                                context={context}
                                uid={active?.block.task_uid}
                            />
                            {active?.label ??
                                p('Break until') + ' ' + clockLabel(gap!.end)}
                        </span>
                        <span className="lp-live-info">
                            {part.length > 1 &&
                                p('Part') +
                                    ' ' +
                                    (part.indexOf(active!) + 1) +
                                    ' ' +
                                    p('of') +
                                    ' ' +
                                    part.length +
                                    ' · '}
                            {active ? (
                                active.block.lock_policy !== 'flexible' ? (
                                    <LockBadge
                                        policy={active.block.lock_policy}
                                    />
                                ) : null
                            ) : (
                                p('Choose a task')
                            )}
                        </span>
                        <span className="lp-live-timer">
                            <small>
                                {p(
                                    result
                                        ? 'Result'
                                        : active
                                          ? 'Remaining'
                                          : 'Free time'
                                )}
                            </small>
                            <strong>
                                {result
                                    ? status(active!.block)
                                    : minutesLabel(remain)}
                            </strong>
                        </span>
                        {active && !result && (
                            <span className="lp-progress">
                                <i
                                    style={{
                                        width:
                                            100 * (1 - remain / length) + '%',
                                    }}
                                />
                            </span>
                        )}
                    </button>
                    {active && refresh && (
                        <BlockTick
                            block={active.block}
                            now={now}
                            refresh={refresh}
                        />
                    )}
                </div>
                {active &&
                    expanded(active.block.uid) &&
                    actions(active.block, active.label)}
            </>
        );
    };
    return (
        <div className="lp-today-split">
            <div>
                {live()}
                {active && slots.length > 0 && (
                    <button
                        type="button"
                        className={control + 'lp-pocket'}
                        onClick={() => create(slots[0])}
                    >
                        <ClockIcon />
                        {range(slots[0])} ·{' '}
                        {minutesLabel(slots[0].end - slots[0].start)}
                        <PlusIcon />
                    </button>
                )}
                {showPast && (
                    <>
                        <header className="lp-rail-head lp-next lp-past-heading">
                            <h3>
                                {p('Earlier today')} · {previous.length}
                            </h3>
                        </header>
                        {previous.map(row)}
                    </>
                )}
                <header className="lp-rail-head lp-next">
                    <h3>{p('Next up')}</h3>
                </header>
                {next.map((item) =>
                    'block' in item ? (
                        row(item)
                    ) : (
                        <button
                            type="button"
                            className={control + 'lp-gap'}
                            key={item.start}
                            onClick={() => create(item)}
                        >
                            <span>{range(item)}</span>
                            <b>
                                {p('Free time')} ·{' '}
                                {minutesLabel(item.end - item.start)}
                            </b>
                            <PlusIcon />
                        </button>
                    )
                )}
                {!next.length && (
                    <p className="lp-empty">{p('Nothing else today')}</p>
                )}
            </div>
            <aside>
                <section>
                    <header className="lp-rail-head">
                        <h3>{p('Free time')}</h3>
                        <b>
                            {minutesLabel(
                                slots.reduce(
                                    (sum, f) => sum + f.end - f.start,
                                    0
                                )
                            )}
                        </b>
                    </header>
                    {bounds.length > 0 && (
                        <>
                            <div className="lp-busy-bar" aria-hidden="true">
                                {scheduled.map((b) => (
                                    <i
                                        className={b.tone}
                                        key={b.block.uid}
                                        style={{
                                            left: pos(b.start),
                                            width: pos(start + b.end - b.start),
                                        }}
                                        title={range(b) + ' · ' + b.label}
                                    />
                                ))}
                                {minute >= start && minute <= end && (
                                    <em style={{ left: pos(minute) }} />
                                )}
                            </div>
                            <div className="lp-bounds">
                                <span>{clockLabel(start)}</span>
                                <span>{clockLabel(end)}</span>
                            </div>
                        </>
                    )}
                    {slots.map((f) => (
                        <button
                            type="button"
                            className={control + 'lp-slot'}
                            key={f.start}
                            onClick={() => create(f)}
                        >
                            <b>{range(f)}</b>
                            <span>{minutesLabel(f.end - f.start)}</span>
                            <PlusIcon />
                        </button>
                    ))}
                    {!slots.length && (
                        <p className="lp-empty">{p('No free slots')}</p>
                    )}
                </section>
                {queue !== undefined && (
                    <section>
                        <header className="lp-rail-head">
                            <h3>
                                {p('No time set')}{' '}
                                <small className="lp-free-count">
                                    {queue.total}
                                </small>
                            </h3>
                            <button
                                type="button"
                                onClick={() => navigate('/tasks?plan=backlog')}
                            >
                                {p('All')} <ChevronRightIcon />
                            </button>
                        </header>
                        {queue.rows}
                    </section>
                )}
            </aside>
        </div>
    );
}

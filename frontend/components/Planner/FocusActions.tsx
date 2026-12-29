import { ownerLocalDate } from '../../utils/ownerTime';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDaysIcon, CheckIcon } from '@heroicons/react/24/outline';
import type {
    PlannerContextEnvelope as Context,
    PlannerContextTask as Entry,
} from '../../entities/PlannerContext';
import type { ScheduleBlock } from '../../entities/ScheduleBlock';
import {
    preparePlannerAttempt,
    applyPreparedPlannerAttempt,
    previewPlannerChanges,
    applyPlannerChanges,
    type PlannerOperation,
} from '../../utils/plannerService';
import { getCurrentUser } from '../../utils/userUtils';
import {
    links,
    recordLinks,
    groups,
    category,
    startLink,
    type Group,
} from '../../utils/plannerFocus';
import { usePreparedScopeRequestLocked } from './PreparedScopeRequestHost';
import './focus.css';

type Refresh = () => Promise<unknown>;
type Single = Extract<
    PlannerOperation,
    { type: 'agreement_update' | 'agreement_ensure' | 'block_outcome' }
>;

// A direct tick cannot authorize any other effect. Scope, version and owner are
// checked again at dispatch. On an uncertain reply refresh, never invert blindly.
function useSingle(refresh: Refresh) {
    const lock = usePreparedScopeRequestLocked(),
        mounted = useRef(false),
        inFlight = useRef(false);
    const [busy, setBusy] = useState(false),
        [error, setError] = useState('');
    const owner = getCurrentUser()?.uid;
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const send = async (op: Single) => {
        if (lock || inFlight.current || !owner) return;
        inFlight.current = true;
        setBusy(true);
        setError('');
        const current = () =>
            mounted.current && owner === getCurrentUser()?.uid;
        let sent = false;
        try {
            const at = await preparePlannerAttempt(
                { changes: [op] },
                {
                    preview: (req) => previewPlannerChanges(req, owner),
                    newRequestId: () => crypto.randomUUID(),
                }
            );
            const effects = at.preview.normalized_effects;
            const uid = op.type === 'block_outcome' ? op.uid : op.note_uid;
            if (
                effects.length !== 1 ||
                effects[0].uid !== uid ||
                effects[0].type !== op.type ||
                Object.keys(at.preview.protected_options).length ||
                !current()
            )
                throw Error('UNEXPECTED_PLAN');
            sent = true;
            const rec = await applyPreparedPlannerAttempt(
                at,
                {},
                { apply: (req) => applyPlannerChanges(req, owner) }
            );
            if (
                rec.request_id !== at.idempotencyKey ||
                rec.effects.length !== 1 ||
                rec.effects[0].uid !== uid
            )
                throw Error('WRONG_RECEIPT');
            if (current()) await refresh();
            return true;
        } catch {
            if (current())
                setError(
                    sent
                        ? 'Проверь результат после обновления.'
                        : 'Данные изменились или действие недоступно. Обнови список.'
                );
            if (current()) await refresh().catch(() => undefined);
        } finally {
            inFlight.current = false;
            if (current()) setBusy(false);
        }
    };
    return { send, disabled: busy || lock || !owner, error };
}
export function BlockTick({
    block,
    now,
    refresh,
    style,
    review = false,
    tone = '',
}: {
    block: ScheduleBlock;
    now: Date;
    refresh: Refresh;
    style?: React.CSSProperties;
    review?: boolean;
    tone?: string;
}) {
    const { send, disabled, error } = useSingle(refresh);
    if (block.state !== 'scheduled') return null;
    const later = Date.parse(block.start_at) > now.getTime(),
        ok = block.outcome === 'done';
    const label = later
        ? 'Отметка будет доступна с начала блока'
        : ok
          ? 'Снять отметку блока'
          : 'Выполнить блок';
    return (
        <>
            <button
                type="button"
                className={'lp-block-tick ' + tone}
                style={style}
                aria-pressed={ok}
                disabled={disabled || later}
                title={label}
                aria-label={label + ' · ' + (block.task?.name ?? 'Блок')}
                onClick={() =>
                    void send({
                        type: 'block_outcome',
                        uid: block.uid,
                        expected_version: block.version,
                        outcome: ok ? null : 'done',
                    })
                }
            >
                <span>
                    {ok ? (
                        <CheckIcon />
                    ) : block.outcome === 'not_done' ? (
                        '–'
                    ) : (
                        ''
                    )}
                </span>
            </button>
            {review && !later && (
                <button
                    type="button"
                    className="lp-review-missed"
                    disabled={disabled}
                    onClick={() =>
                        void send({
                            type: 'block_outcome',
                            uid: block.uid,
                            expected_version: block.version,
                            outcome:
                                block.outcome === 'not_done'
                                    ? null
                                    : 'not_done',
                        })
                    }
                >
                    {block.outcome === 'not_done' ? 'Снять' : 'Не сделал'}
                </button>
            )}
            {error && (
                <span role="alert" className="lp-tick-error">
                    {error}
                </span>
            )}
        </>
    );
}

export function ScheduleLink({
    context,
    entry,
    minutes = 0,
    compact = false,
}: {
    context: Context;
    entry: Entry;
    minutes?: number;
    compact?: boolean;
}) {
    if (
        entry.archived_at ||
        !entry.scheduling_eligible ||
        !['waiting', 'open'].includes(entry.state)
    )
        return null;
    const next = context.blocks.find(
        (b) =>
            b.task_uid === entry.uid &&
            b.state === 'scheduled' &&
            !b.outcome &&
            Date.parse(b.end_at) > Date.now()
    );
    if (next && next.lock_policy !== 'flexible')
        return (
            <Link
                className={'lp-add-slot' + (compact ? ' compact' : '')}
                aria-label={'Открыть время · ' + entry.name}
                to={
                    '/calendar?view=day&date=' +
                    ownerLocalDate(
                        new Date(next.start_at),
                        context.settings.timezone
                    ) +
                    '&block=' +
                    next.uid
                }
            >
                <CalendarDaysIcon />
                <span>Открыть</span>
            </Link>
        );
    const prompt = next ? 'Ещё блок' : 'В план';
    return (
        <Link
            className={'lp-add-slot' + (compact ? ' compact' : '')}
            aria-label={prompt + ' · ' + entry.name}
            title={prompt}
            to={startLink(context, entry, new Date(), minutes)}
        >
            <CalendarDaysIcon />
            <span>{prompt}</span>
        </Link>
    );
}

export function Relations({
    context,
    uid,
    kind,
    refresh,
}: {
    context: Context;
    uid: string;
    kind: 'project' | 'task';
    refresh: Refresh;
}) {
    const [edit, setEdit] = useState(false);
    const [validation, setValidation] = useState('');
    const { send, error, disabled } = useSingle(refresh);
    const t =
        kind === 'task' ? context.tasks.find((x) => x.uid === uid) : undefined;
    const p =
        kind === 'project'
            ? context.projects.find((x) => x.uid === uid)
            : undefined;
    if (!p && !t) return null;
    const v = links(context),
        base = p ? p.goal_uid : t?.project_uid,
        items = p
            ? context.goals
                  .filter(
                      (x) =>
                          !x.archived_at &&
                          x.status !== 'paused' &&
                          x.status !== 'dropped'
                  )
                  .map((x) => [x.uid, x.title])
            : context.projects
                  .filter((x) => !x.archived_at)
                  .map((x) => [x.uid, x.name]);
    const existing = (p ? v.projectGoals : v.taskProjects)[uid] ?? [];
    const summary = items
        .filter(([id]) => id === base || existing.includes(id))
        .map(([, s]) => s);
    const save = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setValidation('');
        try {
            const fields = new FormData(e.currentTarget);
            const next = structuredClone(links(context, true));
            const map = p ? next.projectGoals : next.taskProjects;
            const extra = [
                ...existing.filter((id) => !items.some(([k]) => id === k)),
                ...fields.getAll('link').map(String),
            ].filter((x) => x !== base);
            if (extra.length) map[uid] = extra;
            else delete map[uid];
            if (t) {
                const g = fields.get('group') as Group;
                if (g) next.group[uid] = g;
                else delete next.group[uid];
                next.pinned = next.pinned.filter((u) => u !== uid);
                if (fields.has('pin')) next.pinned.push(uid);
            }
            const a = context.agreement,
                content = recordLinks(a?.content ?? '', next);
            const ok = await send(
                a
                    ? {
                          type: 'agreement_update',
                          note_uid: a.uid,
                          expected_note_etag: a.etag,
                          content,
                      }
                    : {
                          type: 'agreement_ensure',
                          note_uid: crypto.randomUUID(),
                          expected_settings_etag: context.settings.etag,
                          expected_pointer_absent: true,
                          initial_content: content,
                      }
            );
            if (ok) setEdit(false);
        } catch (e) {
            setValidation(
                e instanceof Error ? e.message : 'Связи не сохранены.'
            );
        }
    };
    return (
        <section className="lp-relation">
            <div className="lp-relation-bar">
                {t && <ScheduleLink context={context} entry={t} />}
                <button
                    type="button"
                    aria-expanded={edit}
                    onClick={() => setEdit(!edit)}
                >
                    {p
                        ? 'Цели проекта'
                        : groups[category(context, t!)] + ' · Проекты'}{' '}
                    {summary.length ? ' · ' + summary.join(' / ') : ' +'}{' '}
                    {edit ? '↑' : '⌄'}
                </button>
            </div>
            {edit && (
                <form key={context.agreement?.etag} onSubmit={save}>
                    {t && (
                        <>
                            <label>
                                Группа
                                <select
                                    name="group"
                                    defaultValue={v.group[uid] ?? ''}
                                >
                                    <option value="">По области</option>
                                    {Object.entries(groups).map(([k, name]) => (
                                        <option key={k} value={k}>
                                            {name}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                <input
                                    name="pin"
                                    type="checkbox"
                                    defaultChecked={v.pinned.includes(uid)}
                                />{' '}
                                В фокусе
                            </label>
                        </>
                    )}
                    {items.map(([id, name]) => (
                        <label key={id}>
                            <input
                                type="checkbox"
                                name="link"
                                value={id}
                                disabled={id === base}
                                defaultChecked={
                                    id === base || existing.includes(id)
                                }
                            />
                            {name}
                            {id === base
                                ? ' · ' +
                                  (p ? 'основная цель' : 'основной проект')
                                : ''}
                        </label>
                    ))}
                    <button type="submit" disabled={disabled}>
                        Сохранить связи
                    </button>
                </form>
            )}
            {(validation || error) && <p role="alert">{validation || error}</p>}
        </section>
    );
}

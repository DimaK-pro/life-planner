import { keepLinks, prose } from '../../utils/plannerFocus';
import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useRef, useState } from 'react';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
    type PreparedPlannerAttempt,
    type PlannerApplyResult,
} from '../../utils/plannerService';
import { terminalEffect } from '../../utils/plannerEffectMapper';
import {
    hydratePlannerContextSettings,
    hydratePlannerSettings,
} from '../../utils/plannerSettings';
import {
    ownerLocalDate,
    ownerLocalWeekday,
    supportedOwnerTimezones,
} from '../../utils/ownerTime';
import { getCurrentUser, setCurrentUser } from '../../utils/userUtils';
import {
    afterScopeCommit,
    assertScopeOwner,
} from '../../utils/scopePlannerAdapter';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    usePreparedScopeRouteOwner,
} from '../Planner/PreparedScopeRequestHost';
import AvailabilityEditor, {
    validateAvailability,
    type Availability,
} from '../PlannerSettings/AvailabilityEditor';
const empty = (): Availability => ({
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
});
const HASH = /^[0-9a-f]{64}$/;
const instant = (value: unknown) =>
    typeof value === 'string' && Number.isFinite(Date.parse(value));
const windowMinutes = (windows: Array<[string, string]>) =>
    windows.reduce((sum, [start, end]) => {
        const minutes = (value: string) => {
            const [hours, minute] = value.split(':').map(Number);
            return hours * 60 + minute;
        };
        return sum + minutes(end) - minutes(start);
    }, 0);
export const needsFirstDaySetup = (
    context: PlannerContextEnvelope,
    now = new Date()
) => {
    const life = hydratePlannerSettings(context.settings.life_planner);
    return (
        Object.values(life.weekly_availability).every(
            (windows) => windows.length === 0
        ) ||
        life.default_max_load_minutes === 0 ||
        !context.agreement?.content.trim() ||
        life.agreements_note_uid !== context.agreement.uid ||
        !life.today_override ||
        life.today_override.local_date !==
            ownerLocalDate(now, context.settings.timezone)
    );
};
export interface LifePlannerSetupPanelProps {
    context: PlannerContextEnvelope | null;
    now?: Date;
    recoveryOnly?: boolean;
    onComplete(): Promise<PlannerContextEnvelope>;
    onSaved?(): void;
}
interface Draft {
    timezone: string;
    availability: Availability;
    load: string;
    todayMode: 'normal' | 'custom' | 'off';
    todayWindows: Array<[string, string]>;
    todayLoad: string;
    agreements: string;
}
const draftFrom = (context: PlannerContextEnvelope, now: Date): Draft => {
    const life = hydratePlannerSettings(context.settings.life_planner),
        today =
            life.today_override?.local_date ===
            ownerLocalDate(now, context.settings.timezone)
                ? life.today_override
                : null;
    return {
        timezone: context.settings.timezone,
        availability: structuredClone(life.weekly_availability),
        load:
            life.default_max_load_minutes > 0
                ? String(life.default_max_load_minutes)
                : '',
        todayMode:
            today?.windows.length === 0 ? 'off' : today ? 'custom' : 'normal',
        todayWindows: structuredClone(today?.windows ?? []),
        todayLoad:
            today && today.max_load_minutes > 0
                ? String(today.max_load_minutes)
                : '',
        agreements: prose(context.agreement?.content ?? ''),
    };
};
const checkedContext = (value: PlannerContextEnvelope, timezone: string) => {
    if (
        !value ||
        value.contract_version !== 1 ||
        !HASH.test(value.context_etag) ||
        value.etag !== `"context:${value.context_etag}"` ||
        !value.settings ||
        value.settings.timezone !== timezone ||
        !HASH.test(value.settings.etag) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value.from) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value.to) ||
        value.from > value.to
    )
        throw new Error('FIRST_DAY_CONTEXT_INVALID');
    const context = {
            ...value,
            settings: hydratePlannerContextSettings(value.settings),
        },
        life = context.settings.life_planner;
    validateAvailability(life.weekly_availability);
    if (
        !Number.isInteger(life.default_max_load_minutes) ||
        life.default_max_load_minutes < 0 ||
        life.default_max_load_minutes > 1440 ||
        !(
            Array.isArray(context.tasks) &&
            Array.isArray(context.blocks) &&
            Array.isArray(context.projects) &&
            Array.isArray(context.goals) &&
            Array.isArray(context.areas)
        )
    )
        throw new Error('FIRST_DAY_SETTINGS_INVALID');
    if (life.today_override) {
        const today = life.today_override,
            day = ownerLocalWeekday(today.local_date),
            windows = validateAvailability({
                ...empty(),
                [day]: today.windows,
            })[day];
        if (
            !Number.isInteger(today.max_load_minutes) ||
            today.max_load_minutes < 0 ||
            today.max_load_minutes > windowMinutes(windows) ||
            (today.confirmed_at !== undefined && !instant(today.confirmed_at))
        )
            throw new Error('FIRST_DAY_TODAY_INVALID');
    }
    if (
        context.agreement === null
            ? life.agreements_note_uid !== null
            : !context.agreement ||
              life.agreements_note_uid !== context.agreement.uid ||
              !HASH.test(context.agreement.etag) ||
              typeof context.agreement.content !== 'string'
    )
        throw new Error('FIRST_DAY_AGREEMENT_INVALID');
    return context;
};
const record = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('FIRST_DAY_RECEIPT_INVALID');
    return value as Record<string, unknown>;
};
const same = (left: unknown, right: unknown): boolean => {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right))
        return (
            left.length === right.length &&
            left.every((value, index) => same(value, right[index]))
        );
    if (
        left &&
        right &&
        typeof left === 'object' &&
        typeof right === 'object' &&
        !Array.isArray(left) &&
        !Array.isArray(right)
    ) {
        const a = Object.keys(left).sort(),
            b = Object.keys(right).sort();
        return (
            same(a, b) &&
            a.every((key) =>
                same(
                    (left as Record<string, unknown>)[key],
                    (right as Record<string, unknown>)[key]
                )
            )
        );
    }
    return false;
};
const validateReceipt = (
    ownerUid: string,
    request: PreparedPlannerAttempt,
    result: PlannerApplyResult
) => {
    if (result.request_id !== request.idempotencyKey)
        throw new Error('FIRST_DAY_RECEIPT_MISMATCH');
    const changes = request.changes,
        day = changes.find((row) => row.type === 'day_constraints'),
        note = changes.find(
            (row) =>
                row.type === 'agreement_ensure' ||
                row.type === 'agreement_update'
        );
    if (
        !day ||
        day.type !== 'day_constraints' ||
        !note ||
        (note.type !== 'agreement_ensure' && note.type !== 'agreement_update')
    )
        throw new Error('FIRST_DAY_ATTEMPT_INVALID');
    const settings = terminalEffect(result, 'settings', ownerUid, [
            'settings_replace',
        ]),
        after = record(settings.after),
        life = record(after.lifePlanner),
        today = record(life.today_override);
    if (
        settings.expected_etag !== day.expected_settings_etag ||
        record(settings.before).ownerUid !== ownerUid ||
        after.timezone !== day.timezone ||
        !same(life.weekly_availability, day.weekly_availability) ||
        life.default_max_load_minutes !== day.default_max_load_minutes ||
        !same(
            {
                local_date: today.local_date,
                windows: today.windows,
                max_load_minutes: today.max_load_minutes,
            },
            day.today_override
        ) ||
        life.agreements_note_uid !== note.note_uid ||
        !instant(after.confirmed_at)
    )
        throw new Error('FIRST_DAY_SETTINGS_RECEIPT_INVALID');
    const agreement = terminalEffect(result, 'agreement', note.note_uid, [
            note.type,
        ]),
        saved = record(agreement.after),
        content =
            note.type === 'agreement_ensure'
                ? note.initial_content
                : note.content;
    if (
        saved.uid !== note.note_uid ||
        saved.content !== content ||
        typeof saved.etag !== 'string' ||
        !HASH.test(saved.etag) ||
        (note.type === 'agreement_update'
            ? agreement.expected_etag !== note.expected_note_etag
            : agreement.expected_absent !== true)
    )
        throw new Error('FIRST_DAY_AGREEMENT_RECEIPT_INVALID');
    return {
        timezone: day.timezone!,
        noteUid: note.note_uid,
        noteEtag: saved.etag,
    };
};
const inputClass =
    'mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:ring-blue-500 disabled:opacity-60 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100';
const buttonClass =
    'rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800';
const LifePlannerSetupPanel: React.FC<LifePlannerSetupPanelProps> = ({
    context,
    now = new Date(),
    recoveryOnly = false,
    onComplete,
    onSaved,
}) => {
    usePlannerLanguage();

    const ownerUid = getCurrentUser()?.uid ?? '',
        sourceOwner = useRef(ownerUid),
        contextSource = useRef({ context, ownerUid }),
        mounted = useRef(true),
        activation = useRef(false),
        reading = useRef(false),
        noteUid = useRef(crypto.randomUUID()),
        superseded = useRef(new Set<string>()),
        registryLocked = usePreparedScopeRequestLocked();
    const [canonicalContext, setCanonicalContext] =
            useState<PlannerContextEnvelope | null>(null),
        [draft, setDraft] = useState<Draft | null>(null),
        [busy, setBusy] = useState(false),
        [error, setError] = useState<string | null>(null),
        [readFailed, setReadFailed] = useState(false);
    if (contextSource.current.context !== context)
        contextSource.current = { context, ownerUid };
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        if (
            !context ||
            ownerUid !== sourceOwner.current ||
            contextSource.current.ownerUid !== sourceOwner.current ||
            activation.current ||
            registryLocked ||
            superseded.current.has(context.context_etag) ||
            canonicalContext?.context_etag === context.context_etag
        )
            return;
        try {
            const fresh = checkedContext(
                context,
                getCurrentUser()?.timezone ?? ''
            );
            setCanonicalContext(fresh);
            setDraft(draftFrom(fresh, now));
            setReadFailed(false);
            setError(null);
        } catch (caught) {
            setReadFailed(true);
            setError(
                caught instanceof Error
                    ? caught.message
                    : plannerText('Unable to read first-day settings')
            );
        }
    }, [context, ownerUid, registryLocked, busy]);
    const assertOwner = () => {
        assertScopeOwner(sourceOwner.current);
        if (!mounted.current) throw new Error('FIRST_DAY_SURFACE_CHANGED');
    };
    const readFresh = async () => {
        assertOwner();
        const timezone = getCurrentUser()?.timezone ?? '',
            value = await onComplete();
        assertOwner();
        if (getCurrentUser()?.timezone !== timezone)
            throw new Error('FIRST_DAY_TIMEZONE_CHANGED');
        const fresh = checkedContext(value, timezone);
        for (const previous of [
            canonicalContext?.context_etag,
            context?.context_etag,
        ])
            if (previous && previous !== fresh.context_etag)
                superseded.current.add(previous);
        superseded.current.delete(fresh.context_etag);
        setCanonicalContext(fresh);
        setDraft(draftFrom(fresh, now));
        setReadFailed(false);
        return fresh;
    };
    usePreparedScopeRouteOwner<{
        timezone: string;
        noteUid: string;
        noteEtag: string;
    }>({
        mounted,
        key: 'first-day',
        ownerUid: sourceOwner.current,
        matches: (prepared) =>
            prepared.changes.some(
                (change) => change.type === 'day_constraints'
            ) &&
            prepared.changes.some(
                (change) =>
                    change.type === 'agreement_update' ||
                    change.type === 'agreement_ensure'
            ),
        publish: async (receipt) => {
            const fresh = await readFresh();
            if (
                fresh.settings.timezone !== receipt.timezone ||
                fresh.agreement?.uid !== receipt.noteUid ||
                fresh.settings.life_planner.agreements_note_uid !==
                    receipt.noteUid ||
                needsFirstDaySetup(fresh, now)
            )
                throw new Error('FIRST_DAY_REFETCH_NOT_CONFIRMED');
        },
        reload: async () => {
            await readFresh();
        },
    });
    const reload = async () => {
        if (reading.current || registryLocked || activation.current) return;
        reading.current = true;
        setBusy(true);
        setError(null);
        try {
            await readFresh();
        } catch (caught) {
            if (mounted.current) {
                setReadFailed(true);
                setError(
                    `Reload failed: ${caught instanceof Error ? caught.message : plannerText('unknown error')}. Reload before editing first-day settings.`
                );
            }
        } finally {
            reading.current = false;
            if (mounted.current) setBusy(false);
        }
    };
    const change = (patch: Partial<Draft>) => {
        if (activation.current || registryLocked || readFailed) return;
        setDraft((current) => (current ? { ...current, ...patch } : null));
        setError(null);
    };
    const prepareInput = () => {
        const current = canonicalContext;
        if (!draft || !current) throw new Error('FIRST_DAY_CONTEXT_REQUIRED');
        const weekly = validateAvailability(
                structuredClone(draft.availability)
            ),
            date = ownerLocalDate(now, draft.timezone),
            day = ownerLocalWeekday(date),
            max = Number(draft.load),
            todayLoad = Number(draft.todayLoad);
        if (
            !Object.values(weekly).some((windows) => windows.length) ||
            !Number.isInteger(max) ||
            max < 1 ||
            max > 1440 ||
            !draft.agreements.trim()
        )
            throw new Error('FIRST_DAY_FACTS_REQUIRED');
        const windows =
            draft.todayMode === 'normal'
                ? weekly[day]
                : draft.todayMode === 'custom'
                  ? validateAvailability({
                        ...empty(),
                        [day]: structuredClone(draft.todayWindows),
                    })[day]
                  : [];
        if (
            draft.todayMode !== 'off' &&
            (!windows.length ||
                (draft.todayMode === 'custom' &&
                    (!Number.isInteger(todayLoad) ||
                        todayLoad < 1 ||
                        todayLoad > 1440 ||
                        todayLoad > windowMinutes(windows))))
        )
            throw new Error('FIRST_DAY_TODAY_REQUIRED');
        const today = {
            local_date: date,
            windows,
            max_load_minutes:
                draft.todayMode === 'off'
                    ? 0
                    : draft.todayMode === 'normal'
                      ? Math.min(max, windowMinutes(windows))
                      : todayLoad,
        };
        const changes: PlannerOperation[] = [
            {
                type: 'day_constraints',
                expected_settings_etag: current.settings.etag,
                timezone: draft.timezone,
                weekly_availability: weekly,
                default_max_load_minutes: max,
                today_override: today,
            },
            current.agreement
                ? {
                      type: 'agreement_update',
                      note_uid: current.agreement.uid,
                      expected_note_etag: current.agreement.etag,
                      content: keepLinks(
                          current.agreement.content,
                          draft.agreements.trim()
                      ),
                  }
                : {
                      type: 'agreement_ensure',
                      expected_settings_etag: current.settings.etag,
                      expected_pointer_absent: true,
                      note_uid: noteUid.current,
                      initial_content: draft.agreements.trim(),
                  },
        ];
        return {
            changes,
            context: {
                from: current.from,
                to: current.to,
                context_etag: current.context_etag,
            },
        };
    };
    let valid = false;
    try {
        prepareInput();
        valid = true;
    } catch {
        /* Partial input stays editable until every required fact is valid. */
    }
    const begin = async () => {
        if (
            !valid ||
            activation.current ||
            registryLocked ||
            readFailed ||
            recoveryOnly
        )
            return;
        activation.current = true;
        setBusy(true);
        setError(null);
        const capturedOwner = sourceOwner.current,
            sourceTimezone = getCurrentUser()?.timezone ?? '';
        try {
            assertOwner();
            const input = structuredClone(prepareInput());
            await requestRouteOwnedPreparedScope({
                routeKey: 'first-day',
                mounted,
                onSettled: () => {
                    if (mounted.current) onSaved?.();
                },
                factory: () => {
                    assertOwner();
                    return preparePlannerAttempt(input, {
                        preview: previewPlannerChanges,
                        newRequestId: () => crypto.randomUUID(),
                    });
                },
                apply: async (prepared, choices) => {
                    const result = await applyPreparedPlannerAttempt(
                            prepared,
                            choices,
                            { apply: applyPlannerChanges }
                        ),
                        receipt = validateReceipt(
                            capturedOwner,
                            prepared,
                            result
                        );
                    const publishTimezone = async () => {
                        assertScopeOwner(capturedOwner);
                        const cached = getCurrentUser()!;
                        if (
                            cached.timezone !== sourceTimezone &&
                            cached.timezone !== receipt.timezone
                        )
                            throw new Error('FIRST_DAY_TIMEZONE_CHANGED');
                        if (cached.timezone !== receipt.timezone)
                            setCurrentUser({
                                ...cached,
                                timezone: receipt.timezone,
                            });
                        assertScopeOwner(capturedOwner);
                        return receipt;
                    };
                    return afterScopeCommit(
                        [capturedOwner, receipt.noteUid],
                        publishTimezone,
                        publishTimezone
                    );
                },
                onCommitted: async (receipt) => {
                    const fresh = await readFresh();
                    if (
                        fresh.settings.timezone !== receipt.timezone ||
                        fresh.agreement?.uid !== receipt.noteUid ||
                        fresh.settings.life_planner.agreements_note_uid !==
                            receipt.noteUid ||
                        needsFirstDaySetup(fresh, now)
                    )
                        throw new Error('FIRST_DAY_REFETCH_NOT_CONFIRMED');
                },
                onStale: async () => {
                    await readFresh();
                    if (mounted.current)
                        setError(
                            plannerText(
                                'First-day settings changed. Fresh values loaded; preview again.'
                            )
                        );
                },
            });
        } catch (caught) {
            if (mounted.current && getCurrentUser()?.uid === capturedOwner)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to apply first day')
                );
        } finally {
            activation.current = false;
            if (mounted.current) setBusy(false);
        }
    };
    if (ownerUid !== sourceOwner.current)
        return recoveryOnly ? null : (
            <p role="alert">
                {plannerText(
                    'Planner session changed. Reopen first-day setup.'
                )}
            </p>
        );
    if (recoveryOnly) return null;
    let normalMinutes = 0;
    try {
        if (draft)
            normalMinutes = windowMinutes(
                draft.availability[
                    ownerLocalWeekday(ownerLocalDate(now, draft.timezone))
                ]
            );
    } catch {
        /* Required-facts validation keeps an invalid timezone from preview. */
    }
    return (
        <>
            {draft && (
                <section
                    aria-labelledby="first-day-title"
                    className="lp-pref-setup"
                >
                    <h2 id="first-day-title" className="text-lg font-semibold">
                        {plannerText('Set up your first day')}
                    </h2>
                    <fieldset
                        disabled={busy || registryLocked || readFailed}
                        className="lp-pref-setup-body"
                    >
                        <legend className="sr-only">
                            {plannerText('First-day settings')}
                        </legend>
                        <label className="block text-sm font-medium">
                            {plannerText('Timezone')}
                            <select
                                className={inputClass}
                                aria-label={plannerText('Timezone')}
                                value={draft.timezone}
                                onChange={(event) =>
                                    change({ timezone: event.target.value })
                                }
                            >
                                {supportedOwnerTimezones().map((value) => (
                                    <option key={value} value={value}>
                                        {value}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <AvailabilityEditor
                            value={draft.availability}
                            onChange={(availability) =>
                                change({ availability })
                            }
                        />
                        <label className="block text-sm font-medium">
                            {plannerText('Maximum planned minutes per day')}
                            <input
                                className={inputClass}
                                inputMode="numeric"
                                min={1}
                                max={1440}
                                value={draft.load}
                                onChange={(event) =>
                                    change({ load: event.target.value })
                                }
                            />
                        </label>
                        <fieldset className="lp-pref-radio lp-pref-today">
                            <legend className="font-medium">
                                {plannerText('Today')}
                            </legend>
                            {[
                                [
                                    'normal',
                                    plannerText('Use normal hours today'),
                                ],
                                [
                                    'custom',
                                    plannerText('Use custom hours today'),
                                ],
                                ['off', plannerText('Plan nothing today')],
                            ].map(([value, title]) => (
                                <label
                                    key={value}
                                    className="flex items-center gap-2 text-sm"
                                >
                                    <input
                                        aria-label={title}
                                        type="radio"
                                        name="first-day-today-mode"
                                        checked={draft.todayMode === value}
                                        disabled={
                                            value === 'normal' &&
                                            !(normalMinutes > 0)
                                        }
                                        onChange={() =>
                                            change({
                                                todayMode:
                                                    value as Draft['todayMode'],
                                            })
                                        }
                                    />
                                    {title}
                                </label>
                            ))}
                        </fieldset>
                        {draft.todayMode === 'custom' && (
                            <fieldset className="lp-pref-custom">
                                <legend className="font-medium">
                                    {plannerText('Custom hours today')}
                                </legend>
                                {(draft.todayWindows.length
                                    ? draft.todayWindows
                                    : [['', '']]
                                ).map((window, index) => (
                                    <div
                                        key={index}
                                        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2"
                                    >
                                        <input
                                            className={inputClass}
                                            aria-label={plannerText(
                                                'Today window {n} start'
                                            ).replace('{n}', String(index + 1))}
                                            type="text"
                                            inputMode="numeric"
                                            pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]"
                                            placeholder="09:00"
                                            value={window[0]}
                                            onChange={(event) => {
                                                const rows = draft.todayWindows
                                                    .length
                                                    ? structuredClone(
                                                          draft.todayWindows
                                                      )
                                                    : [
                                                          ['', ''] as [
                                                              string,
                                                              string,
                                                          ],
                                                      ];
                                                rows[index][0] =
                                                    event.target.value;
                                                change({ todayWindows: rows });
                                            }}
                                        />
                                        <input
                                            className={inputClass}
                                            aria-label={plannerText(
                                                'Today window {n} end'
                                            ).replace('{n}', String(index + 1))}
                                            type="text"
                                            inputMode="numeric"
                                            pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00"
                                            placeholder={plannerText(
                                                '17:00 or 24:00'
                                            )}
                                            value={window[1]}
                                            onChange={(event) => {
                                                const rows = draft.todayWindows
                                                    .length
                                                    ? structuredClone(
                                                          draft.todayWindows
                                                      )
                                                    : [
                                                          ['', ''] as [
                                                              string,
                                                              string,
                                                          ],
                                                      ];
                                                rows[index][1] =
                                                    event.target.value;
                                                change({ todayWindows: rows });
                                            }}
                                        />
                                        <button
                                            className={buttonClass}
                                            type="button"
                                            aria-label={plannerText(
                                                'Remove today window {n}'
                                            ).replace('{n}', String(index + 1))}
                                            onClick={() =>
                                                change({
                                                    todayWindows:
                                                        draft.todayWindows.filter(
                                                            (_, row) =>
                                                                row !== index
                                                        ),
                                                })
                                            }
                                        >
                                            {plannerText('Remove')}
                                        </button>
                                    </div>
                                ))}
                                <button
                                    className={buttonClass}
                                    type="button"
                                    disabled={draft.todayWindows.length >= 8}
                                    onClick={() =>
                                        change({
                                            todayWindows: [
                                                ...draft.todayWindows,
                                                ['', ''],
                                            ],
                                        })
                                    }
                                >
                                    {plannerText('Add today window')}
                                </button>
                                <label className="block text-sm font-medium">
                                    {plannerText(
                                        'Maximum planned minutes today'
                                    )}
                                    <input
                                        className={inputClass}
                                        aria-label={plannerText(
                                            'Maximum planned minutes today'
                                        )}
                                        inputMode="numeric"
                                        min={1}
                                        max={1440}
                                        value={draft.todayLoad}
                                        onChange={(event) =>
                                            change({
                                                todayLoad: event.target.value,
                                            })
                                        }
                                    />
                                </label>
                            </fieldset>
                        )}
                        <label className="block text-sm font-medium">
                            {plannerText('Life Planner agreements')}
                            <textarea
                                className={`${inputClass} min-h-24`}
                                value={draft.agreements}
                                onChange={(event) =>
                                    change({ agreements: event.target.value })
                                }
                            />
                        </label>
                        <button
                            className="lp-pref-primary"
                            type="button"
                            disabled={!valid}
                            onClick={() => void begin()}
                        >
                            {plannerText('Preview first day')}
                        </button>
                    </fieldset>
                    {error && (
                        <p role="alert" className="mt-2 text-sm">
                            {error}
                        </p>
                    )}
                </section>
            )}
            {!draft && error && <p role="alert">{error}</p>}
            {readFailed && (
                <button
                    type="button"
                    className={buttonClass}
                    disabled={busy || registryLocked}
                    onClick={() => void reload()}
                >
                    {plannerText('Reload planner data')}
                </button>
            )}
        </>
    );
};
export default LifePlannerSetupPanel;

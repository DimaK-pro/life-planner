import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, { useEffect, useId, useRef, useState } from 'react';
import type {
    DatedMode,
    PlannerAreaScope,
    PlannerContextSettings,
    PlannerSettings,
    PlannerWeekday,
    RhythmWindow,
    TodayOverride,
    TodayOverrideInput,
} from '../../entities/PlannerContext';
import {
    applyPlannerChanges,
    applyPreparedPlannerAttempt,
    preparePlannerAttempt,
    previewPlannerChanges,
    type PlannerOperation,
} from '../../utils/plannerService';
import { ownerLocalDate, ownerLocalWeekday } from '../../utils/ownerTime';
import { getCurrentUser } from '../../utils/userUtils';
import {
    requestRouteOwnedPreparedScope,
    usePreparedScopeRequestLocked,
    type ScopeStaleReconciler,
} from '../Planner/PreparedScopeRequestHost';
export type RhythmScope = 'today' | 'dated_mode' | 'baseline';
export type RhythmIntent = 'replace' | 'clear_scope' | 'remove_today_rhythm';
export interface RhythmDraft {
    todayOverride: TodayOverrideInput;
    activeMode: DatedMode;
    weeklyRhythm: RhythmWindow[];
}
export const rhythmOperation = (
    scope: RhythmScope,
    draft: RhythmDraft,
    etag: string,
    intent: RhythmIntent = 'replace'
): PlannerOperation => {
    if (scope === 'today') {
        if (intent === 'clear_scope')
            return {
                type: 'day_constraints',
                expected_settings_etag: etag,
                today_override: null,
            };
        if (intent === 'remove_today_rhythm') {
            const today = { ...draft.todayOverride };
            delete today.rhythm_override;
            return {
                type: 'day_constraints',
                expected_settings_etag: etag,
                today_override: today,
            };
        }
        return {
            type: 'day_constraints',
            expected_settings_etag: etag,
            today_override: draft.todayOverride,
        };
    }
    if (scope === 'dated_mode')
        return {
            type: 'planning_settings',
            expected_settings_etag: etag,
            active_mode: intent === 'clear_scope' ? null : draft.activeMode,
        };
    return {
        type: 'planning_settings',
        expected_settings_etag: etag,
        weekly_rhythm: intent === 'clear_scope' ? [] : draft.weeklyRhythm,
    };
};
const dayMinutes = (windows: Array<[string, string]>) =>
    windows.reduce(
        (sum, [start, end]) =>
            sum +
            (Number(end.slice(0, 2)) * 60 + Number(end.slice(3))) -
            (Number(start.slice(0, 2)) * 60 + Number(start.slice(3))),
        0
    );
export const effectiveRhythmForDate = (
    settings: PlannerSettings,
    localDate: string
): RhythmWindow[] => {
    const weekday = ownerLocalWeekday(localDate),
        today =
            settings.today_override?.local_date === localDate
                ? settings.today_override
                : null,
        hasTodayRhythm =
            today !== null &&
            Object.prototype.hasOwnProperty.call(today, 'rhythm_override'),
        selected = hasTodayRhythm
            ? (today!.rhythm_override ?? [])
            : settings.active_mode &&
                settings.active_mode.starts_on <= localDate &&
                localDate <= settings.active_mode.ends_on
              ? settings.active_mode.rhythm_override
              : settings.weekly_rhythm;
    return selected.filter((row) => row.weekday === weekday);
};
const cloneRhythm = (value: RhythmWindow[]) => value.map((row) => ({ ...row })),
    cloneWindows = (value: Array<[string, string]>) =>
        value.map(([start, end]): [string, string] => [start, end]);
const editableToday = (value: TodayOverride): TodayOverrideInput => ({
    local_date: value.local_date,
    windows: cloneWindows(value.windows),
    max_load_minutes: value.max_load_minutes,
    ...(value.rhythm_override === undefined
        ? {}
        : { rhythm_override: cloneRhythm(value.rhythm_override) }),
});
const cloneDraft = (value: RhythmDraft): RhythmDraft => ({
    todayOverride: {
        local_date: value.todayOverride.local_date,
        windows: cloneWindows(value.todayOverride.windows),
        max_load_minutes: value.todayOverride.max_load_minutes,
        ...(value.todayOverride.rhythm_override === undefined
            ? {}
            : {
                  rhythm_override: cloneRhythm(
                      value.todayOverride.rhythm_override
                  ),
              }),
    },
    activeMode: {
        ...value.activeMode,
        rhythm_override: cloneRhythm(value.activeMode.rhythm_override),
    },
    weeklyRhythm: cloneRhythm(value.weeklyRhythm),
});
const fallbackToday = (
    settings: PlannerSettings,
    timezone: string,
    now: Date
): TodayOverrideInput => {
    const local_date = ownerLocalDate(now, timezone),
        weekday = ownerLocalWeekday(local_date),
        windows = settings.weekly_availability[weekday],
        matching =
            settings.today_override?.local_date === local_date
                ? settings.today_override
                : null;
    return matching
        ? editableToday(matching)
        : {
              local_date,
              windows,
              max_load_minutes: Math.min(
                  settings.default_max_load_minutes,
                  dayMinutes(windows)
              ),
              rhythm_override: effectiveRhythmForDate(
                  { ...settings, today_override: null },
                  local_date
              ),
          };
};
const fallbackMode = (
    settings: PlannerSettings,
    timezone: string,
    now: Date
): DatedMode =>
    settings.active_mode ?? {
        scope: 'dated_mode',
        starts_on: fallbackToday(settings, timezone, now).local_date,
        ends_on: fallbackToday(settings, timezone, now).local_date,
        rhythm_override: settings.weekly_rhythm,
    };
const DAYS: PlannerWeekday[] = [
    'mon',
    'tue',
    'wed',
    'thu',
    'fri',
    'sat',
    'sun',
];
const RhythmRows: React.FC<{
    value: RhythmWindow[];
    areas: PlannerAreaScope[];
    localDate: string;
    onChange(value: RhythmWindow[]): void;
    onError(message: string): void;
}> = ({ value, areas, localDate, onChange, onError }) => {
    usePlannerLanguage();
    return (
        <fieldset className="lp-pref-intervals">
            <legend>{plannerText('Rhythm windows')}</legend>
            {value.map((row, index) => (
                <div key={index}>
                    <select
                        aria-label={plannerText('Rhythm {n} weekday').replace(
                            '{n}',
                            String(index + 1)
                        )}
                        value={row.weekday}
                        onChange={(event) =>
                            onChange(
                                value.map((item, position) =>
                                    position === index
                                        ? {
                                              ...item,
                                              weekday: event.target
                                                  .value as PlannerWeekday,
                                          }
                                        : item
                                )
                            )
                        }
                    >
                        {DAYS.map((day) => (
                            <option key={day} value={day}>
                                {plannerText(
                                    {
                                        mon: 'Monday',
                                        tue: 'Tuesday',
                                        wed: 'Wednesday',
                                        thu: 'Thursday',
                                        fri: 'Friday',
                                        sat: 'Saturday',
                                        sun: 'Sunday',
                                    }[day]
                                )}
                            </option>
                        ))}
                    </select>
                    <input
                        aria-label={plannerText('Rhythm {n} start').replace(
                            '{n}',
                            String(index + 1)
                        )}
                        type="time"
                        value={row.start_local}
                        onChange={(event) =>
                            onChange(
                                value.map((item, position) =>
                                    position === index
                                        ? {
                                              ...item,
                                              start_local: event.target.value,
                                          }
                                        : item
                                )
                            )
                        }
                    />
                    <input
                        aria-label={plannerText('Rhythm {n} end').replace(
                            '{n}',
                            String(index + 1)
                        )}
                        type="time"
                        value={row.end_local}
                        onChange={(event) =>
                            onChange(
                                value.map((item, position) =>
                                    position === index
                                        ? {
                                              ...item,
                                              end_local: event.target.value,
                                          }
                                        : item
                                )
                            )
                        }
                    />
                    <select
                        aria-label={plannerText(
                            'Rhythm {n} primary area'
                        ).replace('{n}', String(index + 1))}
                        value={row.primary_area_uid}
                        onChange={(event) =>
                            onChange(
                                value.map((item, position) =>
                                    position === index
                                        ? {
                                              ...item,
                                              primary_area_uid:
                                                  event.target.value,
                                          }
                                        : item
                                )
                            )
                        }
                    >
                        {areas.map((area) => (
                            <option key={area.uid} value={area.uid}>
                                {area.name}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        onClick={() =>
                            onChange(
                                value.filter(
                                    (_, position) => position !== index
                                )
                            )
                        }
                    >
                        {plannerText('Remove rhythm')} {index + 1}
                    </button>
                </div>
            ))}
            <button
                type="button"
                onClick={() => {
                    if (areas.length === 0) {
                        onError(plannerText('Choose an active Area'));
                        return;
                    }
                    onChange([
                        ...value,
                        {
                            weekday: ownerLocalWeekday(localDate),
                            start_local: '09:00',
                            end_local: '10:00',
                            primary_area_uid: areas[0].uid,
                        },
                    ]);
                }}
            >
                {plannerText('Add rhythm window')}
            </button>
        </fieldset>
    );
};
export interface RhythmEditorProps {
    settings: PlannerContextSettings;
    areas: PlannerAreaScope[];
    impactLabels?: Readonly<Record<string, string>>;
    now?: Date;
    onCommitted(): void | Promise<void>;
}
const RhythmEditor: React.FC<RhythmEditorProps> = ({
    settings,
    areas,
    impactLabels: _impactLabels,
    now = new Date(),
    onCommitted,
}) => {
    usePlannerLanguage();

    void _impactLabels;
    const planner = settings.life_planner,
        localDate = ownerLocalDate(now, settings.timezone),
        activeAreas = areas.filter((area) => area.archived_at === null),
        scopeGroupName = useId();
    const [scope, setScope] = useState<RhythmScope>('baseline');
    const [draft, setDraft] = useState<RhythmDraft>(() => ({
        todayOverride: fallbackToday(planner, settings.timezone, now),
        activeMode: fallbackMode(planner, settings.timezone, now),
        weeklyRhythm: planner.weekly_rhythm,
    }));
    const [busy, setBusy] = useState(false),
        requestLocked = usePreparedScopeRequestLocked();
    const [error, setError] = useState<string | null>(null),
        mounted = useRef(true),
        operationBusy = useRef(false);
    const rows =
        scope === 'today'
            ? (draft.todayOverride.rhythm_override ?? [])
            : scope === 'dated_mode'
              ? draft.activeMode.rhythm_override
              : draft.weeklyRhythm;
    const setRows = (value: RhythmWindow[]) =>
        setDraft((current) =>
            scope === 'today'
                ? {
                      ...current,
                      todayOverride: {
                          ...current.todayOverride,
                          local_date: localDate,
                          rhythm_override: value,
                      },
                  }
                : scope === 'dated_mode'
                  ? {
                        ...current,
                        activeMode: {
                            ...current.activeMode,
                            rhythm_override: value,
                        },
                    }
                  : { ...current, weeklyRhythm: value }
        );
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        operationBusy.current = false;
        setDraft({
            todayOverride: fallbackToday(planner, settings.timezone, now),
            activeMode: fallbackMode(planner, settings.timezone, now),
            weeklyRhythm: planner.weekly_rhythm,
        });
        setBusy(false);
        setError(null);
    }, [settings.etag, settings.timezone, localDate]);
    const ensureRouteOwner = (ownerUid: string) => {
            if (!mounted.current)
                throw new Error('RHYTHM_EDITOR_ROUTE_DETACHED');
            if (getCurrentUser()?.uid !== ownerUid)
                throw new Error('RHYTHM_EDITOR_OWNER_CHANGED');
        },
        reloadRoute = async (ownerUid: string) => {
            ensureRouteOwner(ownerUid);
            await onCommitted();
            ensureRouteOwner(ownerUid);
        };
    const begin = async (intent: RhythmIntent = 'replace') => {
        if (operationBusy.current || requestLocked) return;
        operationBusy.current = true;
        const ownerUid = getCurrentUser()?.uid;
        if (!ownerUid) {
            operationBusy.current = false;
            if (mounted.current) setError('RHYTHM_EDITOR_OWNER_REQUIRED');
            return;
        }
        if (mounted.current) {
            setBusy(true);
            setError(null);
        }
        try {
            if (
                intent === 'replace' &&
                rows.some(
                    (row) =>
                        row.start_local >= row.end_local ||
                        !activeAreas.some(
                            (area) => area.uid === row.primary_area_uid
                        )
                )
            )
                throw new Error('INVALID_RHYTHM_WINDOW');
            if (
                intent === 'replace' &&
                scope === 'dated_mode' &&
                draft.activeMode.starts_on > draft.activeMode.ends_on
            )
                throw new Error('INVALID_DATED_MODE_RANGE');
            if (
                intent === 'replace' &&
                scope === 'today' &&
                (draft.todayOverride.max_load_minutes < 0 ||
                    draft.todayOverride.max_load_minutes >
                        dayMinutes(draft.todayOverride.windows))
            )
                throw new Error('INVALID_TODAY_LOAD');
            const captured = cloneDraft(draft),
                next = rhythmOperation(
                    scope,
                    {
                        ...captured,
                        todayOverride: {
                            ...captured.todayOverride,
                            local_date: localDate,
                        },
                    },
                    settings.etag,
                    intent
                ),
                stale: ScopeStaleReconciler = async () => {
                    await reloadRoute(ownerUid);
                    ensureRouteOwner(ownerUid);
                    setError(
                        plannerText(
                            'Planning settings changed. Fresh values loaded; preview again.'
                        )
                    );
                };
            const result = await requestRouteOwnedPreparedScope({
                mounted,
                factory: () => {
                    ensureRouteOwner(ownerUid);
                    return preparePlannerAttempt(
                        { changes: [next] },
                        {
                            preview: (request) =>
                                previewPlannerChanges(request, ownerUid),
                            newRequestId: () => crypto.randomUUID(),
                        }
                    );
                },
                apply: async (prepared, choices) => {
                    await applyPreparedPlannerAttempt(prepared, choices, {
                        apply: (request) =>
                            applyPlannerChanges(request, ownerUid),
                    });
                    return true;
                },
                onCommitted: async () => {
                    await reloadRoute(ownerUid);
                    ensureRouteOwner(ownerUid);
                },
                onStale: stale,
                targetUids: () => [],
            });
            if (
                result !== null &&
                mounted.current &&
                getCurrentUser()?.uid === ownerUid
            )
                setError(null);
        } catch (caught) {
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setError(
                    caught instanceof Error
                        ? caught.message
                        : plannerText('Unable to apply rhythm')
                );
        } finally {
            operationBusy.current = false;
            if (mounted.current && getCurrentUser()?.uid === ownerUid)
                setBusy(false);
        }
    };
    const surfaceLocked = busy || requestLocked;
    return (
        <section aria-busy={surfaceLocked} className="lp-pref-rhythm">
            <h2 className="text-lg font-semibold">
                {plannerText('Rhythm scope')}
            </h2>
            <fieldset disabled={surfaceLocked}>
                <legend className="sr-only">
                    {plannerText('Edit rhythm')}
                </legend>
                <fieldset className="lp-pref-radio">
                    <label>
                        <input
                            aria-label={plannerText('Today only')}
                            name={scopeGroupName}
                            type="radio"
                            checked={scope === 'today'}
                            onChange={() => setScope('today')}
                        />
                        {plannerText('Today only')}
                    </label>
                    <label>
                        <input
                            aria-label={plannerText('Dated mode')}
                            name={scopeGroupName}
                            type="radio"
                            checked={scope === 'dated_mode'}
                            onChange={() => setScope('dated_mode')}
                        />
                        {plannerText('Dated mode')}
                    </label>
                    <label>
                        <input
                            aria-label={plannerText('Baseline')}
                            name={scopeGroupName}
                            type="radio"
                            checked={scope === 'baseline'}
                            onChange={() => setScope('baseline')}
                        />
                        {plannerText('Baseline')}
                    </label>
                </fieldset>
                {scope === 'dated_mode' && (
                    <>
                        <label>
                            {plannerText('Mode starts')}
                            <input
                                aria-label={plannerText('Mode starts')}
                                type="date"
                                value={draft.activeMode.starts_on}
                                onChange={(event) =>
                                    setDraft((value) => ({
                                        ...value,
                                        activeMode: {
                                            ...value.activeMode,
                                            starts_on: event.target.value,
                                        },
                                    }))
                                }
                            />
                        </label>
                        <label>
                            {plannerText('Mode ends')}
                            <input
                                aria-label={plannerText('Mode ends')}
                                type="date"
                                value={draft.activeMode.ends_on}
                                onChange={(event) =>
                                    setDraft((value) => ({
                                        ...value,
                                        activeMode: {
                                            ...value.activeMode,
                                            ends_on: event.target.value,
                                        },
                                    }))
                                }
                            />
                        </label>
                        <button
                            type="button"
                            onClick={() => void begin('clear_scope')}
                        >
                            {plannerText('Clear dated mode')}
                        </button>
                    </>
                )}
                {scope === 'today' && (
                    <>
                        <p>
                            {plannerText('Today date:')}
                            <strong>{localDate}</strong>
                        </p>
                        <label>
                            {plannerText('Today maximum minutes')}
                            <input
                                aria-label={plannerText(
                                    'Today maximum minutes'
                                )}
                                type="number"
                                min={0}
                                value={draft.todayOverride.max_load_minutes}
                                onChange={(event) =>
                                    setDraft((value) => ({
                                        ...value,
                                        todayOverride: {
                                            ...value.todayOverride,
                                            local_date: localDate,
                                            max_load_minutes: Number(
                                                event.target.value
                                            ),
                                        },
                                    }))
                                }
                            />
                        </label>
                        <button
                            type="button"
                            onClick={() => void begin('remove_today_rhythm')}
                        >
                            {plannerText('Remove Today rhythm')}
                        </button>
                        <button
                            type="button"
                            onClick={() => void begin('clear_scope')}
                        >
                            {plannerText('Clear Today')}
                        </button>
                    </>
                )}
                <RhythmRows
                    value={rows}
                    areas={activeAreas}
                    localDate={localDate}
                    onChange={setRows}
                    onError={setError}
                />
                {scope === 'baseline' && (
                    <button
                        type="button"
                        onClick={() => void begin('clear_scope')}
                    >
                        {plannerText('Clear baseline rhythm')}
                    </button>
                )}
                <button
                    type="button"
                    className="lp-pref-primary"
                    onClick={() => void begin()}
                >
                    {plannerText('Preview rhythm')}
                </button>
            </fieldset>
            {error && <p role="alert">{error}</p>}
        </section>
    );
};
export default RhythmEditor;

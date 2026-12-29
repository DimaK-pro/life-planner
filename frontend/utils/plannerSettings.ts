import type {
    PlannerSettings,
    PlannerWeekday,
} from '../entities/PlannerContext';
const DAYS: PlannerWeekday[] = [
    'mon',
    'tue',
    'wed',
    'thu',
    'fri',
    'sat',
    'sun',
];
const emptyAvailability = () =>
    Object.fromEntries(
        DAYS.map((day) => [day, []])
    ) as PlannerSettings['weekly_availability'];
export function hydratePlannerSettings(
    value: Partial<PlannerSettings> | null | undefined
): PlannerSettings {
    const weekly = emptyAvailability();
    for (const day of DAYS)
        weekly[day] =
            value?.weekly_availability?.[day]?.map((pair) => [
                pair[0],
                pair[1],
            ]) ?? [];
    return {
        agreements_note_uid: value?.agreements_note_uid ?? null,
        weekly_availability: weekly,
        default_max_load_minutes: value?.default_max_load_minutes ?? 0,
        today_override: value?.today_override ?? null,
        weekly_rhythm: value?.weekly_rhythm ?? [],
        active_mode: value?.active_mode ?? null,
        area_balance_targets: value?.area_balance_targets ?? {},
        goal_cadences: value?.goal_cadences ?? {},
    };
}
export function hydratePlannerContextSettings<
    T extends {
        timezone?: string;
        etag: string;
        life_planner?: Partial<PlannerSettings>;
    },
>(value: T): { timezone: string; etag: string; life_planner: PlannerSettings } {
    return {
        timezone: value.timezone?.trim() || 'UTC',
        etag: value.etag,
        life_planner: hydratePlannerSettings(value.life_planner),
    };
}

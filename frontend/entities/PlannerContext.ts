import type { ScheduleBlock } from './ScheduleBlock';

export type LifePlannerTaskState = 'open' | 'waiting' | 'done' | 'cancelled';
export interface PlannerContextTask {
    uid: string;
    name: string;
    state: LifePlannerTaskState;
    priority: number | null;
    due_date: string | null;
    defer_until: string | null;
    estimated_minutes: number | null;
    archived_at: string | null;
    completed_at: string | null;
    parent_task_uid: string | null;
    project_uid: string | null;
    goal_uid: string | null;
    area_uid: string | null;
    project_inherited_from_task_uid: string | null;
    goal_inherited_from_task_uid: string | null;
    area_inherited_from_task_uid: string | null;
    tag_names: string[];
    planner_revision: number;
    etag: string;
    tags: Array<{ uid: string; name: string }>;
    scheduling_eligible: boolean;
    recurrence_type?: string;
    recurrence_interval?: number | null;
    completion_based?: boolean;
    recurrence_conversion_required?: boolean;
}
export interface PlannerAreaScope {
    uid: string;
    name: string;
    description: string | null;
    color: string | null;
    archived_at: string | null;
    scope_etag: string;
}
export interface PlannerGoalScope {
    uid: string;
    title: string;
    why: string | null;
    horizon: 'season' | 'year';
    strategy_horizon_years: 1 | 3 | 5 | null;
    target_date: string | null;
    area_uid: string | null;
    color: string | null;
    status: string;
    archived_at: string | null;
    scope_etag: string;
}
export interface PlannerProjectScope {
    uid: string;
    name: string;
    description: string | null;
    priority: number | null;
    due_date_at: string | null;
    area_uid: string | null;
    goal_uid: string | null;
    color: string | null;
    status: string;
    archived_at: string | null;
    scope_etag: string;
}
export interface PlannerAgreement {
    uid: string;
    content: string;
    etag: string;
}
export type PlannerWeekday =
    | 'mon'
    | 'tue'
    | 'wed'
    | 'thu'
    | 'fri'
    | 'sat'
    | 'sun';
export interface RhythmWindow {
    weekday: PlannerWeekday;
    start_local: string;
    end_local: string;
    primary_area_uid: string;
}
export interface TodayOverrideInput {
    local_date: string;
    windows: Array<[string, string]>;
    max_load_minutes: number;
    rhythm_override?: RhythmWindow[];
}
export interface TodayOverride extends TodayOverrideInput {
    confirmed_at?: string;
}
export interface DatedMode {
    scope: 'dated_mode';
    starts_on: string;
    ends_on: string;
    rhythm_override: RhythmWindow[];
}
export interface PlannerSettings {
    agreements_note_uid: string | null;
    weekly_availability: Record<
        'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun',
        Array<[string, string]>
    >;
    default_max_load_minutes: number;
    today_override: TodayOverride | null;
    weekly_rhythm: RhythmWindow[];
    active_mode: DatedMode | null;
    area_balance_targets: Record<
        string,
        {
            min_minutes_per_week?: number;
            target_min_minutes_per_week?: number;
            target_max_minutes_per_week?: number;
            max_minutes_per_week?: number;
            min_sessions_per_week?: number;
        }
    >;
    goal_cadences: Record<
        string,
        { min_sessions_per_week?: number; target_minutes_per_week?: number }
    >;
}
export interface PlannerContextSettings {
    timezone: string;
    first_day_of_week?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
    life_planner: PlannerSettings;
    etag: string;
}
export interface VirtualContainer {
    type: 'virtual_rhythm';
    local_date: string;
    start_at: string;
    end_at: string;
    primary_area_uid: string;
}
export interface PlannerBalanceCredit {
    planned_minutes: number;
    session_local_dates: string[];
}
export interface PlannerBalanceWeek {
    week_start_local_date: string;
    week_end_local_date: string;
    areas: Record<string, PlannerBalanceCredit>;
    goals: Record<string, PlannerBalanceCredit>;
}
export interface PlannerBalance {
    weeks: PlannerBalanceWeek[];
}
export interface DueReminder {
    task_uid: string;
    local_date: string;
    recurring: boolean;
    payment: boolean;
    lead_days: number;
}
export interface PaymentDeadline {
    task_uid: string;
    area_uid: string | null;
    title: string;
    local_date: string;
    recurring: boolean;
    paid: boolean;
}
export interface PlannerContextEnvelope {
    backlog_paged?: boolean;
    backlog_page?: {
        uids: string[];
        free_uids: string[];
        next_cursor: number | null;
    };
    // Joined only for explicit library/editor reads. Never part of a write seal.
    availableBacklog?: string[];
    contract_version: 1;
    from: string;
    to: string;
    context_etag: string;
    tasks: PlannerContextTask[];
    blocks: ScheduleBlock[];
    payment_deadlines?: PaymentDeadline[];
    due_reminders?: DueReminder[];
    virtual_containers: VirtualContainer[];
    areas: PlannerAreaScope[];
    goals: PlannerGoalScope[];
    projects: PlannerProjectScope[];
    settings: PlannerContextSettings;
    agreement: PlannerAgreement | null;
    balance: PlannerBalance;
    warnings: Array<{ code: string; task_uid: string }>;
    etag: string;
}
export type ContextSeal = Pick<
    PlannerContextEnvelope,
    'from' | 'to' | 'context_etag'
>;

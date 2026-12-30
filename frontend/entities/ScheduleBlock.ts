export type ScheduleBlockKind = 'task' | 'fixed_event' | 'rest';
export type ScheduleBlockState = 'scheduled' | 'cancelled';
export type ScheduleBlockLockPolicy = 'flexible' | 'protected' | 'locked';
export type ScheduleBlockOutcome = 'done' | 'not_done' | null;
export interface PlannerBlockTaskProjection {
    uid: string;
    name: string;
    state: 'open' | 'waiting' | 'done' | 'cancelled';
    archived_at: string | null;
    project_uid: string | null;
    project_inherited_from_task_uid: string | null;
    goal_uid: string | null;
    goal_inherited_from_task_uid: string | null;
    area_uid: string | null;
    area_inherited_from_task_uid: string | null;
}

export interface ScheduleBlock {
    uid: string;
    /** Every scheduled interval is anchored to a real native Task, including rest and fixed-event blocks. */
    task_uid: string;
    task: PlannerBlockTaskProjection;
    kind: ScheduleBlockKind;
    start_at: string;
    end_at: string;
    state: ScheduleBlockState;
    lock_policy: ScheduleBlockLockPolicy;
    notification_mode: 'default' | 'muted';
    notification_lead_minutes?: number | null;
    notification_at?: string | null;
    outcome: ScheduleBlockOutcome;
    version: number;
}

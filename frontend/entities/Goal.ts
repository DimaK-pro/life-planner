import { Area } from './Area';
import { Task } from './Task';
import { Project } from './Project';

export type GoalHorizon = 'season' | 'year';
export type GoalStatus = 'active' | 'achieved' | 'paused' | 'dropped';

export interface Goal {
    id?: number;
    uid?: string;
    area_id?: number | null;
    area_uid?: string | null;
    scope_etag?: string;
    archived_at?: string | null;
    user_id?: number;
    title: string;
    why?: string | null;
    horizon: GoalHorizon;
    target_date?: string | null;
    strategy_horizon_years?: 1 | 3 | 5 | null;
    status: GoalStatus;
    color?: string;
    created_at?: string;
    updated_at?: string;
    Area?: Area | null;
    Tasks?: Task[];
    Projects?: Project[];
}

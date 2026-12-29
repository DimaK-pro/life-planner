export interface Area {
    id?: number;
    uid?: string;
    scope_etag?: string;
    archived_at?: string | null;
    name: string;
    description?: string;
    active?: boolean;
    color?: string;
    projects_count?: number;
    goals_count?: number;
    tasks_count?: number;
}

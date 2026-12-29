import { getApiPath } from '../config/paths';
import { Task } from '../entities/Task';

export interface HabitCompletion {
    id: number;
    task_id: number;
    completed_at: string;
    original_due_date: string;
    skipped: boolean;
    created_at: string;
    updated_at: string;
}

export async function fetchHabits(): Promise<Task[]> {
    const response = await fetch(getApiPath('habits'), {
        credentials: 'include',
    });
    if (!response.ok) throw new Error('Failed to fetch habits');
    const data = await response.json();
    return data.habits;
}

export async function createHabit(habitData: Partial<Task>): Promise<Task> {
    void habitData;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
}

export async function logHabitCompletion(
    habitUid: string,
    completedAt?: Date
): Promise<{ task: Task; completion: HabitCompletion }> {
    void habitUid;
    void completedAt;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
}

export async function fetchHabitStats(
    habitUid: string,
    startDate?: Date,
    endDate?: Date
) {
    const params = new URLSearchParams();
    if (startDate) params.append('start_date', startDate.toISOString());
    if (endDate) params.append('end_date', endDate.toISOString());

    const response = await fetch(
        getApiPath(`habits/${habitUid}/stats?${params}`),
        {
            credentials: 'include',
        }
    );
    if (!response.ok) throw new Error('Failed to fetch stats');
    return response.json();
}

export async function updateHabit(
    habitUid: string,
    updates: Partial<Task>
): Promise<Task> {
    void habitUid;
    void updates;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
}

export async function deleteHabit(habitUid: string): Promise<void> {
    void habitUid;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
}

export async function fetchHabitCompletions(
    habitUid: string,
    startDate?: Date,
    endDate?: Date
): Promise<HabitCompletion[]> {
    const params = new URLSearchParams();
    if (startDate) params.append('start_date', startDate.toISOString());
    if (endDate) params.append('end_date', endDate.toISOString());

    const response = await fetch(
        getApiPath(`habits/${habitUid}/completions?${params}`),
        {
            credentials: 'include',
        }
    );
    if (!response.ok) throw new Error('Failed to fetch completions');
    const data = await response.json();
    return data.completions;
}

export async function deleteHabitCompletion(
    habitUid: string,
    completionId: number
): Promise<{ task: Task }> {
    void habitUid;
    void completionId;
    throw new Error('LIFE_PLANNER_NATIVE_WRITE_DISABLED');
}

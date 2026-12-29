import { TaskPreviewCancelled } from './taskMutationErrors';
export interface OptimisticTaskMutation<T> {
    displayed: T;
    optimistic: T;
    publish(value: T): void;
    commit(): Promise<T>;
    rehydrate(): Promise<void>;
    setNeedsReload?(value: boolean): void;
}
export async function runOptimisticTaskMutation<T>(
    step: OptimisticTaskMutation<T>
): Promise<T> {
    step.publish(step.optimistic);
    try {
        const canonical = await step.commit();
        step.publish(canonical);
        return canonical;
    } catch (error) {
        step.publish(step.displayed);
        if (error instanceof TaskPreviewCancelled) return step.displayed;
        try {
            await step.rehydrate();
            step.setNeedsReload?.(false);
        } catch {
            step.setNeedsReload?.(true);
        }
        throw error;
    }
}

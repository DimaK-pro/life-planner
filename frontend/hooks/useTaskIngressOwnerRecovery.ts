import { useCallback, useEffect, useRef, useState } from 'react';
import type { Task } from '../entities/Task';
import { getCurrentUser } from '../utils/userUtils';
import {
    reconcileTaskIngressOwnerFailure,
    reloadTaskIngressOwners,
    type TaskIngressOwnerRecoveryDeps,
    type TaskIngressRecoveryOutcome,
} from '../utils/taskPlannerAdapter';
export class TaskIngressReloadRequired extends Error {
    readonly taskUid: string;
    readonly cause: unknown;
    constructor(taskUid: string, cause: unknown) {
        super(
            `Task may have changed, but authoritative reload failed: ${cause instanceof Error ? cause.message : 'unknown error'}. Reload task state before trying again.`
        );
        this.name = 'TaskIngressReloadRequired';
        this.taskUid = taskUid;
        this.cause = cause;
    }
}
export interface TaskIngressOwnerDeps {
    fetchTask(uid: string, expectedOwnerUid?: string): Promise<Task>;
    reloadPlannerContext(): Promise<unknown>;
    reloadList(expectedOwnerUid?: string): Promise<void>;
    publish(task: Task): void;
}
export interface TaskIngressOwnerRecovery {
    disabled: boolean;
    reloadUid: string | null;
    recover(
        caught: unknown,
        taskUid: string
    ): Promise<TaskIngressRecoveryOutcome | null>;
    reload(): Promise<void>;
}
export function useTaskIngressOwnerRecovery(
    deps: TaskIngressOwnerDeps
): TaskIngressOwnerRecovery {
    const ownerUid = getCurrentUser()?.uid ?? null,
        latest = useRef(deps),
        mounted = useRef(true),
        [latch, setLatch] = useState<{
            ownerUid: string | null;
            taskUid: string;
        } | null>(null),
        reloadInFlight = useRef<{
            ownerUid: string | null;
            promise: Promise<void>;
        } | null>(null);
    latest.current = deps;
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const sameOwner = (owner: string | null) =>
        mounted.current && (getCurrentUser()?.uid ?? null) === owner;
    const capture = () => {
        const owner = getCurrentUser()?.uid ?? null,
            captured = latest.current,
            assertOwner = () => {
                if (!sameOwner(owner))
                    throw new Error('TASK_INGRESS_OWNER_CHANGED');
            };
        const read = async <T>(operation: () => Promise<T>) => {
            assertOwner();
            const value = await operation();
            assertOwner();
            return value;
        };
        const owners: TaskIngressOwnerRecoveryDeps = {
            fetchTask: (uid) =>
                read(() => captured.fetchTask(uid, owner ?? undefined)),
            reloadPlannerContext: () =>
                read(() => captured.reloadPlannerContext()),
            reloadList: () =>
                read(() => captured.reloadList(owner ?? undefined)),
            publish: (task) => {
                assertOwner();
                captured.publish(task);
            },
        };
        return { owner, owners };
    };
    const recover = useCallback(async (caught: unknown, taskUid: string) => {
        const { owner, owners } = capture();
        try {
            const outcome = await reconcileTaskIngressOwnerFailure(
                caught,
                taskUid,
                owners
            );
            if (outcome && sameOwner(owner)) setLatch(null);
            return outcome;
        } catch (reloadError) {
            if (sameOwner(owner)) setLatch({ ownerUid: owner, taskUid });
            throw new TaskIngressReloadRequired(taskUid, reloadError);
        }
    }, []);
    const reloadUid = latch?.ownerUid === ownerUid ? latch.taskUid : null;
    const reload = useCallback(() => {
        if (reloadInFlight.current?.ownerUid === ownerUid)
            return reloadInFlight.current.promise;
        if (!reloadUid)
            return Promise.reject(
                new Error('TASK_INGRESS_RELOAD_UID_REQUIRED')
            );
        const uid = reloadUid,
            { owner, owners } = capture(),
            attempt = (async () => {
                try {
                    await reloadTaskIngressOwners(uid, owners);
                    if (sameOwner(owner)) setLatch(null);
                } catch (caught) {
                    if (sameOwner(owner))
                        setLatch({ ownerUid: owner, taskUid: uid });
                    throw new TaskIngressReloadRequired(uid, caught);
                }
            })();
        reloadInFlight.current = { ownerUid: owner, promise: attempt };
        void attempt
            .finally(() => {
                if (reloadInFlight.current?.promise === attempt)
                    reloadInFlight.current = null;
            })
            .catch(() => undefined);
        return attempt;
    }, [reloadUid, ownerUid]);
    return { disabled: reloadUid !== null, reloadUid, recover, reload };
}

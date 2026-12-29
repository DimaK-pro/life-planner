import { runOptimisticTaskMutation } from '../optimisticTaskMutation';
import { TaskPreviewCancelled } from '../taskMutationErrors';
it('publishes optimistic state before an unresolved commit and rolls back before rehydrate', async () => {
    let reject!: (error: Error) => void, finishReload!: () => void;
    const order: string[] = [],
        commit = new Promise<never>((_, fail) => {
            reject = fail;
        }),
        reload = new Promise<void>((resolve) => {
            finishReload = resolve;
        }),
        pending = runOptimisticTaskMutation({
            displayed: 'old',
            optimistic: 'new',
            publish: (value) => order.push('publish:' + value),
            commit: () => commit,
            rehydrate: () => {
                order.push('rehydrate');
                return reload;
            },
        });
    expect(order).toEqual(['publish:new']);
    reject(new Error('failed'));
    await Promise.resolve();
    expect(order).toEqual(['publish:new', 'publish:old', 'rehydrate']);
    finishReload();
    await expect(pending).rejects.toThrow('failed');
});
it('locks mutation when authoritative rehydrate also fails', async () => {
    const lock = jest.fn();
    await expect(
        runOptimisticTaskMutation({
            displayed: 'old',
            optimistic: 'new',
            publish: jest.fn(),
            commit: async () => {
                throw new Error('conflict');
            },
            rehydrate: async () => {
                throw new Error('offline');
            },
            setNeedsReload: lock,
        })
    ).rejects.toThrow('conflict');
    expect(lock).toHaveBeenLastCalledWith(true);
});
it('settles typed Back after synchronous rollback without rehydrate or error latch', async () => {
    const order: string[] = [],
        rehydrate = jest.fn(),
        lock = jest.fn();
    await expect(
        runOptimisticTaskMutation({
            displayed: 'old',
            optimistic: 'new',
            publish: (value) => order.push('publish:' + value),
            commit: async () => {
                throw new TaskPreviewCancelled();
            },
            rehydrate,
            setNeedsReload: lock,
        })
    ).resolves.toBe('old');
    expect(order).toEqual(['publish:new', 'publish:old']);
    expect(rehydrate).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();
});

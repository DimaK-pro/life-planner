// Keep admission independent of React and service imports so every ingress can
// reject synchronously, including before a lazy adapter import has completed.
const scopeOwners = new Set<string>();
const taskSources = new Map<string, (ownerUid: string) => boolean>();

export const registerTaskMutationActivity = (
    name: string,
    active: (ownerUid: string) => boolean
): void => {
    taskSources.set(name, active);
};

export const assertScopeMutationIdle = (ownerUid: string): void => {
    if (scopeOwners.has(ownerUid))
        throw new Error('SCOPE_PREVIEW_ALREADY_OPEN');
};

export const claimScopeMutation = (ownerUid: string): void => {
    assertScopeMutationIdle(ownerUid);
    if ([...taskSources.values()].some((active) => active(ownerUid)))
        throw new Error('TASK_MUTATION_ALREADY_OPEN');
    scopeOwners.add(ownerUid);
};

export const releaseScopeMutation = (ownerUid: string): void => {
    scopeOwners.delete(ownerUid);
};

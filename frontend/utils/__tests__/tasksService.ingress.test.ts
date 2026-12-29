import { serialize, deserialize } from 'node:v8';
import { updateTask, toggleTaskCompletion } from '../tasksService';
import { submitLegacyTaskUpdate, submitTaskState } from '../taskPlannerAdapter';
jest.mock('../taskPlannerAdapter', () => ({
    submitLegacyTaskUpdate: jest.fn(),
    submitTaskState: jest.fn(),
}));
beforeAll(() => {
    globalThis.structuredClone = (value) => deserialize(serialize(value));
});
import { commitTaskIngress } from '../tasksService';
import { TaskPreviewCancelled } from '../taskMutationErrors';
import type { Task } from '../../entities/Task';
const UID = '00000000-0000-4000-8000-000000001016';
const task = (revision: number, name = 'Before'): Task =>
    ({
        uid: '00000000-0000-4000-8000-000000001016',
        name,
        status: 'open',
        completed_at: null,
        planner_revision: revision,
    }) as Task;
it('commits an equal displayed revision and publishes a strictly newer canonical row without a second write', async () => {
    const displayed = task(7),
        commit = jest.fn().mockResolvedValue(task(8, 'Saved'));
    await expect(
        commitTaskIngress(displayed, { ...displayed, name: 'Draft' }, commit)
    ).resolves.toMatchObject({ name: 'Saved', planner_revision: 8 });
    expect(commit).toHaveBeenCalledWith(
        displayed.uid,
        expect.objectContaining({ name: 'Draft', planner_revision: 7 }),
        displayed
    );
    commit.mockClear();
    await expect(
        commitTaskIngress(displayed, task(8, 'Already saved'), commit)
    ).resolves.toMatchObject({ name: 'Already saved', planner_revision: 8 });
    expect(commit).not.toHaveBeenCalled();
});
it('fails closed on missing, mismatched, or older displayed identity', async () => {
    const displayed = task(7),
        commit = jest.fn();
    await expect(
        commitTaskIngress(
            displayed,
            { ...displayed, planner_revision: 6 },
            commit
        )
    ).rejects.toThrow('STALE_DISPLAYED_TASK');
    await expect(
        commitTaskIngress(
            displayed,
            { ...displayed, uid: '00000000-0000-4000-8000-000000001017' },
            commit
        )
    ).rejects.toThrow('DISPLAYED_TASK_REVISION_REQUIRED');
    await expect(
        commitTaskIngress(
            { ...displayed, planner_revision: undefined } as Task,
            displayed,
            commit
        )
    ).rejects.toThrow('DISPLAYED_TASK_REVISION_REQUIRED');
    expect(commit).not.toHaveBeenCalled();
});
it('settles Back from an equal-revision terminal preview as a zero-publication no-op', async () => {
    const displayed = task(7),
        commit = jest.fn().mockRejectedValue(new TaskPreviewCancelled());
    await expect(
        commitTaskIngress(displayed, { ...displayed, status: 'done' }, commit)
    ).resolves.toBeNull();
    expect(commit).toHaveBeenCalledTimes(1);
});

it('captures the exact displayed row and draft before its first awaited boundary', async () => {
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
    );
    const displayed = {
            uid: UID,
            name: 'Before',
            planner_revision: 7,
            status: 'open',
            completed_at: null,
        } as Task,
        draft = { name: 'After' },
        submit = submitLegacyTaskUpdate as jest.Mock;
    submit.mockResolvedValue({
        ...displayed,
        name: 'After',
        planner_revision: 8,
    });
    const result = updateTask(UID, draft, displayed);
    displayed.planner_revision = 99;
    draft.name = 'Changed after dispatch';
    await result;
    expect(submit).toHaveBeenLastCalledWith(
        expect.objectContaining({ planner_revision: 7 }),
        { name: 'After' },
        'UTC'
    );
});
it('does not hand an owner A displayed write to owner B after an awaited import', async () => {
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
    );
    const submit = submitLegacyTaskUpdate as jest.Mock;
    submit.mockClear();
    const result = updateTask(UID, { name: 'After' }, {
        uid: UID,
        name: 'Before',
        planner_revision: 7,
        status: 'open',
        completed_at: null,
    } as Task);
    localStorage.setItem(
        'currentUser',
        JSON.stringify({ uid: 'owner-b', timezone: 'UTC' })
    );
    await expect(result).rejects.toThrow('TASK_MUTATION_OWNER_CHANGED');
    expect(submit).not.toHaveBeenCalled();
});
it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])(
    'rejects a non-incrementable displayed CAS %s before a service write',
    async (revision) => {
        localStorage.setItem(
            'currentUser',
            JSON.stringify({ uid: 'owner-a', timezone: 'UTC' })
        );
        (submitLegacyTaskUpdate as jest.Mock).mockClear();
        (submitTaskState as jest.Mock).mockClear();
        const displayed = {
            uid: UID,
            name: 'Before',
            planner_revision: revision,
            status: 'open',
            completed_at: null,
        } as Task;
        await expect(
            updateTask(UID, { name: 'After' }, displayed)
        ).rejects.toThrow('DISPLAYED_TASK_REVISION_REQUIRED');
        await expect(toggleTaskCompletion(UID, displayed)).rejects.toThrow(
            'DISPLAYED_TASK_REVISION_REQUIRED'
        );
        expect(submitLegacyTaskUpdate).not.toHaveBeenCalled();
        expect(submitTaskState).not.toHaveBeenCalled();
    }
);

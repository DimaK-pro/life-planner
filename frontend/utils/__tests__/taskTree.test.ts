import { projectNext } from '../../components/Project/useProjectMetrics';
import { recordLinks, links } from '../plannerFocus';
import { displayDeadline } from '../taskDeadline';
import type { Task } from '../../entities/Task';
import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import {
    flattenTasks,
    matchesProjectStatus,
    parentName,
    taskTree,
    withLinkedTasks,
} from '../taskTree';
import { taskDeadline } from '../taskDeadline';

function row(uid: string, parent?: string): Task {
    return {
        uid,
        name: uid,
        status: 'open',
        completed_at: null,
        planner_revision: 7,
        parent_task_uid: parent,
    };
}
const root = row('root'),
    a = row('a', 'root'),
    b = row('b', 'root'),
    child = row('child', 'a'),
    other = row('other');
const context = {
    tasks: [root, a, b, child, other].map((t) => ({
        ...t,
        state: 'open',
        project_uid: t === other ? 'another' : 'p',
    })),
} as unknown as PlannerContextEnvelope;

it('keeps canonical open tasks visible and counts nested children only once', () => {
    const source = { ...root, subtasks: [row('a'), row('b')] };
    const native = flattenTasks([source, a]);
    expect(native.map((t) => t.uid)).toEqual(['root', 'a', 'b']);
    expect(native[1].parent_task_uid).toBe('root');
    expect(native[1].planner_revision).toBe(7);
    expect(source.subtasks[0].parent_task_uid).toBeUndefined();
    expect(native.every((t) => matchesProjectStatus(t, 'active'))).toBe(true);
    expect(matchesProjectStatus({ ...a, status: 'cancelled' }, 'active')).toBe(
        false
    );
    expect(matchesProjectStatus({ ...a, status: 'done' }, 'completed')).toBe(
        true
    );
    expect(
        matchesProjectStatus({ ...a, archived_at: '2026-04-04' }, 'all')
    ).toBe(false);
    const rows = withLinkedTasks(native, context, 'p');
    expect(rows.map((t) => t.uid)).toEqual(['root', 'a', 'b', 'child']);
    expect(rows[3]).toMatchObject({
        status: 'open',
        planner_revision: 7,
        parent_task_uid: 'a',
    });
    expect(withLinkedTasks([root, other], context).length).toBe(5);
});
it('keeps sibling sort order and nests only visible tasks', () => {
    const list = [child, b, other, root, a];
    const tree = taskTree(list, context);
    expect(tree.map((t) => [t.task.uid, t.branch.depth])).toEqual([
        ['other', 0],
        ['root', 0],
        ['b', 1],
        ['a', 1],
        ['child', 2],
    ]);
    expect(tree[1].branch.count).toBe(2);
    expect(tree[2].branch.last).toBe(false);
    expect(tree[3].branch.last).toBe(true);
    expect(taskTree([a], context)[0].branch).toMatchObject({
        depth: 0,
        parent: 'root',
    });
    expect(taskTree(list, context, false).map((t) => t.task)).toEqual(list);
    expect(parentName(context, 'child')).toBe('a');
});
it('keeps cycles finite and handles legacy numeric ids without guessing from titles', () => {
    expect(taskTree([row('a', 'b'), row('b', 'a')], null)).toHaveLength(2);
    const legacy = taskTree(
        [{ ...row('a'), parent_task_id: 2 }, { ...root, id: 2 }, row('same')],
        null
    );
    expect(legacy.map((t) => t.branch.depth)).toEqual([0, 1, 0]);
});
it('keeps date-only deadlines local and uses the owner timezone for timed deadlines', () => {
    const now = Date.parse('2026-12-31T20:30:00Z');
    expect(taskDeadline('2026-12-31', 'Europe/Moscow', now)).toMatchObject({
        today: true,
        overdue: false,
        clock: '',
    });
    expect(
        taskDeadline('2026-12-31T19:15:00Z', 'Europe/Moscow', now)
    ).toMatchObject({ label: 'Сегодня', clock: '22:15', overdue: true });
    expect(
        taskDeadline('2026-12-31T21:15:00Z', 'Europe/Moscow', now)
    ).toMatchObject({ label: 'Завтра', clock: '00:15', overdue: false });
});

it('uses the owner clock only for a matching version and never suggests a blocked child ahead of its prerequisite', () => {
    const draft = row('draft', 'root'),
        polish = { ...row('polish', 'root'), due_date: '2026-12-31' };
    const input = [polish, draft, root];
    const c = {
        ...context,
        blocks: [],
        areas: [],
        projects: [],
        tasks: input.map((t) => ({
            ...t,
            state: 'open',
            priority: 0,
            due_date: t === polish ? '2026-12-31T19:15:00Z' : null,
        })),
        agreement: {
            content: recordLinks('', {
                ...links(),
                after: { polish: ['draft'] },
            }),
        },
    } as unknown as PlannerContextEnvelope;
    const now = Date.parse('2026-12-30T12:00Z');
    expect(displayDeadline(polish, c.tasks[0])).toBe('2026-12-31T19:15:00Z');
    expect(
        displayDeadline(polish, { ...c.tasks[0], planner_revision: 6 })
    ).toBe('2026-12-31');
    expect(projectNext(input, c, now)?.uid).toBe('draft');
    c.tasks[1].state = 'done';
    expect(projectNext(input, c, now)?.uid).toBe('polish');
});

const { randomUUID } = require('node:crypto');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
const { Task, Note } = require('../../../models');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
test('weekly reads omit undated inventory, while paging keeps scope, scheduling and owner boundaries', async () => {
    const owner = await createPlannerOwner();
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const read = (query = null) =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-07',
            query,
        });
    const pin = await createPlannerTask(owner, { name: 'Pin' });
    const dated = await createPlannerTask(owner, {
        due_date: new Date('2026-09-05T13:00:00Z'),
    });
    const other = await createPlannerOwner({
        email: 'other-catalog@example.com',
    });
    await createPlannerTask(other);
    await createPlannerTask(owner, { archived_at: new Date() });
    await createPlannerTask(owner, {
        status: Task.STATUS.DONE,
        completed_at: new Date(),
    });
    const book = await createPlannerTask(owner, {
        name: 'Book for the weekend',
        estimated_minutes: 15,
    });
    const later = await createPlannerTask(owner, { name: 'Later' });
    await createPlannerBlock(owner, later, {
        start_at: '2026-10-01T10:00:00.000Z',
        end_at: '2026-10-01T10:30:00.000Z',
    });
    await Task.bulkCreate(
        Array.from({ length: 420 }, (_, i) => ({
            name: 'Film ' + i,
            user_id: owner.id,
        }))
    );
    await expect(read()).rejects.toMatchObject({ code: 'CONTEXT_TOO_LARGE' });
    const note = await Note.create({
        title: 'Rules',
        user_id: owner.id,
        content:
            '<!-- lp-links-v1 ' +
            JSON.stringify({ pinned: [pin.uid], backlog: true }) +
            ' -->',
    });
    owner.ui_settings = { life_planner: { agreements_note_uid: note.uid } };
    await owner.save();
    expect((await read('backlog:0:10')).tasks).toHaveLength(0);
    expect((await read('backlog:0:15')).backlog_page.free_uids).toEqual([
        book.uid,
    ]);
    const week = await read();
    expect(week.tasks.map((t) => t.uid).sort()).toEqual(
        [pin.uid, dated.uid].sort()
    );
    let cursor = 0;
    const seen = new Set(),
        free = new Set();
    while (cursor !== null) {
        const page = await read('backlog:' + cursor);
        expect(page.tasks.length).toBeLessThanOrEqual(40);
        page.backlog_page.uids.forEach((uid) => seen.add(uid));
        page.backlog_page.free_uids.forEach((uid) => free.add(uid));
        cursor = page.backlog_page.next_cursor;
    }
    expect(seen.size).toBe(423);
    expect(free.size).toBe(421);
    expect(free.has(later.uid)).toBe(false);
    expect(free.has(book.uid)).toBe(true);
    expect((await read('Book for')).tasks[0].uid).toBe(book.uid);
    const base = {
        contract_version: 1,
        context_from: week.from,
        context_to: week.to,
        context_etag: week.context_etag,
        operations: [
            {
                type: 'block_create',
                uid: randomUUID(),
                task_uid: book.uid,
                kind: 'task',
                start_at: '2026-09-02T10:00:00.000Z',
                end_at: '2026-09-02T10:15:00.000Z',
                lock_policy: 'flexible',
                notification_mode: 'default',
                expected_absent: true,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: randomUUID(),
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    expect(
        await Task.count({ where: { user_id: owner.id, name: book.name } })
    ).toBe(1);
    expect((await read()).blocks[0].task_uid).toBe(book.uid);
    expect((await read()).tasks.map((t) => t.uid)).toContain(book.uid);
    expect((await read('backlog:0')).backlog_page.free_uids).not.toContain(
        book.uid
    );
}, 30000);

'use strict';

const { randomUUID } = require('node:crypto');
const { fromZonedTime } = require('date-fns-tz');
const { RecurringCompletion, Tag, Task } = require('../../../models');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
const {
    createPlannerOwner,
    createPlannerTask,
} = require('../../helpers/plannerTestUtils');

async function fixture(timezone = 'Europe/Moscow') {
    const owner = await createPlannerOwner({ uid: randomUUID(), timezone });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: timezone,
        apiTokenId: null,
    };
    const instant = (day) => fromZonedTime(day + 'T00:00:00', timezone);
    const tags = new Map();
    return {
        read: (from, to = from) => getPlannerContext({ actor, from, to }),
        create: async (day, names, options = {}) => {
            const task = await createPlannerTask(owner, {
                uid: randomUUID(),
                due_date: instant(day),
                ...options,
            });
            for (const name of names) {
                if (!tags.has(name))
                    tags.set(
                        name,
                        await Tag.create({ name, user_id: owner.id })
                    );
                await task.addTag(tags.get(name));
            }
            return task;
        },
        mark: (task, day, skipped = false) =>
            RecurringCompletion.create({
                task_id: task.id,
                original_due_date: instant(day),
                completed_at: instant(day),
                skipped,
            }),
    };
}

const monthly = (day, interval = 1) => ({
    recurrence_type: 'monthly',
    recurrence_interval: interval,
    recurrence_month_day: day,
    completion_based: false,
});

test('default context stays unchanged for ordinary tasks, unknown tags and undated tasks', async () => {
    const { read, create } = await fixture();
    await create('2026-01-01', [], monthly(1));
    await create('2026-01-01', ['lp-show-366d', 'lp-show-01d', 'lp-show--1d']);
    await create('2026-01-01', ['lp-show-7d'], { due_date: null });
    const result = await read('2026-01-01');
    expect(result).not.toHaveProperty('due_reminders');
    expect(result).not.toHaveProperty('payment_deadlines');
});

test('a payment enters the daily context 14 local days before the deadline, independently of the visible calendar', async () => {
    const { create, mark, read } = await fixture();
    const task = await create('2026-12-28', ['payment'], monthly(28));
    const before = await read('2026-12-13', '2026-12-31');
    expect(before.due_reminders).toEqual([]);
    expect(before.payment_deadlines).toHaveLength(1);
    const open = await read('2026-12-14');
    expect(open.payment_deadlines).toBeUndefined();
    expect(open.due_reminders).toEqual([
        {
            task_uid: task.uid,
            local_date: '2026-12-28',
            recurring: true,
            payment: true,
            lead_days: 14,
        },
    ]);
    await mark(task, '2026-12-28');
    const closed = await read('2026-12-14');
    expect(closed.context_etag).not.toBe(open.context_etag);
    expect(closed.due_reminders).toEqual([]);
    expect((await read('2027-01-13')).due_reminders).toEqual([]);
    expect((await read('2027-01-14')).due_reminders[0].local_date).toBe(
        '2027-01-28'
    );
});

test('a long-standing quarterly obligation keeps the oldest outstanding deadline, even when a later date is closed', async () => {
    const { create, mark, read } = await fixture();
    const task = await create('2023-08-31', ['lp-show-7d'], monthly(31, 3));
    await mark(task, '2023-08-31');
    await mark(task, '2023-11-30', true);
    await mark(task, '2024-05-31');
    const result = await read('2026-12-28');
    expect(result.payment_deadlines).toBeUndefined();
    expect(result.due_reminders).toEqual([
        {
            task_uid: task.uid,
            local_date: '2024-02-29',
            recurring: true,
            payment: false,
            lead_days: 7,
        },
    ]);
    await mark(task, '2024-02-29');
    expect((await read('2026-12-28')).due_reminders[0].local_date).toBe(
        '2024-08-31'
    );
});

test('an explicit lead overrides the payment default, honors local dates over DST and works for a single task', async () => {
    const { create, read } = await fixture('America/New_York');
    const payment = await create('2026-03-10', ['payment', 'lp-show-0d']);
    const other = await create('2026-03-11', ['lp-show-3d', 'lp-show-1d']);
    await create('2026-03-09', ['lp-show-366d']);
    await create('2026-03-09', [], monthly(9));
    expect((await read('2026-03-07')).due_reminders).toEqual([]);
    const open = await read('2026-03-08');
    expect(open.due_reminders).toEqual([
        {
            task_uid: other.uid,
            local_date: '2026-03-11',
            recurring: false,
            payment: false,
            lead_days: 3,
        },
    ]);
    expect(
        (await read('2026-03-10')).due_reminders.map((row) => row.task_uid)
    ).toEqual([payment.uid, other.uid]);
});

test('sparse half-yearly dates survive an annual boundary, ended, inactive and legacy series do not surface', async () => {
    const { create, mark, read } = await fixture();
    const task = await create('2025-01-28', ['lp-show-365d'], monthly(28, 6));
    for (const date of ['2025-01-28', '2025-07-28', '2026-01-28'])
        await mark(task, date);
    for (const fields of [
        {
            status: Task.STATUS.DONE,
            completed_at: new Date('2025-01-02T00:00:00Z'),
        },
        { status: Task.STATUS.CANCELLED },
        { archived_at: new Date('2025-01-02T00:00:00Z') },
        { completion_based: true },
    ])
        await create('2025-01-01', ['payment'], { ...monthly(1), ...fields });
    const ended = await create('2025-01-01', ['payment'], {
        ...monthly(1),
        recurrence_end_date: new Date('2025-01-05T00:00:00Z'),
    });
    await mark(ended, '2025-01-01');
    expect((await read('2026-01-29')).due_reminders).toEqual([
        {
            task_uid: task.uid,
            local_date: '2026-07-28',
            recurring: true,
            payment: false,
            lead_days: 365,
        },
    ]);
});

'use strict';

const { Op, where, fn, col } = require('sequelize');
const { fromZonedTime } = require('date-fns-tz');
const { InboxItem, RecurringCompletion, Task } = require('../../../models');
const { PlannerError } = require('../domain/errors');
const { enumerateOccurrenceLocalDates } = require('../domain/recurrence');

async function occurrenceFacts({
    actor,
    uid,
    date,
    expectedRevision,
    transaction,
}) {
    const task = await Task.findOne({
        where: { user_id: actor.userId, uid, habit_mode: false },
        transaction,
    });
    if (!task) throw new PlannerError(404, 'TASK_NOT_FOUND');
    if (task.planner_revision !== expectedRevision)
        throw new PlannerError(409, 'PRECONDITION_CHANGED');
    const timezone = actor.ownerTimeZone;
    if (
        task.archived_at ||
        [Task.STATUS.DONE, Task.STATUS.CANCELLED].includes(task.status) ||
        task.completion_based ||
        !task.due_date ||
        !task.recurrence_type ||
        task.recurrence_type === 'none' ||
        !enumerateOccurrenceLocalDates({ task, from: date, to: date, timezone })
            .length
    )
        throw new PlannerError(422, 'INVALID_RECURRENCE_OCCURRENCE');

    const dayStart = fromZonedTime(`${date}T00:00:00`, timezone);
    const nextDate = new Date(`${date}T12:00:00.000Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    const dayEnd = fromZonedTime(
        `${nextDate.toISOString().slice(0, 10)}T00:00:00`,
        timezone
    );
    const records = await RecurringCompletion.findAll({
        where: {
            task_id: task.id,
            original_due_date: { [Op.gte]: dayStart, [Op.lt]: dayEnd },
        },
        order: [['id', 'ASC']],
        transaction,
    });
    return { task, dayStart, records };
}

async function previewOccurrenceComplete({ actor, operation, transaction }) {
    const date = operation.occurrence_local_date;
    const { records } = await occurrenceFacts({
        actor,
        uid: operation.task_uid,
        date,
        expectedRevision: operation.expected_revision,
        transaction,
    });
    if (records.some((record) => !record.skipped)) return null;
    return {
        type: operation.type,
        target_type: 'recurring_occurrence',
        uid: operation.task_uid,
        expected_revision: operation.expected_revision,
        before: { local_date: date, completed: false },
        after: { local_date: date, completed: true },
    };
}

async function applyOccurrenceComplete({
    actor,
    effect,
    transaction,
    transactionNowMs,
}) {
    const { task, dayStart, records } = await occurrenceFacts({
        actor,
        uid: effect.uid,
        date: effect.after.local_date,
        expectedRevision: effect.expected_revision,
        transaction,
    });
    if (records.some((record) => !record.skipped)) return effect;
    const completed = {
        completed_at: new Date(transactionNowMs),
        skipped: false,
    };
    // Planner apply holds a SQLite IMMEDIATE transaction around this read/write.
    if (records.length) await records[0].update(completed, { transaction });
    else
        await RecurringCompletion.create(
            {
                ...completed,
                task_id: task.id,
                original_due_date: dayStart,
            },
            { transaction }
        );
    return effect;
}

async function previewInboxCapture({ actor, operation, transaction }) {
    const row = await InboxItem.findOne({
        where: { uid: operation.uid, user_id: actor.userId },
        transaction,
    });
    if (row) {
        if (row.content === operation.content && row.title === operation.title)
            return null;
        throw new PlannerError(409, 'INBOX_UID_EXISTS');
    }
    return {
        type: 'inbox_capture',
        target_type: 'inbox_item',
        uid: operation.uid,
        before: null,
        after: { title: operation.title, content: operation.content },
    };
}

async function applyInboxCapture({ actor, effect, transaction }) {
    await InboxItem.create(
        {
            uid: effect.uid,
            user_id: actor.userId,
            source: 'manual',
            title: effect.after.title,
            content: effect.after.content,
        },
        { transaction }
    );
    return effect;
}

async function findInboxItems({ actor, query, transaction }) {
    const matches = await InboxItem.findAll({
        where: {
            user_id: actor.userId,
            status: 'added',
            [Op.or]: [
                { uid: query },
                where(
                    fn('instr', fn('lower', col('title')), query.toLowerCase()),
                    { [Op.gt]: 0 }
                ),
            ],
        },
        order: [
            ['created_at', 'DESC'],
            ['uid', 'ASC'],
        ],
        attributes: ['uid', 'title', 'content'],
        limit: 20,
        transaction,
    });
    return Array.from(matches, (row) => ({
        uid: row.uid,
        title: row.title,
        content: Array.from(row.content).slice(0, 1000).join(''),
    }));
}

module.exports = {
    previewOccurrenceComplete,
    applyOccurrenceComplete,
    previewInboxCapture,
    applyInboxCapture,
    findInboxItems,
};

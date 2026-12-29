'use strict';

const { Op } = require('sequelize');

// The same short title can be visible on a locked screen. Never include the
// task's notes, hierarchy, links, or any of the planner's private context.
function reminderTitle(name) {
    const clean = String(name || '')
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
        .trim();
    if (!clean) return 'Life Planner';
    const chars = Array.from(clean);
    let short = '';
    for (const char of chars) {
        if (short.length + char.length > 78) return short.trimEnd() + '…';
        short += char;
    }
    return short;
}

async function taskNamesByBlock(blocks, Task, transaction) {
    const owners = new Map();
    for (const row of blocks) {
        if (!row.task_id) continue;
        if (!owners.has(row.user_id)) owners.set(row.user_id, new Set());
        owners.get(row.user_id).add(row.task_id);
    }
    const names = new Map();
    if (!owners.size) return names;
    const tasks = await Task.findAll({
        attributes: ['user_id', 'id', 'name'],
        where: {
            [Op.or]: Array.from(owners, ([user_id, ids]) => ({
                user_id,
                id: { [Op.in]: [...ids] },
            })),
        },
        transaction,
        raw: true,
    });
    for (const task of tasks)
        names.set(task.user_id + ':' + task.id, reminderTitle(task.name));
    return new Map(
        blocks.map((row) => [
            row.uid,
            names.get(row.user_id + ':' + row.task_id),
        ])
    );
}

// Resolve legacy placeholders for the signed-in owner on read. Leave stored
// history and delivery receipts intact, even when the task was removed.
async function enrichPastReminders(result, userId, { ScheduleBlock, Task }) {
    const legacy = result.notifications.filter(
        (n) =>
            n.type === 'reminder' &&
            n.title === 'Scheduled block reminder' &&
            typeof n.data?.block_uid === 'string'
    );
    if (!legacy.length) return result;
    const blocks = await ScheduleBlock.findAll({
        attributes: ['uid', 'user_id', 'task_id'],
        where: {
            user_id: userId,
            uid: { [Op.in]: legacy.map((n) => n.data.block_uid) },
        },
        raw: true,
    });
    const names = await taskNamesByBlock(blocks, Task);
    return {
        ...result,
        notifications: result.notifications.map((n) => {
            if (!legacy.includes(n)) return n;
            const title = names.get(n.data.block_uid) || 'Life Planner';
            return {
                ...n.toJSON(),
                title,
                message: n.data.local_start || '',
                data: { ...n.data, title },
            };
        }),
    };
}

module.exports = { reminderTitle, taskNamesByBlock, enrichPastReminders };

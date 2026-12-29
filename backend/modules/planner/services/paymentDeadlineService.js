'use strict';

const { Op } = require('sequelize');
const { formatInTimeZone } = require('date-fns-tz');
const { RecurringCompletion } = require('../../../models');
const { enumerateOccurrenceLocalDates } = require('../domain/recurrence');
const { PlannerError } = require('../domain/errors');

function isPaymentTask(task) {
    return (task.Tags ?? []).some(
        ({ name }) => name.toLowerCase() === 'payment'
    );
}

function reminderLeadDays(task, payment) {
    let lead = null;
    for (const { name } of task.Tags ?? []) {
        const match = /^lp-show-(0|[1-9]\d{0,2})d$/i.exec(name);
        if (match && Number(match[1]) <= 365)
            lead = Math.max(lead ?? 0, Number(match[1]));
    }
    return lead ?? (payment ? 14 : null);
}

// Local date arithmetic only. A change to daylight saving time must never
// move the first day on which an obligation is shown.
function plusDays(date, count) {
    const day = new Date(date + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + count);
    return day.getUTCFullYear() > 9999
        ? '9999-12-31'
        : day.toISOString().slice(0, 10);
}

function firstOutstandingDate(task, due, horizon, timezone, history) {
    const end = task.recurrence_end_date
        ? formatInTimeZone(task.recurrence_end_date, timezone, 'yyyy-MM-dd')
        : horizon;
    const through = end < horizon ? end : horizon;
    // Enumerate from the anchor, not from an arbitrary lookback cutoff.
    // Each supported series has an interval of at most 24 months. Stop at
    // the first gap in the recorded history, even for an old daily series.
    let from = due;
    while (from <= through) {
        const limit = plusDays(from, 365);
        const to = limit < through ? limit : through;
        const dates = enumerateOccurrenceLocalDates({
            task,
            from,
            to,
            timezone,
        });
        const open = dates.find((date) => !history?.has(date));
        if (open) return open;
        if (to === through) break;
        from = plusDays(to, 1);
    }
    return null;
}

const byDeadline = (a, b) =>
    a.local_date.localeCompare(b.local_date) ||
    a.task_uid.localeCompare(b.task_uid);

async function listTaskDeadlines({
    tasks,
    rawTasks,
    from,
    to,
    timezone,
    transaction,
    areaUid,
}) {
    const tasksByUid = new Map(tasks.map((task) => [task.uid, task]));
    const eligible = [];
    for (const task of rawTasks) {
        const projected = tasksByUid.get(task.uid);
        if (
            !projected ||
            (areaUid && projected.area_uid !== areaUid) ||
            projected.archived_at !== null ||
            projected.state === 'cancelled' ||
            !task.due_date
        )
            continue;
        const payment = isPaymentTask(task);
        const lead = reminderLeadDays(task, payment);
        if (lead === null) continue;
        const recurring = Boolean(
            task.recurrence_type && task.recurrence_type !== 'none'
        );
        if (recurring && (task.completion_based || projected.state === 'done'))
            continue;
        eligible.push({ task, projected, payment, lead, recurring });
    }
    const series = eligible.filter(({ recurring }) => recurring);
    const history =
        series.length === 0
            ? []
            : await RecurringCompletion.findAll({
                  where: {
                      task_id: { [Op.in]: series.map(({ task }) => task.id) },
                  },
                  attributes: ['task_id', 'original_due_date', 'skipped'],
                  transaction,
              });
    // One history query serves both projections. A skipped date is settled,
    // but is never displayed as a paid invoice.
    const byTask = new Map();
    for (const row of history) {
        const date = formatInTimeZone(
            row.original_due_date,
            timezone,
            'yyyy-MM-dd'
        );
        if (!byTask.has(row.task_id)) byTask.set(row.task_id, new Map());
        const dates = byTask.get(row.task_id);
        dates.set(date, dates.get(date) || !row.skipped);
    }
    const paymentDeadlines = [];
    const dueReminders = [];
    for (const { task, projected, payment, lead, recurring } of eligible) {
        const due = formatInTimeZone(task.due_date, timezone, 'yyyy-MM-dd');
        const history = byTask.get(task.id);
        const done = projected.state === 'done';
        try {
            const horizon = plusDays(from, lead);
            if (!done && due <= horizon) {
                const next = recurring
                    ? firstOutstandingDate(
                          task,
                          due,
                          horizon,
                          timezone,
                          history
                      )
                    : due;
                if (next)
                    dueReminders.push({
                        task_uid: task.uid,
                        local_date: next,
                        recurring,
                        payment,
                        lead_days: lead,
                    });
            }
            if (!payment) continue;
            const dates = recurring
                ? enumerateOccurrenceLocalDates({ task, from, to, timezone })
                : [due].filter(
                      (date) =>
                          date <= to && (date >= from || (areaUid && !done))
                  );
            for (const localDate of dates)
                paymentDeadlines.push({
                    task_uid: task.uid,
                    area_uid: projected.area_uid,
                    title: projected.name,
                    local_date: localDate,
                    recurring,
                    paid: recurring ? history?.get(localDate) === true : done,
                });
        } catch (error) {
            if (!(error instanceof PlannerError) || error.status !== 422)
                throw error;
        }
    }
    return {
        paymentDeadlines: paymentDeadlines.sort(byDeadline),
        // An empty array confirms the active series was evaluated. Older
        // clients/servers omit this field and must keep the original row.
        dueReminders: eligible.some(
            ({ projected }) => projected.state !== 'done'
        )
            ? dueReminders.sort(byDeadline)
            : undefined,
    };
}

module.exports = { isPaymentTask, listTaskDeadlines };

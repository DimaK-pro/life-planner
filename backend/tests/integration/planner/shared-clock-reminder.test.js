'use strict';

const { randomUUID } = require('node:crypto');
const { formatInTimeZone } = require('date-fns-tz');
const {
    sequelize,
    ScheduleBlock,
    Task,
    Notification,
    Action,
} = require('../../../models');
const { createPlannerOwner } = require('../../helpers/plannerTestUtils');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
const {
    createReminderRepository,
} = require('../../../modules/planner/reminders/reminderRepository');
const {
    runReminderTick,
} = require('../../../modules/planner/reminders/reminderWorker');
const {
    withImmediateTransaction,
} = require('../../../modules/planner/domain/clock');

const FIXED = '2026-09-07T07:00:00.000Z';
const START = '2026-09-07T07:10:00.000Z';
let originalPin;
let owner;
let actor;
let deliveries;
let reminders;

beforeEach(async () => {
    originalPin = process.env.LIFE_PLANNER_TEST_NOW;
    process.env.LIFE_PLANNER_TEST_NOW = FIXED;
    owner = await createPlannerOwner();
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    deliveries = [];
    reminders = createReminderRepository({
        ScheduleBlock,
        Notification,
        Action,
        subscriptions: {
            sealedCurrentActiveSnapshot: async () => [
                {
                    uid: randomUUID(),
                    version: 1,
                    subscription: {
                        endpoint: 'https://push.example.test/shared-clock',
                    },
                },
            ],
            revokeIfVersion: async () => false,
        },
        ownerLocalStart: async (_ownerId, startAt) =>
            formatInTimeZone(
                startAt,
                owner.timezone,
                "yyyy-MM-dd'T'HH:mm:ssXXX"
            ),
    });
});

afterEach(() => {
    if (originalPin === undefined) delete process.env.LIFE_PLANNER_TEST_NOW;
    else process.env.LIFE_PLANNER_TEST_NOW = originalPin;
});

async function createBlockThroughPlanner(overrides = {}) {
    const context = await getPlannerContext({
        actor,
        from: '2026-09-07',
        to: '2026-09-07',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    const taskUid = randomUUID();
    const blockUid = randomUUID();
    const envelope = {
        contract_version: 1,
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
        operations: [
            {
                type: 'task_create',
                uid: taskUid,
                expected_absent: true,
                name: 'Shared-clock reminder',
                estimated_minutes: 45,
            },
            {
                type: 'block_create',
                uid: blockUid,
                task_uid: taskUid,
                kind: 'task',
                start_at: START,
                end_at: '2026-09-07T07:55:00.000Z',
                lock_policy: 'flexible',
                notification_mode: 'default',
                expected_absent: true,
                ...overrides,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope });
    await applyPlannerChanges({
        actor,
        envelope: {
            ...envelope,
            request_id: randomUUID(),
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    return ScheduleBlock.findOne({
        where: { uid: blockUid, user_id: owner.id },
    });
}

function tick() {
    return runReminderTick({
        sequelize,
        reminders,
        webPushEnabled: true,
        createAttemptId: randomUUID,
        provider: {
            send: async (_subscription, payload) => {
                deliveries.push(payload);
                return { statusCode: 201 };
            },
        },
    });
}

const reminderActions = () =>
    Action.findAll({
        where: {
            actor_user_id: owner.id,
            resource_type: 'schedule_block_reminder',
        },
    });
const reminderNotifications = () =>
    Notification.findAll({
        where: { user_id: owner.id, type: 'reminder' },
    });

test.each([120, 1440, 2880])(
    'sends a %i minute advance push once and skips the default tick',
    async (minutes) => {
        const start = '2026-09-10T16:00:00.000Z';
        const row = await createBlockThroughPlanner({
            start_at: start,
            end_at: '2026-09-10T17:00:00.000Z',
            notification_lead_minutes: minutes,
        });
        const due = Date.parse(start) - minutes * 60000;
        expect(row.reminder_due_at.getTime()).toBe(due);
        for (const [at, attempted] of [
            [due - 1, 0],
            [due, 1],
            [due + 1000, 0],
            [Date.parse(start) - 600000, 0],
        ]) {
            process.env.LIFE_PLANNER_TEST_NOW = new Date(at).toISOString();
            expect(await tick()).toEqual({ attempted });
        }
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0].local_start).toBe('2026-09-10T19:00:00+03:00');
        expect(await reminderNotifications()).toHaveLength(1);
    }
);

test('past requested reminder fails before writing either the task or the block', async () => {
    await expect(
        createBlockThroughPlanner({ notification_lead_minutes: 120 })
    ).rejects.toMatchObject({ code: 'NOTIFICATION_TIME_PASSED' });
    expect(await ScheduleBlock.count()).toBe(0);
    expect(await Task.count()).toBe(0);
});

test('legacy bell titles resolve for their owner only without changing history', async () => {
    const {
        enrichPastReminders,
        reminderTitle,
    } = require('../../../modules/planner/reminders/reminderText');
    await createBlockThroughPlanner();
    await tick();
    const [notice] = await reminderNotifications();
    expect(notice.title).toBe('Shared-clock reminder');
    await notice.update({
        title: 'Scheduled block reminder',
        message: 'A scheduled block starts soon.',
    });
    const read = async (id) => {
        const result = await enrichPastReminders(
            { notifications: [notice] },
            id,
            { ScheduleBlock, Task }
        );
        return result.notifications[0];
    };
    expect((await read(owner.id)).title).toBe('Shared-clock reminder');
    expect((await read(owner.id + 1)).title).toBe('Life Planner');
    expect((await notice.reload()).title).toBe('Scheduled block reminder');
    expect(reminderTitle(' One\n two\u202e ')).toBe('One two');
    expect(reminderTitle('🎈'.repeat(45))).toBe('🎈'.repeat(39) + '…');
});

test('real preview/apply qualifies the exact 600000ms boundary and the default-clock worker sends once', async () => {
    const row = await createBlockThroughPlanner();
    expect(row.reminder_status).toBe('pending');
    expect(row.reminder_due_at.toISOString()).toBe(FIXED);
    expect(row.reminder_for_start_at.toISOString()).toBe(START);
    expect(await tick()).toEqual({ attempted: 1 });
    expect((await row.reload()).reminder_status).toBe('sent');
    expect(row.reminder_attempted_at.toISOString()).toBe(FIXED);
    expect(deliveries).toEqual([
        {
            block_uid: row.uid,
            title: 'Shared-clock reminder',
            local_start: '2026-09-07T10:10:00+03:00',
            deep_link: `/calendar?block=${row.uid}`,
            reminder_for_start_at: START,
        },
    ]);
    expect(await reminderNotifications()).toHaveLength(1);
    const actions = await reminderActions();
    expect(actions).toHaveLength(1);
    expect(actions[0].metadata).toMatchObject({
        block_uid: row.uid,
        state: 'terminal',
        in_app_accepted: 1,
        accepted: 1,
    });
    expect(row.reminder_attempt_id).toBe(actions[0].resource_uid);
    expect(actions[0].metadata.attempt_id).toBe(row.reminder_attempt_id);
    expect(await tick()).toEqual({ attempted: 0 });
    expect(deliveries).toHaveLength(1);
    expect(await reminderNotifications()).toHaveLength(1);
    expect(await reminderActions()).toHaveLength(1);
});

test('real preview/apply does not qualify a 599999ms lead and the default-clock worker cannot arm it', async () => {
    process.env.LIFE_PLANNER_TEST_NOW = '2026-09-07T07:00:00.001Z';
    const row = await createBlockThroughPlanner();
    expect(row.reminder_status).toBe('not_eligible');
    expect(row.reminder_due_at).toBeNull();
    expect(row.reminder_for_start_at.toISOString()).toBe(START);
    expect(await tick()).toEqual({ attempted: 0 });
    expect((await row.reload()).reminder_status).toBe('not_eligible');
    expect(deliveries).toEqual([]);
    expect(await reminderNotifications()).toHaveLength(0);
    expect(await reminderActions()).toHaveLength(0);
});

test('a legitimately qualified reminder missed at block start terminalizes without delivery', async () => {
    const row = await createBlockThroughPlanner();
    expect(row.reminder_status).toBe('pending');
    expect(row.reminder_attempt_id).toBeNull();
    process.env.LIFE_PLANNER_TEST_NOW = START;
    expect(await tick()).toEqual({ attempted: 0 });
    await row.reload();
    expect(row.reminder_status).toBe('failed');
    expect(row.reminder_failure_reason).toBe('missed_start');
    expect(row.reminder_attempted_at.toISOString()).toBe(START);
    expect(row.reminder_attempt_id).toBe(row.uid);
    expect(deliveries).toEqual([]);
    expect(await reminderNotifications()).toHaveLength(0);
    const actions = await reminderActions();
    expect(actions).toHaveLength(1);
    expect(actions[0].resource_uid).toBe(row.uid);
    expect(actions[0].metadata).toMatchObject({
        block_uid: row.uid,
        state: 'terminal',
        reason: 'missed_start',
    });
    expect(await tick()).toEqual({ attempted: 0 });
    expect(await reminderActions()).toHaveLength(1);
});

test('a real committed claim recovers after 120000ms without replacing its attempt identity or resending', async () => {
    const row = await createBlockThroughPlanner();
    // Stop after the genuine atomic claim, modeling a process lost before push
    // or completion. No reminder fields or attempt records are seeded by hand.
    const [claim] = await withImmediateTransaction(
        sequelize,
        ({ transaction, transactionNowMs }) =>
            reminders.reconcileAndClaimDue({
                transaction,
                transactionNowMs,
                createAttemptId: randomUUID,
            })
    );
    await row.reload();
    const attemptId = row.reminder_attempt_id;
    expect(attemptId).toBe(claim.attemptId);
    expect(row.reminder_status).toBe('attempting');
    expect(row.reminder_attempting_at.toISOString()).toBe(FIXED);
    expect(await reminderNotifications()).toHaveLength(1);
    expect(await reminderActions()).toHaveLength(1);

    process.env.LIFE_PLANNER_TEST_NOW = '2026-09-07T07:02:00.000Z';
    expect(await tick()).toEqual({ attempted: 0 });
    expect((await row.reload()).reminder_status).toBe('attempting');
    expect(row.reminder_attempt_id).toBe(attemptId);

    process.env.LIFE_PLANNER_TEST_NOW = '2026-09-07T07:02:00.001Z';
    expect(await tick()).toEqual({ attempted: 0 });
    await row.reload();
    expect(row.reminder_status).toBe('failed');
    expect(row.reminder_failure_reason).toBe('ambiguous_timeout');
    expect(row.reminder_attempt_id).toBe(attemptId);
    expect(row.reminder_attempting_at.toISOString()).toBe(FIXED);
    expect(row.reminder_attempted_at.toISOString()).toBe(
        process.env.LIFE_PLANNER_TEST_NOW
    );
    const actions = await reminderActions();
    expect(actions).toHaveLength(1);
    expect(actions[0].resource_uid).toBe(attemptId);
    expect(actions[0].metadata).toMatchObject({
        block_uid: row.uid,
        attempt_id: attemptId,
        state: 'terminal',
        reason: 'ambiguous_timeout',
    });
    expect(await reminderNotifications()).toHaveLength(1);
    expect(deliveries).toEqual([]);
    expect(await tick()).toEqual({ attempted: 0 });
    expect(await reminderActions()).toHaveLength(1);
    expect(await reminderNotifications()).toHaveLength(1);
    expect(deliveries).toEqual([]);
});

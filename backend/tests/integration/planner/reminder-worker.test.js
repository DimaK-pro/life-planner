const { Sequelize, DataTypes } = require('sequelize');
const { randomUUID } = require('node:crypto');
const {
    createReminderRepository,
} = require('../../../modules/planner/reminders/reminderRepository');
const {
    runReminderTick,
} = require('../../../modules/planner/reminders/reminderWorker');
const {
    decideBlockReminder,
} = require('../../../modules/planner/domain/reminders');

const NOW = Date.parse('2026-09-01T08:00:00.000Z');

let sequelize;
let ScheduleBlock;
let Notification;
let Action;
let subscriptions;
let provider;
let reminders;
let transactionNowMs;

function immediateAt(value) {
    return async (database, work) =>
        database.transaction({ type: 'IMMEDIATE' }, (transaction) =>
            work({ transaction, transactionNowMs: value })
        );
}

beforeEach(async () => {
    transactionNowMs = NOW;
    sequelize = new Sequelize('sqlite::memory:', { logging: false });
    ScheduleBlock = sequelize.define(
        'ScheduleBlock',
        {
            uid: { type: DataTypes.UUID, primaryKey: true },
            user_id: DataTypes.INTEGER,
            start_at: DataTypes.DATE,
            state: DataTypes.STRING,
            notification_mode: DataTypes.STRING,
            reminder_for_start_at: DataTypes.DATE,
            reminder_due_at: DataTypes.DATE,
            reminder_status: DataTypes.STRING,
            reminder_attempt_id: DataTypes.UUID,
            reminder_attempting_at: DataTypes.DATE,
            reminder_attempted_at: DataTypes.DATE,
            reminder_failure_reason: DataTypes.STRING,
            version: DataTypes.INTEGER,
        },
        { tableName: 'schedule_blocks', timestamps: false }
    );
    Notification = sequelize.define(
        'Notification',
        {
            user_id: DataTypes.INTEGER,
            type: DataTypes.STRING,
            title: DataTypes.STRING,
            message: DataTypes.STRING,
            data: DataTypes.JSON,
            sources: DataTypes.JSON,
            sent_at: DataTypes.DATE,
        },
        { tableName: 'notifications', timestamps: false }
    );
    Notification.createNotification = ({
        userId,
        type,
        title,
        message,
        data,
        sources = [],
        sentAt,
        transaction,
    }) =>
        Notification.create(
            {
                user_id: userId,
                type,
                title,
                message,
                data,
                sources,
                sent_at: sentAt,
            },
            { transaction }
        );
    Action = sequelize.define(
        'Action',
        {
            actor_user_id: DataTypes.INTEGER,
            verb: DataTypes.STRING,
            resource_type: DataTypes.STRING,
            resource_uid: DataTypes.STRING,
            target_user_id: DataTypes.INTEGER,
            access_level: DataTypes.STRING,
            metadata: DataTypes.JSON,
        },
        {
            tableName: 'actions',
            timestamps: false,
            indexes: [
                {
                    unique: true,
                    fields: ['resource_type', 'resource_uid'],
                },
            ],
        }
    );
    await sequelize.sync({ force: true });
    subscriptions = {
        sealedCurrentActiveSnapshot: jest.fn(async () => [
            {
                uid: '00000000-0000-4000-8000-0000000000e1',
                version: 2,
                subscription: {
                    endpoint: 'https://push.example.test/a',
                },
            },
        ]),
        revokeIfVersion: jest.fn(async () => true),
    };
    provider = { send: jest.fn(async () => ({ statusCode: 201 })) };
    reminders = createReminderRepository({
        ScheduleBlock,
        Notification,
        Action,
        subscriptions,
        ownerLocalStart: async () => '2026-09-01T11:10:00+03:00',
    });
});

afterEach(() => sequelize.close());

async function seed({
    lead = 600000,
    dueOffset = 0,
    status = 'pending',
    attemptingOffset = null,
    state = 'scheduled',
    mode = 'default',
}) {
    const attemptId = status === 'attempting' ? randomUUID() : null;
    const row = await ScheduleBlock.create({
        uid: randomUUID(),
        user_id: 1,
        start_at: new Date(NOW + lead),
        state,
        notification_mode: mode,
        reminder_for_start_at: new Date(NOW + lead),
        reminder_due_at: new Date(NOW + dueOffset),
        reminder_status: status,
        reminder_attempt_id: attemptId,
        reminder_attempting_at:
            attemptingOffset === null ? null : new Date(NOW + attemptingOffset),
        version: 1,
    });
    if (attemptId)
        await Action.create({
            actor_user_id: 1,
            verb: 'life_planner_reminder_attempt',
            resource_type: 'schedule_block_reminder',
            resource_uid: attemptId,
            target_user_id: 1,
            access_level: 'private',
            metadata: { block_uid: row.uid, state: 'attempting' },
        });
    return row;
}

const run = (webPushEnabled = provider !== null) =>
    runReminderTick({
        sequelize,
        reminders,
        provider,
        webPushEnabled,
        createAttemptId: randomUUID,
        withImmediate: (database, work) =>
            immediateAt(transactionNowMs)(database, work),
    });

test('Foundation qualification keeps the real 600000/599999 mutation boundary', () => {
    expect(
        decideBlockReminder({
            startAtMs: NOW + 600000,
            transactionNowMs: NOW,
            notificationMode: 'default',
        }).reminderStatus
    ).toBe('pending');
    expect(
        decideBlockReminder({
            startAtMs: NOW + 599999,
            transactionNowMs: NOW,
            notificationMode: 'default',
        }).reminderStatus
    ).toBe('not_eligible');
});

test('worker trusts persisted qualification and claims due rows throughout due<=txNow<start', async () => {
    const exact = await seed({ lead: 600000, dueOffset: 0 });
    const delayed = await seed({ lead: 599999, dueOffset: -1 });
    expect((await run()).attempted).toBe(2);
    expect((await exact.reload()).reminder_status).toBe('sent');
    expect((await delayed.reload()).reminder_status).toBe('sent');
    expect(provider.send).toHaveBeenCalledTimes(2);
});

test('disabled Web Push still writes and terminalizes the canonical in-app Notification', async () => {
    subscriptions.sealedCurrentActiveSnapshot.mockResolvedValue([]);
    provider = null;
    const row = await seed({});
    await run();
    expect((await row.reload()).reminder_status).toBe('sent');
    expect(await Notification.count()).toBe(1);
    expect((await Action.findOne()).metadata).toMatchObject({
        state: 'terminal',
        in_app_accepted: 1,
        attempted: 0,
        accepted: 0,
    });
});

test.each([
    'PUSH_SUBSCRIPTION_DECRYPT_FAILED',
    'SUBSCRIPTION_KEY_COLLISION',
    'PUSH_SUBSCRIPTION_SNAPSHOT_FAILED',
])(
    'optional pre-delivery %s cannot roll back the canonical in-app Notification',
    async (code) => {
        subscriptions.sealedCurrentActiveSnapshot.mockRejectedValueOnce(
            Object.assign(new Error(code), { code })
        );
        const row = await seed({});
        await run();
        expect((await row.reload()).reminder_status).toBe('sent');
        expect(await Notification.count()).toBe(1);
        expect(provider.send).not.toHaveBeenCalled();
        expect((await Action.findOne()).metadata).toMatchObject({
            state: 'terminal',
            in_app_accepted: 1,
            attempted: 0,
            accepted: 0,
            external_pre_delivery_error: code,
        });
    }
);

test('equality at start is missed, while one millisecond before start is claimed', async () => {
    const missed = await seed({ lead: 0, dueOffset: -600000 });
    const eligible = await seed({ lead: 1, dueOffset: -599999 });
    await run();
    expect((await missed.reload()).reminder_failure_reason).toBe(
        'missed_start'
    );
    expect((await eligible.reload()).reminder_status).toBe('sent');
    expect(await Notification.count()).toBe(1);
    expect(provider.send).toHaveBeenCalledTimes(1);
});

test('claim transaction writes canonical Notification and attempt Action', async () => {
    await seed({});
    await run();
    expect((await Notification.findOne()).toJSON()).toMatchObject({
        type: 'reminder',
        title: 'Life Planner',
        sources: [],
    });
    const action = await Action.findOne();
    expect(action.toJSON()).toMatchObject({
        verb: 'life_planner_reminder_attempt',
        resource_type: 'schedule_block_reminder',
        resource_uid: expect.stringMatching(/^[0-9a-f-]{36}$/),
        access_level: 'private',
    });
    expect(action.metadata).toMatchObject({
        state: 'terminal',
        attempted: 1,
        accepted: 1,
    });
});

test('real reminder producer emits the closed service-worker payload for the exact claimed block', async () => {
    const row = await seed({});
    await run();
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(provider.send.mock.calls[0][1]).toEqual({
        block_uid: row.uid,
        title: 'Life Planner',
        local_start: '2026-09-01T11:10:00+03:00',
        deep_link: `/calendar?block=${row.uid}`,
        reminder_for_start_at: new Date(NOW + 600000).toISOString(),
    });
    expect((await Notification.findOne()).data).toMatchObject({
        block_uid: row.uid,
        deep_link: `/calendar?block=${row.uid}`,
    });
});

test('stale >120000ms recovers ambiguous without resend; exactly 120000ms remains attempting', async () => {
    const stale = await seed({
        status: 'attempting',
        attemptingOffset: -120001,
    });
    const boundary = await seed({
        status: 'attempting',
        attemptingOffset: -120000,
    });
    await run();
    expect((await stale.reload()).reminder_failure_reason).toBe(
        'ambiguous_timeout'
    );
    expect((await boundary.reload()).reminder_status).toBe('attempting');
    expect(provider.send).not.toHaveBeenCalled();
});

test('restart after committed claim creates one Notification/Action and never sends the abandoned attempt', async () => {
    const row = await seed({});
    await immediateAt(NOW)(
        sequelize,
        ({ transaction, transactionNowMs: txNow }) =>
            reminders.reconcileAndClaimDue({
                transaction,
                transactionNowMs: txNow,
                createAttemptId: randomUUID,
            })
    );
    expect(await Notification.count()).toBe(1);
    expect(await Action.count()).toBe(1);
    transactionNowMs = NOW + 120001;
    await run();
    await run();
    expect((await row.reload()).reminder_failure_reason).toBe(
        'ambiguous_timeout'
    );
    expect(await Notification.count()).toBe(1);
    expect(await Action.count()).toBe(1);
    expect(provider.send).not.toHaveBeenCalled();
});

test.each([
    [201, 500],
    [500, 500],
    [201, 410],
])(
    'keeps authoritative in-app delivery sent and revokes inside its final IMMEDIATE transaction for external %i/%i',
    async (a, b) => {
        subscriptions.sealedCurrentActiveSnapshot.mockResolvedValue([
            {
                uid: '00000000-0000-4000-8000-0000000000e1',
                version: 2,
                subscription: {},
            },
            {
                uid: '00000000-0000-4000-8000-0000000000e2',
                version: 3,
                subscription: {},
            },
        ]);
        provider.send
            .mockResolvedValueOnce({ statusCode: a })
            .mockResolvedValueOnce({ statusCode: b });
        const row = await seed({});
        await run();
        expect((await row.reload()).reminder_status).toBe('sent');
        const metadata = (await Action.findOne()).metadata;
        expect(metadata).toMatchObject({
            state: 'terminal',
            in_app_accepted: 1,
            attempted: 2,
            accepted: a === 201 ? 1 : 0,
        });
        const revokeCalls = subscriptions.revokeIfVersion.mock.calls;
        expect(revokeCalls).toHaveLength(b === 410 ? 1 : 0);
        expect((revokeCalls[0] || []).slice(0, 3)).toEqual(
            b === 410 ? [1, '00000000-0000-4000-8000-0000000000e2', 3] : []
        );
        expect(Boolean(revokeCalls[0]?.[3])).toBe(b === 410);
    }
);

test('a local DNS rejection keeps the subscription and never replays the reminder', async () => {
    provider.send.mockRejectedValueOnce({ code: 'INVALID_PUSH_ENDPOINT' });
    await seed({});
    await run();
    await run();
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(subscriptions.revokeIfVersion).not.toHaveBeenCalled();
    expect((await Action.findOne()).metadata).toMatchObject({
        in_app_accepted: 1,
        attempted: 1,
        accepted: 0,
        failed: 1,
    });
});

test('ambiguous optional push and a JavaScript clock skew remain one-shot', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW + 86400000);
    const row = await seed({});
    provider.send.mockRejectedValue(
        Object.assign(new Error('timeout'), { ambiguous: true })
    );
    await run();
    expect((await row.reload()).reminder_status).toBe('sent');
    expect((await Action.findOne()).metadata).toMatchObject({
        state: 'terminal',
        in_app_accepted: 1,
        external_ambiguous: true,
    });
    transactionNowMs = NOW + 120001;
    await run();
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await Notification.count()).toBe(1);
    expect(await Action.count()).toBe(1);
    Date.now.mockRestore();
});

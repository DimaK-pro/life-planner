const { formatInTimeZone, fromZonedTime } = require('date-fns-tz');
const {
    sequelize,
    Action,
    Area,
    Goal,
    Project,
    Note,
    ScheduleBlock,
    Task,
    TaskEvent,
    User,
} = require('../../../models');
const {
    normalizeOperation,
} = require('../../../modules/planner/contracts/schemas');
const {
    readTransactionNowMs,
} = require('../../../modules/planner/domain/clock');
const {
    prepareRecurringBlock,
} = require('../../../modules/planner/services/recurrenceService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
const {
    createPlannerOwner,
    createPlannerTask,
} = require('../../helpers/plannerTestUtils');

const TASK_UID = '00000000-0000-4000-8000-000000000701';
const ORDINARY_TASK_UID = '00000000-0000-4000-8000-000000000702';
const FIRST_BLOCK_UID = '00000000-0000-4000-8000-000000000714';
const SECOND_BLOCK_UID = '00000000-0000-4000-8000-000000000715';
const FIRST_REQUEST_ID = '00000000-0000-4000-8000-000000000712';
const SECOND_REQUEST_ID = '00000000-0000-4000-8000-000000000713';
const SET_REQUEST_ID = '00000000-0000-4000-8000-000000000716';

function addLocalDays(localDate, count) {
    const value = new Date(`${localDate}T00:00:00.000Z`);
    value.setUTCDate(value.getUTCDate() + count);
    return value.toISOString().slice(0, 10);
}

function blockCreate({ uid, taskUid, localDate, timezone, hour }) {
    const start = fromZonedTime(
        `${localDate}T${String(hour).padStart(2, '0')}:00:00`,
        timezone
    );
    const end = new Date(start.getTime() + 30 * 60 * 1000);
    return {
        type: 'block_create',
        uid,
        task_uid: taskUid,
        kind: 'task',
        start_at: start.toISOString(),
        end_at: end.toISOString(),
        lock_policy: 'flexible',
        notification_mode: 'default',
        occurrence_local_date: localDate,
        expected_absent: true,
    };
}

function applyEnvelope(base, preview, requestId) {
    return {
        ...base,
        request_id: requestId,
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
}

async function contextualEnvelope(actor, operations) {
    const context = await getPlannerContext({
        actor,
        from: '2026-09-01',
        to: '2026-09-08',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    return {
        contract_version: 1,
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
        operations,
    };
}

beforeEach(async () => {
    await sequelize.query('DELETE FROM actions');
    await sequelize.query('DELETE FROM schedule_blocks');
});

test.each([5, -1])(
    'closed recurrence_change schema accepts week_of_month=%i as Last',
    (weekOfMonth) => {
        const operation = {
            type: 'recurrence_change',
            task_uid: TASK_UID,
            expected_revision: 1,
            action: 'set',
            recurrence_type: 'monthly_weekday',
            recurrence_interval: 1,
            recurrence_weekday: 1,
            recurrence_week_of_month: weekOfMonth,
        };
        expect(
            normalizeOperation(operation, {
                actorKind: 'ui',
                ownerTimeZone: 'UTC',
            })
        ).toEqual(operation);
    }
);

test('closed recurrence_change schema rejects week_of_month=6', () => {
    expect(() =>
        normalizeOperation(
            {
                type: 'recurrence_change',
                task_uid: TASK_UID,
                expected_revision: 1,
                action: 'set',
                recurrence_type: 'monthly_weekday',
                recurrence_interval: 1,
                recurrence_weekday: 1,
                recurrence_week_of_month: 6,
            },
            { actorKind: 'ui', ownerTimeZone: 'UTC' }
        )
    ).toThrow('INVALID_RECURRENCE');
});

test('uses transactionNowMs for the exact fourteen-date boundary and rejects forged input', async () => {
    const owner = await createPlannerOwner({
        email: 'recurrence-boundary@example.com',
        uid: '00000000-0000-4000-8000-000000000709',
        timezone: 'UTC',
    });
    const recurringTask = await createPlannerTask(owner, {
        uid: TASK_UID,
        name: 'Daily recurring task',
        due_date: '2010-01-01T09:00:00.000Z',
        recurrence_type: 'daily',
        recurrence_interval: 1,
        completion_based: false,
    });
    const ordinaryTask = await createPlannerTask(owner, {
        uid: ORDINARY_TASK_UID,
        name: 'Ordinary task',
        recurrence_type: 'none',
    });
    const transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };

    await sequelize.transaction(async (transaction) => {
        await expect(
            prepareRecurringBlock({
                actor,
                task: recurringTask,
                occurrenceLocalDate: '2026-09-14',
                transaction,
                transactionNowMs,
            })
        ).resolves.toEqual({
            recurrenceInstanceKey: `${TASK_UID}:2026-09-14`,
            todayLocalDate: '2026-09-01',
        });
        await expect(
            prepareRecurringBlock({
                actor,
                task: recurringTask,
                occurrenceLocalDate: '2026-09-15',
                transaction,
                transactionNowMs,
            })
        ).rejects.toMatchObject({ code: 'INVALID_RECURRENCE_OCCURRENCE' });
        await expect(
            prepareRecurringBlock({
                actor,
                task: recurringTask,
                occurrenceLocalDate: undefined,
                transaction,
                transactionNowMs,
            })
        ).rejects.toMatchObject({ code: 'INVALID_RECURRENCE_OCCURRENCE' });
        await expect(
            prepareRecurringBlock({
                actor,
                task: ordinaryTask,
                occurrenceLocalDate: '2026-09-02',
                transaction,
                transactionNowMs,
            })
        ).rejects.toMatchObject({ code: 'UNKNOWN_FIELD' });
    });

    const validCreate = blockCreate({
        uid: FIRST_BLOCK_UID,
        taskUid: TASK_UID,
        localDate: '2026-09-02',
        timezone: 'UTC',
        hour: 9,
    });
    expect(
        normalizeOperation(validCreate, {
            actorKind: 'ui',
            ownerTimeZone: 'UTC',
        })
    ).toEqual(validCreate);
    let forgedKeyError;
    try {
        normalizeOperation(
            { ...validCreate, recurrence_instance_key: 'forged' },
            {
                actorKind: 'ui',
                ownerTimeZone: 'UTC',
            }
        );
    } catch (error) {
        forgedKeyError = error;
    }
    expect(forgedKeyError).toMatchObject({
        code: 'UNKNOWN_FIELD',
        details: { field: 'recurrence_instance_key' },
    });
    expect(await ScheduleBlock.count()).toBe(0);
});

test('preview and apply use one recurrence effect shape and preserve Last=5', async () => {
    const owner = await createPlannerOwner({
        email: 'recurrence-set@example.com',
        uid: '00000000-0000-4000-8000-000000000710',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: TASK_UID,
        name: 'Recurrence set task',
        due_date: '2024-01-20T09:00:00.000Z',
        recurrence_type: 'daily',
        recurrence_interval: 1,
        completion_based: true,
        planner_revision: 3,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const operation = {
        type: 'recurrence_change',
        task_uid: task.uid,
        expected_revision: 3,
        action: 'set',
        recurrence_type: 'monthly_weekday',
        recurrence_interval: 2,
        recurrence_end_date: null,
        recurrence_weekday: 1,
        recurrence_week_of_month: 5,
    };
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [operation],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toHaveLength(1);
    expect(preview.normalized_effects[0]).toMatchObject({
        type: 'recurrence_change',
        target_type: 'task',
        uid: task.uid,
        action: 'set',
        expected_revision: 3,
        after: {
            recurrence_type: 'monthly_weekday',
            recurrence_interval: 2,
            recurrence_weekday: 1,
            recurrence_week_of_month: 5,
            completion_based: false,
            planner_revision: 4,
        },
    });
    await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(base, preview, SET_REQUEST_ID),
    });
    const receipt = await Action.findOne({
        where: {
            actor_user_id: owner.id,
            resource_type: 'life_planner_receipt',
            resource_uid: SET_REQUEST_ID,
        },
    });
    expect(receipt.metadata.receipt_seal.preconditions).toEqual(
        expect.arrayContaining([
            {
                kind: 'row',
                target_type: 'task',
                uid: task.uid,
                expected_revision: 3,
            },
        ])
    );
    await task.reload();
    expect(task.get({ plain: true })).toMatchObject({
        recurrence_type: 'monthly_weekday',
        recurrence_interval: 2,
        recurrence_weekday: 1,
        recurrence_week_of_month: 5,
        completion_based: false,
        planner_revision: 4,
    });
    expect(
        await TaskEvent.count({
            where: { task_id: task.id, event_type: 'recurrence_changed' },
        })
    ).toBe(1);
});

test('TaskEvent failure rolls back recurrence CAS and receipt atomically', async () => {
    const owner = await createPlannerOwner({
        email: 'recurrence-audit-rollback@example.com',
        uid: '00000000-0000-4000-8000-000000000711',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: ORDINARY_TASK_UID,
        name: 'Audit rollback',
        due_date: '2026-09-01T09:00:00.000Z',
        recurrence_type: 'daily',
        recurrence_interval: 1,
        completion_based: false,
        planner_revision: 6,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: task.uid,
                expected_revision: 6,
                action: 'set',
                recurrence_type: 'weekly',
                recurrence_interval: 1,
                recurrence_weekdays: [2],
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    jest.spyOn(TaskEvent, 'create').mockRejectedValueOnce(
        new Error('audit failed')
    );
    await expect(
        applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                base,
                preview,
                '00000000-0000-4000-8000-000000000717'
            ),
        })
    ).rejects.toThrow('audit failed');
    const unchanged = await Task.findByPk(task.id);
    expect(unchanged).toMatchObject({
        recurrence_type: 'daily',
        recurrence_interval: 1,
        planner_revision: 6,
    });
    expect(
        await TaskEvent.count({
            where: { task_id: task.id, event_type: 'recurrence_changed' },
        })
    ).toBe(0);
    expect(
        await Action.count({
            where: { resource_uid: '00000000-0000-4000-8000-000000000717' },
        })
    ).toBe(0);
});

test('no-op recurrence stop still seals Task CAS and replays without a domain write', async () => {
    const owner = await createPlannerOwner({
        email: 'recurrence-noop@example.com',
        uid: '00000000-0000-4000-8000-000000000726',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000727',
        name: 'Already stopped',
        due_date: '2026-09-01T09:00:00.000Z',
        recurrence_type: 'none',
        completion_based: false,
        planner_revision: 4,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: task.uid,
                expected_revision: 4,
                action: 'stop',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toEqual([]);
    const before = (await Task.findByPk(task.id)).get({ plain: true });
    const beforeEvents = await TaskEvent.count({ where: { task_id: task.id } });
    const envelope = applyEnvelope(
        base,
        preview,
        '00000000-0000-4000-8000-000000000728'
    );
    const first = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    expect((await task.reload()).get({ plain: true })).toEqual(before);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(
        beforeEvents
    );
    const receipt = await Action.findOne({
        where: {
            actor_user_id: owner.id,
            resource_type: 'life_planner_receipt',
            resource_uid: '00000000-0000-4000-8000-000000000728',
        },
    });
    expect(receipt.metadata.receipt_seal.preconditions).toEqual(
        expect.arrayContaining([
            {
                kind: 'row',
                target_type: 'task',
                uid: task.uid,
                expected_revision: 4,
            },
        ])
    );
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
                resource_uid: '00000000-0000-4000-8000-000000000728',
            },
        })
    ).toBe(1);
});

test('recurrence end round-trips as the owner-local inclusive date across DST', async () => {
    const owner = await createPlannerOwner({
        email: 'recurrence-end@example.com',
        uid: '00000000-0000-4000-8000-000000000719',
        timezone: 'America/New_York',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000720',
        name: 'Local end',
        due_date: '2026-10-01T13:00:00.000Z',
        recurrence_type: 'weekly',
        recurrence_interval: 1,
        recurrence_weekdays: [0],
        completion_based: false,
        planner_revision: 1,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: task.uid,
                expected_revision: 1,
                action: 'set',
                recurrence_end_date: '2026-11-01',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects[0].after.recurrence_end_date).toBe(
        '2026-11-01'
    );
    await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(
            base,
            preview,
            '00000000-0000-4000-8000-000000000721'
        ),
    });
    await task.reload();
    expect(new Date(task.recurrence_end_date).toISOString()).toBe(
        '2026-11-01T04:00:00.000Z'
    );
    const partial = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'recurrence_change',
                task_uid: task.uid,
                expected_revision: 2,
                action: 'set',
                recurrence_interval: 2,
            },
        ],
    };
    expect(
        (await previewPlannerChanges({ actor, envelope: partial }))
            .normalized_effects[0].after.recurrence_end_date
    ).toBe('2026-11-01');
});

test('ordinary block create seals null occurrence key, inserts once, and exact replay inserts zero', async () => {
    const owner = await createPlannerOwner({
        email: 'ordinary-block-once@example.com',
        uid: '00000000-0000-4000-8000-000000000722',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000723',
        name: 'One ordinary block',
        recurrence_type: 'none',
        completion_based: false,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const operation = {
        type: 'block_create',
        uid: '00000000-0000-4000-8000-000000000724',
        task_uid: task.uid,
        kind: 'task',
        start_at: '2026-09-02T09:00:00.000Z',
        end_at: '2026-09-02T09:30:00.000Z',
        lock_policy: 'flexible',
        notification_mode: 'default',
        expected_absent: true,
    };
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [operation],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toEqual([
        expect.objectContaining({
            type: 'block_create',
            uid: operation.uid,
            after: expect.objectContaining({ recurrence_instance_key: null }),
        }),
    ]);
    const createSpy = jest.spyOn(ScheduleBlock, 'create');
    const envelope = applyEnvelope(
        base,
        preview,
        '00000000-0000-4000-8000-000000000725'
    );
    const first = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(
        await ScheduleBlock.count({
            where: {
                user_id: owner.id,
                uid: operation.uid,
                recurrence_instance_key: null,
            },
        })
    ).toBe(1);
});

test('exact request replay succeeds but a new request for the same occurrence returns the first block UID', async () => {
    const owner = await createPlannerOwner({
        email: 'recurrence-race@example.com',
        uid: '00000000-0000-4000-8000-000000000718',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: TASK_UID,
        name: 'Recurring race task',
        due_date: '2010-01-01T09:00:00.000Z',
        recurrence_type: 'daily',
        recurrence_interval: 1,
        completion_based: false,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const transactionNowMs = await sequelize.transaction((transaction) =>
        readTransactionNowMs(transaction)
    );
    const todayLocalDate = formatInTimeZone(
        new Date(transactionNowMs),
        owner.timezone,
        'yyyy-MM-dd'
    );
    const occurrenceLocalDate = addLocalDays(todayLocalDate, 1);
    const firstBase = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            blockCreate({
                uid: FIRST_BLOCK_UID,
                taskUid: task.uid,
                localDate: occurrenceLocalDate,
                timezone: owner.timezone,
                hour: 9,
            }),
        ],
    };
    const secondBase = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            blockCreate({
                uid: SECOND_BLOCK_UID,
                taskUid: task.uid,
                localDate: occurrenceLocalDate,
                timezone: owner.timezone,
                hour: 11,
            }),
        ],
    };
    const firstPreview = await previewPlannerChanges({
        actor,
        envelope: firstBase,
    });
    const secondPreview = await previewPlannerChanges({
        actor,
        envelope: secondBase,
    });
    const firstApply = applyEnvelope(firstBase, firstPreview, FIRST_REQUEST_ID);
    const secondApply = applyEnvelope(
        secondBase,
        secondPreview,
        SECOND_REQUEST_ID
    );

    const firstResponse = await applyPlannerChanges({
        actor,
        envelope: firstApply,
    });
    const replayResponse = await applyPlannerChanges({
        actor,
        envelope: firstApply,
    });
    expect(replayResponse).toEqual(firstResponse);
    expect(
        await Action.count({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: FIRST_REQUEST_ID,
            },
        })
    ).toBe(1);

    const createSpy = jest.spyOn(ScheduleBlock, 'create');
    const findOneSpy = jest.spyOn(ScheduleBlock, 'findOne');
    await expect(
        applyPlannerChanges({ actor, envelope: secondApply })
    ).rejects.toMatchObject({
        status: 409,
        code: 'OCCURRENCE_ALREADY_MATERIALIZED',
        details: { existing_block_uid: FIRST_BLOCK_UID },
    });
    const occurrenceKey = `${TASK_UID}:${occurrenceLocalDate}`;
    const occurrenceLookupIndex = findOneSpy.mock.calls.findIndex(
        ([options]) =>
            options?.where?.user_id === owner.id &&
            options?.where?.task_id === task.id &&
            options?.where?.recurrence_instance_key === occurrenceKey
    );
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(occurrenceLookupIndex).toBeGreaterThanOrEqual(0);
    expect(createSpy.mock.invocationCallOrder[0]).toBeLessThan(
        findOneSpy.mock.invocationCallOrder[occurrenceLookupIndex]
    );
    expect(findOneSpy.mock.calls[occurrenceLookupIndex][0].transaction).toBe(
        createSpy.mock.calls[0][1].transaction
    );
    const rows = await ScheduleBlock.findAll({
        where: {
            user_id: owner.id,
            task_id: task.id,
            recurrence_instance_key: occurrenceKey,
        },
        order: [['uid', 'ASC']],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].get({ plain: true })).toMatchObject({
        uid: FIRST_BLOCK_UID,
        state: 'scheduled',
        version: 1,
    });
    expect(
        await Action.count({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: SECOND_REQUEST_ID,
            },
        })
    ).toBe(0);
});
const terminalParentSchedulingUid = (ordinal) =>
    `00000000-0000-4000-8000-${String(ordinal).padStart(12, '0')}`;

test.each([
    { label: 'DONE', status: Task.STATUS.DONE, seed: 881 },
    { label: 'CANCELLED', status: Task.STATUS.CANCELLED, seed: 886 },
])(
    'persisted open child under $label parent is accepted by public preview/apply',
    async ({ label, status, seed }) => {
        const owner = await createPlannerOwner({
            email: `persisted-terminal-parent-${label.toLowerCase()}@example.com`,
            uid: terminalParentSchedulingUid(seed),
            timezone: 'UTC',
        });
        const parent = await createPlannerTask(owner, {
            uid: terminalParentSchedulingUid(seed + 1),
            name: `${label} persisted parent`,
            status,
            completed_at:
                status === Task.STATUS.DONE
                    ? new Date('2026-09-01T07:00:00.000Z')
                    : null,
            planner_revision: 1,
        });
        const child = await createPlannerTask(owner, {
            uid: terminalParentSchedulingUid(seed + 2),
            name: 'Open child',
            status: Task.STATUS.NOT_STARTED,
            parent_task_id: parent.id,
            planner_revision: 1,
        });
        const actor = {
            kind: 'ui',
            userId: owner.id,
            ownerUid: owner.uid,
            ownerTimeZone: owner.timezone,
            apiTokenId: null,
        };
        const blockUid = terminalParentSchedulingUid(seed + 3);
        const base = {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [
                {
                    type: 'block_create',
                    uid: blockUid,
                    task_uid: child.uid,
                    kind: 'task',
                    start_at: '2026-09-07T10:00:00.000Z',
                    end_at: '2026-09-07T10:30:00.000Z',
                    lock_policy: 'flexible',
                    notification_mode: 'default',
                    expected_absent: true,
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        expect(preview.normalized_effects).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 'block_create',
                    uid: blockUid,
                    after: expect.objectContaining({ task_uid: child.uid }),
                }),
            ])
        );
        await applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                base,
                preview,
                terminalParentSchedulingUid(seed + 4)
            ),
        });
        await Promise.all([parent.reload(), child.reload()]);
        expect(parent.status).toBe(status);
        expect(child.status).toBe(Task.STATUS.NOT_STARTED);
        expect(
            await ScheduleBlock.findOne({
                where: {
                    user_id: owner.id,
                    uid: blockUid,
                    state: 'scheduled',
                    task_id: child.id,
                },
            })
        ).not.toBeNull();
    }
);

test.each([
    { label: 'done', status: Task.STATUS.DONE, seed: 891 },
    { label: 'cancelled', status: Task.STATUS.CANCELLED, seed: 896 },
])(
    'progressive open child under persisted $label parent is schedulable',
    async ({ label, status, seed }) => {
        const owner = await createPlannerOwner({
            email: `progressive-terminal-parent-${label}@example.com`,
            uid: terminalParentSchedulingUid(seed),
            timezone: 'UTC',
        });
        const parent = await createPlannerTask(owner, {
            uid: terminalParentSchedulingUid(seed + 1),
            name: `${label} progressive parent`,
            status,
            completed_at:
                status === Task.STATUS.DONE
                    ? new Date('2026-09-01T07:00:00.000Z')
                    : null,
            planner_revision: 1,
        });
        const childUid = terminalParentSchedulingUid(seed + 2);
        const blockUid = terminalParentSchedulingUid(seed + 3);
        const actor = {
            kind: 'ui',
            userId: owner.id,
            ownerUid: owner.uid,
            ownerTimeZone: owner.timezone,
            apiTokenId: null,
        };
        const base = await contextualEnvelope(actor, [
            {
                type: 'task_create',
                uid: childUid,
                name: 'Progressive open child',
                parent_task_uid: parent.uid,
                expected_absent: true,
            },
            {
                type: 'block_create',
                uid: blockUid,
                task_uid: childUid,
                kind: 'task',
                start_at: '2026-09-08T10:00:00.000Z',
                end_at: '2026-09-08T10:30:00.000Z',
                lock_policy: 'flexible',
                notification_mode: 'default',
                expected_absent: true,
            },
        ]);
        const preview = await previewPlannerChanges({ actor, envelope: base });
        expect(preview.normalized_effects).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ type: 'task_create', uid: childUid }),
                expect.objectContaining({
                    type: 'block_create',
                    uid: blockUid,
                    after: expect.objectContaining({ task_uid: childUid }),
                }),
            ])
        );
        await applyPlannerChanges({
            actor,
            envelope: applyEnvelope(
                base,
                preview,
                terminalParentSchedulingUid(seed + 4)
            ),
        });
        const child = await Task.findOne({
            where: { uid: childUid, user_id: owner.id },
        });
        expect(child).toMatchObject({
            status: Task.STATUS.NOT_STARTED,
            parent_task_id: parent.id,
            planner_revision: 1,
        });
        expect(
            await ScheduleBlock.findOne({
                where: {
                    user_id: owner.id,
                    uid: blockUid,
                    state: 'scheduled',
                    task_id: child.id,
                },
            })
        ).not.toBeNull();
    }
);

function recurringCreateOperations(uid = TASK_UID) {
    return [
        {
            type: 'task_create',
            uid,
            expected_absent: true,
            name: 'Atomic recurring task',
            due_date: '2026-09-06T21:00:00.000Z',
        },
        {
            type: 'recurrence_change',
            task_uid: uid,
            expected_revision: 1,
            action: 'set',
            recurrence_type: 'weekly',
            recurrence_interval: 1,
            recurrence_weekdays: [1],
            recurrence_end_date: null,
        },
    ];
}
async function recurringCreateActor() {
    const owner = await createPlannerOwner({
        email: 'atomic-recurring-create@example.com',
        uid: '00000000-0000-4000-8000-000000000790',
        timezone: 'Europe/Moscow',
    });
    return {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
}

test('atomic recurring create previews without writes and applies one initial absence CAS to terminal revision two', async () => {
    const actor = await recurringCreateActor();
    const base = await contextualEnvelope(actor, recurringCreateOperations());
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects.map(({ type }) => type).sort()).toEqual([
        'recurrence_change',
        'task_create',
    ]);
    expect(
        preview.normalized_effects.find(
            ({ type }) => type === 'recurrence_change'
        )
    ).toMatchObject({
        uid: TASK_UID,
        expected_revision: 1,
        before: { planner_revision: 1 },
        after: {
            planner_revision: 2,
            recurrence_type: 'weekly',
            completion_based: false,
        },
    });
    expect(await Task.count({ where: { uid: TASK_UID } })).toBe(0);
    expect(await Action.count()).toBe(0);
    const result = await applyPlannerChanges({
        actor,
        envelope: applyEnvelope(base, preview, SET_REQUEST_ID),
    });
    expect(result.effects.map(({ type }) => type).sort()).toEqual([
        'recurrence_change',
        'task_create',
    ]);
    expect(
        result.effects.find(({ type }) => type === 'recurrence_change')
    ).toMatchObject({ uid: TASK_UID, after: { planner_revision: 2 } });
    const row = await Task.findOne({ where: { uid: TASK_UID } });
    expect(row).toMatchObject({
        user_id: actor.userId,
        planner_revision: 2,
        recurrence_type: 'weekly',
        recurrence_weekdays: [1],
        completion_based: false,
    });
    const receipts = await Action.findAll({
        where: { resource_type: 'life_planner_receipt' },
    });
    expect(receipts).toHaveLength(1);
    expect(
        receipts[0].metadata.receipt_seal.preconditions.filter(
            (item) => item.target_type === 'task' && item.uid === TASK_UID
        )
    ).toEqual([
        {
            kind: 'row',
            target_type: 'task',
            uid: TASK_UID,
            expected_absent: true,
        },
    ]);
    expect(
        await TaskEvent.count({
            where: { task_id: row.id, event_type: 'recurrence_changed' },
        })
    ).toBe(1);
});

test('atomic recurring create exact receipt replay does not recreate a Task or repeat its recurrence event', async () => {
    const actor = await recurringCreateActor(),
        base = await contextualEnvelope(actor, recurringCreateOperations());
    const preview = await previewPlannerChanges({ actor, envelope: base }),
        envelope = applyEnvelope(base, preview, SET_REQUEST_ID);
    const result = await applyPlannerChanges({ actor, envelope });
    const task = await Task.findOne({ where: { uid: TASK_UID } });
    const events = await TaskEvent.count({ where: { task_id: task.id } });
    await task.update({ name: 'Later canonical change', planner_revision: 3 });
    await expect(applyPlannerChanges({ actor, envelope })).resolves.toEqual(
        result
    );
    expect(await Task.count({ where: { uid: TASK_UID } })).toBe(1);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(events);
    expect(
        await Action.count({ where: { resource_type: 'life_planner_receipt' } })
    ).toBe(1);
    await task.reload();
    expect(task).toMatchObject({
        name: 'Later canonical change',
        planner_revision: 3,
    });
    const changed = JSON.parse(JSON.stringify(envelope));
    changed.operations[1].recurrence_interval = 2;
    await expect(
        applyPlannerChanges({ actor, envelope: changed })
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    await task.reload();
    expect(task.planner_revision).toBe(3);
});

test('atomic recurring create recurrence audit failure rolls back the already inserted task events and receipt', async () => {
    const actor = await recurringCreateActor(),
        base = await contextualEnvelope(actor, recurringCreateOperations());
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const original = TaskEvent.create.bind(TaskEvent);
    let sawCreatedTask = false;
    const spy = jest
        .spyOn(TaskEvent, 'create')
        .mockImplementation(async (values, options) => {
            if (values.event_type === 'recurrence_changed') {
                sawCreatedTask = Boolean(
                    await Task.findOne({
                        where: { uid: TASK_UID },
                        transaction: options.transaction,
                    })
                );
                throw new Error('recurrence audit failed');
            }
            return original(values, options);
        });
    try {
        await expect(
            applyPlannerChanges({
                actor,
                envelope: applyEnvelope(base, preview, SET_REQUEST_ID),
            })
        ).rejects.toThrow('recurrence audit failed');
    } finally {
        spy.mockRestore();
    }
    expect(sawCreatedTask).toBe(true);
    expect(await Task.count({ where: { uid: TASK_UID } })).toBe(0);
    expect(await TaskEvent.count({ where: { user_id: actor.userId } })).toBe(0);
    expect(await Action.count()).toBe(0);
});

test('atomic recurring create cannot borrow the progressive preimage for a different UID', async () => {
    const actor = await recurringCreateActor(),
        operations = recurringCreateOperations();
    operations[1].task_uid = ORDINARY_TASK_UID;
    const base = await contextualEnvelope(actor, operations);
    await expect(
        previewPlannerChanges({ actor, envelope: base })
    ).rejects.toMatchObject({ status: 404, code: 'TASK_NOT_FOUND' });
    expect(await Task.count({ where: { uid: TASK_UID } })).toBe(0);
    expect(await Action.count()).toBe(0);
});
test.each(['preview', 'apply'])(
    'atomic recurring create preserves a foreign existing UID at %s',
    async (stage) => {
        const actor = await recurringCreateActor(),
            base = await contextualEnvelope(actor, recurringCreateOperations());
        const preview =
            stage === 'apply'
                ? await previewPlannerChanges({ actor, envelope: base })
                : null;
        const other = await createPlannerOwner({
            email: 'atomic-foreign@example.com',
            uid: '00000000-0000-4000-8000-000000000791',
        });
        const row = await createPlannerTask(other, {
            uid: TASK_UID,
            name: 'Foreign unchanged',
            planner_revision: 7,
        });
        const action =
            stage === 'preview'
                ? previewPlannerChanges({ actor, envelope: base })
                : applyPlannerChanges({
                      actor,
                      envelope: applyEnvelope(base, preview, SET_REQUEST_ID),
                  });
        await expect(action).rejects.toMatchObject({
            status: 409,
            code: 'UID_EXISTS',
        });
        await row.reload();
        expect(row).toMatchObject({
            user_id: other.id,
            name: 'Foreign unchanged',
            planner_revision: 7,
            recurrence_type: 'none',
        });
        expect(await Task.count({ where: { uid: TASK_UID } })).toBe(1);
        expect(await Action.count()).toBe(0);
    }
);
test('atomic recurring create rejects a changed context before writing either operation', async () => {
    const actor = await recurringCreateActor(),
        base = await contextualEnvelope(actor, recurringCreateOperations());
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const owner = await User.findByPk(actor.userId);
    await owner.update({
        ui_settings: {
            ...owner.ui_settings,
            life_planner: {
                ...owner.ui_settings?.life_planner,
                default_max_load_minutes: 120,
            },
        },
    });
    await expect(
        applyPlannerChanges({
            actor,
            envelope: applyEnvelope(base, preview, SET_REQUEST_ID),
        })
    ).rejects.toMatchObject({ status: 409, code: 'PREVIEW_CHANGED' });
    expect(await Task.count({ where: { uid: TASK_UID } })).toBe(0);
    expect(await TaskEvent.count({ where: { user_id: actor.userId } })).toBe(0);
    expect(await Action.count()).toBe(0);
});
test('atomic recurring create requires the earlier create due-date anchor and writes nothing on invalid recurrence', async () => {
    const actor = await recurringCreateActor(),
        operations = recurringCreateOperations();
    delete operations[0].due_date;
    const base = await contextualEnvelope(actor, operations);
    await expect(
        previewPlannerChanges({ actor, envelope: base })
    ).rejects.toMatchObject({ status: 422, code: 'INVALID_RECURRENCE_TASK' });
    expect(await Task.count({ where: { uid: TASK_UID } })).toBe(0);
    expect(await Action.count()).toBe(0);
});

test('month-end payment marks once and leaves the next local deadline', async () => {
    const { randomUUID } = require('node:crypto');
    const { RecurringCompletion, Tag } = require('../../../models');
    const owner = await createPlannerOwner({
        email: 'pilot-payment@example.test',
        uid: randomUUID(),
        timezone: 'Europe/Moscow',
    });
    const actor = {
        kind: 'ui', userId: owner.id, ownerUid: owner.uid,
        ownerTimeZone: owner.timezone, apiTokenId: null,
    };
    const task = await createPlannerTask(owner, {
        uid: randomUUID(),
        name: 'Подписка',
        due_date: '2026-01-30T21:00:00.000Z',
        recurrence_type: 'monthly',
        recurrence_interval: 1,
        recurrence_month_day: 31,
        completion_based: false,
    });
    const payment = await Tag.create({ name: 'payment', user_id: owner.id });
    await task.addTag(payment);
    const get = () => getPlannerContext({
        actor, from: '2026-02-01', to: '2026-03-31',
    });
    const initial = await get();
    expect(initial.payment_deadlines.map(({ local_date, paid }) => [local_date, paid]))
        .toEqual([['2026-02-28', false], ['2026-03-31', false]]);
    const base = {
        contract_version: 1,
        context_from: null, context_to: null, context_etag: null,
        operations: [{
            type: 'occurrence_complete', task_uid: task.uid,
            occurrence_local_date: '2026-02-28',
            expected_revision: task.planner_revision,
        }],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(await RecurringCompletion.count({ where: { task_id: task.id } })).toBe(0);
    const envelope = applyEnvelope(base, preview, randomUUID());
    const applied = await applyPlannerChanges({ actor, envelope: envelope });
    expect(await applyPlannerChanges({ actor, envelope: envelope })).toEqual(applied);
    const secondPreview = await previewPlannerChanges({ actor, envelope: base });
    await applyPlannerChanges({
        actor, envelope: applyEnvelope(base, secondPreview, randomUUID()),
    });
    expect(await RecurringCompletion.count({ where: { task_id: task.id } })).toBe(1);
    const after = await get();
    expect(after.payment_deadlines.map(({ local_date, paid }) => [local_date, paid]))
        .toEqual([['2026-02-28', true], ['2026-03-31', false]]);
    expect(after.blocks).toEqual([]);
});

test('agent Inbox capture is discoverable and replay leaves one idea', async () => {
    const { randomUUID } = require('node:crypto');
    const { InboxItem } = require('../../../models');
    const owner = await createPlannerOwner({
        email: 'pilot-inbox@example.test',
        uid: randomUUID(),
        timezone: 'UTC',
    });
    const actor = {
        kind: 'ui', userId: owner.id, ownerUid: owner.uid,
        ownerTimeZone: owner.timezone, apiTokenId: null,
    };
    const uid = randomUUID();
    const base = {
        contract_version: 1,
        context_from: null, context_to: null, context_etag: null,
        operations: [{ type: 'inbox_capture', uid, title: 'Film idea', content: 'One scene' }],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(await InboxItem.count({ where: { uid } })).toBe(0);
    const envelope = applyEnvelope(base, preview, randomUUID());
    const saved = await applyPlannerChanges({ actor, envelope: envelope });
    expect(await applyPlannerChanges({ actor, envelope: envelope })).toEqual(saved);
    expect(await InboxItem.count({ where: { uid } })).toBe(1);
    const found = await getPlannerContext({
        actor, from: '2026-02-01', to: '2026-02-01', query: uid,
    });
    expect(found.inbox_items).toEqual([{ uid, title: 'Film idea', content: 'One scene' }]);
    expect(found.blocks).toEqual([]);
});

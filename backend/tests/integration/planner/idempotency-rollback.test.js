'use strict';

jest.mock('../../../modules/planner/domain/clock', () => {
    const { Transaction } = require('sequelize');
    let transactionNowMs = Date.parse('2026-09-01T08:00:00.000Z');
    return {
        __setTransactionNowMs(value) {
            transactionNowMs = value;
        },
        readTransactionNowMs: async () => transactionNowMs,
        withImmediateTransaction: (sequelize, work) =>
            sequelize.transaction(
                { type: Transaction.TYPES.IMMEDIATE },
                (transaction) => work({ transaction, transactionNowMs })
            ),
    };
});

const {
    Action,
    Task,
    ScheduleBlock,
    TaskEvent,
    Project,
    Goal,
    Area,
    User,
} = require('../../../models');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');
const {
    __setTransactionNowMs,
} = require('../../../modules/planner/domain/clock');
const {
    APPLY_TRANSACTION_TIME_V1,
} = require('../../../modules/planner/domain/effect-timestamps');
const { sha256Jcs } = require('../../../modules/planner/domain/canonical-json');
const {
    computeApplyRequestHash,
} = require('../../../modules/planner/domain/apply-receipt-seal');
const {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');

async function contextTriple(actor) {
    const context = await getPlannerContext({
        actor,
        from: '2026-09-01',
        to: '2026-09-07',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    return {
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
    };
}

const EMPTY_LIFE_PLANNER_SETTINGS = Object.freeze({
    agreements_note_uid: null,
    weekly_availability: Object.freeze({}),
    default_max_load_minutes: 0,
    area_balance_targets: Object.freeze({}),
    goal_cadences: Object.freeze({}),
    weekly_rhythm: Object.freeze([]),
    active_mode: null,
    today_override: null,
});

test('preview is stateless and exact apply replay accepts a native opaque Task UID once', async () => {
    const owner = await createPlannerOwner({
        email: 'replay@example.com',
        uid: 'owner-replay',
    });
    const task = await createPlannerTask(owner, {
        uid: '0123456789abcde',
        name: 'Before',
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After',
            },
        ],
    };
    const preview = await previewPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000707',
        },
    });
    const samePreview = await previewPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000708',
        },
    });
    expect(samePreview.preview_hash).toBe(preview.preview_hash);
    expect(await Action.count()).toBe(0);

    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000619',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    const first = await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: {
            resource_type: 'life_planner_receipt',
            resource_uid: envelope.request_id,
        },
    });
    expect(receipt.metadata).toMatchObject({
        receipt_version: 1,
        request_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        receipt_seal: expect.objectContaining({
            request_id: envelope.request_id,
        }),
        terminal_response: first,
        terminal_effects: first.effects,
    });

    await Task.update(
        { name: 'External fact after first response' },
        { where: { id: task.id } }
    );
    const forbiddenLiveReads = [
        [Task, 'findOne'],
        [Task, 'findByPk'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findByPk'],
        [ScheduleBlock, 'findAll'],
        [Project, 'findOne'],
        [Project, 'findByPk'],
        [Project, 'findAll'],
        [Goal, 'findOne'],
        [Goal, 'findByPk'],
        [Goal, 'findAll'],
        [Area, 'findOne'],
        [Area, 'findByPk'],
        [Area, 'findAll'],
        [User, 'findOne'],
        [User, 'findByPk'],
    ].map(([model, method]) => jest.spyOn(model, method));
    const replay = await applyPlannerChanges({ actor, envelope });
    expect(replay).toEqual(first);
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
    expect(
        await Action.count({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: envelope.request_id,
            },
        })
    ).toBe(1);
    await task.reload();
    expect(task.name).toBe('External fact after first response');
    expect(task.planner_revision).toBe(2);
});

test.each([
    [
        'safe extra response key',
        '00000000-0000-4000-8000-000000000641',
        '00000000-0000-4000-8000-000000000644',
        (metadata) => {
            metadata.terminal_response.replay_note = 'tampered';
        },
    ],
    [
        'safe-key effect mismatch',
        '00000000-0000-4000-8000-000000000642',
        '00000000-0000-4000-8000-000000000645',
        (metadata) => {
            metadata.terminal_effects[0].after.name = 'Tampered terminal';
        },
    ],
    [
        'coherent safe extra effect key',
        '00000000-0000-4000-8000-000000000643',
        '00000000-0000-4000-8000-000000000646',
        (metadata) => {
            metadata.terminal_response.effects[0].replay_note = 'tampered';
            metadata.terminal_effects[0].replay_note = 'tampered';
        },
    ],
    [
        'coherent task_update lifecycle mutation',
        '00000000-0000-4000-8000-000000000647',
        '00000000-0000-4000-8000-000000000648',
        (metadata) => {
            metadata.terminal_response.effects[0].after.status =
                Task.STATUS.WAITING;
            metadata.terminal_effects[0].after.status = Task.STATUS.WAITING;
        },
    ],
    [
        'coherent impossible task name',
        '00000000-0000-4000-8000-000000000699',
        '00000000-0000-4000-8000-000000000700',
        (metadata) => {
            metadata.terminal_response.effects[0].after.name = 'x'.repeat(151);
            metadata.terminal_effects[0].after.name = 'x'.repeat(151);
        },
    ],
    [
        'coherent non-normalized task tags',
        '00000000-0000-4000-8000-000000000701',
        '00000000-0000-4000-8000-000000000702',
        (metadata) => {
            metadata.terminal_response.effects[0].after.tag_names = ['e\u0301'];
            metadata.terminal_effects[0].after.tag_names = ['e\u0301'];
        },
    ],
    [
        'coherent archived task update',
        '00000000-0000-4000-8000-000000000703',
        '00000000-0000-4000-8000-000000000704',
        (metadata) => {
            const archivedAt = '2026-08-31T10:00:00.000Z';
            for (const effect of [
                metadata.terminal_response.effects[0],
                metadata.terminal_effects[0],
            ]) {
                effect.before.archived_at = archivedAt;
                effect.after.archived_at = archivedAt;
            }
        },
    ],
    [
        'coherent alternate effect uid',
        '00000000-0000-4000-8000-000000000732',
        '00000000-0000-4000-8000-000000000733',
        (metadata) => {
            const alternateUid = '00000000-0000-4000-8000-000000000734';
            metadata.terminal_response.effects[0].uid = alternateUid;
            metadata.terminal_effects[0].uid = alternateUid;
        },
    ],
    [
        'coherent unrequested task update field',
        '00000000-0000-4000-8000-000000000801',
        '00000000-0000-4000-8000-000000000802',
        (metadata) => {
            metadata.terminal_response.effects[0].after.priority = 1;
            metadata.terminal_effects[0].after.priority = 1;
        },
    ],
])(
    'rejects %s in a stored terminal before every live read',
    async (label, taskUid, requestId, mutate) => {
        const slug = label.replaceAll(' ', '-');
        const owner = await createPlannerOwner({
            email: `tampered-${slug}@example.com`,
            uid: `tampered-${slug}`,
        });
        const task = await createPlannerTask(owner, {
            uid: taskUid,
            name: 'Before',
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
                    type: 'task_update',
                    uid: task.uid,
                    expected_revision: 1,
                    name: 'After',
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        const envelope = {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        };
        await applyPlannerChanges({ actor, envelope });
        const receipt = await Action.findOne({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        });
        const metadata = JSON.parse(JSON.stringify(receipt.metadata));
        mutate(metadata);
        receipt.metadata = metadata;
        receipt.changed('metadata', true);
        await receipt.save({ silent: true });

        const forbiddenLiveReads = [
            [Task, 'findOne'],
            [Task, 'findByPk'],
            [Task, 'findAll'],
            [ScheduleBlock, 'findOne'],
            [ScheduleBlock, 'findByPk'],
            [ScheduleBlock, 'findAll'],
            [Project, 'findOne'],
            [Project, 'findByPk'],
            [Project, 'findAll'],
            [Goal, 'findOne'],
            [Goal, 'findByPk'],
            [Goal, 'findAll'],
            [Area, 'findOne'],
            [Area, 'findByPk'],
            [Area, 'findAll'],
            [User, 'findOne'],
            [User, 'findByPk'],
        ].map(([model, method]) => jest.spyOn(model, method));
        await expect(
            applyPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
        for (const read of forbiddenLiveReads)
            expect(read).not.toHaveBeenCalled();
        for (const read of forbiddenLiveReads) read.mockRestore();
    }
);

test('replay rejects a coherently changed omitted task_create default before every live read', async () => {
    const owner = await createPlannerOwner({
        email: 'tampered-task-create-default@example.com',
        uid: 'tampered-task-create-default-owner',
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
                type: 'task_create',
                uid: '00000000-0000-4000-8000-000000000803',
                expected_absent: true,
                name: 'Created with defaults',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000804',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: {
            resource_type: 'life_planner_receipt',
            resource_uid: envelope.request_id,
        },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects[0].after.priority = 1;
    metadata.terminal_effects[0].after.priority = 1;
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [Task, 'findOne'],
        [Task, 'findByPk'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findByPk'],
        [ScheduleBlock, 'findAll'],
        [Project, 'findOne'],
        [Project, 'findByPk'],
        [Project, 'findAll'],
        [Goal, 'findOne'],
        [Goal, 'findByPk'],
        [Goal, 'findAll'],
        [Area, 'findOne'],
        [Area, 'findByPk'],
        [Area, 'findAll'],
        [User, 'findOne'],
        [User, 'findByPk'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('replay rejects empty terminal arrays for a successful task_create before every live read', async () => {
    const owner = await createPlannerOwner({
        email: 'tampered-empty-task-create-terminal@example.com',
        uid: 'tampered-empty-task-create-terminal-owner',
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
                type: 'task_create',
                uid: '00000000-0000-4000-8000-000000000805',
                expected_absent: true,
                name: 'Created before terminal tampering',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000806',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: {
            resource_type: 'life_planner_receipt',
            resource_uid: envelope.request_id,
        },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects = [];
    metadata.terminal_effects = [];
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [Task, 'findOne'],
        [Task, 'findByPk'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findByPk'],
        [ScheduleBlock, 'findAll'],
        [Project, 'findOne'],
        [Project, 'findByPk'],
        [Project, 'findAll'],
        [Goal, 'findOne'],
        [Goal, 'findByPk'],
        [Goal, 'findAll'],
        [Area, 'findOne'],
        [Area, 'findByPk'],
        [Area, 'findAll'],
        [User, 'findOne'],
        [User, 'findByPk'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('replay rejects empty terminal arrays for a successful task archive before every live read', async () => {
    const owner = await createPlannerOwner({
        email: 'tampered-empty-task-archive-terminal@example.com',
        uid: 'tampered-empty-task-archive-terminal-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000832',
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'archive',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000833',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects = [];
    metadata.terminal_effects = [];
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const taskRead = jest.spyOn(Task, 'findAll');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
    taskRead.mockRestore();
    blockRead.mockRestore();
});

test.each([
    ['block_create', 807],
    ['block_cancel', 810],
    ['block_restore', 813],
])(
    'replay rejects empty terminal arrays for a successful %s before every live read',
    async (operationType, seed) => {
        const owner = await createPlannerOwner({
            email: `tampered-empty-${operationType}@example.com`,
            uid: `tampered-empty-${operationType}-owner`,
        });
        const taskUid = `00000000-0000-4000-8000-${String(seed).padStart(
            12,
            '0'
        )}`;
        const blockUid = `00000000-0000-4000-8000-${String(seed + 1).padStart(
            12,
            '0'
        )}`;
        const requestId = `00000000-0000-4000-8000-${String(seed + 2).padStart(
            12,
            '0'
        )}`;
        const task = await createPlannerTask(owner, { uid: taskUid });
        const block =
            operationType === 'block_create'
                ? null
                : await createPlannerBlock(owner, task, {
                      uid: blockUid,
                      start_at: '2026-09-29T08:00:00.000Z',
                      end_at: '2026-09-29T08:30:00.000Z',
                      state:
                          operationType === 'block_restore'
                              ? 'cancelled'
                              : 'scheduled',
                      cancelled_at:
                          operationType === 'block_restore'
                              ? new Date('2026-09-29T07:00:00.000Z')
                              : null,
                      lock_policy: 'flexible',
                      version: 1,
                  });
        const actor = {
            kind: 'ui',
            userId: owner.id,
            ownerUid: owner.uid,
            ownerTimeZone: owner.timezone,
            apiTokenId: null,
        };
        const operation =
            operationType === 'block_create'
                ? {
                      type: operationType,
                      uid: blockUid,
                      expected_absent: true,
                      task_uid: task.uid,
                      kind: 'task',
                      start_at: '2026-09-29T08:00:00.000Z',
                      end_at: '2026-09-29T08:30:00.000Z',
                      lock_policy: 'flexible',
                      notification_mode: 'default',
                  }
                : {
                      type: operationType,
                      uid: block.uid,
                      expected_version: 1,
                  };
        const base = {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [operation],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        const envelope = {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        };
        await applyPlannerChanges({ actor, envelope });
        const receipt = await Action.findOne({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        });
        const metadata = JSON.parse(JSON.stringify(receipt.metadata));
        metadata.terminal_response.effects = [];
        metadata.terminal_effects = [];
        receipt.metadata = metadata;
        receipt.changed('metadata', true);
        await receipt.save({ silent: true });

        const forbiddenLiveReads = [
            [Task, 'findOne'],
            [Task, 'findByPk'],
            [Task, 'findAll'],
            [ScheduleBlock, 'findOne'],
            [ScheduleBlock, 'findByPk'],
            [ScheduleBlock, 'findAll'],
            [Project, 'findOne'],
            [Project, 'findByPk'],
            [Project, 'findAll'],
            [Goal, 'findOne'],
            [Goal, 'findByPk'],
            [Goal, 'findAll'],
            [Area, 'findOne'],
            [Area, 'findByPk'],
            [Area, 'findAll'],
            [User, 'findOne'],
            [User, 'findByPk'],
        ].map(([model, method]) => jest.spyOn(model, method));
        await expect(
            applyPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
        for (const read of forbiddenLiveReads)
            expect(read).not.toHaveBeenCalled();
        for (const read of forbiddenLiveReads) read.mockRestore();
    }
);

test('replay rejects a terminal context hash for a null-context receipt before live reads', async () => {
    const owner = await createPlannerOwner({
        email: 'tampered-null-terminal-context@example.com',
        uid: 'tampered-null-terminal-context-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000816',
        name: 'Before null context',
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After null context',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000817',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.context_etag = 'a'.repeat(64);
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const taskRead = jest.spyOn(Task, 'findAll');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
    taskRead.mockRestore();
    blockRead.mockRestore();
});

test('replay rejects a null terminal context hash for a ranged receipt before live reads', async () => {
    const owner = await createPlannerOwner({
        email: 'tampered-ranged-terminal-context@example.com',
        uid: 'tampered-ranged-terminal-context-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000818',
        name: 'Before ranged context',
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
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After ranged context',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000819',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    const first = await applyPlannerChanges({ actor, envelope });
    expect(first.context_etag).toEqual(expect.stringMatching(/^[a-f0-9]{64}$/));
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.context_etag = null;
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const taskRead = jest.spyOn(Task, 'findAll');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
    taskRead.mockRestore();
    blockRead.mockRestore();
});

test('receipt seals exactly one domain-separated settings precondition with complete defaults', async () => {
    const owner = await createPlannerOwner({
        email: 'settings-precondition@example.com',
        uid: 'settings-precondition-owner',
        ui_settings: {
            project: { details: { showMetrics: false } },
            life_planner: {
                default_max_load_minutes: 420,
                ignored_future_key: 'not hashed',
            },
        },
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000834',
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                priority: 1,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000835',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const settingsPreconditions =
        receipt.metadata.receipt_seal.preconditions.filter(
            (item) => item.kind === 'settings'
        );
    expect(settingsPreconditions).toEqual([
        {
            kind: 'settings',
            owner_uid: owner.uid,
            expected_settings_etag: sha256Jcs({
                owner_uid: owner.uid,
                timezone: owner.timezone,
                life_planner: {
                    ...EMPTY_LIFE_PLANNER_SETTINGS,
                    default_max_load_minutes: 420,
                },
            }),
        },
    ]);
});

test('preview hash commits planner settings and owner timezone but ignores unrelated UI settings', async () => {
    const owner = await createPlannerOwner({
        email: 'settings-hash@example.com',
        uid: 'settings-hash-owner',
        timezone: 'UTC',
        ui_settings: {
            project: { details: { showMetrics: false } },
            life_planner: { default_max_load_minutes: 300 },
        },
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000836',
        planner_revision: 1,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const envelope = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                priority: 1,
            },
        ],
    };

    const baseline = await previewPlannerChanges({ actor, envelope });
    await owner.update({
        ui_settings: {
            project: { details: { showMetrics: true } },
            life_planner: { default_max_load_minutes: 300 },
        },
    });
    const unrelatedChange = await previewPlannerChanges({ actor, envelope });
    expect(unrelatedChange.preview_hash).toBe(baseline.preview_hash);

    await owner.update({
        ui_settings: {
            project: { details: { showMetrics: true } },
            life_planner: { default_max_load_minutes: 420 },
        },
    });
    const plannerChange = await previewPlannerChanges({ actor, envelope });
    expect(plannerChange.preview_hash).not.toBe(baseline.preview_hash);

    await owner.update({ timezone: 'Europe/Moscow' });
    actor.ownerTimeZone = 'Europe/Moscow';
    const timezoneChange = await previewPlannerChanges({ actor, envelope });
    expect(timezoneChange.preview_hash).not.toBe(plannerChange.preview_hash);
});

test('fresh apply rejects a preview after planner settings change without partial writes', async () => {
    const owner = await createPlannerOwner({
        email: 'settings-stale-preview@example.com',
        uid: 'settings-stale-preview-owner',
        ui_settings: { life_planner: { default_max_load_minutes: 300 } },
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000837',
        planner_revision: 1,
        priority: 0,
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                priority: 1,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await owner.update({
        ui_settings: { life_planner: { default_max_load_minutes: 420 } },
    });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000838',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };

    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 409, code: 'PREVIEW_CHANGED' });
    await task.reload();
    expect(task.priority).toBe(0);
    expect(task.planner_revision).toBe(1);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
    expect(
        await Action.count({ where: { resource_uid: envelope.request_id } })
    ).toBe(0);
});

test('exact block replay survives a timezone change without live reads while a fresh overnight request is rejected', async () => {
    const owner = await createPlannerOwner({
        email: 'timezone-neutral-replay@example.com',
        uid: 'timezone-neutral-replay-owner',
        timezone: 'UTC',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000839',
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: 'UTC',
        apiTokenId: null,
    };
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'block_create',
                uid: '00000000-0000-4000-8000-000000000840',
                expected_absent: true,
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-03T20:30:00.000Z',
                end_at: '2026-09-03T21:30:00.000Z',
                lock_policy: 'flexible',
                notification_mode: 'default',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000841',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    const first = await applyPlannerChanges({ actor, envelope });
    await owner.update({ timezone: 'Europe/Moscow' });
    const changedActor = { ...actor, ownerTimeZone: 'Europe/Moscow' };
    const forbiddenLiveReads = [
        [Task, 'findOne'],
        [Task, 'findByPk'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findByPk'],
        [ScheduleBlock, 'findAll'],
        [Project, 'findOne'],
        [Project, 'findByPk'],
        [Project, 'findAll'],
        [Goal, 'findOne'],
        [Goal, 'findByPk'],
        [Goal, 'findAll'],
        [Area, 'findOne'],
        [Area, 'findByPk'],
        [Area, 'findAll'],
        [User, 'findOne'],
        [User, 'findByPk'],
    ].map(([model, method]) => jest.spyOn(model, method));
    expect(
        await applyPlannerChanges({ actor: changedActor, envelope })
    ).toEqual(first);
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();

    const newRequestId = '00000000-0000-4000-8000-000000000849';
    await expect(
        applyPlannerChanges({
            actor: changedActor,
            envelope: { ...envelope, request_id: newRequestId },
        })
    ).rejects.toMatchObject({ status: 422, code: 'OVERNIGHT_BLOCK' });
    expect(
        await ScheduleBlock.count({
            where: { user_id: owner.id, uid: base.operations[0].uid },
        })
    ).toBe(1);
    expect(await Action.count({ where: { resource_uid: newRequestId } })).toBe(
        0
    );

    const fresh = {
        ...base,
        operations: [
            {
                ...base.operations[0],
                uid: '00000000-0000-4000-8000-000000000842',
            },
        ],
    };
    await expect(
        previewPlannerChanges({ actor: changedActor, envelope: fresh })
    ).rejects.toMatchObject({ status: 422, code: 'OVERNIGHT_BLOCK' });
});

test.each(['missing', 'duplicate', 'wrong owner'])(
    'replay rejects a %s settings precondition before every live read',
    async (mutation) => {
        const slug = mutation.replaceAll(' ', '-');
        const owner = await createPlannerOwner({
            email: `settings-receipt-${slug}@example.com`,
            uid: `settings-receipt-${slug}-owner`,
        });
        const task = await createPlannerTask(owner, {
            uid: {
                missing: '00000000-0000-4000-8000-000000000843',
                duplicate: '00000000-0000-4000-8000-000000000845',
                'wrong owner': '00000000-0000-4000-8000-000000000847',
            }[mutation],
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
                    type: 'task_update',
                    uid: task.uid,
                    expected_revision: 1,
                    priority: 1,
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        const requestId = {
            missing: '00000000-0000-4000-8000-000000000844',
            duplicate: '00000000-0000-4000-8000-000000000846',
            'wrong owner': '00000000-0000-4000-8000-000000000848',
        }[mutation];
        const envelope = {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        };
        await applyPlannerChanges({ actor, envelope });
        const receipt = await Action.findOne({
            where: { resource_uid: requestId },
        });
        const metadata = JSON.parse(JSON.stringify(receipt.metadata));
        const settingsIndex = metadata.receipt_seal.preconditions.findIndex(
            (item) => item.kind === 'settings'
        );
        const settings = metadata.receipt_seal.preconditions[settingsIndex];
        if (mutation === 'missing') {
            metadata.receipt_seal.preconditions.splice(settingsIndex, 1);
        } else if (mutation === 'duplicate') {
            metadata.receipt_seal.preconditions.splice(
                settingsIndex,
                0,
                JSON.parse(JSON.stringify(settings))
            );
        } else {
            settings.owner_uid = 'different-owner';
        }
        metadata.request_hash = computeApplyRequestHash(metadata.receipt_seal);
        receipt.metadata = metadata;
        receipt.changed('metadata', true);
        await receipt.save({ silent: true });

        const forbiddenLiveReads = [
            [Task, 'findOne'],
            [Task, 'findByPk'],
            [Task, 'findAll'],
            [ScheduleBlock, 'findOne'],
            [ScheduleBlock, 'findByPk'],
            [ScheduleBlock, 'findAll'],
            [Project, 'findOne'],
            [Project, 'findByPk'],
            [Project, 'findAll'],
            [Goal, 'findOne'],
            [Goal, 'findByPk'],
            [Goal, 'findAll'],
            [Area, 'findOne'],
            [Area, 'findByPk'],
            [Area, 'findAll'],
            [User, 'findOne'],
            [User, 'findByPk'],
        ].map(([model, method]) => jest.spyOn(model, method));
        await expect(
            applyPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({
            status: 500,
            code: 'INVALID_APPLY_RECEIPT',
        });
        for (const read of forbiddenLiveReads)
            expect(read).not.toHaveBeenCalled();
        for (const read of forbiddenLiveReads) read.mockRestore();
    }
);

test('replay rejects a primary Task precondition that no longer matches its sealed operation before live reads', async () => {
    const owner = await createPlannerOwner({
        email: 'tampered-primary-precondition@example.com',
        uid: 'tampered-primary-precondition-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000871',
        planner_revision: 1,
        priority: 0,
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                priority: 1,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000872',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    const precondition = metadata.receipt_seal.preconditions.find(
        (item) => item.kind === 'row' && item.target_type === 'task'
    );
    precondition.expected_revision = 2;
    metadata.request_hash = computeApplyRequestHash(metadata.receipt_seal);
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [User, 'findOne'],
        [Task, 'findOne'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findAll'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('preview and apply at distinct DB clocks keep one hash until the cut changes, then materialize apply time', async () => {
    const owner = await createPlannerOwner({
        email: 'symbolic-clock@example.com',
        uid: 'owner-symbolic-clock',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000625',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000626',
        start_at: '2026-09-01T09:00:00.000Z',
        end_at: '2026-09-01T09:30:00.000Z',
        lock_policy: 'flexible',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'archive',
            },
        ],
    };
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                uid: task.uid,
                after: expect.objectContaining({
                    archived_at: APPLY_TRANSACTION_TIME_V1,
                }),
            }),
            expect.objectContaining({
                uid: block.uid,
                after: expect.objectContaining({
                    cancelled_at: APPLY_TRANSACTION_TIME_V1,
                }),
            }),
        ])
    );

    __setTransactionNowMs(Date.parse('2026-09-01T08:30:00.000Z'));
    const response = await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000627',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    expect(response.request_id).toBe('00000000-0000-4000-8000-000000000627');
    await Promise.all([task.reload(), block.reload()]);
    expect(task.archived_at.toISOString()).toBe('2026-09-01T08:30:00.000Z');
    expect(block.cancelled_at.toISOString()).toBe('2026-09-01T08:30:00.000Z');
});

test('same request ID with changed payload is an idempotency conflict', async () => {
    const owner = await createPlannerOwner({
        email: 'conflict@example.com',
        uid: 'owner-conflict',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000623',
        name: 'Before conflict',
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'First value',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const requestId = '00000000-0000-4000-8000-000000000620';
    await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });

    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: requestId,
                operations: [
                    {
                        type: 'task_update',
                        uid: task.uid,
                        expected_revision: 1,
                        name: 'Divergent value',
                    },
                ],
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).rejects.toMatchObject({
        status: 409,
        code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(
        await Action.count({
            where: {
                resource_type: 'life_planner_receipt',
                resource_uid: requestId,
            },
        })
    ).toBe(1);
});

test('two proposed overlapping creates are rejected from the composed final schedule with zero writes', async () => {
    const owner = await createPlannerOwner({
        email: 'batch-overlap@example.com',
        uid: 'batch-overlap-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000632',
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const envelope = {
        contract_version: 1,
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'block_create',
                uid: '00000000-0000-4000-8000-000000000633',
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T09:00:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
            {
                type: 'block_create',
                uid: '00000000-0000-4000-8000-000000000634',
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-03T08:30:00.000Z',
                end_at: '2026-09-03T09:30:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
        ],
    };

    await expect(
        previewPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ code: 'OVERLAP' });
    expect(await ScheduleBlock.count({ where: { user_id: owner.id } })).toBe(0);
    expect(
        await Action.count({ where: { resource_type: 'life_planner_receipt' } })
    ).toBe(0);
});

test('one final overlay admits cancel-and-create in the freed interval', async () => {
    const owner = await createPlannerOwner({
        email: 'batch-free@example.com',
        uid: 'batch-free-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000635',
    });
    const oldBlock = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000636',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T09:00:00.000Z',
        version: 1,
    });
    const newUid = '00000000-0000-4000-8000-000000000637';
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const base = {
        contract_version: 1,
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'block_cancel',
                uid: oldBlock.uid,
                expected_version: 1,
            },
            {
                type: 'block_create',
                uid: newUid,
                task_uid: task.uid,
                kind: 'task',
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T09:00:00.000Z',
                lock_policy: 'flexible',
                expected_absent: true,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000638',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });

    await oldBlock.reload();
    expect(oldBlock.state).toBe('cancelled');
    expect(
        await ScheduleBlock.findOne({
            where: { user_id: owner.id, uid: newUid, state: 'scheduled' },
        })
    ).not.toBeNull();
});

test('two adjacent blocks can swap intervals because validation uses final state', async () => {
    const owner = await createPlannerOwner({
        email: 'batch-swap@example.com',
        uid: 'batch-swap-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000639',
    });
    const first = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000640',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        version: 1,
    });
    const second = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000641',
        start_at: '2026-09-03T08:30:00.000Z',
        end_at: '2026-09-03T09:00:00.000Z',
        version: 1,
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
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'block_move',
                uid: first.uid,
                expected_version: 1,
                start_at: '2026-09-03T08:30:00.000Z',
                end_at: '2026-09-03T09:00:00.000Z',
            },
            {
                type: 'block_move',
                uid: second.uid,
                expected_version: 1,
                start_at: '2026-09-03T08:00:00.000Z',
                end_at: '2026-09-03T08:30:00.000Z',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000642',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });

    await Promise.all([first.reload(), second.reload()]);
    expect([
        first.start_at.toISOString(),
        second.start_at.toISOString(),
    ]).toEqual(['2026-09-03T08:30:00.000Z', '2026-09-03T08:00:00.000Z']);
});

test('a lifecycle-generated block effect cannot conflict with an explicit effect', async () => {
    const owner = await createPlannerOwner({
        email: 'batch-effect-conflict@example.com',
        uid: 'batch-effect-conflict-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000643',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000644',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        version: 1,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const envelope = {
        contract_version: 1,
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'archive',
            },
            {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T09:00:00.000Z',
                end_at: '2026-09-03T09:30:00.000Z',
            },
        ],
    };

    await expect(
        previewPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ code: 'CONFLICTING_BLOCK_EFFECT' });
    await Promise.all([task.reload(), block.reload()]);
    expect([
        task.archived_at,
        task.planner_revision,
        block.state,
        block.version,
    ]).toEqual([null, 1, 'scheduled', 1]);
});

const terminalCreateCases = ['done', 'cancelled', 'archive'].flatMap(
    (terminalAction, actionIndex) =>
        ['lifecycle-first', 'create-first'].map((order, orderIndex) => ({
            terminalAction,
            actionIndex,
            order,
            orderIndex,
        }))
);

test.each(terminalCreateCases)(
    '$order rejects $terminalAction plus block_create from the composed Task/block state',
    async ({ terminalAction, actionIndex, order, orderIndex }) => {
        const owner = await createPlannerOwner({
            email: `terminal-create-${terminalAction}-${order}@example.com`,
            uid: `terminal-create-${terminalAction}-${order}`,
        });
        const suffix = String(actionIndex * 10 + orderIndex).padStart(12, '0');
        const task = await createPlannerTask(owner, {
            uid: `00000000-0000-4000-8019-${suffix}`,
            status: Task.STATUS.NOT_STARTED,
            planner_revision: 1,
        });
        const blockUid = `00000000-0000-4000-8020-${suffix}`;
        const actor = {
            kind: 'ui',
            userId: owner.id,
            ownerUid: owner.uid,
            ownerTimeZone: owner.timezone,
            apiTokenId: null,
        };
        const lifecycle =
            terminalAction === 'archive'
                ? {
                      type: 'task_lifecycle',
                      uid: task.uid,
                      expected_revision: 1,
                      action: 'archive',
                  }
                : {
                      type: 'task_lifecycle',
                      uid: task.uid,
                      expected_revision: 1,
                      action: 'set_state',
                      state: terminalAction,
                  };
        const create = {
            type: 'block_create',
            uid: blockUid,
            task_uid: task.uid,
            kind: 'task',
            start_at: '2026-09-03T10:00:00.000Z',
            end_at: '2026-09-03T10:30:00.000Z',
            lock_policy: 'flexible',
            notification_mode: 'default',
            expected_absent: true,
        };
        const operations =
            order === 'lifecycle-first'
                ? [lifecycle, create]
                : [create, lifecycle];
        const envelope = {
            contract_version: 1,
            ...(await contextTriple(actor)),
            operations,
        };

        await expect(
            previewPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({
            status: 409,
            code: 'TASK_NOT_SCHEDULABLE',
        });
        await task.reload();
        expect([task.status, task.archived_at, task.planner_revision]).toEqual([
            Task.STATUS.NOT_STARTED,
            null,
            1,
        ]);
        expect(await ScheduleBlock.count({ where: { uid: blockUid } })).toBe(0);
        expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
        expect(
            await Action.count({
                where: { resource_type: 'life_planner_receipt' },
            })
        ).toBe(0);
    }
);

test('Action failure rolls back Task, block, TaskEvent, and receipt', async () => {
    const owner = await createPlannerOwner({
        email: 'audit-rollback@example.com',
        uid: 'owner-audit-rollback',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000621',
        name: 'Before',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000624',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        version: 1,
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
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After',
            },
            {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T09:00:00.000Z',
                end_at: '2026-09-03T09:30:00.000Z',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const create = jest
        .spyOn(Action, 'create')
        .mockRejectedValueOnce(new Error('AUDIT_WRITE_FAILED'));
    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: '00000000-0000-4000-8000-000000000622',
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).rejects.toThrow('AUDIT_WRITE_FAILED');
    create.mockRestore();

    await Promise.all([task.reload(), block.reload()]);
    expect(task.name).toBe('Before');
    expect(task.planner_revision).toBe(1);
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.version,
    ]).toEqual(['2026-09-03T08:00:00.000Z', '2026-09-03T08:30:00.000Z', 1]);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
    expect(
        await Action.count({
            where: {
                resource_uid: '00000000-0000-4000-8000-000000000622',
            },
        })
    ).toBe(0);
});

test('receipt failure rolls back flexible and chosen protected lifecycle cancellations atomically', async () => {
    const owner = await createPlannerOwner({
        email: 'cancel-rollback@example.com',
        uid: 'owner-cancel-rollback',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000628',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const flexible = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000629',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        lock_policy: 'flexible',
        reminder_status: 'pending',
    });
    const protectedBlock = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000630',
        start_at: '2026-09-03T09:00:00.000Z',
        end_at: '2026-09-03T09:30:00.000Z',
        lock_policy: 'protected',
        reminder_status: 'sent',
        reminder_attempt_id: 'terminal-attempt',
        reminder_attempted_at: new Date('2026-09-02T09:00:00.000Z'),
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const create = jest
        .spyOn(Action, 'create')
        .mockRejectedValueOnce(new Error('AUDIT_WRITE_FAILED'));
    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: '00000000-0000-4000-8000-000000000631',
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: { [protectedBlock.uid]: 'cancel' },
            },
        })
    ).rejects.toThrow('AUDIT_WRITE_FAILED');
    create.mockRestore();

    await Promise.all([
        task.reload(),
        flexible.reload(),
        protectedBlock.reload(),
    ]);
    expect([task.status, task.planner_revision]).toEqual([
        Task.STATUS.NOT_STARTED,
        1,
    ]);
    expect([
        flexible.state,
        flexible.version,
        flexible.reminder_status,
    ]).toEqual(['scheduled', 1, 'pending']);
    expect([
        protectedBlock.state,
        protectedBlock.version,
        protectedBlock.reminder_status,
    ]).toEqual(['scheduled', 1, 'sent']);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
    expect(
        await Action.count({
            where: {
                resource_uid: '00000000-0000-4000-8000-000000000631',
            },
        })
    ).toBe(0);
});

test('replay rejects an omitted chosen protected lifecycle cancellation before live reads', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'omitted-protected-cancel@example.com',
        uid: 'omitted-protected-cancel-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000820',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000821',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        lock_policy: 'protected',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000822',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: { [block.uid]: 'cancel' },
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects =
        metadata.terminal_response.effects.filter(
            (effect) => effect.uid !== block.uid
        );
    metadata.terminal_effects = metadata.terminal_effects.filter(
        (effect) => effect.uid !== block.uid
    );
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const taskRead = jest.spyOn(Task, 'findAll');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
    taskRead.mockRestore();
    blockRead.mockRestore();
});

test('replay rejects every lifecycle block result for a protected keep choice before live reads', async () => {
    const transactionInstant = '2026-09-01T08:00:00.000Z';
    __setTransactionNowMs(Date.parse(transactionInstant));
    const owner = await createPlannerOwner({
        email: 'injected-protected-keep@example.com',
        uid: 'injected-protected-keep-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000823',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000824',
        start_at: '2026-09-03T09:00:00.000Z',
        end_at: '2026-09-03T09:30:00.000Z',
        lock_policy: 'protected',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000825',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: { [block.uid]: 'keep' },
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    const injected = JSON.parse(
        JSON.stringify(
            preview.normalized_effects.find(
                (effect) => effect.uid === block.uid
            )
        )
    );
    injected.before.lock_policy = 'flexible';
    injected.condition = null;
    injected.after.cancelled_at = transactionInstant;
    metadata.terminal_response.effects.unshift(injected);
    metadata.terminal_effects.unshift(JSON.parse(JSON.stringify(injected)));
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const taskRead = jest.spyOn(Task, 'findAll');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
    taskRead.mockRestore();
    blockRead.mockRestore();
});

test.each([
    ['flexible', 826, 'block_cancel'],
    ['locked', 829, 'block_retained'],
])(
    'replay rejects an omitted unconditional %s lifecycle result before live reads',
    async (lockPolicy, seed, expectedType) => {
        __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
        const owner = await createPlannerOwner({
            email: `omitted-${lockPolicy}-lifecycle@example.com`,
            uid: `omitted-${lockPolicy}-lifecycle-owner`,
        });
        const taskUid = `00000000-0000-4000-8000-${String(seed).padStart(
            12,
            '0'
        )}`;
        const blockUid = `00000000-0000-4000-8000-${String(seed + 1).padStart(
            12,
            '0'
        )}`;
        const requestId = `00000000-0000-4000-8000-${String(seed + 2).padStart(
            12,
            '0'
        )}`;
        const task = await createPlannerTask(owner, {
            uid: taskUid,
            planner_revision: 1,
        });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid,
            start_at: '2026-09-03T10:00:00.000Z',
            end_at: '2026-09-03T10:30:00.000Z',
            lock_policy: lockPolicy,
            version: 1,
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
                    type: 'task_lifecycle',
                    uid: task.uid,
                    expected_revision: 1,
                    action: 'set_state',
                    state: 'cancelled',
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        const envelope = {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        };
        const first = await applyPlannerChanges({ actor, envelope });
        expect(first.effects).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ type: expectedType, uid: block.uid }),
            ])
        );
        const receipt = await Action.findOne({
            where: { resource_uid: requestId },
        });
        const metadata = JSON.parse(JSON.stringify(receipt.metadata));
        metadata.terminal_response.effects =
            metadata.terminal_response.effects.filter(
                (effect) => effect.uid !== block.uid
            );
        metadata.terminal_effects = metadata.terminal_effects.filter(
            (effect) => effect.uid !== block.uid
        );
        receipt.metadata = metadata;
        receipt.changed('metadata', true);
        await receipt.save({ silent: true });

        const taskRead = jest.spyOn(Task, 'findAll');
        const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
        await expect(
            applyPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({
            status: 500,
            code: 'INVALID_APPLY_RECEIPT',
        });
        expect(taskRead).not.toHaveBeenCalled();
        expect(blockRead).not.toHaveBeenCalled();
        taskRead.mockRestore();
        blockRead.mockRestore();
    }
);

test('locked lifecycle retention is preserved in terminal response and replay without dispatch', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'locked-terminal-fact@example.com',
        uid: 'locked-terminal-fact-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000681',
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const locked = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000682',
        start_at: '2026-09-03T09:00:00.000Z',
        end_at: '2026-09-03T09:30:00.000Z',
        lock_policy: 'locked',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(preview.normalized_effects).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                type: 'block_retained',
                uid: locked.uid,
            }),
        ])
    );
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000683',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    const first = await applyPlannerChanges({ actor, envelope });
    expect(first.effects).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                type: 'block_retained',
                uid: locked.uid,
            }),
        ])
    );
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);

    await Promise.all([task.reload(), locked.reload()]);
    expect(task.status).toBe(Task.STATUS.CANCELLED);
    expect([locked.state, locked.version]).toEqual(['scheduled', 1]);
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    expect(receipt.metadata.terminal_effects).toEqual(first.effects);
});

test('replay rejects a coherent lifecycle retained block with an invalid source interval before live reads', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'retained-invalid-source-interval@example.com',
        uid: 'retained-invalid-source-interval-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000853',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000854',
        start_at: '2026-09-03T09:00:00.000Z',
        end_at: '2026-09-03T09:30:00.000Z',
        lock_policy: 'locked',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000855',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    for (const effects of [
        metadata.terminal_response.effects,
        metadata.terminal_effects,
    ]) {
        const effect = effects.find((item) => item.uid === block.uid);
        for (const snapshot of [effect.before, effect.after]) {
            snapshot.start_at = '2026-09-03T09:30:00.000Z';
            snapshot.end_at = '2026-09-03T09:00:00.000Z';
        }
    }
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [User, 'findOne'],
        [User, 'findByPk'],
        [Task, 'findOne'],
        [Task, 'findByPk'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findByPk'],
        [ScheduleBlock, 'findAll'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('replay rejects a lifecycle block result claimed by a direct no-op operation before live reads', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'lifecycle-direct-noop@example.com',
        uid: 'lifecycle-direct-noop-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000865',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000866',
        start_at: '2026-09-03T11:00:00.000Z',
        end_at: '2026-09-03T11:30:00.000Z',
        lock_policy: 'flexible',
        outcome: null,
        version: 1,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const lifecycle = {
        type: 'task_lifecycle',
        uid: task.uid,
        expected_revision: 1,
        action: 'set_state',
        state: 'cancelled',
    };
    const base = {
        contract_version: 1,
        ...(await contextTriple(actor)),
        operations: [lifecycle],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000867',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const directNoop = {
        type: 'block_outcome',
        uid: block.uid,
        expected_version: 1,
        outcome: null,
    };
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.receipt_seal.normalized_operations.push(directNoop);
    metadata.request_hash = computeApplyRequestHash(metadata.receipt_seal);
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [User, 'findOne'],
        [Task, 'findOne'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findAll'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...envelope,
                operations: [lifecycle, directNoop],
            },
        })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('replay rejects a lifecycle cancellation whose block was not strictly future at transaction time', async () => {
    const transactionInstant = '2026-09-01T08:00:00.000Z';
    __setTransactionNowMs(Date.parse(transactionInstant));
    const owner = await createPlannerOwner({
        email: 'historical-lifecycle-cancel@example.com',
        uid: 'historical-lifecycle-cancel-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000875',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000876',
        start_at: '2026-09-03T14:00:00.000Z',
        end_at: '2026-09-03T14:30:00.000Z',
        lock_policy: 'flexible',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000877',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    for (const effects of [
        metadata.terminal_response.effects,
        metadata.terminal_effects,
    ]) {
        const effect = effects.find((item) => item.uid === block.uid);
        effect.before.start_at = '2026-09-01T07:00:00.000Z';
        effect.before.end_at = '2026-09-01T07:30:00.000Z';
        expect(effect.after.cancelled_at).toBe(transactionInstant);
    }
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [User, 'findOne'],
        [Task, 'findOne'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findAll'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('preview rejects a lifecycle block result that collides with a direct no-op operation', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'preview-lifecycle-direct-noop@example.com',
        uid: 'preview-lifecycle-direct-noop-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000873',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000874',
        start_at: '2026-09-03T13:00:00.000Z',
        end_at: '2026-09-03T13:30:00.000Z',
        lock_policy: 'flexible',
        outcome: null,
        version: 1,
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const envelope = {
        contract_version: 1,
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'set_state',
                state: 'cancelled',
            },
            {
                type: 'block_outcome',
                uid: block.uid,
                expected_version: 1,
                outcome: null,
            },
        ],
    };

    await expect(
        previewPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICTING_BLOCK_EFFECT' });
    await Promise.all([task.reload(), block.reload()]);
    expect([task.status, task.planner_revision]).toEqual([
        Task.STATUS.NOT_STARTED,
        1,
    ]);
    expect([block.state, block.version, block.outcome]).toEqual([
        'scheduled',
        1,
        null,
    ]);
    expect(await TaskEvent.count({ where: { task_id: task.id } })).toBe(0);
    expect(await Action.count()).toBe(0);
});

test('replay rejects terminal effects with different transaction timestamps before live reads', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'split-terminal-timestamp@example.com',
        uid: 'split-terminal-timestamp-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000868',
        planner_revision: 1,
    });
    await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000869',
        start_at: '2026-09-03T12:00:00.000Z',
        end_at: '2026-09-03T12:30:00.000Z',
        lock_policy: 'flexible',
        version: 1,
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
                type: 'task_lifecycle',
                uid: task.uid,
                expected_revision: 1,
                action: 'archive',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000870',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    for (const effects of [
        metadata.terminal_response.effects,
        metadata.terminal_effects,
    ]) {
        const taskEffect = effects.find(
            (effect) => effect.target_type === 'task'
        );
        taskEffect.after.archived_at = '2026-09-01T08:01:00.000Z';
    }
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [User, 'findOne'],
        [Task, 'findOne'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findAll'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('coherent direct-block reminder tampering fails before live reads', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'tampered-block-terminal@example.com',
        uid: 'tampered-block-terminal-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000684',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000685',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        version: 1,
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
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T09:00:00.000Z',
                end_at: '2026-09-03T09:30:00.000Z',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000686',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects[0].after.reminder_for_start_at = null;
    metadata.terminal_effects[0].after.reminder_for_start_at = null;
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const taskRead = jest.spyOn(Task, 'findOne');
    const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({
        status: 500,
        code: 'INVALID_APPLY_RECEIPT',
    });
    expect(taskRead).not.toHaveBeenCalled();
    expect(blockRead).not.toHaveBeenCalled();
    taskRead.mockRestore();
    blockRead.mockRestore();
});

test('replay rejects a cancelled block preimage whose reminder tuple was not cleared', async () => {
    const owner = await createPlannerOwner({
        email: 'cancelled-reminder-preimage@example.com',
        uid: 'cancelled-reminder-preimage-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000862',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000863',
        start_at: '2026-09-03T10:00:00.000Z',
        end_at: '2026-09-03T10:30:00.000Z',
        state: 'cancelled',
        outcome: null,
        cancelled_at: new Date('2026-09-03T09:00:00.000Z'),
        reminder_for_start_at: null,
        reminder_due_at: null,
        reminder_status: 'not_eligible',
        reminder_attempt_id: null,
        reminder_attempting_at: null,
        reminder_attempted_at: null,
        reminder_failure_reason: null,
        version: 1,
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
                type: 'block_restore',
                uid: block.uid,
                expected_version: 1,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000864',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects[0].before.reminder_status = 'sent';
    metadata.terminal_effects[0].before.reminder_status = 'sent';
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    const forbiddenLiveReads = [
        [User, 'findOne'],
        [Task, 'findOne'],
        [Task, 'findAll'],
        [ScheduleBlock, 'findOne'],
        [ScheduleBlock, 'findAll'],
    ].map(([model, method]) => jest.spyOn(model, method));
    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
    for (const read of forbiddenLiveReads) expect(read).not.toHaveBeenCalled();
    for (const read of forbiddenLiveReads) read.mockRestore();
});

test('rejects a coherent stored direct-block no-op effect', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T11:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'terminal-block-noop@example.com',
        uid: 'terminal-block-noop-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000741',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000742',
        outcome: null,
        version: 1,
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
                type: 'block_outcome',
                uid: block.uid,
                expected_version: 1,
                outcome: 'done',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000743',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };
    await applyPlannerChanges({ actor, envelope });
    const receipt = await Action.findOne({
        where: { resource_uid: envelope.request_id },
    });
    const metadata = JSON.parse(JSON.stringify(receipt.metadata));
    metadata.terminal_response.effects[0].before.outcome = 'done';
    metadata.terminal_effects[0].before.outcome = 'done';
    receipt.metadata = metadata;
    receipt.changed('metadata', true);
    await receipt.save({ silent: true });

    await expect(
        applyPlannerChanges({ actor, envelope })
    ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
});

test.each([
    [
        'fractional-minute interval',
        '00000000-0000-4000-8000-000000000709',
        '00000000-0000-4000-8000-000000000710',
        '00000000-0000-4000-8000-000000000711',
        (effect) => {
            effect.after.start_at = '2026-09-03T09:00:30.000Z';
            effect.after.end_at = '2026-09-03T09:30:30.000Z';
        },
    ],
    [
        'overlong interval',
        '00000000-0000-4000-8000-000000000712',
        '00000000-0000-4000-8000-000000000713',
        '00000000-0000-4000-8000-000000000714',
        (effect) => {
            effect.after.start_at = '2026-09-03T09:00:00.000Z';
            effect.after.end_at = '2026-09-04T10:00:00.000Z';
        },
    ],
    [
        'owner-local overnight interval',
        '00000000-0000-4000-8000-000000000726',
        '00000000-0000-4000-8000-000000000727',
        '00000000-0000-4000-8000-000000000728',
        (effect) => {
            effect.after.start_at = '2026-09-03T20:30:00.000Z';
            effect.after.end_at = '2026-09-03T21:30:00.000Z';
        },
    ],
    [
        'cancelled source state',
        '00000000-0000-4000-8000-000000000735',
        '00000000-0000-4000-8000-000000000736',
        '00000000-0000-4000-8000-000000000737',
        (effect) => {
            effect.before.state = 'cancelled';
            effect.before.cancelled_at = '2026-09-01T07:00:00.000Z';
        },
    ],
    [
        'locked source state',
        '00000000-0000-4000-8000-000000000738',
        '00000000-0000-4000-8000-000000000739',
        '00000000-0000-4000-8000-000000000740',
        (effect) => {
            effect.before.lock_policy = 'locked';
        },
    ],
    [
        'reversed source interval',
        '00000000-0000-4000-8000-000000000850',
        '00000000-0000-4000-8000-000000000851',
        '00000000-0000-4000-8000-000000000852',
        (effect) => {
            effect.before.start_at = '2026-09-03T08:30:00.000Z';
            effect.before.end_at = '2026-09-03T08:00:00.000Z';
        },
    ],
    [
        'scheduled source with cancelled_at',
        '00000000-0000-4000-8000-000000000856',
        '00000000-0000-4000-8000-000000000857',
        '00000000-0000-4000-8000-000000000858',
        (effect) => {
            effect.before.cancelled_at = '2026-09-03T07:30:00.000Z';
        },
    ],
    [
        'attempted source reminder without attempt id',
        '00000000-0000-4000-8000-000000000859',
        '00000000-0000-4000-8000-000000000860',
        '00000000-0000-4000-8000-000000000861',
        (effect) => {
            effect.before.reminder_attempted_at = '2026-09-03T07:30:00.000Z';
            effect.before.reminder_attempt_id = null;
        },
    ],
])(
    'rejects a coherent stored direct-block %s',
    async (label, taskUid, blockUid, requestId, mutateEffect) => {
        __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
        const slug = label.replaceAll(' ', '-');
        const owner = await createPlannerOwner({
            email: `${slug}@example.com`,
            uid: `${slug}-owner`,
        });
        const task = await createPlannerTask(owner, { uid: taskUid });
        const block = await createPlannerBlock(owner, task, {
            uid: blockUid,
            start_at: '2026-09-03T08:00:00.000Z',
            end_at: '2026-09-03T08:30:00.000Z',
            version: 1,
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
                    type: 'block_move',
                    uid: block.uid,
                    expected_version: 1,
                    start_at: '2026-09-03T09:00:00.000Z',
                    end_at: '2026-09-03T09:30:00.000Z',
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        const envelope = {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        };
        await applyPlannerChanges({ actor, envelope });
        const receipt = await Action.findOne({
            where: { resource_uid: requestId },
        });
        const metadata = JSON.parse(JSON.stringify(receipt.metadata));
        for (const effect of [
            metadata.terminal_response.effects[0],
            metadata.terminal_effects[0],
        ]) {
            mutateEffect(effect);
        }
        receipt.metadata = metadata;
        receipt.changed('metadata', true);
        await receipt.save({ silent: true });

        const taskRead = jest.spyOn(Task, 'findOne');
        const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
        await expect(
            applyPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
        expect(taskRead).not.toHaveBeenCalled();
        expect(blockRead).not.toHaveBeenCalled();
        taskRead.mockRestore();
        blockRead.mockRestore();
    }
);

test.each([
    [
        'reordered',
        '00000000-0000-4000-8000-000000000715',
        '00000000-0000-4000-8000-000000000716',
        '00000000-0000-4000-8000-000000000717',
        (metadata) => {
            metadata.terminal_response.effects.reverse();
            metadata.terminal_effects.reverse();
        },
    ],
    [
        'duplicated',
        '00000000-0000-4000-8000-000000000718',
        '00000000-0000-4000-8000-000000000719',
        '00000000-0000-4000-8000-000000000720',
        (metadata) => {
            metadata.terminal_response.effects.push(
                JSON.parse(
                    JSON.stringify(metadata.terminal_response.effects[0])
                )
            );
            metadata.terminal_effects.push(
                JSON.parse(JSON.stringify(metadata.terminal_effects[0]))
            );
        },
    ],
])(
    'rejects coherently %s stored terminal effects before live reads',
    async (label, taskUid, blockUid, requestId, mutate) => {
        __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
        const owner = await createPlannerOwner({
            email: `terminal-${label}@example.com`,
            uid: `terminal-${label}-owner`,
        });
        const task = await createPlannerTask(owner, {
            uid: taskUid,
            planner_revision: 1,
        });
        await createPlannerBlock(owner, task, {
            uid: blockUid,
            start_at: '2026-09-03T12:00:00.000Z',
            end_at: '2026-09-03T12:30:00.000Z',
            lock_policy: 'flexible',
            version: 1,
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
                    type: 'task_lifecycle',
                    uid: task.uid,
                    expected_revision: 1,
                    action: 'set_state',
                    state: 'cancelled',
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        const envelope = {
            ...base,
            request_id: requestId,
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        };
        await applyPlannerChanges({ actor, envelope });
        const receipt = await Action.findOne({
            where: { resource_uid: requestId },
        });
        const metadata = JSON.parse(JSON.stringify(receipt.metadata));
        expect(metadata.terminal_effects).toHaveLength(2);
        mutate(metadata);
        receipt.metadata = metadata;
        receipt.changed('metadata', true);
        await receipt.save({ silent: true });

        const taskRead = jest.spyOn(Task, 'findOne');
        const blockRead = jest.spyOn(ScheduleBlock, 'findAll');
        await expect(
            applyPlannerChanges({ actor, envelope })
        ).rejects.toMatchObject({ status: 500, code: 'INVALID_APPLY_RECEIPT' });
        expect(taskRead).not.toHaveBeenCalled();
        expect(blockRead).not.toHaveBeenCalled();
        taskRead.mockRestore();
        blockRead.mockRestore();
    }
);

test('oversized post-dispatch terminal receipt rolls back every Task and event', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'oversized-terminal@example.com',
        uid: 'oversized-terminal-owner',
    });
    const actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
    const tasks = [];
    for (let index = 0; index < 4; index += 1) {
        tasks.push(
            await createPlannerTask(owner, {
                uid: `00000000-0000-4000-8000-${String(690 + index).padStart(
                    12,
                    '0'
                )}`,
                name: `Before ${index}`,
                note: 'x'.repeat(20000),
                planner_revision: 1,
            })
        );
    }
    const base = {
        contract_version: 1,
        ...(await contextTriple(actor)),
        operations: tasks.map((task, index) => ({
            type: 'task_update',
            uid: task.uid,
            expected_revision: 1,
            name: `After ${index}`,
        })),
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });

    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: '00000000-0000-4000-8000-000000000694',
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).rejects.toMatchObject({ status: 413, code: 'RECEIPT_TOO_LARGE' });

    for (let index = 0; index < tasks.length; index += 1) {
        await tasks[index].reload();
        expect([tasks[index].name, tasks[index].planner_revision]).toEqual([
            `Before ${index}`,
            1,
        ]);
    }
    expect(await TaskEvent.count({ where: { user_id: owner.id } })).toBe(0);
    expect(
        await Action.count({
            where: {
                actor_user_id: owner.id,
                resource_type: 'life_planner_receipt',
            },
        })
    ).toBe(0);
});

test('parent lineage drift invalidates an old preview before any write', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'parent-lineage-drift@example.com',
        uid: 'parent-lineage-drift-owner',
    });
    const [projectA, projectB] = await Promise.all([
        createPlannerProject(owner, { uid: 'parent-project-a' }),
        createPlannerProject(owner, { uid: 'parent-project-b' }),
    ]);
    const parent = await createPlannerTask(owner, {
        uid: 'parent-lineage-task',
        project_id: projectA.id,
        planner_revision: 1,
    });
    const child = await createPlannerTask(owner, {
        uid: 'child-lineage-task',
        parent_task_id: parent.id,
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, child, {
        uid: '00000000-0000-4000-8000-000000000695',
        start_at: '2026-09-03T08:00:00.000Z',
        end_at: '2026-09-03T08:30:00.000Z',
        version: 1,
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
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T09:00:00.000Z',
                end_at: '2026-09-03T09:30:00.000Z',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });

    await parent.update({ project_id: projectB.id, planner_revision: 2 });
    const current = await previewPlannerChanges({ actor, envelope: base });
    expect(current.normalized_effects).toEqual(preview.normalized_effects);
    expect(current.preview_hash).not.toBe(preview.preview_hash);

    const requestId = '00000000-0000-4000-8000-000000000696';
    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: requestId,
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).rejects.toMatchObject({ status: 409, code: 'PREVIEW_CHANGED' });

    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.version,
    ]).toEqual(['2026-09-03T08:00:00.000Z', '2026-09-03T08:30:00.000Z', 1]);
    expect(await TaskEvent.count({ where: { user_id: owner.id } })).toBe(0);
    expect(await Action.count({ where: { resource_uid: requestId } })).toBe(0);
});

test('effective scope drift invalidates an old preview before any write', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'scope-lineage-drift@example.com',
        uid: 'scope-lineage-drift-owner',
    });
    const [areaA, areaB] = await Promise.all([
        createPlannerArea(owner, { uid: 'scope-area-a' }),
        createPlannerArea(owner, { uid: 'scope-area-b' }),
    ]);
    const goal = await createPlannerGoal(owner, {
        uid: 'scope-goal',
        area_id: areaA.id,
    });
    const parent = await createPlannerTask(owner, {
        uid: 'scope-parent-task',
        goal_id: goal.id,
    });
    const child = await createPlannerTask(owner, {
        uid: 'scope-child-task',
        parent_task_id: parent.id,
    });
    const block = await createPlannerBlock(owner, child, {
        uid: '00000000-0000-4000-8000-000000000697',
        start_at: '2026-09-03T10:00:00.000Z',
        end_at: '2026-09-03T10:30:00.000Z',
        version: 1,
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
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T11:00:00.000Z',
                end_at: '2026-09-03T11:30:00.000Z',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });

    await goal.update({ area_id: areaB.id });
    const current = await previewPlannerChanges({ actor, envelope: base });
    expect(current.normalized_effects).toEqual(preview.normalized_effects);
    expect(current.preview_hash).not.toBe(preview.preview_hash);

    const requestId = '00000000-0000-4000-8000-000000000698';
    await expect(
        applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: requestId,
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).rejects.toMatchObject({ status: 409, code: 'PREVIEW_CHANGED' });

    await block.reload();
    expect([
        block.start_at.toISOString(),
        block.end_at.toISOString(),
        block.version,
    ]).toEqual(['2026-09-03T10:00:00.000Z', '2026-09-03T10:30:00.000Z', 1]);
    expect(await TaskEvent.count({ where: { user_id: owner.id } })).toBe(0);
    expect(await Action.count({ where: { resource_uid: requestId } })).toBe(0);
});

test('apply persists canonical ScheduleBlock effects before Task effects', async () => {
    __setTransactionNowMs(Date.parse('2026-09-01T08:00:00.000Z'));
    const owner = await createPlannerOwner({
        email: 'canonical-write-order@example.com',
        uid: 'canonical-write-order-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000721',
        name: 'Before write order',
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000722',
        start_at: '2026-09-03T14:00:00.000Z',
        end_at: '2026-09-03T14:30:00.000Z',
        version: 1,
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
        ...(await contextTriple(actor)),
        operations: [
            {
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                name: 'After write order',
            },
            {
                type: 'block_move',
                uid: block.uid,
                expected_version: 1,
                start_at: '2026-09-03T15:00:00.000Z',
                end_at: '2026-09-03T15:30:00.000Z',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const taskUpdate = jest.spyOn(Task, 'update');
    const blockUpdate = jest.spyOn(ScheduleBlock, 'update');

    await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000723',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });

    expect(blockUpdate).toHaveBeenCalledTimes(1);
    expect(taskUpdate).toHaveBeenCalledTimes(1);
    expect(blockUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        taskUpdate.mock.invocationCallOrder[0]
    );
    taskUpdate.mockRestore();
    blockUpdate.mockRestore();
});

test('unchanged legacy Task text remains compatible with update and replay', async () => {
    const owner = await createPlannerOwner({
        email: 'legacy-task-text@example.com',
        uid: 'legacy-task-text-owner',
    });
    const legacyName = `  ${'e\u0301'.repeat(151)}  `;
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000724',
        name: legacyName,
        priority: 0,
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
                type: 'task_update',
                uid: task.uid,
                expected_revision: 1,
                priority: 1,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000725',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };

    const first = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    await task.reload();
    expect([task.name, task.priority, task.planner_revision]).toEqual([
        legacyName,
        1,
        2,
    ]);
});

test('cancelled block notification remains valid through apply and replay', async () => {
    const owner = await createPlannerOwner({
        email: 'cancelled-notification@example.com',
        uid: 'cancelled-notification-owner',
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000729',
    });
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000730',
        state: 'cancelled',
        cancelled_at: new Date('2026-09-01T07:00:00.000Z'),
        reminder_status: 'not_eligible',
        version: 1,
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
                type: 'block_notification',
                uid: block.uid,
                expected_version: 1,
                notification_mode: 'muted',
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const envelope = {
        ...base,
        request_id: '00000000-0000-4000-8000-000000000731',
        preview_hash: preview.preview_hash,
        impact_hash: preview.impact_hash,
        protected_choices: {},
    };

    const first = await applyPlannerChanges({ actor, envelope });
    expect(await applyPlannerChanges({ actor, envelope })).toEqual(first);
    await block.reload();
    expect([
        block.state,
        block.notification_mode,
        block.reminder_for_start_at,
        block.reminder_due_at,
        block.reminder_status,
        block.version,
    ]).toEqual(['cancelled', 'muted', null, null, 'not_eligible', 2]);
});

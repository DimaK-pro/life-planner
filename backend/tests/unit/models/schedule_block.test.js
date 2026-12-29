const { Op } = require('sequelize');
const { ScheduleBlock, User, Task } = require('../../../models');

const VALID_BLOCK = Object.freeze({
    uid: '00000000-0000-4000-8000-000000000001',
    user_id: 1,
    task_id: 2,
    start_at: '2026-09-01T10:00:00.000Z',
    end_at: '2026-09-01T10:30:00.000Z',
});

function buildBlock(overrides = {}) {
    return ScheduleBlock.build({ ...VALID_BLOCK, ...overrides });
}

async function createStoredBlock() {
    const user = await User.create({ email: 'schedule-block@test.com' });
    const task = await Task.create({
        name: 'Schedule block task',
        user_id: user.id,
    });

    return ScheduleBlock.create({
        ...VALID_BLOCK,
        user_id: user.id,
        task_id: task.id,
    });
}

describe('ScheduleBlock Model', () => {
    test('has the exact canonical fields and defaults', () => {
        const block = buildBlock();

        expect(Object.keys(ScheduleBlock.rawAttributes)).toEqual([
            'id',
            'uid',
            'user_id',
            'task_id',
            'recurrence_instance_key',
            'kind',
            'start_at',
            'end_at',
            'state',
            'outcome',
            'lock_policy',
            'notification_mode',
            'reminder_for_start_at',
            'reminder_due_at',
            'reminder_status',
            'reminder_attempt_id',
            'reminder_attempting_at',
            'reminder_attempted_at',
            'reminder_failure_reason',
            'version',
            'created_at',
            'updated_at',
            'cancelled_at',
        ]);
        expect(block.toJSON()).toMatchObject({
            recurrence_instance_key: null,
            kind: 'task',
            state: 'scheduled',
            outcome: null,
            lock_policy: 'flexible',
            notification_mode: 'default',
            reminder_for_start_at: null,
            reminder_due_at: null,
            reminder_status: 'not_eligible',
            reminder_attempt_id: null,
            reminder_attempting_at: null,
            reminder_attempted_at: null,
            reminder_failure_reason: null,
            version: 1,
            cancelled_at: null,
        });
    });

    test('exposes the exact frozen enum constants', () => {
        expect(ScheduleBlock.KINDS).toEqual(['task', 'fixed_event', 'rest']);
        expect(ScheduleBlock.STATES).toEqual(['scheduled', 'cancelled']);
        expect(ScheduleBlock.OUTCOMES).toEqual(['done', 'not_done']);
        expect(ScheduleBlock.LOCK_POLICIES).toEqual([
            'flexible',
            'protected',
            'locked',
        ]);
        expect(ScheduleBlock.NOTIFICATION_MODES).toEqual(['default', 'muted']);
        expect(ScheduleBlock.REMINDER_STATUSES).toEqual([
            'not_eligible',
            'muted',
            'pending',
            'attempting',
            'sent',
            'failed',
        ]);

        for (const values of [
            ScheduleBlock.KINDS,
            ScheduleBlock.STATES,
            ScheduleBlock.OUTCOMES,
            ScheduleBlock.LOCK_POLICIES,
            ScheduleBlock.NOTIFICATION_MODES,
            ScheduleBlock.REMINDER_STATUSES,
        ]) {
            expect(Object.isFrozen(values)).toBe(true);
        }
    });

    test.each([
        ['kind', 'meeting'],
        ['state', 'active'],
        ['outcome', 'partial'],
        ['lock_policy', 'soft'],
        ['notification_mode', 'loud'],
        ['reminder_status', 'queued'],
    ])('rejects %s=%s', async (field, value) => {
        await expect(
            buildBlock({ [field]: value }).validate()
        ).rejects.toThrow();
    });

    test('registers the exact association aliases', () => {
        expect(User.associations.ScheduleBlocks.target).toBe(ScheduleBlock);
        expect(Task.associations.ScheduleBlocks.target).toBe(ScheduleBlock);
        expect(ScheduleBlock.associations.User.target).toBe(User);
        expect(ScheduleBlock.associations.Task.target).toBe(Task);
    });

    test('declares the five named indexes without attribute-level UID uniqueness', () => {
        expect(ScheduleBlock.rawAttributes.uid.unique).toBeUndefined();
        expect(ScheduleBlock.options.indexes).toEqual([
            expect.objectContaining({
                name: 'schedule_blocks_uid_unique',
                unique: true,
                fields: ['uid'],
            }),
            expect.objectContaining({
                name: 'schedule_blocks_user_task_occurrence_unique',
                unique: true,
                fields: ['user_id', 'task_id', 'recurrence_instance_key'],
                where: { recurrence_instance_key: { [Op.ne]: null } },
            }),
            expect.objectContaining({
                name: 'schedule_blocks_user_state_range',
                fields: ['user_id', 'state', 'start_at', 'end_at'],
            }),
            expect.objectContaining({
                name: 'schedule_blocks_task_state_end',
                fields: ['task_id', 'state', 'end_at'],
            }),
            expect.objectContaining({
                name: 'schedule_blocks_reminder_claim',
                fields: ['reminder_status', 'reminder_due_at', 'start_at'],
                where: {
                    reminder_status: { [Op.in]: ['pending', 'attempting'] },
                },
            }),
        ]);
    });

    test('matches the migrated SQL types and foreign-key actions', () => {
        for (const field of [
            'uid',
            'recurrence_instance_key',
            'kind',
            'state',
            'outcome',
            'lock_policy',
            'notification_mode',
            'reminder_status',
            'reminder_attempt_id',
        ]) {
            expect(ScheduleBlock.rawAttributes[field].type.key).toBe('TEXT');
        }

        for (const field of ['user_id', 'task_id']) {
            expect(ScheduleBlock.rawAttributes[field]).toMatchObject({
                onDelete: 'RESTRICT',
                onUpdate: 'CASCADE',
            });
        }
        expect(ScheduleBlock.associations.User.options).toMatchObject({
            onDelete: 'RESTRICT',
            onUpdate: 'CASCADE',
        });
        expect(ScheduleBlock.associations.Task.options).toMatchObject({
            onDelete: 'RESTRICT',
            onUpdate: 'CASCADE',
        });
    });

    test('generates distinct UUIDv4 identifiers and rejects malformed ones', async () => {
        const first = buildBlock({ uid: undefined });
        const second = buildBlock({ uid: undefined });

        expect(first.uid).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        );
        expect(second.uid).not.toBe(first.uid);
        await expect(
            buildBlock({ uid: 'not-a-uuid' }).validate()
        ).rejects.toThrow();
    });

    test.each([
        ['not-a-date', '2026-09-01T10:30:00.000Z'],
        ['2026-09-01T10:00:00.000Z', 'not-a-date'],
    ])('rejects invalid instants', async (start_at, end_at) => {
        await expect(
            buildBlock({ start_at, end_at }).validate()
        ).rejects.toThrow('BLOCK_INSTANT_REQUIRED');
    });

    test.each([
        ['2026-09-01T10:00:00.500Z', '2026-09-01T10:30:00.000Z'],
        ['2026-09-01T10:00:00.000Z', '2026-09-01T10:30:00.001Z'],
        ['2026-09-01T10:00:30.000Z', '2026-09-01T10:30:00.000Z'],
    ])('rejects non-whole-minute boundaries', async (start_at, end_at) => {
        await expect(
            buildBlock({ start_at, end_at }).validate()
        ).rejects.toThrow('BLOCK_WHOLE_MINUTES_REQUIRED');
    });

    test.each([
        ['2026-09-01T10:00:00.000Z', '2026-09-01T10:00:00.000Z'],
        ['2026-09-01T10:00:00.000Z', '2026-09-02T10:01:00.000Z'],
    ])(
        'rejects intervals outside 1 minute through 24 hours',
        async (start_at, end_at) => {
            await expect(
                buildBlock({ start_at, end_at }).validate()
            ).rejects.toThrow('BLOCK_DURATION_INVALID');
        }
    );

    test.each([
        {
            state: 'scheduled',
            cancelled_at: '2026-09-01T09:00:00.000Z',
        },
        { state: 'cancelled', cancelled_at: null },
        {
            state: 'cancelled',
            outcome: 'done',
            cancelled_at: '2026-09-01T09:00:00.000Z',
        },
    ])('rejects an invalid cancellation shape', async (overrides) => {
        await expect(buildBlock(overrides).validate()).rejects.toThrow(
            'BLOCK_CANCEL_SHAPE_INVALID'
        );
    });

    test('accepts a valid cancelled shape', async () => {
        await expect(
            buildBlock({
                state: 'cancelled',
                outcome: null,
                cancelled_at: '2026-09-01T09:00:00.000Z',
            }).validate()
        ).resolves.toBeDefined();
    });

    test('requires an attempt ID whenever an attempt is recorded', async () => {
        await expect(
            buildBlock({
                reminder_attempted_at: '2026-09-01T09:00:00.000Z',
            }).validate()
        ).rejects.toThrow('BLOCK_ATTEMPT_SHAPE_INVALID');
    });

    test('accepts an attempted reminder carrying its attempt ID', async () => {
        await expect(
            buildBlock({
                reminder_attempt_id: 'attempt-1',
                reminder_attempted_at: '2026-09-01T09:00:00.000Z',
            }).validate()
        ).resolves.toBeDefined();
    });

    test.each([
        ['outcome', { outcome: 'done', version: 2 }],
        [
            'cancellation',
            {
                state: 'cancelled',
                outcome: null,
                cancelled_at: '2026-09-01T10:00:00.000Z',
                version: 2,
            },
        ],
        [
            'notification',
            {
                notification_mode: 'muted',
                reminder_status: 'muted',
                reminder_due_at: null,
                version: 2,
            },
        ],
        ['lock policy', { lock_policy: 'protected', version: 2 }],
    ])('accepts a valid partial %s update', async (_name, patch) => {
        const block = await createStoredBlock();

        await expect(
            ScheduleBlock.update(patch, { where: { id: block.id } })
        ).resolves.toEqual([1]);

        await block.reload();
        for (const [field, value] of Object.entries(patch)) {
            const storedValue = block[field];
            expect(
                storedValue instanceof Date
                    ? storedValue.toISOString()
                    : storedValue
            ).toBe(value);
        }
    });

    test.each([
        [{ start_at: '2026-09-01T11:00:00.000Z' }],
        [{ end_at: '2026-09-01T11:00:00.000Z' }],
    ])('rejects a one-sided interval update', async (patch) => {
        const block = await createStoredBlock();

        await expect(
            ScheduleBlock.update(patch, { where: { id: block.id } })
        ).rejects.toThrow('BLOCK_INSTANT_REQUIRED');
    });

    test.each([0, 1.5])('rejects invalid version %s', async (version) => {
        await expect(buildBlock({ version }).validate()).rejects.toThrow();
    });

    test.each([
        ['2026-09-01T10:00:00.000Z', '2026-09-01T10:01:00.000Z'],
        ['2026-09-01T10:00:00.000Z', '2026-09-02T10:00:00.000Z'],
    ])('accepts inclusive duration boundaries', async (start_at, end_at) => {
        await expect(
            buildBlock({ start_at, end_at }).validate()
        ).resolves.toBeDefined();
    });
});

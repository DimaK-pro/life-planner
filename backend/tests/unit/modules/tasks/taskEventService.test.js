'use strict';

jest.mock('../../../../models', () => ({
    TaskEvent: {
        create: jest.fn(),
    },
    sequelize: {},
}));

const { TaskEvent } = require('../../../../models');
const {
    logEvent,
    logTaskCreated,
    logStatusChange,
    logPriorityChange,
    logDueDateChange,
    logProjectChange,
    logNameChange,
    logDescriptionChange,
    logTaskUpdate,
} = require('../../../../modules/tasks/taskEventService');

describe('taskEventService transaction compatibility', () => {
    beforeEach(() => {
        TaskEvent.create.mockReset();
    });

    test('passes the exact caller transaction through the real object interface', async () => {
        const transaction = { id: 'planner-tx' };
        const persisted = { id: 9 };
        TaskEvent.create.mockResolvedValue(persisted);

        const result = await logEvent({
            taskId: 7,
            userId: 3,
            eventType: 'status_changed',
            fieldName: 'status',
            oldValue: 'open',
            newValue: 'done',
            metadata: { source: 'planner', request_id: 'request-1' },
            transaction,
        });

        expect(result).toBe(persisted);
        expect(TaskEvent.create).toHaveBeenCalledTimes(1);
        expect(TaskEvent.create).toHaveBeenCalledWith(
            {
                task_id: 7,
                user_id: 3,
                event_type: 'status_changed',
                field_name: 'status',
                old_value: { status: 'open' },
                new_value: { status: 'done' },
                metadata: { source: 'planner', request_id: 'request-1' },
            },
            { transaction }
        );
    });

    test('keeps the existing object interface compatible when transaction is omitted', async () => {
        const persisted = { id: 10 };
        TaskEvent.create.mockResolvedValue(persisted);

        await expect(
            logEvent({ taskId: 8, userId: 4, eventType: 'created' })
        ).resolves.toBe(persisted);

        expect(TaskEvent.create).toHaveBeenCalledWith(
            {
                task_id: 8,
                user_id: 4,
                event_type: 'created',
                field_name: null,
                old_value: null,
                new_value: null,
                metadata: { source: 'web' },
            },
            { transaction: null }
        );
    });

    test('propagates the original persistence failure so the caller can roll back', async () => {
        const transaction = { id: 'failing-tx' };
        const failure = new Error('TASK_EVENT_WRITE_FAILED');
        const consoleSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        TaskEvent.create.mockRejectedValue(failure);

        try {
            await expect(
                logEvent({
                    taskId: 9,
                    userId: 5,
                    eventType: 'archived',
                    transaction,
                })
            ).rejects.toBe(failure);
            expect(TaskEvent.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    task_id: 9,
                    user_id: 5,
                    event_type: 'archived',
                }),
                { transaction }
            );
            expect(consoleSpy).toHaveBeenCalledWith(
                'Error logging task event:',
                failure
            );
        } finally {
            consoleSpy.mockRestore();
        }
    });

    test.each([
        [
            'logTaskCreated',
            () => logTaskCreated(11, 6, { name: 'Task' }, { source: 'seed' }),
            { event_type: 'created', field_name: null },
        ],
        [
            'logStatusChange',
            () => logStatusChange(11, 6, 0, 2, { source: 'route' }),
            { event_type: 'completed', field_name: 'status' },
        ],
        [
            'logPriorityChange',
            () => logPriorityChange(11, 6, 1, 2),
            { event_type: 'priority_changed', field_name: 'priority' },
        ],
        [
            'logDueDateChange',
            () => logDueDateChange(11, 6, '2026-09-03', '2026-09-04'),
            { event_type: 'due_date_changed', field_name: 'due_date' },
        ],
        [
            'logProjectChange',
            () => logProjectChange(11, 6, 20, 21),
            { event_type: 'project_changed', field_name: 'project_id' },
        ],
        [
            'logNameChange',
            () => logNameChange(11, 6, 'Old', 'New'),
            { event_type: 'name_changed', field_name: 'name' },
        ],
        [
            'logDescriptionChange',
            () => logDescriptionChange(11, 6, 'Old', 'New'),
            {
                event_type: 'description_changed',
                field_name: 'description',
            },
        ],
    ])(
        'preserves the positional %s wrapper',
        async (_label, invoke, expected) => {
            const persisted = { id: 12 };
            TaskEvent.create.mockResolvedValue(persisted);

            await expect(invoke()).resolves.toBe(persisted);

            expect(TaskEvent.create).toHaveBeenCalledTimes(1);
            expect(TaskEvent.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    task_id: 11,
                    user_id: 6,
                    ...expected,
                }),
                { transaction: null }
            );
        }
    );

    test('preserves the positional logTaskUpdate wrapper and skips unchanged fields', async () => {
        const persisted = { id: 13 };
        TaskEvent.create.mockResolvedValue(persisted);

        await expect(
            logTaskUpdate(
                12,
                7,
                {
                    priority: { oldValue: 1, newValue: 2 },
                    name: { oldValue: 'Same', newValue: 'Same' },
                },
                { source: 'bulk-client' }
            )
        ).resolves.toEqual([persisted]);

        expect(TaskEvent.create).toHaveBeenCalledTimes(1);
        expect(TaskEvent.create).toHaveBeenCalledWith(
            {
                task_id: 12,
                user_id: 7,
                event_type: 'priority_changed',
                field_name: 'priority',
                old_value: { priority: 1 },
                new_value: { priority: 2 },
                metadata: {
                    source: 'bulk-client',
                    action: 'bulk_update',
                },
            },
            { transaction: null }
        );
    });
});

'use strict';

jest.mock('../../../../models', () => ({
    Person: {},
    Task: {
        count: jest.fn(),
        STATUS: {
            NOT_STARTED: 0,
            IN_PROGRESS: 1,
            DONE: 2,
            ARCHIVED: 3,
            WAITING: 4,
            CANCELLED: 5,
            PLANNED: 6,
        },
    },
}));

const { Op } = require('sequelize');
const { Task } = require('../../../../models');
const peopleRepository = require('../../../../modules/people/repository');
const {
    ALL_CANONICAL_TASK_STATUSES,
} = require('../../../../modules/planner/domain/lifecycleState');

test('assigned-task delete guard counts only owner ordinary active Tasks', async () => {
    Task.count.mockResolvedValue(3);
    await expect(
        peopleRepository.countAssignedTasks(
            '00000000-0000-4000-8000-000000002261',
            41
        )
    ).resolves.toBe(3);
    expect(Task.count).toHaveBeenCalledWith({
        where: {
            assigned_to: '00000000-0000-4000-8000-000000002261',
            user_id: 41,
            habit_mode: false,
            archived_at: null,
            [Op.and]: [{ status: { [Op.in]: ALL_CANONICAL_TASK_STATUSES } }],
        },
    });
});

test('legacy delete guard keeps assigned_to-only count so habit/archive tasks block deletion', async () => {
    const personUid = '00000000-0000-4000-8000-000000002262';
    Task.count.mockResolvedValue(1);

    await expect(peopleRepository.countAssignedTasks(personUid)).resolves.toBe(
        1
    );

    expect(Task.count).toHaveBeenCalledWith({
        where: { assigned_to: personUid },
    });
});

test('legacy People delete passes no owner to the count guard and blocks assigned tasks', async () => {
    const personUid = '00000000-0000-4000-8000-000000002263';
    const mockCountAssignedTasks = jest.fn().mockResolvedValue(1);
    const mockDelete = jest.fn();
    const mockPerson = { uid: personUid };
    let peopleService;

    jest.isolateModules(() => {
        jest.doMock('../../../../config/config', () => ({
            getConfig: () => ({ lifePlannerEnabled: false }),
        }));
        jest.doMock('../../../../modules/people/repository', () => ({
            findByUid: jest.fn().mockResolvedValue(mockPerson),
            countAssignedTasks: mockCountAssignedTasks,
            delete: mockDelete,
        }));
        peopleService = require('../../../../modules/people/service');
    });

    await expect(peopleService.delete(41, personUid)).rejects.toThrow(
        'Cannot delete: 1 task assigned to this person'
    );
    expect(mockCountAssignedTasks).toHaveBeenCalledWith(personUid, null);
    expect(mockDelete).not.toHaveBeenCalled();

    jest.dontMock('../../../../config/config');
    jest.dontMock('../../../../modules/people/repository');
});

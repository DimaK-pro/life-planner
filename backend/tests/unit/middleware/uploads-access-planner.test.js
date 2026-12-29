'use strict';

jest.mock('../../../models', () => ({
    TaskAttachment: { findOne: jest.fn() },
    Task: {
        name: 'Task',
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
    Project: { findOne: jest.fn() },
}));
jest.mock('../../../services/permissionsService', () => ({
    getAccess: jest.fn(),
}));
jest.mock('../../../config/config', () => ({
    getConfig: () => ({ lifePlannerEnabled: true }),
}));

const { TaskAttachment, Task, Project } = require('../../../models');
const { Op } = require('sequelize');
const permissionsService = require('../../../services/permissionsService');
const {
    ALL_CANONICAL_TASK_STATUSES,
} = require('../../../modules/planner/domain/lifecycleState');
const {
    canAccessTaskFile,
    canAccessProjectFile,
} = require('../../../middleware/uploadsAccess');

beforeEach(() => jest.clearAllMocks());

test.each(['foreign', 'Habit', 'archived'])(
    '%s Task is absent from the required ordinary include',
    async () => {
        TaskAttachment.findOne.mockResolvedValue(null);
        await expect(canAccessTaskFile(41, 'probe.bin')).resolves.toBe(false);
        expect(TaskAttachment.findOne).toHaveBeenCalledWith({
            where: { stored_filename: 'probe.bin', user_id: 41 },
            include: [
                {
                    model: Task,
                    required: true,
                    where: {
                        user_id: 41,
                        habit_mode: false,
                        archived_at: null,
                        [Op.and]: [
                            {
                                status: {
                                    [Op.in]: ALL_CANONICAL_TASK_STATUSES,
                                },
                            },
                        ],
                    },
                },
            ],
        });
        expect(permissionsService.getAccess).not.toHaveBeenCalled();
    }
);

test('owner ordinary active Task admits the file without a second looser permission lookup', async () => {
    TaskAttachment.findOne.mockResolvedValue({
        Task: { uid: '00000000-0000-4000-8000-000000002260' },
    });
    await expect(canAccessTaskFile(41, 'probe.bin')).resolves.toBe(true);
    expect(permissionsService.getAccess).not.toHaveBeenCalled();
});

test('foreign, shared, or archived Project image is absent from the owner-active lookup', async () => {
    Project.findOne.mockResolvedValue(null);
    await expect(canAccessProjectFile(41, 'project-probe.png')).resolves.toBe(
        false
    );
    expect(Project.findOne).toHaveBeenCalledWith({
        where: {
            image_url: '/api/uploads/projects/project-probe.png',
            user_id: 41,
            archived_at: null,
        },
        attributes: ['uid'],
    });
    expect(permissionsService.getAccess).not.toHaveBeenCalled();
});

test('owner active Project image is admitted without legacy share permissions', async () => {
    Project.findOne.mockResolvedValue({ uid: 'project-owner-uid' });
    await expect(canAccessProjectFile(41, 'project-probe.png')).resolves.toBe(
        true
    );
    expect(permissionsService.getAccess).not.toHaveBeenCalled();
});

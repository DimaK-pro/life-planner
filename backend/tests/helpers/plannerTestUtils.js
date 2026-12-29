'use strict';

const {
    User,
    Task,
    Project,
    Goal,
    Area,
    ScheduleBlock,
} = require('../../models');
const { createTestUser } = require('./testUtils');

async function createPlannerOwner(overrides = {}) {
    return createTestUser({
        name: 'Planner',
        surname: 'Owner',
        timezone: 'Europe/Moscow',
        ...overrides,
    });
}

async function createPlannerTask(owner, overrides = {}) {
    if (!(owner instanceof User)) throw new TypeError('PLANNER_OWNER_REQUIRED');

    return Task.create({
        name: 'Planner task',
        user_id: owner.id,
        status: Task.STATUS.NOT_STARTED,
        habit_mode: false,
        archived_at: null,
        planner_revision: 1,
        ...overrides,
    });
}

async function createPlannerProject(owner, overrides = {}) {
    if (!(owner instanceof User)) throw new TypeError('PLANNER_OWNER_REQUIRED');

    return Project.create({
        name: 'Planner project',
        user_id: owner.id,
        is_template: false,
        archived_at: null,
        ...overrides,
    });
}

async function createPlannerGoal(owner, overrides = {}) {
    if (!(owner instanceof User)) throw new TypeError('PLANNER_OWNER_REQUIRED');

    return Goal.create({
        title: 'Planner goal',
        user_id: owner.id,
        archived_at: null,
        ...overrides,
    });
}

async function createPlannerArea(owner, overrides = {}) {
    if (!(owner instanceof User)) throw new TypeError('PLANNER_OWNER_REQUIRED');

    return Area.create({
        name: 'Planner area',
        user_id: owner.id,
        archived_at: null,
        ...overrides,
    });
}

async function createPlannerBlock(owner, task, overrides = {}) {
    if (
        !(owner instanceof User) ||
        !(task instanceof Task) ||
        task.user_id !== owner.id
    ) {
        throw new TypeError('OWNER_TASK_REQUIRED');
    }

    return ScheduleBlock.create({
        user_id: owner.id,
        task_id: task.id,
        kind: 'task',
        start_at: '2026-09-01T10:00:00.000Z',
        end_at: '2026-09-01T10:30:00.000Z',
        state: 'scheduled',
        lock_policy: 'flexible',
        notification_mode: 'default',
        version: 1,
        ...overrides,
    });
}

module.exports = {
    createPlannerOwner,
    createPlannerTask,
    createPlannerProject,
    createPlannerGoal,
    createPlannerArea,
    createPlannerBlock,
};

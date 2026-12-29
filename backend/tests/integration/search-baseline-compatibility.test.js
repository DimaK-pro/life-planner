'use strict';

const request = require('supertest');
const app = require('../../app');
const { Task } = require('../../models');
const { getConfig } = require('../../config/config');
const { createTestUser } = require('../helpers/testUtils');

describe('Search baseline compatibility', () => {
    let config;
    let previousLifePlannerEnabled;
    let owner;
    let agent;

    beforeEach(async () => {
        config = getConfig();
        previousLifePlannerEnabled = config.lifePlannerEnabled;
        config.lifePlannerEnabled = false;

        owner = await createTestUser({
            email: 'search-baseline-owner@example.com',
        });
        agent = request.agent(app);
        await agent.post('/api/login').send({
            email: owner.email,
            password: 'password123',
        });
    });

    afterEach(() => {
        config.lifePlannerEnabled = previousLifePlannerEnabled;
    });

    test('keeps the baseline nested Subtasks association actor-agnostic', async () => {
        const foreignUser = await createTestUser({
            email: 'search-baseline-foreign@example.com',
        });
        const parent = await Task.create({
            user_id: owner.id,
            name: 'Baseline nested association probe',
            status: Task.STATUS.NOT_STARTED,
        });
        const foreignSubtask = await Task.create({
            user_id: foreignUser.id,
            parent_task_id: parent.id,
            name: 'Baseline foreign nested row',
            status: Task.STATUS.NOT_STARTED,
        });

        const response = await agent
            .get('/api/search')
            .query({ q: 'nested association probe', filters: 'Task' })
            .expect(200);

        const result = response.body.results.find(
            (row) => row.uid === parent.uid
        );
        expect(result).toBeDefined();
        expect(result.subtasks).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ uid: foreignSubtask.uid }),
            ])
        );
    });

    test('keeps a legacy archived recurring parent link visible in baseline DTOs', async () => {
        const recurringParent = await Task.create({
            user_id: owner.id,
            name: 'Baseline legacy recurring parent',
            status: Task.STATUS.ARCHIVED,
            recurrence_type: 'weekly',
        });
        const occurrence = await Task.create({
            user_id: owner.id,
            name: 'Baseline recurring occurrence probe',
            status: Task.STATUS.NOT_STARTED,
            recurring_parent_id: recurringParent.id,
        });

        const response = await agent
            .get('/api/search')
            .query({ q: 'recurring occurrence probe', filters: 'Task' })
            .expect(200);

        const result = response.body.results.find(
            (row) => row.uid === occurrence.uid
        );
        expect(result).toMatchObject({
            recurring_parent_id: recurringParent.id,
            recurring_parent_uid: recurringParent.uid,
        });
    });
});

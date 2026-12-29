'use strict';

const path = require('node:path');
const express = require('express');
const request = require('supertest');
const packageJson = require('../../../../package.json');
const { getConfig } = require('../../../config/config');
const uploadsAccess = require('../../../middleware/uploadsAccess');

const realExpressStatic = express.static;
const realUploadsAccessControl = uploadsAccess.uploadsAccessControl;
const uploadStaticSend = jest.fn();
const uploadsAccessControl = jest.spyOn(uploadsAccess, 'uploadsAccessControl');

jest.spyOn(express, 'static').mockImplementation((root, options) => {
    if (path.resolve(root) === path.resolve(getConfig().uploadPath)) {
        return uploadStaticSend;
    }
    return realExpressStatic(root, options);
});

const app = require('../../../app');
const { User, Task, TaskAttachment, Project } = require('../../../models');
const authService = require('../../../modules/auth/service');
const {
    getLifePlannerReadiness,
} = require('../../../modules/planner/readiness');
const {
    assertLifePlannerPrincipalPartitionInstalled,
} = require('../../../middleware/lifePlannerPrincipal');
const { createTestUser } = require('../../helpers/testUtils');

test('the actual app is marked only after its complete principal partition is registered', () => {
    expect(() =>
        assertLifePlannerPrincipalPartitionInstalled(app)
    ).not.toThrow();
});

describe('Life Planner principal partition', () => {
    let owner;
    let agent;

    beforeEach(async () => {
        uploadsAccessControl.mockImplementation(realUploadsAccessControl);
        uploadStaticSend.mockImplementation((_req, res) =>
            res.status(204).end()
        );

        owner = await createTestUser({
            email: 'principal-owner@example.com',
            uid: 'principal-owner',
            timezone: 'Europe/Moscow',
        });
        global.seedLifePlannerReadinessForOwner(owner);
        agent = request.agent(app);
        await agent
            .post('/api/login')
            .send({ email: owner.email, password: 'password123' })
            .expect(200);
    });

    test.each([
        '/api/uploads/tasks/private.pdf',
        '/api/v1/uploads/tasks/private.pdf',
    ])(
        'Authorization is denied before reads and static serving at %s',
        async (requestPath) => {
            const userRead = jest.spyOn(User, 'findByPk');
            const taskRead = jest.spyOn(Task, 'findOne');
            const attachmentRead = jest.spyOn(TaskAttachment, 'findOne');
            const projectRead = jest.spyOn(Project, 'findOne');

            await agent
                .get(requestPath)
                .set('Authorization', 'Bearer tt_forbidden_on_ordinary_http')
                .expect(403, { code: 'ABILITY_DENIED' });

            expect(userRead).not.toHaveBeenCalled();
            expect(taskRead).not.toHaveBeenCalled();
            expect(attachmentRead).not.toHaveBeenCalled();
            expect(projectRead).not.toHaveBeenCalled();
            expect(uploadsAccessControl).not.toHaveBeenCalled();
            expect(uploadStaticSend).not.toHaveBeenCalled();
        }
    );

    test('a later non-empty duplicate Authorization field is denied before reads and static serving', async () => {
        uploadsAccessControl.mockImplementation((_req, _res, next) => next());
        uploadStaticSend.mockImplementation((_req, res) =>
            res.status(200).json({ served: true })
        );
        const userRead = jest.spyOn(User, 'findByPk');
        const taskRead = jest.spyOn(Task, 'findOne');
        const attachmentRead = jest.spyOn(TaskAttachment, 'findOne');
        const projectRead = jest.spyOn(Project, 'findOne');

        await agent
            .get('/api/uploads/tasks/private.pdf')
            .set('Authorization', ['', 'Bearer tt_forbidden_on_ordinary_http'])
            .expect(403, { code: 'ABILITY_DENIED' });

        expect(userRead).not.toHaveBeenCalled();
        expect(taskRead).not.toHaveBeenCalled();
        expect(attachmentRead).not.toHaveBeenCalled();
        expect(projectRead).not.toHaveBeenCalled();
        expect(uploadsAccessControl).not.toHaveBeenCalled();
        expect(uploadStaticSend).not.toHaveBeenCalled();
    });

    test.each(['/api/tasks', '/api/v1/tasks'])(
        'Authorization is denied at the ordinary API boundary before reads at %s',
        async (requestPath) => {
            const userRead = jest.spyOn(User, 'findByPk');
            const taskRead = jest.spyOn(Task, 'findAll');

            await agent
                .get(requestPath)
                .set('Authorization', 'Bearer tt_forbidden_on_ordinary_http')
                .expect(403, { code: 'ABILITY_DENIED' });

            expect(userRead).not.toHaveBeenCalled();
            expect(taskRead).not.toHaveBeenCalled();
        }
    );

    test('pre-readiness ordinary HTTP fails closed before authentication or task reads', async () => {
        global.resetLifePlannerReadiness();
        const userRead = jest.spyOn(User, 'findByPk');
        const taskRead = jest.spyOn(Task, 'findAll');

        await agent.get('/api/tasks').expect(503, { code: 'NOT_READY' });

        expect(userRead).not.toHaveBeenCalled();
        expect(taskRead).not.toHaveBeenCalled();
    });

    test('a non-owner session is denied before ordinary API authentication reads', async () => {
        const other = await createTestUser({
            email: 'principal-other@example.com',
            uid: 'principal-other',
        });
        const otherAgent = request.agent(app);
        await otherAgent
            .post('/api/login')
            .send({ email: other.email, password: 'password123' })
            .expect(200);
        const userRead = jest.spyOn(User, 'findByPk');
        const taskRead = jest.spyOn(Task, 'findAll');

        await otherAgent
            .get('/api/tasks')
            .expect(403, { code: 'ABILITY_DENIED' });

        expect(userRead).not.toHaveBeenCalled();
        expect(taskRead).not.toHaveBeenCalled();
    });

    test('an owner session delegates to requireAuth and exposes the persisted owner', async () => {
        uploadsAccessControl.mockImplementation((_req, _res, next) => next());
        uploadStaticSend.mockImplementation((req, res) =>
            res.json({ timezone: req.currentUser?.timezone })
        );
        const userRead = jest.spyOn(User, 'findByPk');

        await agent
            .get('/api/uploads/tasks/private.pdf')
            .expect(200, { timezone: 'Europe/Moscow' });

        expect(userRead).toHaveBeenCalledTimes(1);
        expect(userRead).toHaveBeenCalledWith(owner.id);
        expect(uploadsAccessControl).toHaveBeenCalledTimes(1);
        expect(uploadStaticSend).toHaveBeenCalledTimes(1);
    });
});

describe('auth router owner partition', () => {
    let owner;
    let agent;

    beforeEach(async () => {
        uploadsAccessControl.mockImplementation(realUploadsAccessControl);
        uploadStaticSend.mockImplementation((_req, res) =>
            res.status(204).end()
        );

        owner = await createTestUser({
            email: 'principal-owner@example.com',
            uid: 'principal-owner',
        });
        global.seedLifePlannerReadinessForOwner(owner);
        agent = request.agent(app);
        await agent
            .post('/api/login')
            .send({ email: owner.email, password: 'password123' })
            .expect(200);
    });

    test.each(['/api/current_user', '/api/v1/current_user'])(
        'session plus Authorization is denied inside %s before current-user reads',
        async (requestPath) => {
            const service = jest.spyOn(authService, 'getCurrentUser');
            const userRead = jest.spyOn(User, 'findByPk');

            await agent
                .get(requestPath)
                .set('Authorization', 'Bearer tt_forbidden_on_ordinary_http')
                .expect(403, { code: 'ABILITY_DENIED' });

            expect(service).not.toHaveBeenCalled();
            expect(userRead).not.toHaveBeenCalled();
        }
    );

    test.each(['/api/current_user', '/api/v1/current_user'])(
        'anonymous %s is denied before current-user reads',
        async (requestPath) => {
            const service = jest.spyOn(authService, 'getCurrentUser');
            const userRead = jest.spyOn(User, 'findByPk');

            await request(app)
                .get(requestPath)
                .expect(401, { code: 'AUTHENTICATION_REQUIRED' });

            expect(service).not.toHaveBeenCalled();
            expect(userRead).not.toHaveBeenCalled();
        }
    );

    test('owner session reaches the unchanged current-user controller once', async () => {
        const service = jest.spyOn(authService, 'getCurrentUser');

        await agent.get('/api/current_user').expect(200);

        expect(service).toHaveBeenCalledTimes(1);
    });

    test.each([1, 2])(
        'consecutive owner-session fixture %# uses its actual non-reset sequence identity',
        async () => {
            expect(getLifePlannerReadiness()).toMatchObject({
                ownerUserId: owner.id,
                ownerUid: owner.uid,
            });

            const response = await agent.get('/api/current_user').expect(200);

            expect(response.body.user.uid).toBe(owner.uid);
        }
    );

    describe.each(['/api', '/api/v1'])(
        'public auth controllers mounted at %s',
        (basePath) => {
            test('returns the version controller result', async () => {
                const response = await request(app).get(`${basePath}/version`);

                expect(response.status).toBe(200);
                expect(response.body).toEqual({
                    version: packageJson.version,
                });
            });

            test('returns the public config controller result', async () => {
                const response = await request(app).get(`${basePath}/config`);

                expect(response.status).toBe(200);
                expect(response.body).toEqual({
                    fileUploadLimitMB: getConfig().fileUploadLimitMB,
                });
            });

            test('returns a CSRF token', async () => {
                const response = await request(app)
                    .get(`${basePath}/csrf-token`)
                    .expect(200);

                expect(response.body).toEqual({
                    csrfToken: expect.any(String),
                });
                expect(response.body.csrfToken).not.toBe('');
            });

            test('allows anonymous logout through the auth controller', async () => {
                const response = await request(app).get(`${basePath}/logout`);

                expect(response.status).toBe(200);
                expect(response.body).toEqual({
                    message: 'Logged out successfully',
                });
            });

            test('returns controller-shaped invalid-login errors', async () => {
                const response = await request(app)
                    .post(`${basePath}/login`)
                    .send({
                        email: 'nobody@example.com',
                        password: 'wrong-password',
                    });

                expect(response.status).toBe(401);
                expect(response.body).toEqual({
                    errors: ['Invalid credentials'],
                });
            });
        }
    );
});

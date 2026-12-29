'use strict';

/* eslint-disable jest/no-export -- this shared harness intentionally exports suite builders */

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const cron = require('node-cron');
const request = require('supertest');
const app = require('../../app');
const models = require('../../models');
const permissionsService = require('../../services/permissionsService');
const { createTestUser } = require('./testUtils');
const {
    getLifePlannerGuardManifest,
} = require('../../modules/planner/legacyWriteGate');

const MAPPED_SUBSYSTEM_TARGETS = Object.freeze([
    require('../../modules/auth/service'),
    require('../../modules/auth/registrationService'),
    require('../../modules/tasks/core/builders'),
    require('../../modules/tasks/operations/parent-child'),
    require('../../modules/tasks/operations/subtasks'),
    require('../../modules/tasks/operations/tags'),
    require('../../modules/projects/service'),
    require('../../modules/goals/service'),
    require('../../modules/areas/service'),
    require('../../modules/tags/service'),
    require('../../modules/notes/service'),
    require('../../modules/users/service'),
    require('../../modules/users/apiTokenService'),
    require('../../modules/backup/service'),
    require('../../services/backupService'),
    require('../../modules/caldav/services/sync-scheduler'),
    require('../../modules/caldav/sync/sync-engine'),
    require('../../modules/caldav/webdav/task-handlers'),
    require('../../modules/caldav/api/calendar-controller'),
    require('../../modules/caldav/api/remote-calendar-controller'),
    require('../../modules/caldav/api/sync-controller'),
    require('../../modules/caldav/protocol/discovery'),
    require('../../modules/caldav/protocol/capabilities'),
    require('../../modules/tasks/utils/logging'),
    require('../../modules/templates/service'),
    require('../../modules/habits/service'),
    require('../../modules/mcp/httpTransport'),
    require('../../modules/mcp/controller'),
    require('../../modules/telegram/service'),
    require('../../modules/telegram/telegramPoller'),
    require('../../modules/ai-assistant/service'),
    require('../../modules/shares/service'),
    require('../../modules/oidc/service'),
    require('../../modules/admin/service'),
]);

const probeMetadata = new WeakMap();

const FIXTURE_SEGMENTS = Object.freeze({
    ':uid': '00000000-0000-4000-8000-000000002101',
    ':projectUid': '00000000-0000-4000-8000-000000002102',
    ':taskUid': '00000000-0000-4000-8000-000000002116',
    ':attachmentUid': '00000000-0000-4000-8000-000000002117',
    ':user': 'owner@example.com',
    ':slug': 'provider',
    ':id': '1',
});

function fixturePath(path) {
    return path
        .split('/')
        .map((segment) => FIXTURE_SEGMENTS[segment] ?? segment)
        .join('/');
}

function createIngressSideEffectProbes() {
    const probes = [];
    const seenMethods = new WeakMap();
    const spy = (target, method) => {
        if (!target || typeof target[method] !== 'function') return;

        let seenForTarget = seenMethods.get(target);
        if (!seenForTarget) {
            seenForTarget = new Set();
            seenMethods.set(target, seenForTarget);
        }
        if (seenForTarget.has(method)) return;
        seenForTarget.add(method);

        const original = target[method];
        const metadata = { target, method, callStacks: [] };
        const probe = jest.spyOn(target, method);
        probeMetadata.set(probe, metadata);

        if (
            target === http ||
            target === https ||
            (target === global &&
                ['setTimeout', 'setInterval', 'fetch'].includes(method))
        ) {
            probe.mockImplementation(function observedInfrastructureCall(
                ...args
            ) {
                metadata.callStacks.push(new Error().stack || '');
                return Reflect.apply(original, this, args);
            });
        }

        probes.push(probe);
    };

    const sequelizeModels = Object.values(models).filter(
        (target) =>
            target &&
            typeof target.findAll === 'function' &&
            typeof target.create === 'function'
    );
    for (const model of sequelizeModels) {
        for (const method of [
            'findOne',
            'findByPk',
            'findAll',
            'findAndCountAll',
            'findOrCreate',
            'count',
            'create',
            'bulkCreate',
            'update',
            'upsert',
            'destroy',
        ]) {
            spy(model, method);
        }
    }
    for (const method of ['query', 'transaction']) {
        spy(models.sequelize, method);
    }

    for (const target of MAPPED_SUBSYSTEM_TARGETS) {
        const manifest = getLifePlannerGuardManifest(target);
        for (const method of Object.keys(manifest || {})) {
            spy(target, method);
        }
    }

    for (const method of [
        'getAccess',
        'resourceExists',
        'ownershipOrPermissionWhere',
    ]) {
        spy(permissionsService, method);
    }
    for (const method of [
        'readFileSync',
        'writeFileSync',
        'unlinkSync',
        'mkdirSync',
        'rmdirSync',
        'rmSync',
        'renameSync',
        'copyFileSync',
        'createReadStream',
        'createWriteStream',
    ]) {
        spy(fs, method);
    }
    for (const method of [
        'access',
        'readFile',
        'writeFile',
        'unlink',
        'mkdir',
        'rmdir',
        'rm',
        'rename',
        'copyFile',
        'stat',
        'readdir',
    ]) {
        spy(fs.promises, method);
    }
    for (const target of [http, https]) {
        spy(target, 'get');
        spy(target, 'request');
    }
    spy(global, 'fetch');
    spy(global, 'setTimeout');
    spy(global, 'setInterval');
    spy(cron, 'schedule');

    return probes;
}

function isHarnessRuntimeReadFileSyncCall(call) {
    const [filename] = call;
    const normalizedFilename = String(filename).replace(/\\/g, '/');

    return /(?:^|\/)node_modules\/(?:@jest\/[^/]+|jest(?:-[^/]+)?|superagent|supertest)\//.test(
        normalizedFilename
    );
}

function isHarnessInfrastructureCall(metadata, call, callIndex) {
    if (metadata.target === fs && metadata.method === 'readFileSync') {
        return isHarnessRuntimeReadFileSyncCall(call);
    }

    const stack = (metadata.callStacks[callIndex] || '').replace(/\\/g, '/');
    if (
        (metadata.target === http || metadata.target === https) &&
        /\/node_modules\/(?:superagent|supertest)\//.test(stack)
    ) {
        return true;
    }

    if (
        metadata.target === global &&
        ['setTimeout', 'setInterval'].includes(metadata.method) &&
        /\/node_modules\/(?:@jest\/|jest(?:-[^/]+)?\/|superagent\/|supertest\/|sequelize-pool\/|connect-session-sequelize\/)/.test(
            stack
        )
    ) {
        return true;
    }

    return false;
}

function assertNoIngressSideEffects(probes) {
    for (const probe of probes) {
        const metadata = probeMetadata.get(probe);
        const applicationCalls = probe.mock.calls.filter(
            (call, index) => !isHarnessInfrastructureCall(metadata, call, index)
        );
        expect(applicationCalls).toEqual([]);
    }
}

function restoreIngressSideEffectProbes(probes) {
    for (const probe of probes.reverse()) probe.mockRestore();
}

async function expectDenied(responsePromise, capability) {
    const response = await responsePromise.expect(403);
    expect(response.body).toEqual({ code: 'ABILITY_DENIED', capability });
    return response;
}

function defineLegacyIngressSuite({
    name,
    rows,
    expectedCount,
    malformedRows = [],
}) {
    // eslint-disable-next-line jest/valid-title -- callers supply the reviewed suite name
    describe(name, () => {
        let agent;

        beforeEach(async () => {
            const slug = name.replace(/[^a-z]/gi, '-').toLowerCase();
            const owner = await createTestUser({
                email: `${slug}@example.com`,
                uid: `owner-${slug}`,
            });
            global.seedLifePlannerReadinessForOwner(owner);
            agent = request.agent(app);
            await agent
                .post('/api/login')
                .send({ email: owner.email, password: 'password123' })
                .expect(200);
        });

        test('matrix has the reviewed cardinality and no duplicate route', () => {
            expect(rows).toHaveLength(expectedCount);
            expect(
                new Set(rows.map((row) => `${row.method} ${row.path}`)).size
            ).toBe(expectedCount);
        });

        // eslint-disable-next-line jest/expect-expect -- assertions live in the shared denial helpers
        test.each(rows)(
            '$method $path is denied before dispatch',
            async ({ method, path, capability }) => {
                const probes = createIngressSideEffectProbes();
                try {
                    await expectDenied(
                        agent[method.toLowerCase()](fixturePath(path))
                            .set('Content-Type', 'application/json')
                            .send({
                                name: 'syntactically valid',
                                email: 'blocked@example.com',
                                password: 'valid-password-123',
                            }),
                        capability
                    );
                    assertNoIngressSideEffects(probes);
                } finally {
                    restoreIngressSideEffectProbes(probes);
                }
            }
        );

        if (malformedRows.length > 0) {
            // eslint-disable-next-line jest/expect-expect -- assertions live in the shared denial helpers
            test.each(malformedRows)(
                '$method $path wins over malformed JSON',
                async ({ method, path, capability }) => {
                    const probes = createIngressSideEffectProbes();
                    try {
                        await expectDenied(
                            agent[method.toLowerCase()](fixturePath(path))
                                .set('Content-Type', 'application/json')
                                .send('{"'),
                            capability
                        );
                        assertNoIngressSideEffects(probes);
                    } finally {
                        restoreIngressSideEffectProbes(probes);
                    }
                }
            );
        }
    });
}

module.exports = {
    fixturePath,
    createIngressSideEffectProbes,
    assertNoIngressSideEffects,
    restoreIngressSideEffectProbes,
    expectDenied,
    defineLegacyIngressSuite,
};

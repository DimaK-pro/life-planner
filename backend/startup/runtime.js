'use strict';

const {
    assertLifePlannerReadinessSnapshot,
} = require('../modules/planner/readiness');
const { getConfig } = require('../config/config');

const SESSION_EXPIRY_INTERVAL_MS = 15 * 60 * 1000;

function createDeferredSessionStore({ SequelizeStore, sequelize }) {
    return new SequelizeStore({
        db: sequelize,
        checkExpirationInterval: 0,
    });
}

async function syncSessionStoreAndStartExpiration({
    sessionStore,
    checkExpirationInterval = SESSION_EXPIRY_INTERVAL_MS,
}) {
    await sessionStore.sync();
    sessionStore.options.checkExpirationInterval = checkExpirationInterval;
    sessionStore.startExpiringSessions();
}

function incomplete() {
    throw Object.assign(new Error('SECURITY_GATES_INCOMPLETE'), {
        code: 'SECURITY_GATES_INCOMPLETE',
    });
}

function readinessFailure(code) {
    return Object.assign(new Error(code), { code });
}

function assertLifePlannerSecurityConfiguration({
    sessionSecret,
    configuredSessionSecret,
    authConfiguration,
}) {
    if (
        typeof configuredSessionSecret !== 'string' ||
        configuredSessionSecret.length === 0
    ) {
        throw readinessFailure('LIFE_PLANNER_SESSION_SECRET_REQUIRED');
    }
    if (sessionSecret !== configuredSessionSecret) {
        throw readinessFailure('LIFE_PLANNER_SESSION_SECRET_MISMATCH');
    }
    if (
        typeof authConfiguration?.passwordAuthEnabled !== 'boolean' ||
        typeof authConfiguration?.oidcEnabled !== 'boolean' ||
        (!authConfiguration.passwordAuthEnabled &&
            !authConfiguration.oidcEnabled)
    ) {
        throw readinessFailure('LIFE_PLANNER_AUTH_CONFIGURATION_INVALID');
    }
    return Object.freeze({
        sessionSecretConfigured: true,
        passwordAuthEnabled: authConfiguration.passwordAuthEnabled,
        oidcEnabled: authConfiguration.oidcEnabled,
    });
}

function registerCalDavRoutes({ app, lifePlannerEnabled, caldavRoutes }) {
    if (getConfig().lifePlannerEnabled || lifePlannerEnabled) return;
    app.use(caldavRoutes);
}
async function initializeRuntime({
    lifePlannerEnabled,
    configureDatabase,
    assertReady,
    assertWriterLease = async () => undefined,
    assertRestoreJournalReady = async () => undefined,
    finalizeRestoredInstance = async () => undefined,
    consumeRestoredPushRevocation = async () => undefined,
    assertPrincipalPartitionInstalled = incomplete,
    assertCanonicalDenialsInstalled = incomplete,
    syncSessionStore,
    initializeEmail,
    initializeTelegram,
    initializeTaskScheduler,
    initializeCalDavScheduler,
    validateAuthConfiguration,
    assertLifePlannerSecurityConfiguration:
        assertSecurityConfiguration = incomplete,
    validatePush = () => Object.freeze({ enabled: false }),
    initializePush = async () => undefined,
    recoverExternalAttempts = async () => undefined,
    publishReadiness = async () => undefined,
    startReminderScheduler = async () => undefined,
}) {
    const effectiveLifePlannerEnabled =
        getConfig().lifePlannerEnabled || lifePlannerEnabled;

    await configureDatabase();
    if (!effectiveLifePlannerEnabled) {
        await syncSessionStore();
        await initializeEmail();
        await initializeTelegram();
        await initializeTaskScheduler();
        await initializeCalDavScheduler();
        await validateAuthConfiguration();
        return null;
    }
    const readiness = assertLifePlannerReadinessSnapshot(await assertReady());
    const leaseGuard = await assertWriterLease({ readiness });
    const guarded = (work) =>
        leaseGuard?.race ? leaseGuard.race(work) : Promise.resolve().then(work);
    await guarded(assertRestoreJournalReady);
    await guarded(finalizeRestoredInstance);
    await guarded(consumeRestoredPushRevocation);
    await guarded(assertPrincipalPartitionInstalled);
    await guarded(assertCanonicalDenialsInstalled);
    await guarded(syncSessionStore);
    await guarded(initializeEmail);
    const authConfiguration = await guarded(validateAuthConfiguration);
    await guarded(() => assertSecurityConfiguration(authConfiguration));
    const push = await guarded(validatePush);
    await guarded(() => initializePush(push));
    await guarded(recoverExternalAttempts);
    const result = assertLifePlannerReadinessSnapshot({ ...readiness, push });
    await guarded(() => publishReadiness(result));
    await guarded(() => startReminderScheduler({ readiness: result }));
    leaseGuard?.assertHeld?.();
    return result;
}
module.exports = {
    SESSION_EXPIRY_INTERVAL_MS,
    createDeferredSessionStore,
    syncSessionStoreAndStartExpiration,
    initializeRuntime,
    registerCalDavRoutes,
    assertLifePlannerSecurityConfiguration,
};

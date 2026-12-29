const { decodeSubscriptionKey } = require('./crypto');
const {
    createEndpointResolver,
    validatePushEndpoint,
} = require('./endpointPolicy');
const { createPushProvider } = require('./provider');
const { createSubscriptionService } = require('./subscriptionService');
const { createPushTestService } = require('./pushTestService');
const { createPushController } = require('./controller');

let current = null;

function installPushRuntime(value) {
    if (current) throw new Error('PUSH_RUNTIME_ALREADY_INSTALLED');
    current = Object.freeze(value);
    return current;
}

function getPushRuntime() {
    if (!current) throw new Error('PUSH_RUNTIME_NOT_INSTALLED');
    return current;
}

function disabledOperation() {
    throw Object.assign(new Error('WEB_PUSH_DISABLED'), {
        code: 'WEB_PUSH_DISABLED',
        status: 503,
    });
}

function createPushDependencies({
    config,
    sequelize,
    models,
    receipts,
    webPush,
    now,
}) {
    if (!config.enabled) {
        const subscriptions = {
            create: disabledOperation,
            revoke: disabledOperation,
            readActiveStatus: disabledOperation,
            sealedActiveSnapshot: disabledOperation,
            sealedCurrentActiveSnapshot: async () => [],
            revokeIfVersion: async (_ownerId, _uid, _version, transaction) => {
                if (!transaction) throw new Error('TRANSACTION_REQUIRED');
                return false;
            },
        };
        const sendPushTest = disabledOperation;
        const controller = createPushController({
            publicKey: null,
            subscriptions,
            sendPushTest,
        });
        return {
            enabled: false,
            provider: null,
            subscriptions,
            sendPushTest,
            controller,
        };
    }

    const allowedHosts = new Set(config.allowedHosts);
    const resolve = createEndpointResolver({
        nodeEnv: process.env.NODE_ENV,
        mapping: process.env.LIFE_PLANNER_E2E_PUSH_DNS || '',
    });
    const validate = (endpoint) =>
        validatePushEndpoint(endpoint, { allowedHosts, resolve });
    webPush.setVapidDetails(
        config.subject,
        config.publicKey,
        config.privateKey
    );
    const provider = createPushProvider({
        nodeEnv: process.env.NODE_ENV,
        sinkPath: process.env.LIFE_PLANNER_E2E_PUSH_SINK || '',
        webPush,
        validate,
    });
    const subscriptions = createSubscriptionService({
        sequelize,
        WebPushSubscription: models.WebPushSubscription,
        key: decodeSubscriptionKey(config.subscriptionKey),
        validateEndpoint: validate,
        receipts,
        now,
    });
    const sendPushTest = createPushTestService({
        sequelize,
        receipts,
        subscriptions,
        provider,
        transactionNow: now,
    });
    const controller = createPushController({
        publicKey: config.publicKey,
        subscriptions,
        sendPushTest,
    });
    return {
        enabled: true,
        provider,
        subscriptions,
        sendPushTest,
        controller,
    };
}

function installConfiguredPushRuntime(dependencies) {
    return installPushRuntime(createPushDependencies(dependencies));
}

function resetPushRuntimeForTest() {
    if (process.env.NODE_ENV !== 'test') throw new Error('TEST_ONLY');
    current = null;
}

module.exports = {
    createPushDependencies,
    installConfiguredPushRuntime,
    getPushRuntime,
    resetPushRuntimeForTest,
};

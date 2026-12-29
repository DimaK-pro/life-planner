const { EventEmitter } = require('node:events');
const app = require('../../../app');

test('validation and runtime installation consume one startup-local push configuration', async () => {
    const original = process.env.WEB_PUSH_ENABLED;
    process.env.WEB_PUSH_ENABLED = 'false';
    const installed = jest.fn(async (config) => ({ enabled: config.enabled }));
    const listen = jest.fn(() => new EventEmitter());
    const initializeLifePlanner = jest.fn(async (dependencies) => {
        expect(await dependencies.validatePush()).toEqual({ enabled: false });
        process.env.WEB_PUSH_ENABLED = 'true';
        await dependencies.initializePush();
        return null;
    });
    try {
        await app.startServer({
            initializeLifePlanner,
            initializePushRuntime: installed,
            listen,
        });
        expect(installed).toHaveBeenCalledTimes(1);
        expect(installed.mock.calls[0][0]).toMatchObject({ enabled: false });
        expect(listen).toHaveBeenCalledTimes(1);
    } finally {
        if (original === undefined) delete process.env.WEB_PUSH_ENABLED;
        else process.env.WEB_PUSH_ENABLED = original;
    }
});

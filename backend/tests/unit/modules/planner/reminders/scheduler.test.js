const {
    startPlannerReminderScheduler,
} = require('../../../../../modules/planner/reminders/scheduler');
const app = require('../../../../../app');

test('a rejected tick does not wedge the next tick and concurrent tick is skipped', async () => {
    let callback;
    const job = { start: jest.fn(), stop: jest.fn() };
    const cron = {
        schedule: jest.fn((_pattern, fn) => {
            callback = fn;
            return job;
        }),
    };
    let release;
    const first = new Promise((resolve) => {
        release = resolve;
    });
    const worker = jest
        .fn()
        .mockImplementationOnce(() =>
            first.then(() => {
                throw new Error('first');
            })
        )
        .mockResolvedValueOnce(undefined);
    const logger = { error: jest.fn() };
    const handle = startPlannerReminderScheduler({ cron, worker, logger });
    expect(job.start).toHaveBeenCalled();
    const running = callback();
    await callback();
    expect(worker).toHaveBeenCalledTimes(1);
    release();
    await running;
    await callback();
    expect(worker).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(1);
    handle.stop();
    expect(job.stop).toHaveBeenCalled();
});

test('startup preserves the injected scheduler and stops it once across server error and close', async () => {
    const handle = { stop: jest.fn() };
    const startReminderScheduler = jest.fn(async () => handle);
    let onError;
    let onClose;
    const server = {
        on: jest.fn((event, callback) => {
            if (event === 'error') onError = callback;
        }),
        once: jest.fn((event, callback) => {
            if (event === 'close') onClose = callback;
        }),
    };
    const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

    await app.startServer({
        initializeLifePlanner: async (dependencies) => {
            await dependencies.startReminderScheduler({
                readiness: { push: { enabled: false } },
            });
        },
        runtimeDependencies: { startReminderScheduler },
        listen: () => server,
    });

    expect(startReminderScheduler).toHaveBeenCalledTimes(1);
    onError(new Error('LISTENER_FAILED'));
    onClose();
    expect(handle.stop).toHaveBeenCalledTimes(1);
    error.mockRestore();
});

test('startup stops the injected scheduler when listen throws', async () => {
    const handle = { stop: jest.fn() };
    const startReminderScheduler = jest.fn(async () => handle);
    const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

    await expect(
        app.startServer({
            initializeLifePlanner: async (dependencies) => {
                await dependencies.startReminderScheduler({
                    readiness: { push: { enabled: false } },
                });
            },
            runtimeDependencies: { startReminderScheduler },
            listen: () => {
                throw new Error('LISTEN_FAILED');
            },
        })
    ).rejects.toThrow('LISTEN_FAILED');

    expect(startReminderScheduler).toHaveBeenCalledTimes(1);
    expect(handle.stop).toHaveBeenCalledTimes(1);
    error.mockRestore();
});

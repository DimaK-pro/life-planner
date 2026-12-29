function startPlannerReminderScheduler({ cron, worker, logger }) {
    let running = false;
    const job = cron.schedule(
        '* * * * *',
        async () => {
            if (running) return;
            running = true;
            try {
                await worker();
            } catch (error) {
                logger.error('Life Planner reminder tick failed', error);
            } finally {
                running = false;
            }
        },
        { scheduled: false }
    );
    job.start();
    return Object.freeze({ stop: () => job.stop() });
}

module.exports = { startPlannerReminderScheduler };

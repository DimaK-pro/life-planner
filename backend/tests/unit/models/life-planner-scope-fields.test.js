const { Task, Goal } = require('../../../models');

test.each([4, 1441, 5.5])('rejects estimated_minutes=%p', async (value) => {
    await expect(
        Task.build({
            uid: `task-${value}`,
            name: 'Estimate',
            user_id: 1,
            estimated_minutes: value,
        }).validate()
    ).rejects.toThrow();
});

test.each([5, 1440])('accepts estimated_minutes=%p', async (value) => {
    await expect(
        Task.build({
            uid: `task-${value}`,
            name: 'Estimate',
            user_id: 1,
            estimated_minutes: value,
        }).validate()
    ).resolves.toBeDefined();
});

test.each([1, 3, 5])('accepts strategy_horizon_years=%p', async (value) => {
    await expect(
        Goal.build({
            uid: `goal-${value}`,
            title: 'Strategy',
            user_id: 1,
            strategy_horizon_years: value,
        }).validate()
    ).resolves.toBeDefined();
});

test('rejects unsupported strategy horizon', async () => {
    await expect(
        Goal.build({
            uid: 'goal-2',
            title: 'Strategy',
            user_id: 1,
            strategy_horizon_years: 2,
        }).validate()
    ).rejects.toThrow();
});

test('planner revision defaults to one and archive defaults null', () => {
    const task = Task.build({
        uid: 'task-defaults',
        name: 'Defaults',
        user_id: 1,
    });
    expect(task.planner_revision).toBe(1);
    expect(task.archived_at).toBeNull();
});

describe('ordinary completion shape in Life Planner mode', () => {
    const originalFeatureFlag = process.env.LIFE_PLANNER_ENABLED;

    beforeAll(() => {
        process.env.LIFE_PLANNER_ENABLED = 'true';
    });

    afterAll(() => {
        if (originalFeatureFlag === undefined) {
            delete process.env.LIFE_PLANNER_ENABLED;
        } else {
            process.env.LIFE_PLANNER_ENABLED = originalFeatureFlag;
        }
    });

    test.each([
        ['done without timestamp', { status: 2, completed_at: null }],
        [
            'open with timestamp',
            {
                status: 0,
                completed_at: new Date('2026-09-01T08:00:00.000Z'),
            },
        ],
        [
            'waiting with timestamp',
            {
                status: 4,
                completed_at: new Date('2026-09-01T08:00:00.000Z'),
            },
        ],
        [
            'cancelled with timestamp',
            {
                status: 5,
                completed_at: new Date('2026-09-01T08:00:00.000Z'),
            },
        ],
    ])('rejects %s', async (_label, values) => {
        await expect(
            Task.build({
                uid: `task-completion-${_label}`,
                name: 'Completion shape',
                user_id: 1,
                ...values,
            }).validate()
        ).rejects.toThrow('ORDINARY_TASK_COMPLETION_SHAPE');
    });

    test.each([
        [
            'done with timestamp',
            {
                status: 2,
                completed_at: new Date('2026-09-01T08:00:00.000Z'),
            },
        ],
        [
            'Habit legacy completion shape',
            {
                status: 3,
                habit_mode: true,
                completed_at: new Date('2026-08-29T09:00:00.000Z'),
            },
        ],
    ])('accepts %s', async (_label, values) => {
        await expect(
            Task.build({
                uid: `task-completion-${_label}`,
                name: 'Completion shape',
                user_id: 1,
                ...values,
            }).validate()
        ).resolves.toBeDefined();
    });
});

describe('ordinary completion shape outside Life Planner mode', () => {
    let originalFeatureFlag;

    beforeEach(() => {
        originalFeatureFlag = process.env.LIFE_PLANNER_ENABLED;
    });

    afterEach(() => {
        if (originalFeatureFlag === undefined) {
            delete process.env.LIFE_PLANNER_ENABLED;
        } else {
            process.env.LIFE_PLANNER_ENABLED = originalFeatureFlag;
        }
    });

    test.each([
        ['unset', undefined],
        ['explicit false', 'false'],
    ])(
        'preserves the upstream completion shape when the flag is %s',
        async (_label, flag) => {
            if (flag === undefined) {
                delete process.env.LIFE_PLANNER_ENABLED;
            } else {
                process.env.LIFE_PLANNER_ENABLED = flag;
            }

            await expect(
                Task.build({
                    uid: `task-upstream-completion-shape-${_label}`,
                    name: 'Upstream completion shape',
                    user_id: 1,
                    status: 2,
                    completed_at: null,
                }).validate()
            ).resolves.toBeDefined();
        }
    );
});

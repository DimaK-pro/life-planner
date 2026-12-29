'use strict';

const {
    emptyLineage,
    resolveEffectiveLineage,
} = require('../../../../modules/planner/domain/lineage');

const UID = Object.freeze({
    child: '00000000-0000-4000-8000-000000001101',
    parent: '00000000-0000-4000-8000-000000001102',
    grand: '00000000-0000-4000-8000-000000001103',
    project: '00000000-0000-4000-8000-000000001110',
    goal: '00000000-0000-4000-8000-000000001120',
    projectGoal: '00000000-0000-4000-8000-000000001121',
    area: '00000000-0000-4000-8000-000000001130',
    projectArea: '00000000-0000-4000-8000-000000001131',
    goalArea: '00000000-0000-4000-8000-000000001132',
    projectGoalArea: '00000000-0000-4000-8000-000000001133',
});

function rows({
    childPatch = {},
    parentPatch = {},
    grandPatch = {},
    projectPatch = {},
    goalPatch = {},
    areaPatch = {},
} = {}) {
    return {
        tasks: new Map([
            [
                1,
                {
                    id: 1,
                    uid: UID.child,
                    user_id: 7,
                    parent_task_id: 2,
                    habit_mode: false,
                    archived_at: null,
                    ...childPatch,
                },
            ],
            [
                2,
                {
                    id: 2,
                    uid: UID.parent,
                    user_id: 7,
                    parent_task_id: 3,
                    project_id: 10,
                    habit_mode: false,
                    archived_at: null,
                    ...parentPatch,
                },
            ],
            [
                3,
                {
                    id: 3,
                    uid: UID.grand,
                    user_id: 7,
                    parent_task_id: null,
                    goal_id: 20,
                    area_id: 30,
                    habit_mode: false,
                    archived_at: null,
                    ...grandPatch,
                },
            ],
        ]),
        projects: new Map([
            [
                10,
                {
                    id: 10,
                    uid: UID.project,
                    user_id: 7,
                    goal_id: 21,
                    area_id: 31,
                    is_template: false,
                    archived_at: null,
                    ...projectPatch,
                },
            ],
        ]),
        goals: new Map([
            [
                20,
                {
                    id: 20,
                    uid: UID.goal,
                    user_id: 7,
                    area_id: 32,
                    archived_at: null,
                    ...goalPatch,
                },
            ],
            [
                21,
                {
                    id: 21,
                    uid: UID.projectGoal,
                    user_id: 7,
                    area_id: 33,
                    archived_at: null,
                },
            ],
        ]),
        areas: new Map([
            [
                30,
                {
                    id: 30,
                    uid: UID.area,
                    user_id: 7,
                    archived_at: null,
                    ...areaPatch,
                },
            ],
            [
                31,
                {
                    id: 31,
                    uid: UID.projectArea,
                    user_id: 7,
                    archived_at: null,
                },
            ],
            [
                32,
                {
                    id: 32,
                    uid: UID.goalArea,
                    user_id: 7,
                    archived_at: null,
                },
            ],
            [
                33,
                {
                    id: 33,
                    uid: UID.projectGoalArea,
                    user_id: 7,
                    archived_at: null,
                },
            ],
        ]),
    };
}

function resolveWith(
    data,
    { requirePlanningActive = true, allowHabitAncestors = false } = {}
) {
    return resolveEffectiveLineage({
        task: data.tasks.get(1),
        ownerUserId: 7,
        requirePlanningActive,
        allowHabitAncestors,
        loadParentById: async (id) => data.tasks.get(id) ?? null,
        loadProjectById: async (id) => data.projects.get(id) ?? null,
        loadGoalById: async (id) => data.goals.get(id) ?? null,
        loadAreaById: async (id) => data.areas.get(id) ?? null,
    });
}

describe('resolveEffectiveLineage', () => {
    test('resolves each dimension independently from the nearest Task assignment', async () => {
        await expect(resolveWith(rows())).resolves.toEqual({
            project: {
                uid: UID.project,
                inherited_from_task_uid: UID.parent,
            },
            goal: {
                uid: UID.goal,
                inherited_from_task_uid: UID.grand,
            },
            area: {
                uid: UID.area,
                inherited_from_task_uid: UID.grand,
            },
        });
    });

    test('uses Project links only for dimensions absent from the entire Task chain', async () => {
        const data = rows({
            grandPatch: { goal_id: null, area_id: null },
        });

        await expect(resolveWith(data)).resolves.toEqual({
            project: {
                uid: UID.project,
                inherited_from_task_uid: UID.parent,
            },
            goal: {
                uid: UID.projectGoal,
                inherited_from_task_uid: UID.parent,
            },
            area: {
                uid: UID.projectArea,
                inherited_from_task_uid: UID.parent,
            },
        });
    });

    test('uses Goal Area only when neither Task nor Project supplies Area', async () => {
        const data = rows({
            grandPatch: { goal_id: null, area_id: null },
            projectPatch: { area_id: null },
        });

        await expect(resolveWith(data)).resolves.toEqual({
            project: {
                uid: UID.project,
                inherited_from_task_uid: UID.parent,
            },
            goal: {
                uid: UID.projectGoal,
                inherited_from_task_uid: UID.parent,
            },
            area: {
                uid: UID.projectGoalArea,
                inherited_from_task_uid: UID.parent,
            },
        });
    });

    test('a nearer explicit dimension overrides Project and Goal fallbacks independently', async () => {
        const data = rows({
            childPatch: { goal_id: 20 },
            grandPatch: { goal_id: null, area_id: null },
            projectPatch: { area_id: null },
        });

        await expect(resolveWith(data)).resolves.toEqual({
            project: {
                uid: UID.project,
                inherited_from_task_uid: UID.parent,
            },
            goal: {
                uid: UID.goal,
                inherited_from_task_uid: UID.child,
            },
            area: {
                uid: UID.goalArea,
                inherited_from_task_uid: UID.child,
            },
        });
    });

    test('does not validate a farther scope link shadowed in the same dimension', async () => {
        const data = rows({
            childPatch: { project_id: 11 },
            projectPatch: { archived_at: new Date(0) },
        });
        data.projects.set(11, {
            id: 11,
            uid: '00000000-0000-4000-8000-000000001111',
            user_id: 7,
            goal_id: null,
            area_id: null,
            is_template: false,
            archived_at: null,
        });
        const loadProjectById = jest.fn(async (id) => data.projects.get(id));

        const value = await resolveEffectiveLineage({
            task: data.tasks.get(1),
            ownerUserId: 7,
            requirePlanningActive: true,
            loadParentById: async (id) => data.tasks.get(id) ?? null,
            loadProjectById,
            loadGoalById: async (id) => data.goals.get(id) ?? null,
            loadAreaById: async (id) => data.areas.get(id) ?? null,
        });

        expect(value.project).toEqual({
            uid: '00000000-0000-4000-8000-000000001111',
            inherited_from_task_uid: UID.child,
        });
        expect(loadProjectById).toHaveBeenCalledTimes(1);
        expect(loadProjectById).toHaveBeenCalledWith(11);
    });

    test('returns the shared deeply frozen empty lineage without scope reads', async () => {
        const data = rows({
            parentPatch: { project_id: null },
            grandPatch: { goal_id: null, area_id: null },
        });
        const loadProjectById = jest.fn();
        const loadGoalById = jest.fn();
        const loadAreaById = jest.fn();

        const value = await resolveEffectiveLineage({
            task: data.tasks.get(1),
            ownerUserId: 7,
            requirePlanningActive: true,
            loadParentById: async (id) => data.tasks.get(id) ?? null,
            loadProjectById,
            loadGoalById,
            loadAreaById,
        });

        expect(value).toBe(emptyLineage);
        expect(value).toEqual({ project: null, goal: null, area: null });
        expect(Object.isFrozen(value)).toBe(true);
        expect(loadProjectById).not.toHaveBeenCalled();
        expect(loadGoalById).not.toHaveBeenCalled();
        expect(loadAreaById).not.toHaveBeenCalled();
    });

    test('returns a frozen result and frozen dimension records', async () => {
        const value = await resolveWith(rows());

        expect(Object.isFrozen(value)).toBe(true);
        expect(Object.isFrozen(value.project)).toBe(true);
        expect(Object.isFrozen(value.goal)).toBe(true);
        expect(Object.isFrozen(value.area)).toBe(true);
    });

    test('continues through distant ancestors after all dimensions are selected', async () => {
        const data = rows({
            childPatch: { project_id: 10, goal_id: 20, area_id: 30 },
            grandPatch: { habit_mode: true },
        });

        await expect(resolveWith(data)).rejects.toMatchObject({
            status: 422,
            code: 'HABIT_NOT_PLANNABLE',
        });
    });

    test('read-only ancestry may cross a Habit bridge without admitting a Habit target', async () => {
        const data = rows({ parentPatch: { habit_mode: true } });
        await expect(
            resolveWith(data, {
                requirePlanningActive: false,
                allowHabitAncestors: true,
            })
        ).resolves.toMatchObject({
            project: { uid: UID.project, inherited_from_task_uid: UID.parent },
            goal: { uid: UID.goal, inherited_from_task_uid: UID.grand },
            area: { uid: UID.area, inherited_from_task_uid: UID.grand },
        });
        await expect(
            resolveWith(data, { requirePlanningActive: false })
        ).rejects.toMatchObject({ code: 'HABIT_NOT_PLANNABLE' });
        data.tasks.get(1).habit_mode = true;
        await expect(
            resolveWith(data, {
                requirePlanningActive: false,
                allowHabitAncestors: true,
            })
        ).rejects.toMatchObject({
            code: 'HABIT_NOT_PLANNABLE',
        });
    });

    test('does not treat a terminal ancestor state as a lineage mutation', async () => {
        const data = rows({ parentPatch: { status: 2 } });

        await expect(resolveWith(data)).resolves.toMatchObject({
            project: { uid: UID.project },
            goal: { uid: UID.goal },
            area: { uid: UID.area },
        });
    });

    test.each([
        ['archived current Task', { childPatch: { archived_at: new Date(0) } }],
        [
            'archived Task ancestor',
            { parentPatch: { archived_at: new Date(0) } },
        ],
    ])(
        '%s remains readable only in projection mode',
        async (_label, patches) => {
            await expect(
                resolveWith(rows(patches), { requirePlanningActive: false })
            ).resolves.toMatchObject({ project: { uid: UID.project } });
            await expect(resolveWith(rows(patches))).rejects.toMatchObject({
                status: 422,
                code: 'TASK_NOT_SCHEDULABLE',
            });
        }
    );

    test.each([
        ['Project', { projectPatch: { archived_at: new Date(0) } }],
        ['Goal', { goalPatch: { archived_at: new Date(0) } }],
        ['Area', { areaPatch: { archived_at: new Date(0) } }],
    ])(
        'archived %s remains readable only in projection mode',
        async (_label, patches) => {
            await expect(
                resolveWith(rows(patches), { requirePlanningActive: false })
            ).resolves.toMatchObject({ project: { uid: UID.project } });
            await expect(resolveWith(rows(patches))).rejects.toMatchObject({
                status: 422,
                code: 'ARCHIVED_SCOPE',
            });
        }
    );

    test.each([
        [
            'self-parent cycle',
            { childPatch: { parent_task_id: 1 } },
            'INVALID_LINEAGE',
        ],
        ['cycle', { parentPatch: { parent_task_id: 1 } }, 'INVALID_LINEAGE'],
        [
            'cross-owner current Task',
            { childPatch: { user_id: 8 } },
            'INVALID_LINEAGE',
        ],
        [
            'cross-owner Task',
            { parentPatch: { user_id: 8 } },
            'INVALID_LINEAGE',
        ],
        ['Habit', { childPatch: { habit_mode: true } }, 'HABIT_NOT_PLANNABLE'],
        [
            'Habit ancestor',
            { parentPatch: { habit_mode: true } },
            'HABIT_NOT_PLANNABLE',
        ],
        [
            'template Project',
            { projectPatch: { is_template: true } },
            'TEMPLATE_NOT_PLANNABLE',
        ],
    ])('rejects %s in both modes', async (_label, patches, code) => {
        for (const requirePlanningActive of [true, false]) {
            await expect(
                resolveWith(rows(patches), { requirePlanningActive })
            ).rejects.toMatchObject({ status: 422, code });
        }
    });

    test.each([
        ['missing parent', (data) => data.tasks.delete(2)],
        ['missing Project', (data) => data.projects.delete(10)],
        ['missing Goal', (data) => data.goals.delete(20)],
        ['missing Area', (data) => data.areas.delete(30)],
        [
            'cross-owner Project',
            (data) => {
                data.projects.get(10).user_id = 8;
            },
        ],
        [
            'cross-owner Goal',
            (data) => {
                data.goals.get(20).user_id = 8;
            },
        ],
        [
            'cross-owner Area',
            (data) => {
                data.areas.get(30).user_id = 8;
            },
        ],
    ])('rejects %s as invalid lineage', async (_label, mutate) => {
        const data = rows();
        mutate(data);

        await expect(resolveWith(data)).rejects.toMatchObject({
            status: 422,
            code: 'INVALID_LINEAGE',
        });
    });

    test.each([
        [
            'fallback Goal',
            {
                grandPatch: { goal_id: null, area_id: null },
            },
            (data) => data.goals.delete(21),
        ],
        [
            'Project Area fallback',
            {
                grandPatch: { goal_id: null, area_id: null },
            },
            (data) => data.areas.delete(31),
        ],
        [
            'Goal Area fallback',
            {
                grandPatch: { goal_id: null, area_id: null },
                projectPatch: { area_id: null },
            },
            (data) => data.areas.delete(33),
        ],
    ])('rejects a missing %s row', async (_label, patches, mutate) => {
        const data = rows(patches);
        mutate(data);

        await expect(resolveWith(data)).rejects.toMatchObject({
            status: 422,
            code: 'INVALID_LINEAGE',
        });
    });

    test.each([
        [
            'parent Task',
            'loadParentById',
            (data) => ({ ...data.tasks.get(2), id: 999 }),
        ],
        [
            'Project',
            'loadProjectById',
            (data) => ({ ...data.projects.get(10), id: 999 }),
        ],
        [
            'Goal',
            'loadGoalById',
            (data) => ({ ...data.goals.get(20), id: 999 }),
        ],
        [
            'Area',
            'loadAreaById',
            (data) => ({ ...data.areas.get(30), id: 999 }),
        ],
    ])(
        'rejects a loader returning the wrong %s',
        async (_label, key, wrongRow) => {
            const data = rows();
            const loaders = {
                loadParentById: async (id) => data.tasks.get(id) ?? null,
                loadProjectById: async (id) => data.projects.get(id) ?? null,
                loadGoalById: async (id) => data.goals.get(id) ?? null,
                loadAreaById: async (id) => data.areas.get(id) ?? null,
            };
            loaders[key] = async () => wrongRow(data);

            await expect(
                resolveEffectiveLineage({
                    task: data.tasks.get(1),
                    ownerUserId: 7,
                    requirePlanningActive: true,
                    ...loaders,
                })
            ).rejects.toMatchObject({ status: 422, code: 'INVALID_LINEAGE' });
        }
    );

    test.each([undefined, false])(
        'rejects a parent loader returning %p',
        async (loadedParent) => {
            const data = rows();

            await expect(
                resolveEffectiveLineage({
                    task: data.tasks.get(1),
                    ownerUserId: 7,
                    requirePlanningActive: true,
                    loadParentById: async () => loadedParent,
                    loadProjectById: async (id) =>
                        data.projects.get(id) ?? null,
                    loadGoalById: async (id) => data.goals.get(id) ?? null,
                    loadAreaById: async (id) => data.areas.get(id) ?? null,
                })
            ).rejects.toMatchObject({ status: 422, code: 'INVALID_LINEAGE' });
        }
    );

    test.each([
        ['loadParentById', undefined],
        ['loadProjectById', null],
        ['loadGoalById', {}],
        ['loadAreaById', 'loader'],
    ])('rejects invalid %s before traversing rows', async (key, value) => {
        const data = rows();
        const loaders = {
            loadParentById: jest.fn(async (id) => data.tasks.get(id) ?? null),
            loadProjectById: jest.fn(async (id) => data.projects.get(id)),
            loadGoalById: jest.fn(async (id) => data.goals.get(id)),
            loadAreaById: jest.fn(async (id) => data.areas.get(id)),
        };
        loaders[key] = value;

        await expect(
            resolveEffectiveLineage({
                task: data.tasks.get(1),
                ownerUserId: 7,
                requirePlanningActive: true,
                ...loaders,
            })
        ).rejects.toMatchObject({ status: 422, code: 'INVALID_LINEAGE' });

        expect(
            Object.values(loaders)
                .filter((loader) => jest.isMockFunction(loader))
                .map((loader) => loader.mock.calls)
        ).toEqual([[], [], []]);
    });

    test.each([undefined, null, 0, 'true'])(
        'rejects non-boolean requirePlanningActive: %p',
        async (requirePlanningActive) => {
            const data = rows();

            await expect(
                resolveEffectiveLineage({
                    task: data.tasks.get(1),
                    ownerUserId: 7,
                    requirePlanningActive,
                    loadParentById: async (id) => data.tasks.get(id) ?? null,
                    loadProjectById: async (id) =>
                        data.projects.get(id) ?? null,
                    loadGoalById: async (id) => data.goals.get(id) ?? null,
                    loadAreaById: async (id) => data.areas.get(id) ?? null,
                })
            ).rejects.toMatchObject({ status: 422, code: 'INVALID_LINEAGE' });
        }
    );

    test.each([null, undefined, false, 0, ''])(
        'rejects a missing or malformed current Task: %p',
        async (task) => {
            const data = rows();

            await expect(
                resolveEffectiveLineage({
                    task,
                    ownerUserId: 7,
                    requirePlanningActive: true,
                    loadParentById: async (id) => data.tasks.get(id) ?? null,
                    loadProjectById: async (id) =>
                        data.projects.get(id) ?? null,
                    loadGoalById: async (id) => data.goals.get(id) ?? null,
                    loadAreaById: async (id) => data.areas.get(id) ?? null,
                })
            ).rejects.toMatchObject({ status: 422, code: 'INVALID_LINEAGE' });
        }
    );

    test('accepts exactly 100 Task nodes and rejects a deeper lineage', async () => {
        const makeChain = (length) => {
            const tasks = new Map();
            for (let id = 1; id <= length; id += 1) {
                tasks.set(id, {
                    id,
                    uid: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
                    user_id: 7,
                    parent_task_id: id === length ? null : id + 1,
                    habit_mode: false,
                    archived_at: null,
                });
            }
            return tasks;
        };
        const resolveChain = (tasks) =>
            resolveEffectiveLineage({
                task: tasks.get(1),
                ownerUserId: 7,
                requirePlanningActive: true,
                loadParentById: async (id) => tasks.get(id) ?? null,
                loadProjectById: async () => null,
                loadGoalById: async () => null,
                loadAreaById: async () => null,
            });

        await expect(resolveChain(makeChain(100))).resolves.toBe(emptyLineage);
        await expect(resolveChain(makeChain(101))).rejects.toMatchObject({
            status: 422,
            code: 'INVALID_LINEAGE',
        });
    });

    test('accepts the temporary string identity used for create validation', async () => {
        const data = rows({
            childPatch: {
                id: `new:${UID.child}`,
                parent_task_id: null,
                project_id: null,
            },
        });

        await expect(resolveWith(data)).resolves.toBe(emptyLineage);
    });
});

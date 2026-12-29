const {
    sequelize,
    Task,
    Area,
    Goal,
    Project,
    Tag,
    Note,
} = require('../../../models');
const {
    createPlannerOwner,
    createPlannerArea,
    createPlannerGoal,
    createPlannerProject,
    createPlannerTask,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');
const {
    CONTRACT_TASK_CONTEXT_KEYS,
    BLOCK_TASK_CONTEXT_KEYS,
    getPlannerContext,
    readPlannerContext,
} = require('../../../modules/planner/services/contextService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');

let owner;
let actor;
beforeEach(async () => {
    owner = await createPlannerOwner({
        email: 'context-owner@example.com',
        uid: '00000000-0000-4000-8000-000000000670',
        timezone: 'Europe/Moscow',
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
});
afterEach(() => jest.restoreAllMocks());

test('returns UID-sorted context and credits one effective Area, never Tags', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000681',
        name: 'Family',
    });
    const parent = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000682',
        name: 'Parent',
        area_id: area.id,
        estimated_minutes: 60,
    });
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000683',
        name: 'Child',
        parent_task_id: parent.id,
        estimated_minutes: 60,
    });
    const tag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000000686',
        name: 'Social',
        user_id: owner.id,
    });
    await child.setTags([tag]);
    const scheduledBlock = await createPlannerBlock(owner, child, {
        uid: '00000000-0000-4000-8000-000000000684',
        start_at: '2026-09-02T07:00:00.000Z',
        end_at: '2026-09-02T08:00:00.000Z',
    });
    const note = await Note.create({
        uid: '00000000-0000-4000-8000-000000000685',
        user_id: owner.id,
        title: 'Life Planner agreements',
        content: 'Protect family time.',
        pin_to_sidebar: true,
    });
    owner.ui_settings = {
        life_planner: {
            agreements_note_uid: note.uid,
            weekly_rhythm: [
                {
                    weekday: 'wed',
                    start_local: '12:00',
                    end_local: '13:00',
                    primary_area_uid: area.uid,
                },
            ],
        },
    };
    await owner.save();

    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-08',
            query: null,
            includeArchived: false,
            transaction,
        })
    );
    expect(context.tasks.map(({ uid }) => uid)).toEqual(
        [...context.tasks.map(({ uid }) => uid)].sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0
        )
    );
    expect(context.tasks.find(({ uid }) => uid === child.uid)).toMatchObject({
        estimated_minutes: 60,
        area_uid: area.uid,
        area_inherited_from_task_uid: parent.uid,
        tags: [{ uid: tag.uid, name: 'Social' }],
    });
    expect(
        context.blocks.find(({ uid }) => uid === scheduledBlock.uid).task
    ).toEqual({
        uid: child.uid,
        name: 'Child',
        state: 'open',
        archived_at: null,
        project_uid: null,
        project_inherited_from_task_uid: null,
        goal_uid: null,
        goal_inherited_from_task_uid: null,
        area_uid: area.uid,
        area_inherited_from_task_uid: parent.uid,
    });
    expect(
        context.balance.weeks.find(
            ({ week_start_local_date }) =>
                week_start_local_date === '2026-08-31'
        ).areas[area.uid]
    ).toMatchObject({
        planned_minutes: 60,
        session_local_dates: ['2026-09-02'],
    });
    expect(context.balance).not.toHaveProperty(`tags.${tag.uid}`);
    expect(
        context.virtual_containers.every(
            (row) =>
                !Object.hasOwn(row, 'uid') && !Object.hasOwn(row, 'lock_policy')
        )
    ).toBe(true);
    expect(context.agreement).toMatchObject({
        uid: note.uid,
        content: 'Protect family time.',
        etag: expect.any(String),
    });
    expect(context.areas.find(({ uid }) => uid === area.uid)).toMatchObject({
        scope_etag: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
});

test('retains every Foundation public-open status and independent inherited dimensions', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000697',
        name: 'Lineage area',
    });
    const goal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000000698',
        title: 'Lineage goal',
    });
    const project = await createPlannerProject(owner, {
        uid: '00000000-0000-4000-8000-000000000699',
        name: 'Lineage project',
    });
    const root = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000700',
        status: Task.STATUS.PLANNED,
        area_id: area.id,
    });
    const parent = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000701',
        status: Task.STATUS.IN_PROGRESS,
        parent_task_id: root.id,
        goal_id: goal.id,
    });
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000702',
        status: Task.STATUS.NOT_STARTED,
        parent_task_id: parent.id,
        project_id: project.id,
    });
    const waiting = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000703',
        status: Task.STATUS.WAITING,
    });
    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-08',
            query: null,
            includeArchived: false,
            transaction,
        })
    );
    expect(context.tasks.map(({ uid }) => uid)).toEqual(
        [root.uid, parent.uid, child.uid, waiting.uid].sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0
        )
    );
    expect(context.tasks.find(({ uid }) => uid === child.uid)).toMatchObject({
        state: 'open',
        project_uid: project.uid,
        project_inherited_from_task_uid: child.uid,
        goal_uid: goal.uid,
        goal_inherited_from_task_uid: parent.uid,
        area_uid: area.uid,
        area_inherited_from_task_uid: root.uid,
    });
});

test('transport context owns one read transaction and passes it to the assembler', async () => {
    const transactionSpy = jest.spyOn(sequelize, 'transaction');
    await readPlannerContext({
        actor,
        from: '2026-09-01',
        to: '2026-09-02',
        query: null,
        includeArchived: false,
    });
    expect(transactionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
            type: expect.any(String),
            readOnly: true,
        }),
        expect.any(Function)
    );
});

test.each([
    [
        {
            from: '2026-01-01',
            to: '2027-01-03',
            query: null,
            includeArchived: false,
        },
        'CONTEXT_RANGE_TOO_LARGE',
    ],
    [
        {
            from: '2026-09-01',
            to: '2026-09-02',
            query: null,
            includeArchived: true,
        },
        'INVALID_QUERY',
    ],
    [
        {
            from: '2026-09-01',
            to: '2026-09-02',
            query: 'x'.repeat(151),
            includeArchived: false,
        },
        'INVALID_QUERY',
    ],
])('rejects bounded request %j', async (input, code) => {
    await expect(
        sequelize.transaction((transaction) =>
            getPlannerContext({ actor, ...input, transaction })
        )
    ).rejects.toMatchObject({ code });
});

test('one through 366 local dates are inclusive and a 367th date is rejected', async () => {
    const read = (from, to) =>
        sequelize.transaction((transaction) =>
            getPlannerContext({
                actor,
                from,
                to,
                query: null,
                includeArchived: false,
                transaction,
            })
        );
    await expect(read('2026-09-01', '2026-09-01')).resolves.toMatchObject({
        from: '2026-09-01',
        to: '2026-09-01',
    });
    await expect(read('2026-01-01', '2027-01-01')).resolves.toMatchObject({
        from: '2026-01-01',
        to: '2027-01-01',
    });
    await expect(read('2026-01-01', '2027-01-02')).rejects.toMatchObject({
        code: 'CONTEXT_RANGE_TOO_LARGE',
    });
});

test('every returned settings/agreement/scope/tag/lineage/virtual fact invalidates the seal', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000687',
        name: 'Seal Area',
    });
    const goal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000000688',
        title: 'Seal Goal',
        area_id: area.id,
        strategy_horizon_years: 3,
    });
    const project = await createPlannerProject(owner, {
        uid: '00000000-0000-4000-8000-000000000689',
        name: 'Seal Project',
        goal_id: goal.id,
    });
    const task = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000690',
        name: 'Seal Task',
        project_id: project.id,
    });
    const tag = await Tag.create({
        uid: '00000000-0000-4000-8000-000000000691',
        name: 'seal-tag',
        user_id: owner.id,
    });
    await task.setTags([tag]);
    const block = await createPlannerBlock(owner, task, {
        uid: '00000000-0000-4000-8000-000000000704',
        start_at: '2026-09-02T08:00:00.000Z',
        end_at: '2026-09-02T08:30:00.000Z',
    });
    const note = await Note.create({
        uid: '00000000-0000-4000-8000-000000000692',
        user_id: owner.id,
        title: 'Life Planner agreements',
        content: 'v1',
        pin_to_sidebar: true,
    });
    owner.ui_settings = {
        life_planner: {
            agreements_note_uid: note.uid,
            weekly_rhythm: [
                {
                    weekday: 'tue',
                    start_local: '09:00',
                    end_local: '10:00',
                    primary_area_uid: area.uid,
                },
            ],
        },
    };
    await owner.save();
    const read = () =>
        sequelize.transaction((transaction) =>
            getPlannerContext({
                actor,
                from: '2026-09-01',
                to: '2026-09-07',
                query: null,
                includeArchived: false,
                transaction,
            })
        );
    let previous = (await read()).context_etag;
    const assertChanges = async (mutate) => {
        await mutate();
        const current = (await read()).context_etag;
        expect(current).toMatch(/^[0-9a-f]{64}$/);
        expect(current).not.toBe(previous);
        previous = current;
    };
    await assertChanges(async () => {
        owner.ui_settings.life_planner.default_max_load_minutes = 300;
        owner.changed('ui_settings', true);
        await owner.save();
    });
    await assertChanges(async () => {
        note.content = 'v2';
        await note.save();
    });
    await assertChanges(async () => {
        area.name = 'Seal Area 2';
        await area.save();
    });
    await assertChanges(async () => {
        goal.title = 'Seal Goal 2';
        await goal.save();
    });
    await assertChanges(async () => {
        project.name = 'Seal Project 2';
        await project.save();
    });
    await assertChanges(async () => {
        tag.name = 'seal-tag-2';
        await tag.save();
    });
    await assertChanges(async () => {
        task.name = 'Seal Task 2';
        await task.save();
    });
    expect(
        (await read()).blocks.find(({ uid }) => uid === block.uid).task.name
    ).toBe('Seal Task 2');
    await assertChanges(async () => {
        block.end_at = new Date('2026-09-02T08:45:00.000Z');
        await block.save();
    });
    await assertChanges(async () => {
        task.project_id = null;
        task.area_id = area.id;
        await task.save();
    });
    await assertChanges(async () => {
        owner.ui_settings.life_planner.weekly_rhythm[0].end_local = '11:00';
        owner.changed('ui_settings', true);
        await owner.save();
    });
});

test('archived scope search is bounded and owner scoped', async () => {
    const other = await createPlannerOwner({
        email: 'context-other@example.com',
        uid: '00000000-0000-4000-8000-000000000671',
    });
    await Area.create({
        uid: '00000000-0000-4000-8000-000000000693',
        user_id: owner.id,
        name: 'archive-match-owned',
        archived_at: new Date(),
    });
    await Area.create({
        uid: '00000000-0000-4000-8000-000000000694',
        user_id: other.id,
        name: 'archive-match-foreign',
        archived_at: new Date(),
    });
    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-01',
            query: 'archive-match',
            includeArchived: true,
            transaction,
        })
    );
    expect(context.areas.map(({ uid }) => uid)).toEqual([
        '00000000-0000-4000-8000-000000000693',
    ]);
    expect(context.areas[0].scope_etag).toMatch(/^[0-9a-f]{64}$/);
});

test('an archived effective scope is loaded only by bounded owner ID and disables scheduling', async () => {
    const archived = await Area.create({
        uid: '00000000-0000-4000-8000-000000000695',
        user_id: owner.id,
        name: 'Archived lineage',
        archived_at: new Date('2026-08-31T00:00:00.000Z'),
    });
    await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000696',
        name: 'Needs reactivation',
        area_id: archived.id,
    });
    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-01',
            query: null,
            includeArchived: false,
            transaction,
        })
    );
    expect(context.areas.find(({ uid }) => uid === archived.uid)).toMatchObject(
        {
            archived_at: '2026-08-31T00:00:00.000Z',
            scope_etag: expect.stringMatching(/^[0-9a-f]{64}$/),
        }
    );
    expect(
        context.tasks.find(
            ({ uid }) => uid === '00000000-0000-4000-8000-000000000696'
        )
    ).toMatchObject({
        area_uid: archived.uid,
        scheduling_eligible: false,
    });
});

test('balance is split by owner-local dates and weeks across fall DST', async () => {
    const dstOwner = await createPlannerOwner({
        email: 'context-dst@example.com',
        uid: '00000000-0000-4000-8000-000000000672',
        timezone: 'America/New_York',
        first_day_of_week: 1,
    });
    const dstActor = {
        kind: 'ui',
        userId: dstOwner.id,
        ownerUid: dstOwner.uid,
        ownerTimeZone: dstOwner.timezone,
        apiTokenId: null,
    };
    const dstArea = await createPlannerArea(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000705',
        name: 'DST Area',
    });
    const dstTask = await createPlannerTask(dstOwner, {
        uid: '00000000-0000-4000-8000-000000000706',
        name: 'DST Task',
        area_id: dstArea.id,
    });
    await createPlannerBlock(dstOwner, dstTask, {
        uid: '00000000-0000-4000-8000-000000000707',
        start_at: '2026-11-01T04:30:00.000Z',
        end_at: '2026-11-01T08:30:00.000Z',
    });
    await createPlannerBlock(dstOwner, dstTask, {
        uid: '00000000-0000-4000-8000-000000000708',
        start_at: '2026-11-02T04:30:00.000Z',
        end_at: '2026-11-02T05:30:00.000Z',
    });
    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor: dstActor,
            from: '2026-11-01',
            to: '2026-11-02',
            query: null,
            includeArchived: false,
            transaction,
        })
    );
    expect(context.balance.weeks).toEqual([
        {
            week_start_local_date: '2026-10-26',
            week_end_local_date: '2026-11-01',
            areas: {
                [dstArea.uid]: {
                    planned_minutes: 270,
                    session_local_dates: ['2026-11-01'],
                },
            },
            goals: {},
        },
        {
            week_start_local_date: '2026-11-02',
            week_end_local_date: '2026-11-08',
            areas: {
                [dstArea.uid]: {
                    planned_minutes: 30,
                    session_local_dates: ['2026-11-02'],
                },
            },
            goals: {},
        },
    ]);
});

test('top-level recurrence/conversion facts are exact while nested block Task stays small', async () => {
    const ny = await createPlannerOwner({
        email: 'context-recurrence@example.com',
        uid: '00000000-0000-4000-8000-000000000709',
        timezone: 'America/New_York',
    });
    const nyActor = {
        kind: 'ui',
        userId: ny.id,
        ownerUid: ny.uid,
        ownerTimeZone: ny.timezone,
        apiTokenId: null,
    };
    const recurring = await createPlannerTask(ny, {
        uid: '00000000-0000-4000-8000-000000000710',
        name: 'Convert me',
        status: Task.STATUS.NOT_STARTED,
        due_date: '2026-10-25T13:00:00.000Z',
        recurrence_type: 'weekly',
        recurrence_interval: 2,
        recurrence_end_date: '2026-11-01T04:00:00.000Z',
        recurrence_weekday: 0,
        recurrence_weekdays: [4, 0, 2],
        recurrence_month_day: null,
        recurrence_week_of_month: null,
        completion_based: true,
    });
    const block = await createPlannerBlock(ny, recurring, {
        uid: '00000000-0000-4000-8000-000000000711',
        start_at: '2026-10-31T13:00:00.000Z',
        end_at: '2026-10-31T14:00:00.000Z',
    });
    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor: nyActor,
            from: '2026-10-31',
            to: '2026-11-01',
            query: null,
            includeArchived: false,
            transaction,
        })
    );
    const dto = context.tasks.find(({ uid }) => uid === recurring.uid);
    expect(Object.keys(dto)).toEqual(CONTRACT_TASK_CONTEXT_KEYS);
    expect(dto).toMatchObject({
        recurrence_type: 'weekly',
        recurrence_interval: 2,
        recurrence_end_date: '2026-11-01',
        recurrence_weekday: 0,
        recurrence_weekdays: [0, 2, 4],
        recurrence_month_day: null,
        recurrence_week_of_month: null,
        completion_based: true,
        recurrence_conversion_required: true,
        scheduling_eligible: false,
    });
    const nested = context.blocks.find(({ uid }) => uid === block.uid).task;
    expect(Object.keys(nested)).toEqual(BLOCK_TASK_CONTEXT_KEYS);
    expect(nested).not.toHaveProperty('recurrence_type');
    expect(nested).not.toHaveProperty('scheduling_eligible');
});

test.each([
    ['open direct active', {}, true],
    ['waiting direct active', { direct_status: Task.STATUS.WAITING }, true],
    ['terminal direct Task', { direct_status: Task.STATUS.DONE }, false],
    ['completion based', { completion_based: true }, false],
    [
        'calendar recurrence missing anchor',
        { recurrence_type: 'weekly' },
        false,
    ],
    ['Habit', { habit_mode: true }, false],
    [
        'archived direct Task',
        { archived_at: '2026-08-01T00:00:00.000Z' },
        false,
    ],
    [
        'DONE ancestor state is irrelevant',
        { ancestor_status: Task.STATUS.DONE },
        true,
    ],
    [
        'CANCELLED ancestor state is irrelevant',
        { ancestor_status: Task.STATUS.CANCELLED },
        true,
    ],
    [
        'archived ancestor',
        { ancestor_archived_at: '2026-08-01T00:00:00.000Z' },
        false,
    ],
    ['completion-based ancestor', { ancestor_completion_based: true }, true],
    ['Habit ancestor', { ancestor_habit_mode: true }, true],
    [
        'archived effective scope',
        { scope_archived_at: '2026-08-01T00:00:00.000Z' },
        false,
    ],
    ['template effective Project', { template_project: true }, false],
    ['missing effective scope', { missing_scope: true }, false],
    ['missing Task ancestor', { missing_parent: true }, false],
])('scheduling eligibility matrix: %s', async (_name, patch, expected) => {
    const {
        contextSchedulingFacts,
    } = require('../../../modules/planner/services/contextService');
    const {
        isTaskSchedulingEligible,
    } = require('../../../modules/planner/domain/schedulingEligibility');
    const ancestor = {
        id: 41,
        uid: '00000000-0000-4000-8000-000000000719',
        user_id: owner.id,
        parent_task_id: null,
        status: patch.ancestor_status ?? Task.STATUS.NOT_STARTED,
        archived_at: patch.ancestor_archived_at ?? null,
        habit_mode: patch.ancestor_habit_mode ?? false,
        recurrence_type: 'daily',
        due_date: null,
        completion_based: patch.ancestor_completion_based ?? false,
    };
    const direct = {
        id: 42,
        uid: '00000000-0000-4000-8000-000000000720',
        user_id: owner.id,
        parent_task_id: ancestor.id,
        status: patch.direct_status ?? Task.STATUS.NOT_STARTED,
        archived_at: patch.archived_at ?? null,
        habit_mode: patch.habit_mode ?? false,
        recurrence_type: patch.recurrence_type ?? 'none',
        due_date: null,
        completion_based: patch.completion_based ?? false,
    };
    const projectUid = '00000000-0000-4000-8000-000000000717';
    const areaUid = '00000000-0000-4000-8000-000000000712';
    const projectedTask = {
        state: 'open',
        project_uid: patch.template_project ? projectUid : null,
        goal_uid: null,
        area_uid: patch.missing_scope
            ? '00000000-0000-4000-8000-000000000718'
            : areaUid,
    };
    const rawTaskById = new Map(
        (patch.missing_parent ? [direct] : [ancestor, direct]).map((row) => [
            row.id,
            row,
        ])
    );
    const scopeByType = {
        project: new Map(
            patch.template_project
                ? [
                      [
                          projectUid,
                          {
                              uid: projectUid,
                              user_id: owner.id,
                              archived_at: null,
                              is_template: true,
                          },
                      ],
                  ]
                : []
        ),
        goal: new Map(),
        area: new Map([
            [
                areaUid,
                {
                    uid: areaUid,
                    user_id: owner.id,
                    archived_at: patch.scope_archived_at ?? null,
                },
            ],
        ]),
    };
    expect(
        isTaskSchedulingEligible(
            contextSchedulingFacts({
                ownerUserId: owner.id,
                rawTask: direct,
                projectedTask,
                rawTaskById,
                scopeByType,
            })
        )
    ).toBe(expected);
});

test('ordinary child under Habit ancestry remains public and schedulable', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000890',
        name: 'Habit scope',
    });
    const habit = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000891',
        name: 'Hidden Habit',
        habit_mode: true,
        area_id: area.id,
        status: Task.STATUS.DONE,
    });
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000892',
        name: 'Public child',
        parent_task_id: habit.id,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const read = () =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-08',
            query: null,
            includeArchived: false,
            transaction: null,
        });
    const context = await read();
    expect(context.tasks.map(({ uid }) => uid)).toContain(child.uid);
    expect(context.tasks.map(({ uid }) => uid)).not.toContain(habit.uid);
    expect(context.tasks.find(({ uid }) => uid === child.uid)).toMatchObject({
        area_uid: area.uid,
        area_inherited_from_task_uid: habit.uid,
        scheduling_eligible: true,
    });
    expect(JSON.stringify(context)).not.toContain('taskAncestry');

    for (const [index, start] of [
        '2026-09-03T08:00:00.000Z',
        '2026-09-03T09:00:00.000Z',
    ].entries()) {
        const blockUid = `00000000-0000-4000-8000-00000000089${index + 3}`;
        const base = {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [
                {
                    type: 'block_create',
                    uid: blockUid,
                    task_uid: child.uid,
                    kind: 'task',
                    start_at: start,
                    end_at: new Date(
                        Date.parse(start) + 30 * 60000
                    ).toISOString(),
                    lock_policy: 'flexible',
                    notification_mode: 'default',
                    expected_absent: true,
                },
            ],
        };
        const preview = await previewPlannerChanges({ actor, envelope: base });
        await applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: `00000000-0000-4000-8000-00000000089${index + 5}`,
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        });
    }

    const denied = [
        {
            type: 'task_update',
            uid: habit.uid,
            expected_revision: 1,
            name: 'Still hidden',
        },
        {
            type: 'task_lifecycle',
            uid: habit.uid,
            expected_revision: 1,
            action: 'set_state',
            state: 'done',
        },
        {
            type: 'block_create',
            uid: '00000000-0000-4000-8000-000000000897',
            task_uid: habit.uid,
            kind: 'task',
            start_at: '2026-09-03T10:00:00.000Z',
            end_at: '2026-09-03T10:30:00.000Z',
            lock_policy: 'flexible',
            notification_mode: 'default',
            expected_absent: true,
        },
    ];
    for (const operation of denied) {
        await expect(
            previewPlannerChanges({
                actor,
                envelope: {
                    contract_version: 1,
                    context_from: null,
                    context_to: null,
                    context_etag: null,
                    operations: [operation],
                },
            })
        ).rejects.toMatchObject({
            code: expect.stringMatching(
                /HABIT_NOT_PLANNABLE|TASK_NOT_FOUND|TASK_NOT_SCHEDULABLE/
            ),
        });
    }
});

test('query seed budget is one global UID-ordered 50-row budget before ancestors', async () => {
    const uid = (ordinal) =>
        `10000000-0000-4000-8000-${ordinal.toString(16).padStart(12, '0')}`;
    for (let index = 1; index <= 25; index += 1) {
        await createPlannerTask(owner, {
            uid: uid(index),
            name: `combined-probe task ${index}`,
        });
    }
    for (let index = 26; index <= 49; index += 1) {
        await createPlannerArea(owner, {
            uid: uid(index),
            name: `combined-probe area ${index}`,
        });
    }
    await createPlannerProject(owner, {
        uid: uid(50),
        name: 'combined-probe project 50',
    });
    const read = () =>
        sequelize.transaction((transaction) =>
            getPlannerContext({
                actor,
                from: '2026-09-01',
                to: '2026-09-01',
                query: 'combined-probe',
                includeArchived: false,
                transaction,
            })
        );
    const accepted = await read();
    expect(
        accepted.tasks.length +
            accepted.areas.length +
            accepted.goals.length +
            accepted.projects.length
    ).toBe(50);
    await createPlannerGoal(owner, {
        uid: uid(51),
        title: 'combined-probe goal 51',
    });
    await expect(read()).rejects.toMatchObject({
        code: 'CONTEXT_QUERY_TOO_LARGE',
        details: { limit: 50 },
    });
});

test('link-only scope update changes scope/context seals and returned ETag round-trips', async () => {
    const areaOne = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000713',
        name: 'Area one',
    });
    const areaTwo = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000714',
        name: 'Area two',
    });
    const project = await createPlannerProject(owner, {
        uid: 'legacy-project-update',
        name: 'Link project',
        area_id: areaOne.id,
    });
    const read = () =>
        sequelize.transaction((transaction) =>
            getPlannerContext({
                actor,
                from: '2026-09-01',
                to: '2026-09-01',
                query: null,
                includeArchived: false,
                transaction,
            })
        );
    const before = await read();
    const beforeProject = before.projects.find(
        ({ uid }) => uid === project.uid
    );
    const base = {
        contract_version: 1,
        context_from: null,
        context_to: null,
        context_etag: null,
        operations: [
            {
                type: 'scope_update',
                scope_type: 'project',
                uid: project.uid,
                expected_etag: beforeProject.scope_etag,
                area_uid: areaTwo.uid,
            },
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    const applied = await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000716',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    expect(
        await applyPlannerChanges({
            actor,
            envelope: {
                ...base,
                request_id: '00000000-0000-4000-8000-000000000716',
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    ).toEqual(applied);
    const appliedProject = applied.effects.find(
        ({ type, uid: effectUid }) =>
            type === 'scope_update' && effectUid === project.uid
    ).after;
    const after = await read();
    const afterProject = after.projects.find(({ uid }) => uid === project.uid);
    expect(afterProject).toMatchObject({
        area_uid: areaTwo.uid,
        scope_etag: appliedProject.etag,
    });
    expect(afterProject.scope_etag).not.toBe(beforeProject.scope_etag);
    expect(after.context_etag).not.toBe(before.context_etag);
    await expect(
        previewPlannerChanges({
            actor,
            envelope: {
                ...base,
                operations: [
                    {
                        ...base.operations[0],
                        expected_etag: afterProject.scope_etag,
                        area_uid: areaOne.uid,
                    },
                ],
            },
        })
    ).resolves.toMatchObject({
        preview_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
});

test('exact scope hydration keeps the active owner context and adds only its archived target', async () => {
    const archivedProject = await createPlannerProject(owner, {
        uid: 'legacy-project-uid',
        name: 'Archived exact target',
        archived_at: new Date('2026-08-01T00:00:00.000Z'),
    });
    const activeGoal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000000720',
        title: 'Active companion',
    });
    const unrelatedArchivedGoal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000000721',
        title: 'Hidden archived companion',
        archived_at: new Date('2026-08-02T00:00:00.000Z'),
    });
    const context = await sequelize.transaction((transaction) =>
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-01',
            query: null,
            scopeLookup: { type: 'project', uid: archivedProject.uid },
            includeArchived: true,
            transaction,
        })
    );
    expect(
        context.projects.filter(({ uid }) => uid === archivedProject.uid)
    ).toEqual([
        expect.objectContaining({
            archived_at: '2026-08-01T00:00:00.000Z',
            scope_etag: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
    ]);
    expect(context.goals.map(({ uid }) => uid)).toContain(activeGoal.uid);
    expect(context.goals.map(({ uid }) => uid)).not.toContain(
        unrelatedArchivedGoal.uid
    );
    await expect(
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-01',
            query: 'target',
            scopeLookup: { type: 'project', uid: archivedProject.uid },
            includeArchived: true,
        })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
    await expect(
        getPlannerContext({
            actor,
            from: '2026-09-01',
            to: '2026-09-01',
            query: null,
            scopeLookup: null,
            includeArchived: true,
        })
    ).rejects.toMatchObject({ code: 'INVALID_QUERY' });
});

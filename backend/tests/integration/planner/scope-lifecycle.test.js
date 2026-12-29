const { sequelize, Action, Area, User, Task } = require('../../../models');
const {
    createPlannerOwner,
    createPlannerArea,
    createPlannerProject,
    createPlannerGoal,
    createPlannerTask,
    createPlannerBlock,
} = require('../../helpers/plannerTestUtils');
const { computeScopeEtag } = require('../../../modules/planner/domain/scopes');
const {
    APPLY_TRANSACTION_TIME_V1,
    assertSymbolicEffectTimestamps,
    materializeApplyTimestamps,
} = require('../../../modules/planner/domain/effect-timestamps');
const {
    collectScopeArchiveBlockers,
    previewScopeLifecycle,
    applyScopeEffect,
} = require('../../../modules/planner/services/scopeService');
const {
    previewPlannerChanges,
    applyPlannerChanges,
} = require('../../../modules/planner/services/plannerService');
const {
    getPlannerContext,
} = require('../../../modules/planner/services/contextService');

const PREVIEW_NOW = Date.parse('2026-09-01T08:00:00.000Z');
const APPLY_NOW = Date.parse('2026-09-01T09:00:00.000Z');
let owner;
let actor;
beforeEach(async () => {
    owner = await createPlannerOwner({
        email: 'scope-life@example.com',
        uid: '00000000-0000-4000-8000-000000000510',
        ui_settings: { life_planner: {} },
    });
    actor = {
        kind: 'ui',
        userId: owner.id,
        ownerUid: owner.uid,
        ownerTimeZone: owner.timezone,
        apiTokenId: null,
    };
});

async function previewArchive(area, now = PREVIEW_NOW) {
    return sequelize.transaction((transaction) =>
        previewScopeLifecycle({
            actor,
            operation: {
                type: 'scope_lifecycle',
                scope_type: 'area',
                uid: area.uid,
                expected_etag: computeScopeEtag({
                    ownerUid: owner.uid,
                    scopeType: 'area',
                    row: area,
                }),
                action: 'archive',
            },
            state: {},
            transaction,
            transactionNowMs: now,
        })
    );
}

test.each([
    [
        'child scope',
        'child_scope_uids',
        async (area) =>
            createPlannerProject(owner, {
                uid: '00000000-0000-4000-8000-000000000511',
                name: 'P',
                area_id: area.id,
            }),
    ],
    [
        'open Task',
        'task_uids',
        async (area) =>
            createPlannerTask(owner, {
                uid: '00000000-0000-4000-8000-000000000512',
                area_id: area.id,
                status: Task.STATUS.NOT_STARTED,
            }),
    ],
    [
        'waiting Task',
        'task_uids',
        async (area) =>
            createPlannerTask(owner, {
                uid: '00000000-0000-4000-8000-000000000513',
                area_id: area.id,
                status: Task.STATUS.WAITING,
            }),
    ],
    [
        'ongoing block',
        'block_uids',
        async (area) => {
            const task = await createPlannerTask(owner, {
                uid: '00000000-0000-4000-8000-000000000514',
                area_id: area.id,
                status: Task.STATUS.DONE,
                completed_at: '2026-08-31T12:00:00.000Z',
            });
            return createPlannerBlock(owner, task, {
                uid: '00000000-0000-4000-8000-000000000515',
                start_at: '2026-09-01T07:30:00.000Z',
                end_at: '2026-09-01T08:30:00.000Z',
            });
        },
    ],
    [
        'future block',
        'block_uids',
        async (area) => {
            const task = await createPlannerTask(owner, {
                uid: '00000000-0000-4000-8000-000000000516',
                area_id: area.id,
                status: Task.STATUS.CANCELLED,
            });
            return createPlannerBlock(owner, task, {
                uid: '00000000-0000-4000-8000-000000000517',
                start_at: '2026-09-01T09:30:00.000Z',
                end_at: '2026-09-01T10:00:00.000Z',
            });
        },
    ],
    [
        'stored expired rhythm',
        'settings_paths',
        async (area) => {
            owner.ui_settings = {
                life_planner: {
                    active_mode: {
                        scope: 'dated_mode',
                        starts_on: '2026-01-01',
                        ends_on: '2026-01-02',
                        rhythm_override: [
                            {
                                weekday: 'thu',
                                start_local: '09:00',
                                end_local: '10:00',
                                primary_area_uid: area.uid,
                            },
                        ],
                    },
                },
            };
            await owner.save();
        },
    ],
])('%s blocks archive in the final state', async (_label, key, seed) => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000518',
        name: 'A',
    });
    await seed(area);
    await expect(previewArchive(area)).rejects.toMatchObject({
        status: 422,
        code: 'SCOPE_NOT_EMPTY',
        details: expect.objectContaining({ [key]: expect.any(Array) }),
    });
    expect((await area.reload()).archived_at).toBeNull();
});

test('settings target/cadence map keys block public preview and apply with zero writes', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000529',
        name: 'Targeted Area',
    });
    const goal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000000530',
        title: 'Cadenced Goal',
        horizon: 'year',
        strategy_horizon_years: 3,
    });
    owner.ui_settings = {
        life_planner: {
            area_balance_targets: { [area.uid]: { min_sessions_per_week: 1 } },
            goal_cadences: { [goal.uid]: { target_minutes_per_week: 60 } },
        },
    };
    await owner.save();
    for (const [index, [scopeType, row]] of [
        ['area', area],
        ['goal', goal],
    ].entries()) {
        const operation = {
            type: 'scope_lifecycle',
            scope_type: scopeType,
            uid: row.uid,
            expected_etag: computeScopeEtag({
                ownerUid: owner.uid,
                scopeType,
                row,
            }),
            action: 'archive',
        };
        const base = {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [operation],
        };
        const beforeActions = await Action.count({
            where: {
                actor_user_id: owner.id,
            },
        });
        await expect(
            previewPlannerChanges({ actor, envelope: base })
        ).rejects.toMatchObject({
            code: 'SCOPE_NOT_EMPTY',
            details: {
                settings_paths: expect.arrayContaining([
                    expect.stringContaining(row.uid),
                ]),
            },
        });
        await expect(
            applyPlannerChanges({
                actor,
                envelope: {
                    ...base,
                    request_id: `00000000-0000-4000-8000-00000000053${index + 1}`,
                    preview_hash: 'a'.repeat(64),
                    impact_hash: null,
                    protected_choices: {},
                },
            })
        ).rejects.toMatchObject({ code: 'SCOPE_NOT_EMPTY' });
        expect((await row.reload()).archived_at).toBeNull();
        expect(
            await Action.count({
                where: {
                    actor_user_id: owner.id,
                },
            })
        ).toBe(beforeActions);
    }
});

test('unrelated settings values do not become false scope blockers', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000533',
        name: 'Not a Note',
    });
    owner.ui_settings = { life_planner: { agreements_note_uid: area.uid } };
    await owner.save();
    await expect(previewArchive(area)).resolves.toMatchObject({
        type: 'scope_lifecycle',
        uid: area.uid,
    });
});

test('empty archive preview is symbolic and apply uses its distinct later clock', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000519',
        name: 'Empty',
    });
    const effect = await previewArchive(area, PREVIEW_NOW);
    expect(effect.after.archived_at).toEqual(APPLY_TRANSACTION_TIME_V1);
    const [concrete] = materializeApplyTimestamps({
        effects: [effect],
        transactionNowMs: APPLY_NOW,
    });
    await sequelize.transaction((transaction) =>
        applyScopeEffect({
            actor,
            effect: concrete,
            state: {},
            transaction,
            transactionNowMs: APPLY_NOW,
        })
    );
    expect(new Date((await area.reload()).archived_at).toISOString()).toBe(
        '2026-09-01T09:00:00.000Z'
    );
});

test('scope archive/reactivate current-state matrix has exact no-write no-ops', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000528',
        name: 'Matrix',
    });
    const updateSpy = jest.spyOn(Area, 'update');
    const operation = (action, expectedEtag) => ({
        type: 'scope_lifecycle',
        scope_type: 'area',
        uid: area.uid,
        expected_etag: expectedEtag,
        action,
    });
    const preview = (action) =>
        sequelize.transaction((transaction) =>
            previewScopeLifecycle({
                actor,
                operation: operation(
                    action,
                    computeScopeEtag({
                        ownerUid: owner.uid,
                        scopeType: 'area',
                        row: area,
                    })
                ),
                state: {},
                transaction,
                transactionNowMs: PREVIEW_NOW,
            })
        );
    await expect(preview('reactivate')).resolves.toBeNull();
    expect(updateSpy).not.toHaveBeenCalled();
    area.archived_at = new Date('2026-08-01T00:00:00.000Z');
    await area.save();
    await expect(preview('archive')).resolves.toBeNull();
    expect(updateSpy).not.toHaveBeenCalled();
    await expect(preview('reactivate')).resolves.toMatchObject({
        after: { archived_at: null },
    });
});

test('scope lifecycle traverses the closed operation normalizer and planner preview', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000527',
        name: 'Normalized path',
    });
    const preview = await previewPlannerChanges({
        actor,
        envelope: {
            contract_version: 1,
            context_from: null,
            context_to: null,
            context_etag: null,
            operations: [
                {
                    type: 'scope_lifecycle',
                    scope_type: 'area',
                    uid: area.uid,
                    expected_etag: computeScopeEtag({
                        ownerUid: owner.uid,
                        scopeType: 'area',
                        row: area,
                    }),
                    action: 'archive',
                },
            ],
        },
    });
    const effect = preview.normalized_effects.find(
        ({ type }) => type === 'scope_lifecycle'
    );
    expect(effect).toMatchObject({
        target_type: 'area',
        uid: area.uid,
        after: { archived_at: APPLY_TRANSACTION_TIME_V1 },
    });
    expect(() =>
        assertSymbolicEffectTimestamps(preview.normalized_effects)
    ).not.toThrow();
});

test('new reference after preview makes apply a zero-write SCOPE_NOT_EMPTY', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000520',
        name: 'Race',
    });
    const effect = await previewArchive(area);
    await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000521',
        area_id: area.id,
        status: 0,
    });
    const [concrete] = materializeApplyTimestamps({
        effects: [effect],
        transactionNowMs: APPLY_NOW,
    });
    await expect(
        sequelize.transaction((transaction) =>
            applyScopeEffect({
                actor,
                effect: concrete,
                state: {},
                transaction,
                transactionNowMs: APPLY_NOW,
            })
        )
    ).rejects.toMatchObject({ code: 'SCOPE_NOT_EMPTY' });
    expect((await area.reload()).archived_at).toBeNull();
});

test('recursive parent lineage and Goal-derived Area block archive; corrupt cycles fail closed', async () => {
    const area = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000522',
        name: 'Derived',
    });
    const goal = await createPlannerGoal(owner, {
        uid: '00000000-0000-4000-8000-000000000523',
        title: 'Goal',
        area_id: area.id,
    });
    const project = await createPlannerProject(owner, {
        uid: '00000000-0000-4000-8000-000000000524',
        name: 'Project',
        goal_id: goal.id,
        area_id: null,
    });
    const parent = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000525',
        name: 'Parent',
        project_id: project.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000526',
        name: 'Child',
        parent_task_id: parent.id,
        status: Task.STATUS.NOT_STARTED,
    });
    const blockers = await sequelize.transaction((transaction) =>
        collectScopeArchiveBlockers({
            actor,
            scopeType: 'area',
            scopeUid: area.uid,
            transactionNowMs: PREVIEW_NOW,
            state: {},
            transaction,
        })
    );
    expect(blockers.task_uids).toEqual(
        [child.uid, parent.uid].sort((left, right) =>
            left < right ? -1 : left > right ? 1 : 0
        )
    );
    await expect(
        sequelize.transaction((transaction) =>
            collectScopeArchiveBlockers({
                actor,
                scopeType: 'area',
                scopeUid: area.uid,
                transactionNowMs: PREVIEW_NOW,
                state: {
                    tasks: new Map([
                        [parent.uid, { parent_task_uid: child.uid }],
                        [child.uid, { parent_task_uid: parent.uid }],
                    ]),
                },
                transaction,
            })
        )
    ).rejects.toMatchObject({ code: 'CORRUPT_TASK_CYCLE' });
});

test('scope empty-only sees ordinary work inherited through Habit', async () => {
    const areaA = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000898',
        name: 'Habit area',
    });
    const areaB = await createPlannerArea(owner, {
        uid: '00000000-0000-4000-8000-000000000899',
        name: 'Destination',
    });
    const habit = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000900',
        name: 'Hidden bridge',
        habit_mode: true,
        area_id: areaA.id,
    });
    const child = await createPlannerTask(owner, {
        uid: '00000000-0000-4000-8000-000000000901',
        name: 'Ordinary work',
        parent_task_id: habit.id,
        status: Task.STATUS.NOT_STARTED,
        planner_revision: 1,
    });
    const block = await createPlannerBlock(owner, child, {
        uid: '00000000-0000-4000-8000-000000000902',
        start_at: '2099-09-02T10:00:00.000Z',
        end_at: '2099-09-02T10:30:00.000Z',
    });
    const archive = {
        type: 'scope_lifecycle',
        scope_type: 'area',
        uid: areaA.uid,
        expected_etag: computeScopeEtag({
            ownerUid: owner.uid,
            scopeType: 'area',
            row: areaA,
        }),
        action: 'archive',
    };
    await expect(
        previewPlannerChanges({
            actor,
            envelope: {
                contract_version: 1,
                context_from: null,
                context_to: null,
                context_etag: null,
                operations: [archive],
            },
        })
    ).rejects.toMatchObject({
        code: 'SCOPE_NOT_EMPTY',
        details: {
            task_uids: [child.uid],
            block_uids: [block.uid],
        },
    });

    const context = await getPlannerContext({
        actor,
        from: '2026-09-01',
        to: '2026-09-08',
        query: null,
        includeArchived: false,
        transaction: null,
    });
    const base = {
        contract_version: 1,
        context_from: context.from,
        context_to: context.to,
        context_etag: context.context_etag,
        operations: [
            {
                type: 'task_update',
                uid: child.uid,
                expected_revision: 1,
                parent_task_uid: null,
                area_uid: areaB.uid,
            },
            archive,
        ],
    };
    const preview = await previewPlannerChanges({ actor, envelope: base });
    expect(
        preview.normalized_effects.some(
            (effect) =>
                effect.type === 'scope_lifecycle' && effect.uid === areaA.uid
        )
    ).toBe(true);
    await applyPlannerChanges({
        actor,
        envelope: {
            ...base,
            request_id: '00000000-0000-4000-8000-000000000903',
            preview_hash: preview.preview_hash,
            impact_hash: preview.impact_hash,
            protected_choices: {},
        },
    });
    await Promise.all([areaA.reload(), child.reload()]);
    expect(areaA.archived_at).not.toBeNull();
    expect([
        child.parent_task_id,
        child.area_id,
        child.planner_revision,
    ]).toEqual([null, areaB.id, 2]);
});

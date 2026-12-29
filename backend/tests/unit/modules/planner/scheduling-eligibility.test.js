'use strict';

const {
    evaluateTaskSchedulingEligibility,
    isTaskSchedulingEligible,
    assertTaskSchedulingEligible,
} = require('../../../../modules/planner/domain/schedulingEligibility');

const OWNER_ID = 41;

function facts(patch = {}) {
    const task = {
        uid: '00000000-0000-4000-8000-000000000730',
        user_id: OWNER_ID,
        status: 0,
        archived_at: null,
        habit_mode: false,
        recurrence_type: 'none',
        due_date: null,
        completion_based: false,
        ...patch.task,
    };
    const ancestor = {
        uid: '00000000-0000-4000-8000-000000000731',
        user_id: OWNER_ID,
        status: 0,
        archived_at: null,
        habit_mode: patch.ancestorHabit ?? false,
        recurrence_type: patch.ancestorRecurrenceType ?? 'none',
        due_date: patch.ancestorDueDate ?? null,
        completion_based: patch.ancestorCompletionBased ?? false,
        ...patch.ancestor,
    };
    const areaUid = '00000000-0000-4000-8000-000000000732';
    return {
        ownerUserId: OWNER_ID,
        task,
        ancestors: patch.noAncestor ? [] : [ancestor],
        lineageComplete: patch.lineageComplete ?? true,
        effectiveScopes: [
            {
                type: 'area',
                uid: areaUid,
                row: patch.missingScope
                    ? null
                    : {
                          uid: areaUid,
                          user_id: OWNER_ID,
                          archived_at: patch.scopeArchivedAt ?? null,
                      },
            },
        ],
    };
}

test.each([
    ['nonrecurring without due date', {}, true, null],
    [
        'calendar recurrence with anchor',
        {
            task: {
                recurrence_type: 'weekly',
                due_date: '2026-09-01T09:00:00.000Z',
            },
        },
        true,
        null,
    ],
    [
        'calendar recurrence missing anchor',
        { task: { recurrence_type: 'weekly', due_date: null } },
        false,
        'RECURRENCE_ANCHOR_REQUIRED',
    ],
    [
        'completion-based direct Task',
        { task: { completion_based: true } },
        false,
        'COMPLETION_BASED_TASK',
    ],
    [
        'completion-based ancestor is irrelevant',
        {
            ancestorCompletionBased: true,
            ancestorRecurrenceType: 'daily',
            ancestorDueDate: null,
        },
        true,
        null,
    ],
    ['Habit ancestor is irrelevant', { ancestorHabit: true }, true, null],
    ['terminal direct Task', { task: { status: 2 } }, false, 'TASK_TERMINAL'],
    [
        'DONE ancestor state is irrelevant',
        { ancestor: { status: 2 } },
        true,
        null,
    ],
    [
        'CANCELLED ancestor state is irrelevant',
        { ancestor: { status: 5 } },
        true,
        null,
    ],
    [
        'cyclic ancestry',
        {
            ancestor: {
                uid: '00000000-0000-4000-8000-000000000730',
            },
        },
        false,
        'LINEAGE_INCOMPLETE',
    ],
    [
        'archived direct Task',
        { task: { archived_at: '2026-08-01T00:00:00.000Z' } },
        false,
        'TASK_ARCHIVED',
    ],
    [
        'archived ancestor',
        { ancestor: { archived_at: '2026-08-01T00:00:00.000Z' } },
        false,
        'ANCESTOR_ARCHIVED',
    ],
    [
        'foreign ancestor',
        { ancestor: { user_id: 99 } },
        false,
        'ANCESTOR_OWNER',
    ],
    [
        'missing ancestor lineage',
        { lineageComplete: false },
        false,
        'LINEAGE_INCOMPLETE',
    ],
    [
        'archived effective scope',
        { scopeArchivedAt: '2026-08-01T00:00:00.000Z' },
        false,
        'SCOPE_ARCHIVED',
    ],
    ['missing effective scope', { missingScope: true }, false, 'SCOPE_MISSING'],
    [
        'template effective Project',
        { effectiveScopes: [] },
        false,
        'TEMPLATE_PROJECT',
    ],
])(
    '%s has identical context boolean and block assertion',
    (_label, patch, expected, reason) => {
        const input = facts(patch);
        if (_label === 'template effective Project') {
            const projectUid = '00000000-0000-4000-8000-000000000733';
            input.effectiveScopes = [
                {
                    type: 'project',
                    uid: projectUid,
                    row: {
                        uid: projectUid,
                        user_id: OWNER_ID,
                        archived_at: null,
                        is_template: true,
                    },
                },
            ];
        }
        expect(evaluateTaskSchedulingEligibility(input)).toEqual({
            eligible: expected,
            reason,
        });
        expect(isTaskSchedulingEligible(input)).toBe(expected);
        if (expected) {
            // eslint-disable-next-line jest/no-conditional-expect
            expect(() => assertTaskSchedulingEligible(input)).not.toThrow();
        } else {
            // eslint-disable-next-line jest/no-conditional-expect
            expect(() => assertTaskSchedulingEligible(input)).toThrow(
                // eslint-disable-next-line jest/no-conditional-expect
                expect.objectContaining({
                    code: 'TASK_NOT_SCHEDULABLE',
                    details: { reason },
                })
            );
        }
    }
);
const fs = require('node:fs');
const path = require('node:path');

test('context and block-create consume the same scheduling predicate module', () => {
    const backendRoot = path.resolve(__dirname, '../../../..');
    const contextSource = fs.readFileSync(
        path.join(backendRoot, 'modules/planner/services/contextService.js'),
        'utf8'
    );
    const blockSource = fs.readFileSync(
        path.join(
            backendRoot,
            'modules/planner/services/blockOperationService.js'
        ),
        'utf8'
    );
    expect(contextSource).toContain(
        "require('../domain/schedulingEligibility')"
    );
    expect(contextSource).toContain('isTaskSchedulingEligible(');
    expect(blockSource).toContain("require('../domain/schedulingEligibility')");
    expect(blockSource).toContain('assertTaskSchedulingEligible(');
    expect(blockSource).not.toContain('assertProgressiveTaskSchedulable');
});

const {
    Task: SchedulingTask,
    Project: SchedulingProject,
    Goal: SchedulingGoal,
    Area: SchedulingArea,
} = require('../../../../models');
const {
    persistedTaskSchedulingFacts,
} = require('../../../../modules/planner/services/blockOperationService');

test('persisted facts owner-scope every parent and Project/Goal/Area lookup', async () => {
    const transaction = Object.freeze({ marker: 'owner-scope-transaction' });
    const task = {
        id: 100,
        uid: '00000000-0000-4000-8000-000000000734',
        user_id: OWNER_ID,
        parent_task_id: 101,
        project_id: null,
        goal_id: null,
        area_id: null,
        status: 0,
        archived_at: null,
        habit_mode: false,
        recurrence_type: 'none',
        due_date: null,
        completion_based: false,
    };
    const parent = {
        id: 101,
        uid: '00000000-0000-4000-8000-000000000735',
        user_id: OWNER_ID,
        parent_task_id: null,
        project_id: 201,
        goal_id: null,
        area_id: null,
        status: 2,
        archived_at: null,
        habit_mode: true,
        recurrence_type: 'daily',
        due_date: null,
        completion_based: true,
    };
    const project = {
        id: 201,
        uid: '00000000-0000-4000-8000-000000000736',
        user_id: OWNER_ID,
        goal_id: 301,
        area_id: null,
        archived_at: null,
        is_template: false,
    };
    const goal = {
        id: 301,
        uid: '00000000-0000-4000-8000-000000000737',
        user_id: OWNER_ID,
        area_id: 401,
        archived_at: null,
    };
    const area = {
        id: 401,
        uid: '00000000-0000-4000-8000-000000000738',
        user_id: OWNER_ID,
        archived_at: null,
    };
    const parentRead = jest
        .spyOn(SchedulingTask, 'findOne')
        .mockResolvedValueOnce(parent);
    const projectRead = jest
        .spyOn(SchedulingProject, 'findOne')
        .mockResolvedValueOnce(project);
    const goalRead = jest
        .spyOn(SchedulingGoal, 'findOne')
        .mockResolvedValueOnce(goal);
    const areaRead = jest
        .spyOn(SchedulingArea, 'findOne')
        .mockResolvedValueOnce(area);
    try {
        const schedulingFacts = await persistedTaskSchedulingFacts({
            task,
            ownerUserId: OWNER_ID,
            transaction,
        });
        expect(parentRead).toHaveBeenCalledWith({
            where: { id: 101, user_id: OWNER_ID },
            transaction,
        });
        expect(parentRead.mock.calls[0][0].where).not.toHaveProperty(
            'habit_mode'
        );
        expect(projectRead).toHaveBeenCalledWith({
            where: { id: 201, user_id: OWNER_ID },
            transaction,
        });
        expect(goalRead).toHaveBeenCalledWith({
            where: { id: 301, user_id: OWNER_ID },
            transaction,
        });
        expect(areaRead).toHaveBeenCalledWith({
            where: { id: 401, user_id: OWNER_ID },
            transaction,
        });
        expect(schedulingFacts.lineageComplete).toBe(true);
        expect(() =>
            assertTaskSchedulingEligible(schedulingFacts)
        ).not.toThrow();
    } finally {
        parentRead.mockRestore();
        projectRead.mockRestore();
        goalRead.mockRestore();
        areaRead.mockRestore();
    }
});

test('an owner-scoped parent miss hides a foreign row and closes invalid lineage', async () => {
    const transaction = Object.freeze({ marker: 'foreign-parent-transaction' });
    const task = {
        id: 110,
        uid: '00000000-0000-4000-8000-000000000739',
        user_id: OWNER_ID,
        parent_task_id: 999,
        project_id: null,
        goal_id: null,
        area_id: null,
        status: 0,
        archived_at: null,
        habit_mode: false,
        recurrence_type: 'none',
        due_date: null,
        completion_based: false,
    };
    const parentRead = jest
        .spyOn(SchedulingTask, 'findOne')
        .mockResolvedValueOnce(null);
    try {
        const schedulingFacts = await persistedTaskSchedulingFacts({
            task,
            ownerUserId: OWNER_ID,
            transaction,
        });
        expect(parentRead).toHaveBeenCalledWith({
            where: { id: 999, user_id: OWNER_ID },
            transaction,
        });
        expect(schedulingFacts).toMatchObject({
            ancestors: [],
            lineageComplete: false,
        });
        expect(evaluateTaskSchedulingEligibility(schedulingFacts)).toEqual({
            eligible: false,
            reason: 'LINEAGE_INCOMPLETE',
        });
        expect(() => assertTaskSchedulingEligible(schedulingFacts)).toThrow(
            expect.objectContaining({
                code: 'TASK_NOT_SCHEDULABLE',
                details: { reason: 'LINEAGE_INCOMPLETE' },
            })
        );
    } finally {
        parentRead.mockRestore();
    }
});

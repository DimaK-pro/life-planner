'use strict';

const { Task } = require('../../../../models');
const { Op } = require('sequelize');
const {
    TASK_LIFECYCLE_ROWS,
    TASK_LIFECYCLE_STATE_BY_STATUS,
    OPEN_TASK_STATUSES,
    WAITING_TASK_STATUSES,
    DONE_TASK_STATUSES,
    CANCELLED_TASK_STATUSES,
    ACTIVE_TASK_STATUSES,
    ALL_CANONICAL_TASK_STATUSES,
    buildCanonicalTaskReadWhere,
    projectTaskState,
    taskStatusesForFilter,
    projectTaskLifecycleRow,
    aggregateTaskLifecycleRows,
} = require('../../../../modules/planner/domain/lifecycleState');

describe('task lifecycle projection', () => {
    test('freezes one complete native-status mapping and derives every filter', () => {
        expect(TASK_LIFECYCLE_ROWS).toEqual([
            [Task.STATUS.NOT_STARTED, 'open'],
            [Task.STATUS.IN_PROGRESS, 'open'],
            [Task.STATUS.PLANNED, 'open'],
            [Task.STATUS.WAITING, 'waiting'],
            [Task.STATUS.DONE, 'done'],
            [Task.STATUS.CANCELLED, 'cancelled'],
        ]);
        expect(TASK_LIFECYCLE_STATE_BY_STATUS).toEqual({
            0: 'open',
            1: 'open',
            2: 'done',
            4: 'waiting',
            5: 'cancelled',
            6: 'open',
        });
        expect(OPEN_TASK_STATUSES).toEqual([
            Task.STATUS.NOT_STARTED,
            Task.STATUS.IN_PROGRESS,
            Task.STATUS.PLANNED,
        ]);
        expect(WAITING_TASK_STATUSES).toEqual([Task.STATUS.WAITING]);
        expect(DONE_TASK_STATUSES).toEqual([Task.STATUS.DONE]);
        expect(CANCELLED_TASK_STATUSES).toEqual([Task.STATUS.CANCELLED]);
        expect(ACTIVE_TASK_STATUSES).toEqual([
            ...OPEN_TASK_STATUSES,
            ...WAITING_TASK_STATUSES,
        ]);
        expect(ALL_CANONICAL_TASK_STATUSES).toEqual(
            TASK_LIFECYCLE_ROWS.map(([status]) => status)
        );

        for (const value of [
            TASK_LIFECYCLE_ROWS,
            TASK_LIFECYCLE_STATE_BY_STATUS,
            OPEN_TASK_STATUSES,
            WAITING_TASK_STATUSES,
            DONE_TASK_STATUSES,
            CANCELLED_TASK_STATUSES,
            ACTIVE_TASK_STATUSES,
            ALL_CANONICAL_TASK_STATUSES,
        ]) {
            expect(Object.isFrozen(value)).toBe(true);
        }
        for (const row of TASK_LIFECYCLE_ROWS) {
            expect(Object.isFrozen(row)).toBe(true);
        }
    });

    test.each([
        [Task.STATUS.NOT_STARTED, 'open'],
        [Task.STATUS.IN_PROGRESS, 'open'],
        [Task.STATUS.PLANNED, 'open'],
        [Task.STATUS.WAITING, 'waiting'],
        [Task.STATUS.DONE, 'done'],
        [Task.STATUS.CANCELLED, 'cancelled'],
    ])('projects native status %i as %s', (status, state) => {
        expect(projectTaskState(status)).toBe(state);
        expect(
            projectTaskLifecycleRow({
                uid: 'legacy-task-398',
                status,
                archived_at: 'kept',
            })
        ).toEqual({
            uid: 'legacy-task-398',
            status: state,
            archived_at: 'kept',
            state,
        });
    });

    test('requires an actual integer status and treats legacy ARCHIVED separately', () => {
        expect(() => projectTaskState(Task.STATUS.ARCHIVED)).toThrow(
            'LEGACY_ARCHIVED_STATUS_AFTER_MIGRATION'
        );
        for (const status of ['1', 1.5, NaN, Infinity, null, undefined, {}]) {
            expect(() => projectTaskState(status)).toThrow(
                'UNKNOWN_NATIVE_TASK_STATUS'
            );
        }
    });

    test('filters only canonical native statuses', () => {
        expect(taskStatusesForFilter('open')).toBe(OPEN_TASK_STATUSES);
        expect(taskStatusesForFilter('waiting')).toBe(WAITING_TASK_STATUSES);
        expect(taskStatusesForFilter('done')).toBe(DONE_TASK_STATUSES);
        expect(taskStatusesForFilter('completed')).toBe(DONE_TASK_STATUSES);
        expect(taskStatusesForFilter('cancelled')).toBe(
            CANCELLED_TASK_STATUSES
        );
        expect(taskStatusesForFilter('active')).toBe(ACTIVE_TASK_STATUSES);
        expect(taskStatusesForFilter('all')).toBe(ALL_CANONICAL_TASK_STATUSES);
        for (const value of [
            'archived',
            ' open ',
            'OPEN',
            '',
            null,
            undefined,
            ['open'],
            ['open', 'done'],
        ]) {
            expect(() => taskStatusesForFilter(value)).toThrow(
                'INVALID_TASK_STATUS_FILTER'
            );
        }
    });

    test('composes the canonical statuses with an ordinary owner predicate', () => {
        const ordinary = {
            user_id: 41,
            habit_mode: false,
            archived_at: null,
        };
        expect(buildCanonicalTaskReadWhere(ordinary)).toEqual({
            ...ordinary,
            [Op.and]: [{ status: { [Op.in]: ALL_CANONICAL_TASK_STATUSES } }],
        });
        expect(
            buildCanonicalTaskReadWhere({
                ...ordinary,
                status: Task.STATUS.DONE,
            })
        ).toEqual({
            ...ordinary,
            status: Task.STATUS.DONE,
            [Op.and]: [{ status: { [Op.in]: ALL_CANONICAL_TASK_STATUSES } }],
        });
        expect(ordinary).not.toHaveProperty('status');
        expect(() => buildCanonicalTaskReadWhere(null)).toThrow(
            'ORDINARY_TASK_WHERE_REQUIRED'
        );
    });

    test('accepts a model-like lifecycle row without mutating its snapshot', () => {
        const snapshot = {
            uid: 'legacy-task-model',
            status: Task.STATUS.WAITING,
        };
        const row = { toJSON: jest.fn(() => snapshot) };

        expect(projectTaskLifecycleRow(row)).toEqual({
            uid: 'legacy-task-model',
            status: 'waiting',
            state: 'waiting',
        });
        expect(snapshot).toEqual({
            uid: 'legacy-task-model',
            status: Task.STATUS.WAITING,
        });
        expect(row.toJSON).toHaveBeenCalledTimes(1);
    });

    test('aggregates canonical numeric and database decimal counts', () => {
        expect(
            aggregateTaskLifecycleRows(
                TASK_LIFECYCLE_ROWS.map(([status]) => ({ status }))
            )
        ).toEqual({
            total: 6,
            open: 3,
            waiting: 1,
            done: 1,
            cancelled: 1,
        });
        const aggregate = aggregateTaskLifecycleRows([
            { status: Task.STATUS.PLANNED, count: '2' },
            { status: Task.STATUS.CANCELLED, count: 3 },
            { status: Task.STATUS.WAITING, count: '0' },
        ]);
        expect(aggregate).toEqual({
            total: 5,
            open: 2,
            waiting: 0,
            done: 0,
            cancelled: 3,
        });
        expect(Object.isFrozen(aggregate)).toBe(true);
    });

    test.each([
        '00',
        '01',
        '-0',
        '+1',
        '1.0',
        '1e2',
        ' 1',
        '',
        '-1',
        1.5,
        -1,
        NaN,
        Infinity,
        null,
        Number.MAX_SAFE_INTEGER + 1,
        String(Number.MAX_SAFE_INTEGER + 1),
    ])('rejects the non-canonical task count %p', (count) => {
        expect(() =>
            aggregateTaskLifecycleRows([
                { status: Task.STATUS.NOT_STARTED, count },
            ])
        ).toThrow('INVALID_TASK_COUNT');
    });

    test('rejects unsafe aggregate totals and invalid row collections', () => {
        expect(() =>
            aggregateTaskLifecycleRows([
                {
                    status: Task.STATUS.NOT_STARTED,
                    count: Number.MAX_SAFE_INTEGER,
                },
                { status: Task.STATUS.DONE, count: 1 },
            ])
        ).toThrow('INVALID_TASK_COUNT');
        expect(() => aggregateTaskLifecycleRows(null)).toThrow(
            'INVALID_TASK_ROWS'
        );
        expect(() => projectTaskLifecycleRow(null)).toThrow('INVALID_TASK_ROW');
    });
});

'use strict';

const { Op } = require('sequelize');
const {
    ARCHIVE_MODES,
    normalizeArchiveMode,
    buildArchivedAtWhere,
    buildOrdinaryTaskWhere,
} = require('../../../../modules/planner/domain/archiveFilter');

describe('archive task predicates', () => {
    test('freezes the exact archive modes and applies the active default', () => {
        expect(ARCHIVE_MODES).toEqual(['active', 'only', 'all']);
        expect(Object.isFrozen(ARCHIVE_MODES)).toBe(true);

        for (const value of [undefined, null, '']) {
            expect(normalizeArchiveMode(value)).toBe('active');
        }
        for (const value of ARCHIVE_MODES) {
            expect(normalizeArchiveMode(value)).toBe(value);
        }
    });

    test.each(['deleted', ' active ', 'ACTIVE', false, 0, {}, []])(
        'rejects the non-contract archive mode %p',
        (value) => {
            expect(() => normalizeArchiveMode(value)).toThrow(
                'INVALID_ARCHIVE_FILTER'
            );
        }
    );

    test('builds the three exact archived_at fragments', () => {
        expect(buildArchivedAtWhere()).toEqual({ archived_at: null });
        expect(buildArchivedAtWhere('active')).toEqual({ archived_at: null });
        expect(buildArchivedAtWhere('only')).toEqual({
            archived_at: { [Op.ne]: null },
        });
        expect(buildArchivedAtWhere('all')).toEqual({});
    });

    test('builds closed owner ordinary predicates without override seams', () => {
        expect(buildOrdinaryTaskWhere({ ownerUserId: 7 })).toEqual({
            user_id: 7,
            habit_mode: false,
            archived_at: null,
        });
        expect(
            buildOrdinaryTaskWhere({
                ownerUserId: 7,
                archive: 'only',
                extra: { status: 2 },
            })
        ).toEqual({
            status: 2,
            user_id: 7,
            habit_mode: false,
            archived_at: { [Op.ne]: null },
        });
        expect(
            buildOrdinaryTaskWhere({ ownerUserId: 7, archive: 'all' })
        ).toEqual({ user_id: 7, habit_mode: false });

        for (const field of ['user_id', 'habit_mode', 'archived_at']) {
            expect(() =>
                buildOrdinaryTaskWhere({
                    ownerUserId: 7,
                    extra: { [field]: 'override' },
                })
            ).toThrow('RESERVED_TASK_PREDICATE');
        }
    });

    test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '7', null, undefined])(
        'rejects invalid owner id %p',
        (ownerUserId) => {
            expect(() => buildOrdinaryTaskWhere({ ownerUserId })).toThrow(
                'INVALID_TASK_PREDICATE'
            );
        }
    );

    test('accepts only the closed top-level option record', () => {
        expect(() =>
            buildOrdinaryTaskWhere({ ownerUserId: 7, unexpected: true })
        ).toThrow('INVALID_TASK_PREDICATE');
        expect(() => buildOrdinaryTaskWhere(null)).toThrow(
            'INVALID_TASK_PREDICATE'
        );
        expect(() => buildOrdinaryTaskWhere([])).toThrow(
            'INVALID_TASK_PREDICATE'
        );
        expect(() =>
            buildOrdinaryTaskWhere({ ownerUserId: 7, extra: [] })
        ).toThrow('INVALID_TASK_PREDICATE');
    });
});

const {
    deriveOccurrenceKey,
    enumerateOccurrenceLocalDates,
} = require('../../../../modules/planner/domain/recurrence');

const TASK_UID = '00000000-0000-4000-8000-000000000701';
const recurringTaskFixture = (overrides = {}) => ({
    uid: TASK_UID,
    due_date: '2019-03-09T14:00:00.000Z',
    recurrence_type: 'daily',
    recurrence_interval: 1,
    recurrence_end_date: null,
    recurrence_weekday: null,
    recurrence_weekdays: null,
    recurrence_month_day: null,
    recurrence_week_of_month: null,
    ...overrides,
});

test('fast-forwards a years-old daily anchor and returns every local date across spring DST', () => {
    const dates = enumerateOccurrenceLocalDates({
        task: recurringTaskFixture(),
        todayLocalDate: '2026-03-02',
        timezone: 'America/New_York',
    });
    expect(dates).toEqual([
        '2026-03-02',
        '2026-03-03',
        '2026-03-04',
        '2026-03-05',
        '2026-03-06',
        '2026-03-07',
        '2026-03-08',
        '2026-03-09',
        '2026-03-10',
        '2026-03-11',
        '2026-03-12',
        '2026-03-13',
        '2026-03-14',
        '2026-03-15',
    ]);
    expect(deriveOccurrenceKey(TASK_UID, dates[13])).toBe(
        `${TASK_UID}:2026-03-15`
    );
    expect(dates).not.toContain('2026-03-16');
});

test('fast-forwards a years-old biweekly rule by Sunday-based local weeks across fall DST', () => {
    expect(
        enumerateOccurrenceLocalDates({
            task: recurringTaskFixture({
                due_date: '2018-01-07T14:00:00.000Z',
                recurrence_type: 'weekly',
                recurrence_interval: 2,
                recurrence_weekdays: [0, 2, 4],
            }),
            todayLocalDate: '2026-10-26',
            timezone: 'America/New_York',
        })
    ).toEqual(['2026-11-01', '2026-11-03', '2026-11-05']);
});

test('monthly same-day uses the original day after leap and short-month clamps', () => {
    const task = recurringTaskFixture({
        due_date: '2010-01-31T14:00:00.000Z',
        recurrence_type: 'monthly',
        recurrence_month_day: 31,
    });
    expect(
        enumerateOccurrenceLocalDates({
            task,
            todayLocalDate: '2023-02-20',
            timezone: 'America/New_York',
        })
    ).toEqual(['2023-02-28']);
    expect(
        enumerateOccurrenceLocalDates({
            task,
            todayLocalDate: '2024-02-20',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-02-29']);
    expect(
        enumerateOccurrenceLocalDates({
            task,
            todayLocalDate: '2024-03-25',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-03-31']);
});

test.each([5, -1])(
    'week_of_month=%i means Last and accepts a nonmatching legacy due-date anchor',
    (weekOfMonth) => {
        const lastMonday = recurringTaskFixture({
            due_date: '2010-01-20T14:00:00.000Z',
            recurrence_type: 'monthly_weekday',
            recurrence_weekday: 1,
            recurrence_week_of_month: weekOfMonth,
        });
        expect(
            enumerateOccurrenceLocalDates({
                task: lastMonday,
                todayLocalDate: '2024-02-20',
                timezone: 'America/New_York',
            })
        ).toEqual(['2024-02-26']);
    }
);

test('monthly last-day accepts Tududi today-fallback due dates that are not month end', () => {
    const task = recurringTaskFixture({
        due_date: '2010-01-20T14:00:00.000Z',
        recurrence_type: 'monthly_last_day',
    });
    expect(
        enumerateOccurrenceLocalDates({
            task,
            todayLocalDate: '2024-02-20',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-02-29']);
});

test('selector plus anchor calendar month defines monthly interval phase', () => {
    const lastMondayEveryTwoMonths = recurringTaskFixture({
        due_date: '2024-01-20T14:00:00.000Z',
        recurrence_type: 'monthly_weekday',
        recurrence_interval: 2,
        recurrence_weekday: 1,
        recurrence_week_of_month: 5,
    });
    const lastDayEveryTwoMonths = recurringTaskFixture({
        due_date: '2024-01-20T14:00:00.000Z',
        recurrence_type: 'monthly_last_day',
        recurrence_interval: 2,
    });
    expect(
        enumerateOccurrenceLocalDates({
            task: lastMondayEveryTwoMonths,
            todayLocalDate: '2024-01-20',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-01-29']);
    expect(
        enumerateOccurrenceLocalDates({
            task: lastDayEveryTwoMonths,
            todayLocalDate: '2024-01-20',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-01-31']);
    expect(
        enumerateOccurrenceLocalDates({
            task: lastMondayEveryTwoMonths,
            todayLocalDate: '2024-02-20',
            timezone: 'America/New_York',
        })
    ).toEqual([]);
    expect(
        enumerateOccurrenceLocalDates({
            task: lastDayEveryTwoMonths,
            todayLocalDate: '2024-02-20',
            timezone: 'America/New_York',
        })
    ).toEqual([]);
    expect(
        enumerateOccurrenceLocalDates({
            task: lastMondayEveryTwoMonths,
            todayLocalDate: '2024-03-18',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-03-25']);
    expect(
        enumerateOccurrenceLocalDates({
            task: lastDayEveryTwoMonths,
            todayLocalDate: '2024-03-20',
            timezone: 'America/New_York',
        })
    ).toEqual(['2024-03-31']);
});

test('recurrence end is an inclusive task-local date inside the fourteen-date window', () => {
    const task = recurringTaskFixture({
        recurrence_end_date: '2026-03-10T04:00:00.000Z',
    });
    expect(
        enumerateOccurrenceLocalDates({
            task,
            todayLocalDate: '2026-03-02',
            timezone: 'America/New_York',
        })
    ).toEqual([
        '2026-03-02',
        '2026-03-03',
        '2026-03-04',
        '2026-03-05',
        '2026-03-06',
        '2026-03-07',
        '2026-03-08',
        '2026-03-09',
        '2026-03-10',
    ]);
});

test.each([
    ['daily', 30, {}],
    ['weekly', 52, { recurrence_weekdays: [1] }],
    ['monthly', 24, { recurrence_month_day: 9 }],
    [
        'monthly_weekday',
        24,
        { recurrence_weekday: 1, recurrence_week_of_month: 5 },
    ],
    ['monthly_last_day', 24, {}],
])(
    '%s accepts the exact Tududi UI interval maximum and rejects max+1',
    (type, max, fields) => {
        const accepted = recurringTaskFixture({
            recurrence_type: type,
            recurrence_interval: max,
            ...fields,
        });
        expect(() =>
            enumerateOccurrenceLocalDates({
                task: accepted,
                todayLocalDate: '2026-03-02',
                timezone: 'America/New_York',
            })
        ).not.toThrow();
        expect(() =>
            enumerateOccurrenceLocalDates({
                task: { ...accepted, recurrence_interval: max + 1 },
                todayLocalDate: '2026-03-02',
                timezone: 'America/New_York',
            })
        ).toThrow('INVALID_RECURRENCE');
    }
);

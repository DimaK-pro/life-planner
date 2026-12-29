import type { PlannerContextEnvelope } from '../../entities/PlannerContext';
import {
    calendarTone,
    freeWindows,
    monthWorkload,
    plannerTone,
    shortTitle,
} from '../plannerVisuals';

const monday = '2026-12-28';
const ctx = (options = {}, blocks: object[] = []) =>
    ({
        blocks,
        settings: { timezone: 'Europe/Moscow', life_planner: options },
    }) as PlannerContextEnvelope;
const event = (start: string, end: string, state = 'scheduled') => ({
    start_at: start,
    end_at: end,
    state,
});

it('keeps the full title untouched and takes words for the calendar', () => {
    expect(shortTitle('  Утро   с детьми  ')).toBe('Утро с детьми');
    expect(shortTitle('Обсудить план с командой на завтра')).toBe(
        'Обсудить план'
    );
    expect(shortTitle('Зарядка')).toBe('Зарядка');
});
it('separates activity types within one area without altering the lock', () => {
    expect(plannerTone('Зарядка', 'Семья', 'rest')).toBe('move');
    expect(plannerTone('Завтрак с семьёй', 'Семья')).toBe('food');
    expect(plannerTone('Чтение', 'Семья')).toBe('family');
    expect(plannerTone('Перерыв', 'Работа')).toBe('rest');
});
it('respects closed days and a specific override, including an empty one', () => {
    const weekly_availability = { tue: [['09:00', '12:00']] };
    expect(freeWindows(ctx({ weekly_availability }), monday)).toEqual([]);
    expect(
        freeWindows(
            ctx({
                weekly_availability,
                today_override: {
                    local_date: monday,
                    windows: [['12:00', '13:00']],
                },
            }),
            monday
        )
    ).toEqual([{ start: 720, end: 780 }]);
    expect(
        freeWindows(
            ctx({ today_override: { local_date: monday, windows: [] } }),
            monday
        )
    ).toEqual([]);
});
it('subtracts overlapping and overnight intervals in the owner timezone', () => {
    const blocks = [
        event('2026-12-28T07:00:00Z', '2026-12-28T08:30:00Z'),
        event('2026-12-27T20:00:00Z', '2026-12-28T05:30:00Z'),
        event('2026-12-28T08:15:00Z', '2026-12-28T08:45:00Z'),
        event('2026-12-28T09:00:00Z', '2026-12-28T10:00:00Z', 'cancelled'),
    ];
    expect(freeWindows(ctx({}, blocks), monday)).toEqual([
        { start: 510, end: 600 },
        { start: 705, end: 1320 },
    ]);
    expect(monthWorkload(ctx({}, blocks), monday)).toEqual({
        available: 870,
        occupied: 165,
        lines: 2,
    });
});

it('clips to the dated split day and counts overlapping time once', () => {
    const blocks = [
        event('2026-12-28T05:30:00Z', '2026-12-28T07:15:00Z'),
        event('2026-12-28T06:45:00Z', '2026-12-28T10:00:00Z'),
        event('2026-12-28T10:00:00Z', '2026-12-28T12:00:00Z', 'cancelled'),
    ];
    const context = ctx(
        {
            weekly_availability: { mon: [['08:00', '18:00']] },
            today_override: {
                local_date: monday,
                windows: [
                    ['09:00', '11:00'],
                    ['13:00', '15:00'],
                ],
            },
        },
        blocks
    );
    expect(monthWorkload(context, monday)).toEqual({
        available: 240,
        occupied: 120,
        lines: 5,
    });
    expect(
        monthWorkload(
            ctx(
                { today_override: { local_date: monday, windows: [] } },
                blocks
            ),
            monday
        )
    ).toEqual({
        available: 0,
        occupied: 0,
        lines: 0,
    });
});

it.each([
    [0, 0],
    [1, 1],
    [25, 3],
    [50, 5],
    [99, 9],
    [100, 10],
    [120, 10],
])(
    'draws %i scheduled minutes on a 100-minute day with %i lines',
    (duration, lines) => {
        const start = '2026-12-28T06:00:00Z';
        const blocks = duration
            ? [
                  event(
                      start,
                      new Date(
                          Date.parse(start) + duration * 60000
                      ).toISOString()
                  ),
              ]
            : [];
        const context = ctx(
            { weekly_availability: { mon: [['09:00', '10:40']] } },
            blocks
        );
        expect(monthWorkload(context, monday).lines).toBe(lines);
    }
);

it.each([
    ['Отдохнуть без экрана', 'Здоровье и энергия', 'rest', 'rest'],
    ['Обед и пауза', 'Здоровье и энергия', 'rest', 'food'],
    ['Зарядка · первая пауза', 'Здоровье и энергия', 'task', 'move'],
    ['Ужин вместе', 'Семья и дети', 'fixed_event', 'food'],
    ['Пройтись по поверхностям', 'Быт, техника и личные дела', 'task', 'home'],
    ['Положить подарки под ёлку', 'Семья и дети', 'fixed_event', 'family'],
    ['Доработать монтаж', 'Собственные продукты', 'task', 'personal'],
    ['Записать видео', 'Личный бренд', 'task', 'personal'],
    ['Проверить прототип домашнего задания', 'Доход и работа', 'task', 'work'],
    ['Довести презентацию', 'Доход и работа', 'task', 'work'],
    ['Подготовка презентации', '', 'task', 'work'],
    ['Обсудить домашнее задание', 'Бизнес и партнерства', 'task', 'work'],
])(
    'uses the same calendar category for %s in %s',
    (title, area, kind, expected) => {
        expect(calendarTone(title, area, kind)).toBe(expected);
    }
);

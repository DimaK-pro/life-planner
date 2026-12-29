import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React from 'react';
export const WEEKDAYS = [
    'mon',
    'tue',
    'wed',
    'thu',
    'fri',
    'sat',
    'sun',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type Availability = Record<Weekday, Array<[string, string]>>;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const minute = (value: string) => {
    if (!CLOCK.test(value)) throw new Error('INVALID_AVAILABILITY_TIME');
    const [h, m] = value.split(':').map(Number);
    return h * 60 + m;
};
export function validateAvailability(value: Availability): Availability {
    for (const day of WEEKDAYS) {
        if (value[day].length > 8)
            throw new Error('TOO_MANY_AVAILABILITY_WINDOWS');
        const sorted = [...value[day]].sort(
            (a, b) => minute(a[0]) - minute(b[0])
        );
        for (let i = 0; i < sorted.length; i++) {
            if (
                minute(sorted[i][0]) >= minute(sorted[i][1]) ||
                (i > 0 && minute(sorted[i - 1][1]) > minute(sorted[i][0]))
            )
                throw new Error('OVERLAPPING_AVAILABILITY_WINDOWS');
        }
        value = { ...value, [day]: sorted };
    }
    return value;
}
const names: Record<Weekday, string> = {
    get mon() {
        return plannerText('Monday');
    },
    get tue() {
        return plannerText('Tuesday');
    },
    get wed() {
        return plannerText('Wednesday');
    },
    get thu() {
        return plannerText('Thursday');
    },
    get fri() {
        return plannerText('Friday');
    },
    get sat() {
        return plannerText('Saturday');
    },
    get sun() {
        return plannerText('Sunday');
    },
};
const timeLabel = (day:Weekday,row:number,edge:'start'|'end') =>
    plannerText(row===0 ? '{day} '+edge : '{day} window {n} '+edge)
        .replace('{day}',names[day])
        .replace('{n}',String(row+1));
const AvailabilityEditor: React.FC<{
    value: Availability;
    onChange(value: Availability): void;
}> = ({ value, onChange }) => {
    usePlannerLanguage();
    return (
        <fieldset className="lp-pref-availability">
            <legend className="mb-2 font-medium">
                {plannerText('Weekly availability')}
            </legend>
            {WEEKDAYS.map((day) => {
                const rows = value[day].length
                    ? value[day]
                    : [['', ''] as [string, string]];
                const write = (row: number, index: 0 | 1, next: string) => {
                    const windows = rows.map(
                        (pair) => [pair[0], pair[1]] as [string, string]
                    );
                    windows[row][index] = next;
                    onChange({
                        ...value,
                        [day]: windows.filter(
                            (pair) => pair[0] !== '' || pair[1] !== ''
                        ),
                    });
                };
                const remove = (row: number) =>
                    onChange({
                        ...value,
                        [day]: value[day].filter((_, index) => index !== row),
                    });
                return (
                    <section
                        key={day}
                        aria-label={plannerText('{day} availability').replace('{day}', names[day])}
                        className="py-2 text-sm text-gray-700 dark:text-gray-200"
                    >
                        <h3>{names[day]}</h3>
                        {rows.map((window, row) => (
                            <div
                                key={row}
                                className="grid grid-cols-[1fr_1fr_auto] gap-2 py-1"
                            >
                                <label className="min-w-0">
                                    <span className="sr-only">
                                        {timeLabel(day, row, 'start')}
                                    </span>
                                    <input
                                        className="w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                                        aria-label={timeLabel(day, row, 'start')}
                                        type="text"
                                        inputMode="numeric"
                                        pattern="(?:[01]\d|2[0-3]):[0-5]\d"
                                        placeholder="09:00"
                                        value={window[0]}
                                        onChange={(event) =>
                                            write(row, 0, event.target.value)
                                        }
                                    />
                                </label>
                                <label className="min-w-0">
                                    <span className="sr-only">
                                        {timeLabel(day, row, 'end')}
                                    </span>
                                    <input
                                        className="w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                                        aria-label={timeLabel(day, row, 'end')}
                                        type="text"
                                        inputMode="numeric"
                                        pattern="(?:[01]\d|2[0-3]):[0-5]\d|24:00"
                                        placeholder={plannerText("17:00 or 24:00")}
                                        value={window[1]}
                                        onChange={(event) =>
                                            write(row, 1, event.target.value)
                                        }
                                    />
                                </label>
                                {value[day].length > 0 && (
                                    <button
                                        className="rounded-lg px-2 py-2 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-800"
                                        type="button"
                                        aria-label={plannerText('Remove {day} window {n}').replace('{day}', names[day]).replace('{n}', String(row + 1))}
                                        onClick={() => remove(row)}
                                    >
                                        {plannerText('Remove')}
                                    </button>
                                )}
                            </div>
                        ))}
                        <button
                            className="rounded-lg px-2 py-2 text-sm text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-800"
                            type="button"
                            disabled={value[day].length >= 8}
                            onClick={() =>
                                onChange({
                                    ...value,
                                    [day]: [...value[day], ['', '']],
                                })
                            }
                        >
                            {plannerText('Add {day} window').replace(
                                '{day}',
                                names[day]
                            )}
                        </button>
                    </section>
                );
            })}
        </fieldset>
    );
};
export default AvailabilityEditor;

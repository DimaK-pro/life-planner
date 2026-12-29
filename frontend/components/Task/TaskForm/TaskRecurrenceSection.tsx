import React from 'react';
import {
    plannerText,
    usePlannerLanguage,
} from '../../../utils/plannerTranslation';
import {
    recurrenceDraftFor,
    type RecurrenceDraft,
} from '../../../utils/taskPlannerAdapter';

interface TaskRecurrenceSectionProps {
    value: RecurrenceDraft;
    anchorDate: string;
    ownerTimezone: string;
    disabled?: boolean;
    onChange: (value: RecurrenceDraft) => void;
}
const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const control =
    'mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const label = 'block text-xs font-medium text-gray-700 dark:text-gray-300';
export function recurrenceIntervalField(
    type: RecurrenceDraft['recurrence_type']
) {
    if (type === 'daily')
        return { title: plannerText('Interval in days'), max: 30 };
    if (type === 'weekly')
        return { title: plannerText('Interval in weeks'), max: 52 };
    return { title: plannerText('Interval in months'), max: 24 };
}

export default function TaskRecurrenceSection({
    value,
    anchorDate,
    ownerTimezone,
    disabled = false,
    onChange,
}: TaskRecurrenceSectionProps) {
    usePlannerLanguage();
    const interval = recurrenceIntervalField(value.recurrence_type);
    const change = (next: RecurrenceDraft) => {
        if (!disabled) onChange(next);
    };
    return (
        <fieldset disabled={disabled} className="space-y-3">
            <legend className="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">
                {plannerText('Calendar recurrence')}
            </legend>
            <label className={label}>
                {plannerText('Recurrence')}
                <select
                    aria-label={plannerText('Recurrence')}
                    className={control}
                    value={value.recurrence_type}
                    onChange={(event) =>
                        change(
                            recurrenceDraftFor(
                                event.target
                                    .value as RecurrenceDraft['recurrence_type'],
                                anchorDate,
                                ownerTimezone,
                                {
                                    recurrence_interval:
                                        value.recurrence_interval,
                                    recurrence_end_date:
                                        value.recurrence_end_date,
                                }
                            )
                        )
                    }
                >
                    <option value="daily">{plannerText('Daily')}</option>
                    <option value="weekly">{plannerText('Weekly')}</option>
                    <option value="monthly">{plannerText('Monthly')}</option>
                    <option value="monthly_weekday">
                        {plannerText('Monthly on weekday')}
                    </option>
                    <option value="monthly_last_day">
                        {plannerText('Monthly on last day')}
                    </option>
                </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
                <label className={label}>
                    {interval.title}
                    <input
                        aria-label={plannerText('Recurrence interval')}
                        className={control}
                        type="number"
                        min={1}
                        max={interval.max}
                        inputMode="numeric"
                        step={1}
                        value={value.recurrence_interval || ''}
                        onChange={(event) =>
                            change({
                                ...value,
                                recurrence_interval: Number(event.target.value),
                            })
                        }
                    />
                </label>
                <label className={label}>
                    {plannerText('End date')}
                    <input
                        aria-label={plannerText('Recurrence end date')}
                        className={control}
                        type="date"
                        value={value.recurrence_end_date ?? ''}
                        onChange={(event) =>
                            change({
                                ...value,
                                recurrence_end_date: event.target.value || null,
                            })
                        }
                    />
                </label>
            </div>
            {value.recurrence_type === 'weekly' && (
                <fieldset>
                    <legend className={label}>{plannerText('Weekdays')}</legend>
                    <div className="mt-2 flex flex-wrap gap-3">
                        {days.map((day, index) => (
                            <label
                                key={day}
                                className="flex items-center gap-1 text-sm text-gray-700 dark:text-gray-300"
                            >
                                <input
                                    type="checkbox"
                                    checked={value.recurrence_weekdays.includes(
                                        index
                                    )}
                                    onChange={(event) => {
                                        const next = event.target.checked
                                            ? [
                                                  ...value.recurrence_weekdays,
                                                  index,
                                              ]
                                            : value.recurrence_weekdays.filter(
                                                  (day) => day !== index
                                              );
                                        if (next.length)
                                            change({
                                                ...value,
                                                recurrence_weekdays: [
                                                    ...new Set(next),
                                                ].sort((a, b) => a - b) as [
                                                    number,
                                                    ...number[],
                                                ],
                                            });
                                    }}
                                />
                                {plannerText(day)}
                            </label>
                        ))}
                    </div>
                </fieldset>
            )}
            {value.recurrence_type === 'monthly' && (
                <label className={label}>
                    {plannerText('Day of month')}
                    <input
                        aria-label={plannerText('Day of month')}
                        className={control}
                        type="number"
                        min={1}
                        max={31}
                        value={value.recurrence_month_day || ''}
                        onChange={(event) =>
                            change({
                                ...value,
                                recurrence_month_day: Number(
                                    event.target.value
                                ),
                            })
                        }
                    />
                </label>
            )}
            {value.recurrence_type === 'monthly_weekday' && (
                <div className="grid grid-cols-2 gap-3">
                    <label className={label}>
                        {plannerText('Weekday')}
                        <select
                            aria-label={plannerText('Monthly weekday')}
                            className={control}
                            value={value.recurrence_weekday}
                            onChange={(event) =>
                                change({
                                    ...value,
                                    recurrence_weekday: Number(
                                        event.target.value
                                    ),
                                })
                            }
                        >
                            {days.map((day, index) => (
                                <option key={day} value={index}>
                                    {plannerText(day)}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className={label}>
                        {plannerText('Week of month')}
                        <select
                            aria-label={plannerText('Week of month')}
                            className={control}
                            value={value.recurrence_week_of_month}
                            onChange={(event) =>
                                change({
                                    ...value,
                                    recurrence_week_of_month: Number(
                                        event.target.value
                                    ) as 1 | 2 | 3 | 4 | 5 | -1,
                                })
                            }
                        >
                            {[1, 2, 3, 4, 5, -1].map((week) => (
                                <option key={week} value={week}>
                                    {week === -1 ? plannerText('Last') : week}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
            )}
        </fieldset>
    );
}

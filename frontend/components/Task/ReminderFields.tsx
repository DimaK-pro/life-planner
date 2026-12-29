import React, { useState } from 'react';
import { readReminder, reminderNames } from '../../utils/dueReminders';
import {
    plannerText as p,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import './dueReminders.css';

interface Props {
    value: string[];
    onChange: (value: string[]) => void;
    disabled?: boolean;
    recurring?: boolean;
}

const presets = [0, 1, 3, 7, 14, 30];

export default function ReminderFields({
    value,
    onChange,
    disabled,
    recurring,
}: Props) {
    usePlannerLanguage();
    const { days } = readReminder(value);
    const [manual, setManual] = useState(false);
    React.useEffect(() => {
        if (days === null) setManual(false);
    }, [days]);
    const custom = days !== null && (manual || !presets.includes(days));
    function set(next: number | null) {
        if (!disabled) onChange(reminderNames(value, next));
    }
    return (
        <fieldset className="lp-reminder-fields" disabled={disabled}>
            <label>
                {p('Show in Today')}
                <select
                    value={custom ? 'custom' : (days ?? 'off')}
                    onChange={(event) => {
                        const v = event.target.value;
                        setManual(v === 'custom');
                        set(
                            v === 'off'
                                ? null
                                : v === 'custom'
                                  ? (days ?? 7)
                                  : Number(v)
                        );
                    }}
                >
                    {(!recurring || days === null) && (
                        <option value="off">{p('Standard visibility')}</option>
                    )}
                    {presets.map((n) => (
                        <option key={n} value={n}>
                            {n === 0
                                ? p('On the due date')
                                : n === 1
                                  ? p('1 day before')
                                  : p(n + ' days before')}
                        </option>
                    ))}
                    <option value="custom">{p('Custom number of days')}</option>
                </select>
            </label>
            {custom && (
                <label>
                    {p('Days ahead')}
                    <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={365}
                        step={1}
                        required
                        value={days}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(e) => {
                            const n = Number(e.target.value);
                            if (Number.isInteger(n) && n >= 0 && n <= 365)
                                set(n);
                        }}
                    />
                </label>
            )}
            {days !== null && (
                <small>
                    {p(
                        'Each deadline appears separately. No time is reserved.'
                    )}
                </small>
            )}
        </fieldset>
    );
}

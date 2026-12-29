import React from 'react';
import { useTranslation } from 'react-i18next';

export const COLORS = [
    { name: 'None', value: '' },
    { name: 'Navy', value: '#103e66' },
    { name: 'Ocean', value: '#164c7a' },
    { name: 'Lake', value: '#24639b' },
    { name: 'Blue', value: '#3b80b9' },
    { name: 'Sky', value: '#77add6' },
    { name: 'Ice', value: '#bdddea' },
    { name: 'Mist', value: '#e1edf6' },
    { name: 'Graphite', value: '#45505d' },
    { name: 'Peach', value: '#f19b82' },
];

export const CALENDAR_COLORS = COLORS.filter((option) => option.value).map(
    (option) => option.value
);

interface ColorPickerProps {
    value?: string;
    onChange: (color: string) => void;
}

const ColorPicker: React.FC<ColorPickerProps> = ({ value, onChange }) => {
    const { t } = useTranslation();
    const options =
        value && !COLORS.some((option) => option.value === value)
            ? [...COLORS, { name: 'Custom', value }]
            : COLORS;
    return (
        <div className="flex flex-wrap gap-2">
            {options.map((color) => (
                <button
                    key={color.name}
                    type="button"
                    onClick={() => onChange(color.value)}
                    aria-pressed={(value || '') === color.value}
                    aria-label={t(
                        `colors.${color.name.toLowerCase()}`,
                        color.name
                    )}
                    className={`w-8 h-8 rounded-full border-2 transition-all ${
                        (value || '') === color.value
                            ? 'border-white ring-2 ring-blue-500'
                            : 'border-transparent hover:border-gray-400 dark:hover:border-gray-500'
                    }`}
                    style={
                        color.value
                            ? { backgroundColor: color.value }
                            : { backgroundColor: 'transparent' }
                    }
                >
                    {!color.value && (
                        <span className="flex items-center justify-center w-full h-full rounded-full border border-gray-300 dark:border-gray-600 text-gray-400 dark:text-gray-500 text-xs">
                            ✕
                        </span>
                    )}
                </button>
            ))}
        </div>
    );
};

export default ColorPicker;

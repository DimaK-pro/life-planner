import React from 'react';
import { useTranslation } from 'react-i18next';
import {
    SunIcon,
    MoonIcon,
    ComputerDesktopIcon,
    SwatchIcon,
    ListBulletIcon,
} from '@heroicons/react/24/outline';
import type { ProfileFormData } from '../types';

interface ToggleRowProps {
    label: string;
    description: string;
    value: boolean;
    onToggle: () => void;
    last?: boolean;
}

const ToggleRow: React.FC<ToggleRowProps> = ({
    label,
    description,
    value,
    onToggle,
    last,
}) => (
    <div
        className={`flex items-center justify-between py-4 ${last ? '' : 'border-b border-gray-200 dark:border-gray-700'}`}
    >
        <div className="pr-8">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                {label}
            </label>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {description}
            </p>
        </div>
        <button
            type="button"
            role="switch"
            aria-checked={value}
            aria-label={label}
            className={`relative inline-block w-12 h-6 flex-shrink-0 transition-colors duration-200 ease-in-out rounded-full cursor-pointer ${
                value ? 'bg-blue-500' : 'bg-gray-300 dark:bg-gray-600'
            }`}
            onClick={onToggle}
        >
            <span
                className={`absolute left-0 top-0 bottom-0 m-1 w-4 h-4 transition-transform duration-200 ease-in-out transform bg-white rounded-full ${
                    value ? 'translate-x-6' : 'translate-x-0'
                }`}
            />
        </button>
    </div>
);

interface AppearanceTabProps {
    isActive: boolean;
    formData: ProfileFormData;
    onAppearanceChange: (appearance: 'light' | 'dark' | 'system') => void;
    showTaskContextMenu: boolean;
    onToggleTaskContextMenu: () => void;
    onTogglePomodoro: () => void;
}

const AppearanceTab: React.FC<AppearanceTabProps> = ({
    isActive,
    formData,
    onAppearanceChange,
    showTaskContextMenu,
    onToggleTaskContextMenu,
    onTogglePomodoro,
}) => {
    const { t } = useTranslation();

    if (!isActive) return null;

    return (
        <div>
            <h3 className="text-xl font-semibold text-gray-900 dark:text-white mb-6 flex items-center">
                <SwatchIcon className="w-6 h-6 mr-3 text-blue-500" />
                {t('profile.appearance', 'Appearance')}
            </h3>

            {/* Theme */}
            <div className="mb-8">
                <h4 className="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-4">
                    {t('profile.theme', 'Theme')}
                </h4>
                <div className="lp-switch lp-pref-choices">
                    <button
                        type="button"
                        onClick={() => onAppearanceChange('light')}
                        aria-pressed={formData.appearance === 'light'}
                    >
                        <SunIcon className="h-4 w-4 mr-2" />
                        {t('profile.lightMode', 'Light')}
                    </button>
                    <button
                        type="button"
                        onClick={() => onAppearanceChange('dark')}
                        aria-pressed={formData.appearance === 'dark'}
                    >
                        <MoonIcon className="h-4 w-4 mr-2" />
                        {t('profile.darkMode', 'Dark')}
                    </button>
                    <button
                        type="button"
                        onClick={() => onAppearanceChange('system')}
                        aria-pressed={formData.appearance === 'system'}
                    >
                        <ComputerDesktopIcon className="h-4 w-4 mr-2" />
                        {t('profile.systemMode', 'System')}
                    </button>
                </div>
            </div>

            {/* Tasks */}
            <div>
                <h4 className="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-2 flex items-center gap-2">
                    <ListBulletIcon className="w-4 h-4" />
                    {t('profile.tasks', 'Tasks')}
                </h4>
                <div className="border border-gray-200 dark:border-gray-700 rounded-lg px-4">
                    <h5 className="text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider pt-4 pb-2">
                        {t('profile.taskItem', 'Task Item')}
                    </h5>
                    <ToggleRow
                        label={t(
                            'profile.showTaskContextMenu',
                            'Show context menu button'
                        )}
                        description={t(
                            'profile.showTaskContextMenuDescription',
                            'Display a three-dot button on each task with Edit and Delete actions'
                        )}
                        value={showTaskContextMenu}
                        onToggle={onToggleTaskContextMenu}
                    />
                    <ToggleRow
                        label={t('profile.enablePomodoro', 'Pomodoro Timer')}
                        description={t(
                            'profile.pomodoroDescription',
                            'Enable the Pomodoro timer in the navigation bar for focused work sessions.'
                        )}
                        value={formData.features?.pomodoro_enabled ?? true}
                        onToggle={onTogglePomodoro}
                        last
                    />
                </div>
            </div>
        </div>
    );
};

export default AppearanceTab;

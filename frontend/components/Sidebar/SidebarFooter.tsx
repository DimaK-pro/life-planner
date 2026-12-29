import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    PlusIcon,
    CheckIcon,
    FolderIcon,
    BookOpenIcon,
    Squares2X2Icon,
    InboxIcon,
} from '@heroicons/react/24/outline';
import { plannerText } from '../../utils/plannerTranslation';
import { useTranslation } from 'react-i18next';
import { Note } from '../../entities/Note';
import { Area } from '../../entities/Area';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import {
    KeyboardShortcutsConfig,
    ShortcutAction,
    formatShortcutDisplay,
    getDefaultShortcuts,
    getShortcutByAction,
} from '../../utils/keyboardShortcutsService';

interface SidebarFooterProps {
    currentUser: { email: string; avatar_image?: string };
    isDarkMode: boolean;
    toggleDarkMode: () => void;
    isSidebarOpen: boolean;
    setIsSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
    isDropdownOpen: boolean;
    toggleDropdown: () => void;
    openTaskModal: () => void;
    openProjectModal: () => void;
    openNoteModal: (note: Note | null) => void;
    openAreaModal: (area: Area | null) => void;
    keyboardShortcuts?: KeyboardShortcutsConfig | null;
}

const SidebarFooter: React.FC<SidebarFooterProps> = ({
    setIsSidebarOpen,
    openTaskModal,
    openProjectModal,
    openNoteModal,
    openAreaModal,
    keyboardShortcuts,
}) => {
    const { t } = useTranslation();
    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const navigate = useNavigate();

    // Get shortcuts config, using defaults if not provided
    const shortcuts = useMemo(() => {
        return keyboardShortcuts?.shortcuts || getDefaultShortcuts();
    }, [keyboardShortcuts]);

    const shortcutsEnabled = keyboardShortcuts?.enabled ?? true;

    const toggleDropdown = () => {
        setIsDropdownOpen(!isDropdownOpen);
    };

    // Handle click outside to close dropdown
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(event.target as Node)
            ) {
                setIsDropdownOpen(false);
            }
        };

        if (isDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isDropdownOpen]);

    const handleDropdownSelect = (type: string) => {
        switch (type) {
            case 'Inbox':
                navigate('/inbox');
                if (window.innerWidth < 1024) {
                    setIsSidebarOpen(false);
                }
                break;
            case 'Task':
                openTaskModal();
                break;
            case 'Project':
                openProjectModal();
                break;
            case 'Note':
                openNoteModal(null);
                break;
            case 'Area':
                openAreaModal(null);
                break;
            default:
                break;
        }
        setIsDropdownOpen(false);
        if (window.innerWidth < 1024) setIsSidebarOpen(false);
    };

    // Use the keyboard shortcuts hook
    useKeyboardShortcuts(
        shortcuts,
        {
            inbox: () => handleDropdownSelect('Inbox'),
            task: () => handleDropdownSelect('Task'),
            project: () => handleDropdownSelect('Project'),
            note: () => handleDropdownSelect('Note'),
            area: () => handleDropdownSelect('Area'),
        },
        shortcutsEnabled
    );

    // Helper to get the display string for a shortcut action
    const getShortcutDisplay = (action: ShortcutAction): string => {
        const shortcut = getShortcutByAction(shortcuts, action);
        return shortcut ? formatShortcutDisplay(shortcut) : '';
    };

    const dropdownItems = [
        {
            label: 'Inbox',
            translationKey: 'dropdown.inbox',
            icon: <InboxIcon className="h-5 w-5 mr-2" />,
            action: 'inbox' as ShortcutAction,
        },
        {
            label: 'Task',
            translationKey: 'dropdown.task',
            icon: <CheckIcon className="h-5 w-5 mr-2" />,
            action: 'task' as ShortcutAction,
        },
        {
            label: 'Project',
            translationKey: 'dropdown.project',
            icon: <FolderIcon className="h-5 w-5 mr-2" />,
            action: 'project' as ShortcutAction,
        },
        {
            label: 'Note',
            translationKey: 'dropdown.note',
            icon: <BookOpenIcon className="h-5 w-5 mr-2" />,
            action: 'note' as ShortcutAction,
        },
        {
            label: 'Area',
            translationKey: 'dropdown.area',
            icon: <Squares2X2Icon className="h-5 w-5 mr-2" />,
            action: 'area' as ShortcutAction,
        },
    ];

    return (
        <div
            className="lp-create"
            ref={dropdownRef}
            onKeyDown={(event) => {
                if (event.key === 'Escape') setIsDropdownOpen(false);
            }}
        >
            <div className="relative">
                <div>
                    <button
                        type="button"
                        onClick={toggleDropdown}
                        aria-expanded={isDropdownOpen}
                        className="lp-add"
                        aria-label={plannerText('Add')}
                    >
                        <PlusIcon />
                        {plannerText('Add')}
                    </button>
                    {isDropdownOpen && (
                        <div className="lp-create-menu absolute top-full left-0 mt-2 w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 z-50">
                            <div className="py-1">
                                {dropdownItems.map(
                                    ({
                                        label,
                                        translationKey,
                                        icon,
                                        action,
                                    }) => (
                                        <button
                                            key={label}
                                            onClick={() =>
                                                handleDropdownSelect(label)
                                            }
                                            className="w-full text-left px-3 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-between transition-colors duration-150"
                                        >
                                            <div className="flex items-center">
                                                {icon}
                                                {t(translationKey, label)}
                                            </div>
                                            <span
                                                className="bg-gray-100 dark:bg-gray-700 px-2 py-0.5 rounded text-xs font-mono text-gray-500 dark:text-gray-400"
                                                style={{ fontSize: '10px' }}
                                            >
                                                {getShortcutDisplay(action)}
                                            </span>
                                        </button>
                                    )
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default SidebarFooter;

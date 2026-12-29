import React, { useState, useRef, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserIcon, Bars3Icon } from '@heroicons/react/24/solid';
import {
    EnvelopeIcon,
    SunIcon,
    MoonIcon,
    PlusIcon,
    MagnifyingGlassIcon,
    Cog6ToothIcon,
    InformationCircleIcon,
    ArrowRightStartOnRectangleIcon,
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { plannerText as label } from '../utils/plannerTranslation';
import PomodoroTimer from './Shared/PomodoroTimer';
import UniversalSearch from './UniversalSearch/UniversalSearch';
import NotificationsDropdown from './Notifications/NotificationsDropdown';
import { getApiPath } from '../config/paths';
import { setUserTimezone } from '../utils/dateUtils';
import {
    fetchProfile as fetchProfileFromService,
    invalidateProfileCache,
} from '../utils/profileService';
import { notifySwClearCache } from '../utils/swUtils';
import { clearCurrentUser } from '../utils/userUtils';

interface NavbarProps {
    openTaskModal?: () => void;
    isDarkMode: boolean;
    toggleDarkMode: () => void;
    currentUser: {
        email: string;
        avatar_image?: string;
        is_admin?: boolean;
    };
    setCurrentUser: React.Dispatch<React.SetStateAction<any>>;
    isSidebarOpen: boolean;
    setIsSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

const Navbar: React.FC<NavbarProps> = ({
    currentUser,
    setCurrentUser,
    isSidebarOpen,
    setIsSidebarOpen,
    isDarkMode,
    toggleDarkMode,
    openTaskModal,
}) => {
    const { t } = useTranslation();
    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
    const [pomodoroEnabled, setPomodoroEnabled] = useState(true); // Default to true
    const dropdownRef = useRef<HTMLDivElement>(null);
    const navigate = useNavigate();
    // Dispatch event when mobile search state changes
    useEffect(() => {
        window.dispatchEvent(
            new CustomEvent('mobileSearchToggle', {
                detail: { isOpen: isMobileSearchOpen },
            })
        );
    }, [isMobileSearchOpen]);

    // Listen for close mobile search events
    useEffect(() => {
        const handleCloseMobileSearch = () => {
            setIsMobileSearchOpen(false);
        };

        window.addEventListener('closeMobileSearch', handleCloseMobileSearch);

        return () => {
            window.removeEventListener(
                'closeMobileSearch',
                handleCloseMobileSearch
            );
        };
    }, []);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(event.target as Node)
            ) {
                setIsDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, []);

    // Load the owner's timer preference and timezone.
    useEffect(() => {
        const loadProfile = async () => {
            try {
                const profile = await fetchProfileFromService();
                setPomodoroEnabled(
                    profile.features?.pomodoro_enabled !== undefined
                        ? profile.features.pomodoro_enabled
                        : true
                );
                if (profile.timezone) {
                    setUserTimezone(profile.timezone);
                }
            } catch (error) {
                console.error('Error fetching profile:', error);
            }
        };

        loadProfile();

        // Listen for Pomodoro setting changes from ProfileSettings
        const handlePomodoroSettingChange = (event: CustomEvent) => {
            setPomodoroEnabled(event.detail.enabled);
        };

        window.addEventListener(
            'pomodoroSettingChanged',
            handlePomodoroSettingChange as EventListener
        );

        return () => {
            window.removeEventListener(
                'pomodoroSettingChanged',
                handlePomodoroSettingChange as EventListener
            );
        };
    }, []);

    const toggleDropdown = () => {
        setIsDropdownOpen(!isDropdownOpen);
    };

    const handleLogout = async () => {
        invalidateProfileCache();
        try {
            const response = await fetch(getApiPath('logout'), {
                method: 'GET',
                credentials: 'include',
            });

            if (response.ok) {
                notifySwClearCache();
                clearCurrentUser();
                setCurrentUser(null);
                navigate('/login');
            } else {
                console.error('Logout failed:', await response.json());
            }
        } catch (error) {
            console.error('Error during logout:', error);
        }
    };

    return (
        <nav className="lp-utilities" aria-label={label('Quick actions')}>
            <div className="lp-toolbar">
                <button
                    type="button"
                    className="lp-tool"
                    onClick={() => setIsSidebarOpen(!isSidebarOpen)}
                    aria-label={label('Switch menu')}
                    aria-expanded={isSidebarOpen}
                >
                    <Bars3Icon />
                </button>
                <div className="lp-desktop-search">
                    <UniversalSearch />
                </div>
                <div className="lp-actions">
                    <button
                        type="button"
                        aria-label={label('Search')}
                        aria-expanded={isMobileSearchOpen}
                        onClick={() =>
                            setIsMobileSearchOpen(!isMobileSearchOpen)
                        }
                        className="lp-tool lp-phone-only"
                    >
                        <MagnifyingGlassIcon />
                    </button>
                    <button
                        type="button"
                        className="lp-tool"
                        onClick={toggleDarkMode}
                        aria-label={label('Change theme')}
                        title={label('Change theme')}
                    >
                        {isDarkMode ? <SunIcon /> : <MoonIcon />}
                    </button>
                    <button
                        type="button"
                        className="lp-tool lp-plan-settings"
                        aria-label={label('Plan settings')}
                        title={label('Plan settings')}
                        onClick={() => navigate('/today?setup=1')}
                    >
                        <Cog6ToothIcon />
                    </button>
                    {pomodoroEnabled && (
                        <PomodoroTimer className="lp-pomodoro" />
                    )}

                    <NotificationsDropdown />

                    <div
                        className="relative lp-account"
                        ref={dropdownRef}
                        onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                                setIsDropdownOpen(false);
                                dropdownRef.current
                                    ?.querySelector('button')
                                    ?.focus();
                            }
                        }}
                    >
                        <button
                            onClick={toggleDropdown}
                            aria-expanded={isDropdownOpen}
                            className="flex items-center focus:outline-none"
                            aria-label={t('navigation.userMenu')}
                        >
                            {currentUser?.avatar_image ? (
                                <img
                                    src={getApiPath(currentUser.avatar_image)}
                                    alt="User Avatar"
                                    className="h-7 w-7 rounded-full object-cover"
                                />
                            ) : (
                                <div className="lp-tool">
                                    <UserIcon className="h-5 w-5" />
                                </div>
                            )}
                        </button>
                        {isDropdownOpen && (
                            <div className="lp-flyout lp-account-menu">
                                {currentUser?.email && (
                                    <div className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 border-b border-gray-200 dark:border-gray-600 flex items-center">
                                        <EnvelopeIcon className="h-4 w-4 mr-2" />
                                        {currentUser.email}
                                    </div>
                                )}
                                <Link
                                    to="/profile"
                                    className="flex items-center px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                                    onClick={() => setIsDropdownOpen(false)}
                                >
                                    <Cog6ToothIcon className="h-4 w-4 mr-2 shrink-0" />
                                    {t(
                                        'navigation.profileSettings',
                                        'Profile Settings'
                                    )}
                                </Link>
                                <Link
                                    to="/about"
                                    className="flex items-center px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                                    onClick={() => setIsDropdownOpen(false)}
                                >
                                    <InformationCircleIcon className="h-4 w-4 mr-2 shrink-0" />
                                    {t('navigation.about', 'About')}
                                </Link>
                                <hr className="my-1 border-gray-200 dark:border-gray-600" />
                                <button
                                    onClick={() => {
                                        setIsDropdownOpen(false);
                                        handleLogout();
                                    }}
                                    className="w-full flex items-center px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                                >
                                    <ArrowRightStartOnRectangleIcon className="h-4 w-4 mr-2 shrink-0" />
                                    {t('navigation.logout', 'Logout')}
                                </button>
                            </div>
                        )}
                    </div>
                    {openTaskModal && (
                        <button
                            type="button"
                            className="lp-tool lp-phone-only lp-plus"
                            aria-label={label('Add')}
                            onClick={openTaskModal}
                        >
                            <PlusIcon />
                        </button>
                    )}
                </div>
            </div>
            <div className="lp-mobile-search" hidden={!isMobileSearchOpen}>
                <UniversalSearch />
            </div>
        </nav>
    );
};

export default Navbar;

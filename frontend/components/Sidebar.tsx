import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
    ChevronLeftIcon,
    EllipsisHorizontalIcon,
    XMarkIcon,
} from '@heroicons/react/24/outline';
import {
    PlannerNavigation,
    PlannerBrand,
    MiniCalendar,
    PlannerTools,
} from './Planner/PlannerNavigation';
import { plannerText } from '../utils/plannerTranslation';
import type { FirstDayOfWeek } from '../utils/ownerTime';
import { Area } from '../entities/Area';
import { Note } from '../entities/Note';
import { Person } from '../entities/Person';
import SidebarAreas from './Sidebar/SidebarAreas';
import SidebarFooter from './Sidebar/SidebarFooter';
import SidebarNav from './Sidebar/SidebarNav';
import SidebarNotes from './Sidebar/SidebarNotes';
import SidebarProjects from './Sidebar/SidebarProjects';
import SidebarGoals from './Sidebar/SidebarGoals';
import { KeyboardShortcutsConfig } from '../utils/keyboardShortcutsService';

interface SidebarProps {
    isSidebarOpen: boolean;
    setIsSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
    currentUser: {
        email: string;
        timezone?: string;
        first_day_of_week?: FirstDayOfWeek;
        is_admin?: boolean;
        avatar_image?: string;
    };
    isDarkMode: boolean;
    toggleDarkMode: () => void;
    openTaskModal: () => void;
    openProjectModal: () => void;
    openNoteModal: (note: Note | null) => void;
    openAreaModal: (area: Area | null) => void;
    openPersonModal: (person: Person | null) => void;
    notes: Note[];
    areas: Area[];
    keyboardShortcuts?: KeyboardShortcutsConfig | null;
}

const Sidebar: React.FC<SidebarProps> = ({
    isSidebarOpen,
    setIsSidebarOpen,
    currentUser,
    isDarkMode,
    toggleDarkMode,
    openTaskModal,
    openProjectModal,
    openNoteModal,
    openAreaModal,
    notes,
    areas,
    keyboardShortcuts,
}) => {
    const navigate = useNavigate();
    const location = useLocation();

    const [isDropdownOpen, setIsDropdownOpen] = useState(false);

    const [more, setMore] = useState(false);
    const close = () => {
        if (window.innerWidth < 1024) setIsSidebarOpen(false);
    };
    useEffect(() => {
        setMore(false);
        if (window.innerWidth < 1024) setIsSidebarOpen(false);
    }, [location.pathname, location.search, setIsSidebarOpen]);
    useEffect(() => {
        if (!isSidebarOpen) return;
        const escape = (event: KeyboardEvent) => {
            if (
                event.key !== 'Escape' ||
                document.querySelector('dialog[open],[role="dialog"]')
            )
                return;
            if (more) setMore(false);
            else if (window.innerWidth < 1024) setIsSidebarOpen(false);
        };
        window.addEventListener('keydown', escape);
        return () => window.removeEventListener('keydown', escape);
    }, [isSidebarOpen, more, setIsSidebarOpen]);
    const toggleDropdown = () => {
        setIsDropdownOpen(!isDropdownOpen);
    };

    const handleNavClick = (path: string, title: string) => {
        navigate(path, { state: { title } });
        if (window.innerWidth < 1024) {
            setIsSidebarOpen(false);
        }
    };

    return isSidebarOpen ? (
        <>
            <button
                type="button"
                className="lp-scrim"
                tabIndex={-1}
                aria-label={plannerText('Close')}
                onClick={close}
            />
            <aside className="lp-sidebar">
                <div className="lp-brand-row">
                    <PlannerBrand dark={isDarkMode} />
                    <button
                        className="lp-dismiss"
                        type="button"
                        aria-label={plannerText('Close')}
                        onClick={close}
                    >
                        <XMarkIcon />
                    </button>
                </div>
                <SidebarFooter
                    currentUser={currentUser}
                    isDarkMode={isDarkMode}
                    toggleDarkMode={toggleDarkMode}
                    isSidebarOpen={isSidebarOpen}
                    setIsSidebarOpen={setIsSidebarOpen}
                    isDropdownOpen={isDropdownOpen}
                    toggleDropdown={toggleDropdown}
                    openTaskModal={openTaskModal}
                    openProjectModal={openProjectModal}
                    openNoteModal={openNoteModal}
                    openAreaModal={openAreaModal}
                    keyboardShortcuts={keyboardShortcuts}
                />
                {!more && <PlannerNavigation close={close} />}
                <button
                    type="button"
                    className="lp-more"
                    aria-expanded={more}
                    aria-controls="lp-extra"
                    onClick={(event) => {
                        event.currentTarget
                            .closest('aside')
                            ?.scrollTo?.({ top: 0 });
                        setMore(!more);
                    }}
                >
                    {more ? <ChevronLeftIcon /> : <EllipsisHorizontalIcon />}
                    {plannerText(more ? 'Main menu' : 'More')}
                </button>
                {more ? (
                    <div
                        id="lp-extra"
                        role="navigation"
                        aria-label={plannerText('More')}
                    >
                        <div className="lp-extra-top">
                            <SidebarNav handleNavClick={handleNavClick} />
                        </div>
                        <div className="mb-[6px]">
                            <SidebarAreas
                                handleNavClick={handleNavClick}
                                areas={areas}
                                location={location}
                                isDarkMode={isDarkMode}
                                openAreaModal={openAreaModal}
                            />
                        </div>
                        <div className="mb-[6px]">
                            <SidebarGoals
                                handleNavClick={handleNavClick}
                                location={location}
                            />
                        </div>
                        <div className="mb-[6px]">
                            <SidebarProjects
                                handleNavClick={handleNavClick}
                                location={location}
                                isDarkMode={isDarkMode}
                                openProjectModal={openProjectModal}
                            />
                        </div>
                        <div className="mb-[6px]">
                            <SidebarNotes
                                handleNavClick={handleNavClick}
                                openNoteModal={openNoteModal}
                                notes={notes}
                                location={location}
                                isDarkMode={isDarkMode}
                            />
                        </div>
                    </div>
                ) : (
                    <MiniCalendar
                        timezone={currentUser.timezone || 'UTC'}
                        firstDay={currentUser.first_day_of_week ?? 1}
                        close={close}
                    />
                )}
                <PlannerTools close={close} />
            </aside>
        </>
    ) : null;
};

export default Sidebar;

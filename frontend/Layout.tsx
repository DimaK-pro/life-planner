import { getCurrentUser } from './utils/userUtils';
import PullToRefresh from './components/Planner/PullToRefresh';
import { plannerImpactLabels } from './utils/plannerService';
import PreparedScopeRequestHost, {
    reloadPreparedScopeOwners,
} from './components/Planner/PreparedScopeRequestHost';
import { usePlannerMutationContext } from './hooks/usePlannerMutationContext';
import { assertScopeOwner } from './utils/scopePlannerAdapter';
import PreparedTaskStateHost from './components/Planner/PreparedTaskStateHost';
import TaskGraphAttemptHost from './components/Planner/TaskGraphAttemptHost';
import TaskCreateAttemptHost from './components/Planner/TaskCreateAttemptHost';
import InboxCommittedConversionHost from './components/Planner/InboxCommittedConversionHost';
import type { NewTaskScheduleDraft } from './components/Task/NewTask';
import { plannerText } from './utils/plannerTranslation';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from './components/Shared/ToastContext';
import { SidebarProvider } from './contexts/SidebarContext';
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import './styles/tailwind.css';
import './styles/life-planner/tokens.css';
import './styles/life-planner/controls.css';
import './styles/life-planner/shell.css';
import './styles/life-planner/foundation.css';
import './styles/life-planner/toolbar.css';
import './styles/life-planner/sections.css';
import './styles/life-planner/preferences.css';
import './styles/life-planner/collections.css';
import './styles/life-planner/library.css';
import { PlannerNavigation } from './components/Planner/PlannerNavigation';
import { QuickTask } from './components/Planner/QuickTask';
import ProjectModal from './components/Project/ProjectModal';
import NoteModal from './components/Note/NoteModal';
import AreaModal from './components/Area/AreaModal';
import PersonModal from './components/People/PersonModal';
import { Note } from './entities/Note';
import { Area } from './entities/Area';
import { Person } from './entities/Person';
import { Project } from './entities/Project';
import { User } from './entities/User';
import { useStore } from './store/useStore';
import { createNote, updateNote } from './utils/notesService';
import {
    createArea,
    updateArea,
    upsertAreasByUid,
    type AreaSaveDraft,
} from './utils/areasService';
import type { Goal } from './entities/Goal';
import {
    ScopePreviewCancelled,
    withMountedScopeOwner,
} from './utils/scopePlannerAdapter';
import { createPerson, updatePerson } from './utils/peopleService';
import {
    fetchProjects,
    createProject,
    updateProject,
    upsertProjectsByUid,
} from './utils/projectsService';
import { isAuthError } from './utils/authUtils';
import { useLocation, useNavigate } from 'react-router-dom';
import { getApiPath } from './config/paths';
import { KeyboardShortcutsConfig } from './utils/keyboardShortcutsService';

interface LayoutProps {
    currentUser: User;
    isDarkMode: boolean;
    setCurrentUser: React.Dispatch<React.SetStateAction<User | null>>;
    toggleDarkMode: () => void;
    children: React.ReactNode;
}

const Layout: React.FC<LayoutProps> = ({
    currentUser,
    setCurrentUser,
    isDarkMode,
    toggleDarkMode,
    children,
}) => {
    const { t } = useTranslation();
    const { context: plannerContext, reload: reloadPlannerContext } =
        usePlannerMutationContext();
    const layoutMounted = useRef(true);
    const projectReadGeneration = useRef(0),
        projectReadOwner = useRef('');
    const projectOwnerIdentity = JSON.stringify([
        currentUser.uid,
        currentUser.timezone,
    ]);
    if (projectReadOwner.current !== projectOwnerIdentity) {
        projectReadOwner.current = projectOwnerIdentity;
        projectReadGeneration.current += 1;
    }
    useEffect(() => {
        layoutMounted.current = true;
        return () => {
            layoutMounted.current = false;
        };
    }, []);
    const reloadScopeOwners = useCallback(
        async (_caught: unknown, saved?: unknown) => {
            const ownerUid = currentUser.uid;
            if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
            await reloadPreparedScopeOwners(
                ownerUid,
                reloadPlannerContext,
                saved
            );
        },
        [currentUser.uid, reloadPlannerContext]
    );

    const { showSuccessToast, showErrorToast } = useToast();
    const navigate = useNavigate();
    const location = useLocation();
    const mainView = [
        '/today',
        '/calendar',
        '/strategy',
        '/goals',
        '/tasks',
    ].includes(location.pathname);
    const [creating, setCreating] = useState(false);
    const [isSidebarOpen, setIsSidebarOpen] = useState(
        window.innerWidth >= 1024
    );
    const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
    const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);
    const [isAreaModalOpen, setIsAreaModalOpen] = useState(false);
    const [isPersonModalOpen, setIsPersonModalOpen] = useState(false);

    const [selectedNote, setSelectedNote] = useState<Note | null>(null);
    const [areaMutationSnapshot, setAreaMutationSnapshot] = useState<{
        area: Area | null;
        goals: Goal[];
    } | null>(null);
    const areaMutationCasRef = useRef<{
            area: Area | null;
            goals: Goal[];
        } | null>(null),
        areaRouteMounted = useRef(true);
    useEffect(() => {
        areaRouteMounted.current = true;
        return () => {
            areaRouteMounted.current = false;
        };
    }, []);
    const [selectedPerson, setSelectedPerson] = useState<Person | null>(null);
    const [keyboardShortcuts, setKeyboardShortcuts] =
        useState<KeyboardShortcutsConfig | null>(null);

    // Fetch keyboard shortcuts from profile
    useEffect(() => {
        const fetchKeyboardShortcuts = async () => {
            try {
                const response = await fetch(getApiPath('profile'));
                if (response.ok) {
                    const data = await response.json();
                    if (data.keyboard_shortcuts) {
                        setKeyboardShortcuts(data.keyboard_shortcuts);
                    }
                }
            } catch (error) {
                console.error('Error fetching keyboard shortcuts:', error);
            }
        };
        fetchKeyboardShortcuts();
    }, []);

    const {
        notesStore: { notes, isLoading: isNotesLoading, isError: isNotesError },
        areasStore: { areas, isLoading: isAreasLoading, isError: isAreasError },
        tasksStore: {
            isLoading: isTasksLoading,
            isError: isTasksError,
            createTask: createTaskInStore,
        },
        projectsStore: {
            projects,
            isLoading: isProjectsLoading,
            isError: isProjectsError,
        },
        tagsStore: { isLoading: isTagsLoading, isError: isTagsError },
    } = useStore();

    const createAndOpenTaskDetails = async (
        name: string,
        schedule?: NewTaskScheduleDraft
    ) => {
        const newTask = await createTaskInStore({
            name,
            status: 'not_started',
            completed_at: null,
            ...schedule,
        });
        if (!newTask?.uid)
            throw new Error(t('task.createError', 'Failed to create task.'));
        if (!layoutMounted.current || currentUser.uid !== getCurrentUser()?.uid)
            return;
        if (window.innerWidth < 1024) setIsSidebarOpen(false);
        showSuccessToast(
            plannerText(
                schedule?.parent_task_uid ? 'Subtask saved' : 'Task saved'
            ) +
                ' · ' +
                newTask.name
        );
        navigate('/task/' + encodeURIComponent(newTask.uid), {
            state: { from: location.pathname + location.search },
        });
        void reloadPlannerContext().catch(() => undefined);
    };

    const openTaskModal = () => {
        setCreating(true);
        if (window.innerWidth < 1024) setIsSidebarOpen(false);
    };

    useEffect(() => {
        const handleResize = () => {
            setIsSidebarOpen(window.innerWidth >= 1024);
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // The calendar already has project titles. Loading the full project index
    // also asks the server to count every open task, including the backlog.
    const needsProjectIndex =
        location.pathname !== '/calendar' ||
        creating ||
        isProjectModalOpen ||
        isNoteModalOpen;
    useEffect(() => {
        if (!needsProjectIndex || projects.length !== 0 || isProjectsLoading)
            return;
        const ownerUid = currentUser.uid,
            timezone = currentUser.timezone,
            generation = ++projectReadGeneration.current;
        const baseline = [...useStore.getState().projectsStore.projects];
        const isCurrent = () =>
            layoutMounted.current &&
            projectReadGeneration.current === generation &&
            getCurrentUser()?.uid === ownerUid &&
            getCurrentUser()?.timezone === timezone;
        const loadProjects = async () => {
            if (!ownerUid || !isCurrent()) return;
            try {
                const incoming = await fetchProjects(
                    'all',
                    '',
                    'active',
                    undefined,
                    ownerUid
                );
                if (!isCurrent()) return;
                const store = useStore.getState().projectsStore;
                store.setProjects(
                    upsertProjectsByUid(store.projects, incoming, baseline)
                );
            } catch (error) {
                if (isCurrent())
                    console.error('Failed to load projects in Layout:', error);
            }
        };
        void loadProjects();
    }, [
        needsProjectIndex,
        projects.length,
        isProjectsLoading,
        currentUser.uid,
        currentUser.timezone,
    ]);

    useEffect(() => {
        // Load areas into global store if not already loaded
        const { hasLoaded, isLoading, loadAreas } =
            useStore.getState().areasStore;
        if (!hasLoaded && !isLoading) {
            loadAreas();
        }
    }, []);

    const openNoteModal = (note: Note | null = null) => {
        setSelectedNote(note);
        setIsNoteModalOpen(true);
    };

    const closeNoteModal = () => {
        setIsNoteModalOpen(false);
        setSelectedNote(null);
    };

    const openProjectModal = () => {
        setIsProjectModalOpen(true);
    };

    const closeProjectModal = () => {
        setIsProjectModalOpen(false);
    };

    const openAreaModal = (area: Area | null = null) => {
        if (!plannerContext) {
            showErrorToast('Planner context is loading.');
            return;
        }
        const canonical = area?.uid
            ? (plannerContext.areas.find((row) => row.uid === area.uid) as
                  | Area
                  | undefined)
            : null;
        if (area && !canonical) {
            showErrorToast('Area changed; reload before editing.');
            return;
        }
        const snapshot = {
            area: canonical ? structuredClone(canonical) : null,
            goals: structuredClone(plannerContext.goals as Goal[]),
        };
        areaMutationCasRef.current = snapshot;
        setAreaMutationSnapshot(snapshot);
        setIsAreaModalOpen(true);
    };

    const closeAreaModal = () => {
        setIsAreaModalOpen(false);
        setAreaMutationSnapshot(null);
        areaMutationCasRef.current = null;
    };

    const openPersonModal = (person: Person | null = null) => {
        setSelectedPerson(person);
        setIsPersonModalOpen(true);
    };

    const closePersonModal = () => {
        setIsPersonModalOpen(false);
        setSelectedPerson(null);
    };

    const handleSaveNote = async (noteData: Note) => {
        try {
            let result: Note;
            if (noteData.uid) {
                result = await updateNote(noteData.uid, noteData);
                // Update existing note in global store
                const currentNotes = useStore.getState().notesStore.notes;
                useStore
                    .getState()
                    .notesStore.setNotes(
                        currentNotes.map((note) =>
                            note.uid === result.uid ? result : note
                        )
                    );
            } else {
                result = await createNote(noteData);
                // Add new note to global store
                const currentNotes = useStore.getState().notesStore.notes;
                useStore
                    .getState()
                    .notesStore.setNotes([result, ...currentNotes]);
            }
            closeNoteModal();
        } catch (error: any) {
            console.error('Error saving note:', error);
            // Don't close modal if there's an auth error (user will be redirected)
            if (isAuthError(error)) {
                return;
            }
            closeNoteModal();
        }
    };
    const handleCreateProject = async (name: string): Promise<Project> => {
        const ownerUid = currentUser.uid;
        if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
        const assertCurrent = () => {
            assertScopeOwner(ownerUid);
            if (!layoutMounted.current)
                throw new Error('PROJECT_LAYOUT_UNMOUNTED');
        };
        assertCurrent();
        return createProject(
            { name, status: 'planned' },
            async () => {
                assertCurrent();
                await reloadPlannerContext();
                assertCurrent();
            },
            async (saved) => {
                assertCurrent();
                const baseline = [
                    ...useStore.getState().projectsStore.projects,
                ];
                const authoritative = await fetchProjects(
                    'all',
                    '',
                    'active',
                    undefined,
                    ownerUid
                );
                assertCurrent();
                const store = useStore.getState().projectsStore;
                store.setProjects(
                    upsertProjectsByUid(
                        store.projects,
                        upsertProjectsByUid(authoritative, saved),
                        baseline
                    )
                );
            }
        );
    };
    const handleSaveProject = async (
        current: Project | null,
        projectData: Project,
        onStale: (caught: unknown) => Promise<void>
    ): Promise<Project | null> => {
        const ownerUid = currentUser.uid;
        if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
        const assertCurrent = () => {
            assertScopeOwner(ownerUid);
            if (!layoutMounted.current)
                throw new Error('PROJECT_LAYOUT_UNMOUNTED');
        };
        assertCurrent();
        const publish = async (saved: Project) => {
            assertCurrent();
            const baseline = [...useStore.getState().projectsStore.projects];
            const authoritative = await fetchProjects(
                'all',
                '',
                'active',
                undefined,
                ownerUid
            );
            assertCurrent();
            const store = useStore.getState().projectsStore;
            store.setProjects(
                upsertProjectsByUid(
                    store.projects,
                    upsertProjectsByUid(authoritative, saved),
                    baseline
                )
            );
        };
        try {
            return current
                ? await updateProject(current, projectData, onStale, publish)
                : await createProject(projectData, onStale, publish);
        } catch (error) {
            if (error instanceof ScopePreviewCancelled) return null;
            console.error('Error saving project:', error);
            throw error;
        }
    };

    const reconcileAreaMutation = async () => {
        await withMountedScopeOwner(
            currentUser.uid,
            areaRouteMounted,
            async () => {
                const next = await reloadPlannerContext(),
                    previous = areaMutationCasRef.current;
                if (!previous)
                    throw new Error('DISPLAYED_AREA_SNAPSHOT_REQUIRED');
                const canonical = previous.area?.uid
                    ? (next.areas.find(
                          (row) => row.uid === previous.area!.uid
                      ) as Area | undefined)
                    : null;
                if (previous.area && !canonical)
                    throw new Error('AREA_REFETCH_MISSING');
                areaMutationCasRef.current = {
                    area: canonical ? structuredClone(canonical) : null,
                    goals: structuredClone(next.goals as Goal[]),
                };
            }
        );
    };
    const handleSaveArea = async (areaData: AreaSaveDraft) => {
        try {
            const attempt = areaMutationCasRef.current;
            if (!attempt) throw new Error('DISPLAYED_AREA_SNAPSHOT_REQUIRED');
            const displayed = attempt.area,
                displayedGoals = attempt.goals;
            const publishArea = async (saved: Area) => {
                const store = useStore.getState();
                store.areasStore.setAreas(
                    upsertAreasByUid(store.areasStore.areas, saved)
                );
                await reloadPlannerContext();
            };
            if (displayed)
                await updateArea(
                    displayed,
                    areaData,
                    displayedGoals,
                    areaRouteMounted,
                    reconcileAreaMutation,
                    publishArea
                );
            else
                await createArea(
                    areaData,
                    displayedGoals,
                    areaRouteMounted,
                    reconcileAreaMutation,
                    publishArea
                );
        } catch (error: any) {
            if (error instanceof ScopePreviewCancelled) throw error;
            console.error('Error saving area:', error);
            throw error;
        }
    };

    const handleSavePerson = async (personData: Partial<Person>) => {
        try {
            const currentPeople = useStore.getState().peopleStore.people;
            if (selectedPerson?.uid) {
                const { person: result } = await updatePerson(
                    selectedPerson.uid,
                    personData
                );
                // Update existing person in global store
                useStore
                    .getState()
                    .peopleStore.setPeople(
                        currentPeople.map((person) =>
                            person.uid === result.uid ? result : person
                        )
                    );
            } else {
                const { person: result } = await createPerson(
                    personData as Omit<
                        Person,
                        'id' | 'uid' | 'user_id' | 'created_at' | 'updated_at'
                    >
                );
                // Add new person to global store
                useStore
                    .getState()
                    .peopleStore.setPeople([...currentPeople, result]);
            }
            closePersonModal();
        } catch (error: any) {
            console.error('Error saving person:', error);
            // Don't close modal if there's an auth error (user will be redirected)
            if (isAuthError(error)) {
                return;
            }
            closePersonModal();
        }
    };

    const mainContentMarginLeft = isSidebarOpen ? 'lp-offset' : '';

    // Opening an editor can trigger the first tag lookup. Keep its draft
    // mounted while the list of suggestions loads in the background.
    const isLoading =
        isNotesLoading || isAreasLoading || isTasksLoading || isProjectsLoading;
    const isError =
        isNotesError ||
        isAreasError ||
        isTasksError ||
        isProjectsError ||
        isTagsError;

    return (
        <SidebarProvider isSidebarOpen={isSidebarOpen}>
            <>
                <PreparedTaskStateHost />
                <PreparedScopeRequestHost
                    labels={
                        plannerContext
                            ? plannerImpactLabels(plannerContext)
                            : {}
                    }
                    reload={reloadScopeOwners}
                />
                <TaskGraphAttemptHost />
                <TaskCreateAttemptHost />
                <InboxCommittedConversionHost />
                <div className={`lp-shell ${mainContentMarginLeft}`}>
                    <Navbar
                        openTaskModal={openTaskModal}
                        isDarkMode={isDarkMode}
                        toggleDarkMode={toggleDarkMode}
                        currentUser={currentUser}
                        setCurrentUser={setCurrentUser}
                        isSidebarOpen={isSidebarOpen}
                        setIsSidebarOpen={setIsSidebarOpen}
                    />
                    <Sidebar
                        isSidebarOpen={isSidebarOpen}
                        setIsSidebarOpen={setIsSidebarOpen}
                        currentUser={currentUser}
                        isDarkMode={isDarkMode}
                        toggleDarkMode={toggleDarkMode}
                        openTaskModal={openTaskModal}
                        openProjectModal={openProjectModal}
                        openNoteModal={openNoteModal}
                        openAreaModal={openAreaModal}
                        openPersonModal={openPersonModal}
                        notes={notes}
                        areas={areas}
                        keyboardShortcuts={keyboardShortcuts}
                    />

                    <div className="lp-workspace">
                        <PullToRefresh key={location.pathname} route={location.search}>
                            <div
                                className={
                                    mainView ? 'lp-page' : 'lp-secondary'
                                }
                                data-section={location.pathname.split('/')[1]}
                                aria-busy={isLoading || isTagsLoading}
                            >
                                {isLoading ? (
                                    <div role="status">
                                        {t('common.loading', 'Loading...')}
                                    </div>
                                ) : isError ? (
                                    <div role="alert">
                                        {t(
                                            'errors.somethingWentWrong',
                                            'Error'
                                        )}
                                    </div>
                                ) : (
                                    children
                                )}
                            </div>
                        </PullToRefresh>
                    </div>
                    <PlannerNavigation mobile />
                    {creating && (
                        <QuickTask
                            key={currentUser.uid}
                            context={plannerContext}
                            onClose={() => setCreating(false)}
                            create={createAndOpenTaskDetails}
                        />
                    )}
                    {isProjectModalOpen && (
                        <ProjectModal
                            isOpen={isProjectModalOpen}
                            onClose={closeProjectModal}
                            onSave={handleSaveProject}
                            areas={areas}
                        />
                    )}

                    {isNoteModalOpen && (
                        <NoteModal
                            isOpen={isNoteModalOpen}
                            onClose={closeNoteModal}
                            onSave={handleSaveNote}
                            onDelete={async (noteId) => {
                                try {
                                    const { deleteNoteWithStoreUpdate } =
                                        await import('./utils/noteDeleteUtils');
                                    await deleteNoteWithStoreUpdate(
                                        noteId,
                                        showSuccessToast,
                                        t
                                    );
                                    closeNoteModal();
                                } catch (error) {
                                    console.error(
                                        'Error deleting note:',
                                        error
                                    );
                                }
                            }}
                            note={selectedNote}
                            projects={projects}
                            onCreateProject={handleCreateProject}
                        />
                    )}

                    {isAreaModalOpen && areaMutationSnapshot && (
                        <AreaModal
                            isOpen={isAreaModalOpen}
                            onClose={closeAreaModal}
                            onSave={handleSaveArea}
                            area={areaMutationSnapshot.area}
                            goals={areaMutationSnapshot.goals}
                        />
                    )}

                    {isPersonModalOpen && (
                        <PersonModal
                            person={selectedPerson}
                            onSave={handleSavePerson}
                            onClose={closePersonModal}
                        />
                    )}
                </div>
            </>
        </SidebarProvider>
    );
};

export default Layout;

import {
    plannerText as label,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import {
    assertScopeOwner,
    ScopeRouteOwnerUnavailable,
} from '../../utils/scopePlannerAdapter';
import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import { Task } from '../../entities/Task';
import { Project } from '../../entities/Project';
import { Note } from '../../entities/Note';
import {
    loadInboxItemsToStore,
    loadMoreInboxItemsToStore,
    processInboxItemWithStore,
    deleteInboxItemWithStore,
    updateInboxItemWithStore,
    trashInboxItemWithStore,
    restoreAllTrashedWithStore,
} from '../../utils/inboxService';
import InboxItemDetail from './InboxItemDetail';
import { useToast } from '../Shared/ToastContext';
import { useTranslation } from 'react-i18next';
import {
    ChevronRightIcon,
    InboxIcon,
    InformationCircleIcon,
} from '@heroicons/react/24/outline';
import LoadingScreen from '../Shared/LoadingScreen';
import ProjectModal from '../Project/ProjectModal';
import NoteModal from '../Note/NoteModal';
import QuickCaptureInput from './QuickCaptureInput';
import {
    createTask,
    createTaskFromInbox,
    TaskCreatePreviewCancelled,
} from '../../utils/tasksService';
import { getCurrentUser } from '../../utils/userUtils';
import {
    claimInboxConversion,
    hasCommittedInboxConversion,
    InboxCommittedConversionLocked,
    InboxFilingError,
    registerCommittedInboxConversion,
    releaseInboxConversionClaim,
    retryCommittedInboxConversionForCurrentOwner,
} from '../../utils/inboxCommittedConversion';
import { ScopeApplyOutcomeUnknown } from '../../hooks/usePreparedScopeRequest';
import { ScopePostCommitError } from '../../utils/scopePlannerAdapter';
import { useInboxCommittedConversions } from '../Planner/InboxCommittedConversionHost';
import {
    createProject,
    ScopePreviewCancelled,
    upsertProjectsByUid,
} from '../../utils/projectsService';
import { createNote } from '../../utils/notesService';
import { isUrl } from '../../utils/urlService';
import { fetchAreas } from '../../utils/areasService';
import { fetchProjects } from '../../utils/projectsService';
import { useStore } from '../../store/useStore';
import ClarifyOverlay, { ClarifyStep, ClarifyOutcome } from './ClarifyOverlay';
import { ENABLE_INBOX_CLARIFY } from '../../config/featureFlags';

interface ClarifyState {
    active: boolean;
    itemUids: string[];
    currentIndex: number;
    step: ClarifyStep;
    history: Array<{ step: ClarifyStep }>;
    singleMode: boolean;
    pendingModalUid: string | null;
}

const CLARIFY_INITIAL: ClarifyState = {
    active: false,
    itemUids: [],
    currentIndex: 0,
    step: 'actionable',
    history: [],
    singleMode: false,
    pendingModalUid: null,
};

const InboxItems: React.FC = () => {
    const { t } = useTranslation();
    usePlannerLanguage();
    const projectOwner = getCurrentUser();
    const projectOwnerUid = projectOwner?.uid ?? null;
    const projectOwnerTimezone = projectOwner?.timezone ?? null;
    const projectMutationMounted = useRef(true);
    useEffect(() => {
        projectMutationMounted.current = true;
        return () => {
            projectMutationMounted.current = false;
        };
    }, []);
    const captureProjectMutation = () => {
        const ownerUid = projectOwnerUid,
            timezone = projectOwnerTimezone,
            path = window.location.pathname;
        const baseline = useStore.getState().projectsStore.projects;
        const assertCurrent = () => {
            if (
                !projectMutationMounted.current ||
                window.location.pathname !== path
            )
                throw new ScopeRouteOwnerUnavailable();
            if (!ownerUid) throw new Error('SCOPE_OWNER_REQUIRED');
            assertScopeOwner(ownerUid);
            if (getCurrentUser()?.timezone !== timezone)
                throw new Error('OWNER_TIMEZONE_CONTEXT_MISMATCH');
        };
        assertCurrent();
        const publish = (rows: Project | Project[]) => {
            assertCurrent();
            const store = useStore.getState().projectsStore;
            const next = upsertProjectsByUid(store.projects, rows, baseline);
            store.setProjects(next);
            return next;
        };
        return { ownerUid: ownerUid!, assertCurrent, publish };
    };

    const { showSuccessToast, showErrorToast } = useToast();
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const location = useLocation();

    const [hasInitialized, setHasInitialized] = useState(false);

    const { inboxItems, isLoading, pagination, trashedCount } = useStore(
        (state) => state.inboxStore
    );
    const {
        areas,
        setAreas,
        setError: setAreasError,
    } = useStore((state) => state.areasStore);
    const {
        loadTags,
        hasLoaded: tagsHasLoaded,
        isLoading: tagsLoading,
    } = useStore((state) => state.tagsStore);

    const projectListIdentity = JSON.stringify([
        projectOwnerUid,
        projectOwnerTimezone,
    ]);
    const [projectList, setProjectList] = useState<{
        owner: string;
        rows: Project[];
    }>({ owner: projectListIdentity, rows: [] });
    const projects =
        projectList.owner === projectListIdentity ? projectList.rows : [];
    const initialProjectGeneration = useRef(0);
    const setProjects = (update: React.SetStateAction<Project[]>) =>
        setProjectList((current) => {
            if (
                !projectMutationMounted.current ||
                getCurrentUser()?.uid !== projectOwnerUid ||
                getCurrentUser()?.timezone !== projectOwnerTimezone
            )
                return current;
            const rows =
                current.owner === projectListIdentity ? current.rows : [];
            return {
                owner: projectListIdentity,
                rows: typeof update === 'function' ? update(rows) : update,
            };
        });
    useEffect(() => {
        const ownerUid = projectOwnerUid,
            timezone = projectOwnerTimezone,
            generation = ++initialProjectGeneration.current,
            baseline = projects;
        let active = true;
        const isCurrent = () =>
            active &&
            projectMutationMounted.current &&
            initialProjectGeneration.current === generation &&
            getCurrentUser()?.uid === ownerUid &&
            getCurrentUser()?.timezone === timezone;
        const loadInitialProjects = async () => {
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
                setProjects((current) =>
                    upsertProjectsByUid(
                        current,
                        Array.isArray(incoming) ? incoming : [],
                        baseline
                    )
                );
            } catch (error) {
                if (isCurrent())
                    console.error('Failed to load initial projects:', error);
            }
        };
        void loadInitialProjects();
        return () => {
            active = false;
        };
    }, [projectOwnerUid, projectOwnerTimezone]);

    const [isProjectModalOpen, setIsProjectModalOpen] = useState(false);
    const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);
    const [isInfoExpanded, setIsInfoExpanded] = useState(false);
    const [inboxListExpanded, setInboxListExpanded] = useState(false);
    const [lastAddedUid, setLastAddedUid] = useState<string | null>(null);

    const [projectToEdit, setProjectToEdit] = useState<Project | null>(null);
    const [noteToEdit, setNoteToEdit] = useState<Note | null>(null);

    const [currentConversionItemUid, setCurrentConversionItemUid] = useState<
        string | null
    >(null);
    const committedInboxConversions = useInboxCommittedConversions(),
        committedProjectInboxUid = useRef<string | null>(null);
    useEffect(() => {
        const inboxUid = committedProjectInboxUid.current;
        if (
            !inboxUid ||
            committedInboxConversions.ownerUid !== getCurrentUser()?.uid
        )
            return;
        if (
            committedInboxConversions.entries.some(
                (row) => row.kind === 'project' && row.inboxUid === inboxUid
            )
        )
            return;
        committedProjectInboxUid.current = null;
        setCurrentConversionItemUid(null);
        if (clarify.pendingModalUid) advanceClarify();
    }, [committedInboxConversions.version]);
    const fileCommittedTask = async (inboxUid: string) => {
        const owner = getCurrentUser();
        if (!owner?.uid) throw new Error('OWNER_REQUIRED');
        if (hasCommittedInboxConversion(owner.uid, inboxUid, 'task'))
            await retryCommittedInboxConversionForCurrentOwner(
                owner.uid,
                inboxUid,
                'task'
            );
    };
    const reportTaskConversionError = (error: unknown) => {
        if (error instanceof TaskCreatePreviewCancelled) return;
        if (
            error instanceof InboxFilingError ||
            error instanceof InboxCommittedConversionLocked
        ) {
            console.error(
                'Inbox conversion is already committed or filing failed:',
                error
            );
            showErrorToast(t('inbox.processError'));
            return;
        }
        console.error('Failed to create task:', error);
        showErrorToast(t('task.createError'));
    };

    const [clarify, setClarify] = useState<ClarifyState>(CLARIFY_INITIAL);

    useEffect(() => {
        const urlPageSize = searchParams.get('loaded');
        const currentLoadedCount = urlPageSize ? parseInt(urlPageSize, 10) : 20;

        loadInboxItemsToStore(true, currentLoadedCount);
        setHasInitialized(true);

        const loadInitialAreas = async () => {
            try {
                const areasData = await fetchAreas();
                setAreas(areasData);
            } catch (error) {
                console.error('Failed to load initial areas:', error);
                setAreasError(true);
            }
        };
        loadInitialAreas();

        const loadInitialTags = async () => {
            if (!tagsHasLoaded && !tagsLoading) {
                try {
                    await loadTags();
                } catch (error) {
                    console.error('Failed to load initial tags:', error);
                }
            }
        };
        loadInitialTags();
        const handleForceReload = () => {
            setTimeout(() => {
                const currentInboxStore = useStore.getState().inboxStore;
                const currentCount = currentInboxStore.inboxItems.length;
                loadInboxItemsToStore(false, currentCount);
            }, 500);
        };

        const handleInboxItemsUpdated = (
            event: CustomEvent<{ count: number; firstItemContent: string }>
        ) => {
            if (event.detail.count > 0) {
                showSuccessToast(
                    t(
                        'inbox.newTelegramItem',
                        'New item from Telegram: {{content}}',
                        {
                            content: event.detail.firstItemContent,
                        }
                    )
                );

                if (event.detail.count > 1) {
                    showSuccessToast(
                        t(
                            'inbox.multipleNewItems',
                            '{{count}} more new items added',
                            {
                                count: event.detail.count - 1,
                            }
                        )
                    );
                }
            }
        };

        const pollInterval = setInterval(() => {
            const currentInboxStore = useStore.getState().inboxStore;
            const currentCount = currentInboxStore.inboxItems.length;
            loadInboxItemsToStore(false, currentCount);
        }, 15000);

        window.addEventListener('forceInboxReload', handleForceReload);
        window.addEventListener(
            'inboxItemsUpdated',
            handleInboxItemsUpdated as EventListener
        );

        return () => {
            clearInterval(pollInterval);
            window.removeEventListener('forceInboxReload', handleForceReload);
            window.removeEventListener(
                'inboxItemsUpdated',
                handleInboxItemsUpdated as EventListener
            );
        };
    }, [t, showSuccessToast]);

    useEffect(() => {
        if (!hasInitialized) return;

        const urlPageSize = searchParams.get('loaded');
        const urlLoadedCount = urlPageSize ? parseInt(urlPageSize, 10) : 0;

        if (inboxItems.length > 20 && inboxItems.length !== urlLoadedCount) {
            setSearchParams(
                { loaded: inboxItems.length.toString() },
                { replace: true }
            );
        } else if (inboxItems.length <= 20 && urlLoadedCount > 0) {
            setSearchParams({}, { replace: true });
        }
    }, [inboxItems.length, hasInitialized]);

    // Track newly-added items: when the list grows while initialized, mark the
    // newest item as "new" (entry animation) and auto-expand the list.
    const prevInboxLengthRef = React.useRef<number>(0);
    useEffect(() => {
        if (!hasInitialized) {
            prevInboxLengthRef.current = inboxItems.length;
            return;
        }
        const prev = prevInboxLengthRef.current;
        const curr = inboxItems.length;
        if (curr > prev && inboxItems[0]?.uid) {
            setLastAddedUid(inboxItems[0].uid);
            setInboxListExpanded(true);
            // Clear the "new" flag after the animation completes
            const timer = setTimeout(() => setLastAddedUid(null), 500);
            prevInboxLengthRef.current = curr;
            return () => clearTimeout(timer);
        }
        prevInboxLengthRef.current = curr;
    }, [inboxItems, hasInitialized]);

    // ── Clarify lifecycle ─────────────────────────────────────────────────────

    const startClarify = () => {
        const uids = inboxItems
            .map((i) => i.uid)
            .filter((uid): uid is string => Boolean(uid));
        if (uids.length === 0) return;
        setInboxListExpanded(true);
        setClarify({
            active: true,
            itemUids: uids,
            currentIndex: 0,
            step: 'actionable',
            history: [],
            singleMode: false,
            pendingModalUid: null,
        });
    };

    const startSingleClarify = (uid: string) => {
        setInboxListExpanded(true);
        setClarify({
            active: true,
            itemUids: [uid],
            currentIndex: 0,
            step: 'actionable',
            history: [],
            singleMode: true,
            pendingModalUid: null,
        });
    };

    const exitClarify = () => setClarify(CLARIFY_INITIAL);

    const advanceClarify = () => {
        setClarify((prev) => ({
            ...prev,
            currentIndex: prev.currentIndex + 1,
            step: 'actionable',
            history: [],
            pendingModalUid: null,
        }));
    };

    const stepClarifyTo = (step: ClarifyStep) => {
        setClarify((prev) => ({
            ...prev,
            step,
            history: [...prev.history, { step: prev.step }],
        }));
    };

    const goBackClarify = () => {
        setClarify((prev) => {
            const history = [...prev.history];
            const last = history.pop();
            if (!last) return prev;
            return { ...prev, step: last.step, history };
        });
    };

    const fileClarifyOutcome = async (outcome: ClarifyOutcome) => {
        const uid = clarify.itemUids[clarify.currentIndex];
        if (!uid) return;
        const item = inboxItems.find((i) => i.uid === uid);
        const itemName = item?.title?.trim() || item?.content?.trim() || '';

        if (outcome === 'trash' || outcome === 'done') {
            try {
                await trashInboxItemWithStore(uid);
            } catch {
                showErrorToast(
                    t('inbox.trashError', label('Failed to trash item'), {
                        fallbackLng: [],
                    })
                );
                return;
            }
            advanceClarify();
            return;
        }

        if (outcome === 'someday') {
            try {
                await createTaskFromInbox(uid, {
                    name: itemName,
                    status: 'not_started',
                    priority: null,
                    completed_at: null,
                    tags: [{ name: 'someday' }],
                });
                await fileCommittedTask(uid);
                showSuccessToast(
                    t('inbox.somedayCreated', label('Added to Someday'), {
                        fallbackLng: [],
                    })
                );
            } catch (error) {
                reportTaskConversionError(error);
                return;
            }
            advanceClarify();
            return;
        }

        if (outcome === 'task') {
            try {
                await createTaskFromInbox(uid, {
                    name: itemName,
                    status: 'not_started',
                    priority: null,
                    completed_at: null,
                });
                await fileCommittedTask(uid);
                showSuccessToast(
                    t('task.createdSuccessfully', 'Task created successfully!')
                );
            } catch (error) {
                reportTaskConversionError(error);
                return;
            }
            advanceClarify();
            return;
        }

        if (outcome === 'waiting') {
            try {
                await createTaskFromInbox(uid, {
                    name: itemName,
                    status: 'waiting',
                    priority: null,
                    completed_at: null,
                    tags: [{ name: 'waiting-for' }],
                });
                await fileCommittedTask(uid);
                showSuccessToast(
                    t('task.createdSuccessfully', 'Task created successfully!')
                );
            } catch (error) {
                reportTaskConversionError(error);
                return;
            }
            advanceClarify();
            return;
        }

        // Modal-based outcomes: open the modal; advance happens in modal's onSave
        setClarify((prev) => ({ ...prev, pendingModalUid: uid }));

        if (outcome === 'note') {
            const noteContent = item?.content || '';
            await handleOpenNoteModal(
                { title: itemName, content: noteContent },
                uid
            );
        } else if (outcome === 'project') {
            handleOpenProjectModal(
                { name: itemName, description: '', status: 'planned' as const },
                uid
            );
        }
    };

    // ── Item handlers ─────────────────────────────────────────────────────────

    const handleProcessItem = async (
        uid: string,
        showToast: boolean = true
    ) => {
        try {
            await processInboxItemWithStore(uid);
            if (showToast) {
                showSuccessToast(t('inbox.itemProcessed'));
            }
        } catch (error) {
            console.error('Failed to process inbox item:', error);
            showErrorToast(t('inbox.processError'));
        }
    };

    const handleUpdateItem = async (
        uid: string,
        newContent: string
    ): Promise<void> => {
        try {
            await updateInboxItemWithStore(uid, newContent);
            showSuccessToast(t('inbox.itemUpdated'));
        } catch (error) {
            console.error('Failed to update inbox item:', error);
            showErrorToast(t('inbox.updateError'));
        }
    };

    const handleDeleteItem = async (uid: string) => {
        try {
            await deleteInboxItemWithStore(uid);
            showSuccessToast(t('inbox.itemDeleted'));
        } catch (error) {
            console.error('Failed to delete inbox item:', error);
            showErrorToast(t('inbox.deleteError'));
        }
    };

    const createTaskAndHandleConversion = async (
        taskData: Task,
        options: { inboxItemUid?: string; navigateAfterCreate?: boolean } = {}
    ) => {
        const inboxUid =
            options.inboxItemUid ?? currentConversionItemUid ?? undefined;
        try {
            const createdTask = inboxUid
                ? await createTaskFromInbox(inboxUid, taskData)
                : await createTask(taskData);
            const taskLink = (
                <span>
                    {t('task.created', 'Task')}{' '}
                    <a
                        href={`/task/${createdTask.uid}`}
                        className="text-green-200 underline hover:text-green-100"
                    >
                        {createdTask.name}
                    </a>{' '}
                    {t('task.createdSuccessfully', 'created successfully!')}
                </span>
            );
            showSuccessToast(taskLink);

            if (inboxUid) {
                await fileCommittedTask(inboxUid);
                setCurrentConversionItemUid(null);
                if (options.inboxItemUid && clarify.pendingModalUid)
                    advanceClarify();
            }

            if (options.navigateAfterCreate && createdTask.uid) {
                navigate(`/task/${createdTask.uid}`, {
                    state: { from: location.pathname + location.search },
                });
            }

            return createdTask;
        } catch (error) {
            reportTaskConversionError(error);
            throw error;
        }
    };

    const handleOpenTaskModal = async (
        task: Task,
        inboxItemUid?: string
    ): Promise<boolean> => {
        if (inboxItemUid) {
            setCurrentConversionItemUid(inboxItemUid);
        }

        try {
            await createTaskAndHandleConversion(task, {
                inboxItemUid,
                navigateAfterCreate: false,
            });
            return true;
        } catch {
            // Errors are already reported via toast notifications
            return false;
        }
    };

    const handleOpenProjectModal = async (
        project: Project | null,
        inboxItemUid?: string
    ) => {
        try {
            try {
                const areasData = await fetchAreas();
                setAreas(areasData);
            } catch (error) {
                console.error('Failed to load areas:', error);
                showErrorToast(
                    t('area.loadError', label('Failed to load areas'))
                );
                setAreas([]);
            }

            setProjectToEdit(project);

            if (inboxItemUid) {
                setCurrentConversionItemUid(inboxItemUid);
            }

            setIsProjectModalOpen(true);
        } catch (error) {
            console.error('Failed to open project modal:', error);
        }
    };

    const handleOpenNoteModal = async (
        note: Note | null,
        inboxItemUid?: string
    ) => {
        if (note && note.content && isUrl(note.content.trim())) {
            if (!note.tags) {
                note.tags = [{ name: 'bookmark' }];
            } else if (!note.tags.some((tag) => tag.name === 'bookmark')) {
                note.tags.push({ name: 'bookmark' });
            }
        }

        setNoteToEdit(note);

        if (inboxItemUid) {
            setCurrentConversionItemUid(inboxItemUid);
        }

        setIsNoteModalOpen(true);
    };

    const handleSaveTask = async (task: Task) => {
        await createTaskAndHandleConversion(task);
    };
    const handleSaveProject = async (
        current: Project | null,
        project: Project,
        onStale: (caught: unknown) => Promise<void>
    ): Promise<Project | null> => {
        if (current) throw new Error('INBOX_PROJECT_CREATE_EXPECTED');
        const mutation = captureProjectMutation(),
            conversionUid = currentConversionItemUid,
            ownerUid = mutation.ownerUid;
        if (conversionUid && !ownerUid) throw new Error('OWNER_REQUIRED');
        let saved: Project,
            staleAttempted = false;
        const reconcileConversionClaim = Object.assign(
            async (caught: unknown) => {
                staleAttempted = true;
                mutation.assertCurrent();
                await onStale(caught);
                mutation.assertCurrent();
            },
            {
                afterAuthoritativeReload: async () => {
                    if (conversionUid && ownerUid)
                        releaseInboxConversionClaim(
                            ownerUid,
                            conversionUid,
                            'project'
                        );
                },
            }
        );
        try {
            if (conversionUid && ownerUid)
                claimInboxConversion(ownerUid, conversionUid, 'project');
            saved = await createProject(
                project,
                reconcileConversionClaim,
                async (row) => {
                    if (conversionUid && ownerUid) {
                        if (!row.uid)
                            throw new Error('COMMITTED_PROJECT_UID_REQUIRED');
                        registerCommittedInboxConversion(
                            ownerUid,
                            conversionUid,
                            'project',
                            row.uid
                        );
                        committedProjectInboxUid.current = conversionUid;
                    }
                    const rows = await fetchProjects(
                        'all',
                        '',
                        'active',
                        undefined,
                        mutation.ownerUid
                    );
                    mutation.assertCurrent();
                    const published = mutation.publish(
                        upsertProjectsByUid(rows, row)
                    );
                    setProjects(published);
                }
            );
        } catch (error) {
            if (error instanceof ScopePreviewCancelled) {
                if (conversionUid && ownerUid && !staleAttempted)
                    releaseInboxConversionClaim(
                        ownerUid,
                        conversionUid,
                        'project'
                    );
                return null;
            }
            if (error instanceof InboxCommittedConversionLocked) {
                mutation.assertCurrent();
                showErrorToast(t('inbox.processError'));
                throw error;
            }
            if (
                conversionUid &&
                ownerUid &&
                !(error instanceof ScopeApplyOutcomeUnknown) &&
                !(error instanceof ScopePostCommitError)
            )
                releaseInboxConversionClaim(ownerUid, conversionUid, 'project');
            mutation.assertCurrent();
            showErrorToast(t('project.createError'));
            throw error;
        }
        if (
            conversionUid &&
            ownerUid &&
            saved.uid &&
            getCurrentUser()?.uid === ownerUid
        ) {
            try {
                if (
                    hasCommittedInboxConversion(
                        ownerUid,
                        conversionUid,
                        'project'
                    )
                )
                    await retryCommittedInboxConversionForCurrentOwner(
                        ownerUid,
                        conversionUid,
                        'project'
                    );
                mutation.assertCurrent();
                committedProjectInboxUid.current = null;
                setCurrentConversionItemUid(null);
                if (clarify.pendingModalUid) advanceClarify();
            } catch (error) {
                if (error instanceof InboxFilingError) {
                    mutation.assertCurrent();
                    showErrorToast(t('inbox.processError'));
                    return saved;
                }
                throw error;
            }
        }
        return saved;
    };

    const handleSaveNote = async (note: Note) => {
        try {
            const noteContent = note.content || '';
            const isBookmarkContent = isUrl(noteContent.trim());

            if (!note.tags) {
                note.tags = [];
            }

            if (
                isBookmarkContent &&
                !note.tags.some((tag) => tag.name === 'bookmark')
            ) {
                note.tags = [...note.tags, { name: 'bookmark' }];
            }

            await createNote(note);
            showSuccessToast(
                t('note.createSuccess', 'Note created successfully')
            );

            if (currentConversionItemUid !== null) {
                await handleProcessItem(currentConversionItemUid, false);
                setCurrentConversionItemUid(null);
                if (clarify.pendingModalUid) {
                    advanceClarify();
                }
            }

            setIsNoteModalOpen(false);
        } catch (error) {
            console.error('Failed to create note:', error);
            showErrorToast(t('note.createError', 'Failed to create note'));
        }
    };
    const handleCreateProject = async (name: string): Promise<Project> => {
        const mutation = captureProjectMutation();
        try {
            return await createProject(
                { name, status: 'planned' },
                async () => {
                    mutation.assertCurrent();
                    const rows = await fetchProjects(
                        'all',
                        '',
                        'active',
                        undefined,
                        mutation.ownerUid
                    );
                    mutation.assertCurrent();
                    setProjects(mutation.publish(rows));
                },
                async (saved) => {
                    const rows = await fetchProjects(
                        'all',
                        '',
                        'active',
                        undefined,
                        mutation.ownerUid
                    );
                    mutation.assertCurrent();
                    setProjects(
                        mutation.publish(upsertProjectsByUid(rows, saved))
                    );
                    showSuccessToast(t('project.createSuccess'));
                }
            );
        } catch (error) {
            if (error instanceof ScopePreviewCancelled) throw error;
            mutation.assertCurrent();
            showErrorToast(t('project.createError'));
            throw error;
        }
    };

    const handleLoadMore = async () => {
        try {
            await loadMoreInboxItemsToStore();
        } catch (error) {
            console.error('Failed to load more inbox items:', error);
            showErrorToast(
                t('inbox.loadMoreError', 'Failed to load more items')
            );
        }
    };

    if (isLoading && inboxItems.length === 0) {
        return <LoadingScreen />;
    }

    return (
        <div className="lp-lib-page lp-inbox">
            <div className="w-full max-w-7xl mx-auto">
                {/* ── Page header ─────────────────────────────────────────── */}
                <div className="lp-lib-heading flex items-center justify-between mb-6">
                    <h1 className="text-2xl font-light text-gray-900 dark:text-gray-100">
                        {t('inbox.title')}
                    </h1>
                    <button
                        onClick={() => setIsInfoExpanded(!isInfoExpanded)}
                        className={`flex items-center justify-center w-8 h-8 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/40 ${
                            isInfoExpanded
                                ? 'text-blue-500 bg-blue-50 dark:bg-blue-900/20'
                                : 'text-gray-400 dark:text-gray-500 hover:text-blue-400 hover:bg-gray-100 dark:hover:bg-white/[0.06]'
                        }`}
                        aria-expanded={isInfoExpanded}
                        aria-label={
                            isInfoExpanded
                                ? label('Collapse info panel')
                                : label('Show inbox information')
                        }
                        title={label(
                            isInfoExpanded
                                ? 'Collapse info panel'
                                : 'Show inbox information'
                        )}
                    >
                        <InformationCircleIcon className="h-5 w-5" />
                    </button>
                </div>

                {/* ── Info banner ──────────────────────────────────────────── */}
                <div
                    className={`lp-inbox-help transition-all duration-300 ease-in-out overflow-hidden ${
                        isInfoExpanded
                            ? 'max-h-48 opacity-100 mb-5'
                            : 'max-h-0 opacity-0 mb-0'
                    }`}
                >
                    <div className="flex gap-3 px-4 py-3.5 bg-blue-50/60 dark:bg-blue-900/10 rounded-xl border border-blue-100 dark:border-blue-800/20">
                        <InformationCircleIcon className="h-4 w-4 text-blue-400 flex-shrink-0 mt-0.5" />
                        <div className="text-[13.5px] text-gray-600 dark:text-gray-300 leading-relaxed">
                            {t(
                                'inbox.infoShort',
                                label(
                                    'Inbox is where uncategorized thoughts land — jot things down, sort them later.'
                                ),
                                { fallbackLng: [] }
                            )}{' '}
                            <span className="text-blue-600 dark:text-blue-400 font-semibold">
                                #{label('Tag')}
                            </span>{' '}
                            {t(
                                'inbox.shortcutTag',
                                label('to label with a tag')
                            )}
                            ,{' '}
                            <span className="text-green-700 dark:text-green-400 font-semibold">
                                +{label('Project')}
                            </span>{' '}
                            {t(
                                'inbox.shortcutProject',
                                label('to assign to a project')
                            )}
                            .
                        </div>
                    </div>
                </div>

                {/* ── Quick capture ────────────────────────────────────────── */}
                <QuickCaptureInput
                    onTaskCreate={handleSaveTask}
                    onNoteCreate={handleSaveNote}
                    projects={projects}
                    autoFocus={true}
                    openTaskModal={handleOpenTaskModal}
                    openProjectModal={handleOpenProjectModal}
                    openNoteModal={handleOpenNoteModal}
                    cardClassName="lp-inbox-new"
                />

                {/* ── Item list ────────────────────────────────────────────── */}
                {inboxItems.length === 0 && !isLoading && (
                    <p className="lp-lib-empty">{t('inbox.empty')}</p>
                )}
                {inboxItems.length > 0 && (
                    <>
                        {/* Recently captured – collapsible header */}
                        <div className="lp-inbox-controls">
                            <button
                                type="button"
                                aria-expanded={inboxListExpanded}
                                onClick={() =>
                                    setInboxListExpanded((prev) => !prev)
                                }
                            >
                                <ChevronRightIcon aria-hidden="true" />
                                {t(
                                    'inbox.recentlyCaptured',
                                    label('Recently captured'),
                                    { fallbackLng: [] }
                                )}
                                <span>{inboxItems.length}</span>
                            </button>
                            {/* Process N button */}
                            {ENABLE_INBOX_CLARIFY &&
                                inboxItems.length > 0 &&
                                !clarify.active && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            startClarify();
                                        }}
                                        className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:opacity-75 transition-opacity cursor-pointer"
                                    >
                                        {t(
                                            'inbox.processN',
                                            label('Process') + ' {{count}}',
                                            {
                                                fallbackLng: [],
                                                count: inboxItems.length,
                                            }
                                        )}
                                    </button>
                                )}

                            {/* Trashed affordance */}
                            {ENABLE_INBOX_CLARIFY && trashedCount > 0 && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        void (async () => {
                                            try {
                                                await restoreAllTrashedWithStore();
                                                showSuccessToast(
                                                    t(
                                                        'inbox.restored',
                                                        label(
                                                            'Trashed items restored'
                                                        ),
                                                        { fallbackLng: [] }
                                                    )
                                                );
                                            } catch {
                                                showErrorToast(
                                                    t(
                                                        'inbox.restoreError',
                                                        label(
                                                            'Failed to restore'
                                                        ),
                                                        { fallbackLng: [] }
                                                    )
                                                );
                                            }
                                        })();
                                    }}
                                    className="text-[10.5px] text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300 transition-colors cursor-pointer"
                                >
                                    {t(
                                        'inbox.trashedRestore',
                                        label('{{count}} trashed · restore'),
                                        { fallbackLng: [], count: trashedCount }
                                    )}
                                </button>
                            )}
                        </div>

                        {inboxListExpanded && (
                            <div className="lp-inbox-list flex flex-col">
                                {/* Clarify overlay — shown instead of the list when active */}
                                {ENABLE_INBOX_CLARIFY &&
                                    clarify.active &&
                                    !clarify.pendingModalUid &&
                                    (() => {
                                        const uid =
                                            clarify.itemUids[
                                                clarify.currentIndex
                                            ];
                                        const currentItem = inboxItems.find(
                                            (i) => i.uid === uid
                                        );
                                        const isDone =
                                            clarify.currentIndex >=
                                            clarify.itemUids.length;
                                        return (
                                            <ClarifyOverlay
                                                itemText={
                                                    currentItem?.title?.trim() ||
                                                    currentItem?.content?.trim() ||
                                                    ''
                                                }
                                                step={clarify.step}
                                                progress={`${Math.min(clarify.currentIndex + 1, clarify.itemUids.length)} of ${clarify.itemUids.length}`}
                                                canGoBack={
                                                    clarify.history.length > 0
                                                }
                                                isDone={isDone}
                                                onStepTo={stepClarifyTo}
                                                onFile={(outcome) =>
                                                    void fileClarifyOutcome(
                                                        outcome
                                                    )
                                                }
                                                onBack={goBackClarify}
                                                onExit={exitClarify}
                                            />
                                        );
                                    })()}

                                {/* Normal item list */}
                                {(!ENABLE_INBOX_CLARIFY || !clarify.active) &&
                                    inboxItems.map((item) => (
                                        <InboxItemDetail
                                            key={item.uid || item.id}
                                            item={item}
                                            onDelete={handleDeleteItem}
                                            onUpdate={handleUpdateItem}
                                            openTaskModal={handleOpenTaskModal}
                                            openProjectModal={
                                                handleOpenProjectModal
                                            }
                                            openNoteModal={handleOpenNoteModal}
                                            projects={projects}
                                            isNew={item.uid === lastAddedUid}
                                            onReClarify={
                                                ENABLE_INBOX_CLARIFY
                                                    ? startSingleClarify
                                                    : undefined
                                            }
                                        />
                                    ))}

                                {/* Load more */}
                                {(!ENABLE_INBOX_CLARIFY || !clarify.active) &&
                                    pagination.hasMore && (
                                        <div className="flex justify-center pt-5">
                                            <button
                                                onClick={handleLoadMore}
                                                disabled={isLoading}
                                                className="inline-flex items-center gap-2 px-5 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-white/[0.04] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                            >
                                                {isLoading ? (
                                                    <>
                                                        <svg
                                                            className="animate-spin h-3.5 w-3.5"
                                                            xmlns="http://www.w3.org/2000/svg"
                                                            fill="none"
                                                            viewBox="0 0 24 24"
                                                        >
                                                            <circle
                                                                className="opacity-25"
                                                                cx="12"
                                                                cy="12"
                                                                r="10"
                                                                stroke="currentColor"
                                                                strokeWidth="4"
                                                            />
                                                            <path
                                                                className="opacity-75"
                                                                fill="currentColor"
                                                                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                                                            />
                                                        </svg>
                                                        {t(
                                                            'inbox.loading',
                                                            'Loading…'
                                                        )}
                                                    </>
                                                ) : (
                                                    <>
                                                        <InboxIcon className="h-3.5 w-3.5" />
                                                        {t(
                                                            'inbox.loadMore',
                                                            'Load more'
                                                        )}
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                    )}

                                {/* Item count */}
                                {(!ENABLE_INBOX_CLARIFY || !clarify.active) && (
                                    <div className="text-center text-xs text-gray-400 dark:text-gray-500 pt-4 pb-2">
                                        {t(
                                            'inbox.showingItems',
                                            'Showing {{current}} of {{total}} items',
                                            {
                                                current: inboxItems.length,
                                                total: pagination.total,
                                            }
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}

                {(() => {
                    return (
                        isProjectModalOpen &&
                        (() => {
                            try {
                                return (
                                    <ProjectModal
                                        isOpen={isProjectModalOpen}
                                        onClose={() => {
                                            setIsProjectModalOpen(false);
                                            setProjectToEdit(null);
                                            if (clarify.pendingModalUid) {
                                                setClarify((prev) => ({
                                                    ...prev,
                                                    pendingModalUid: null,
                                                }));
                                            }
                                        }}
                                        onSave={handleSaveProject}
                                        project={projectToEdit || undefined}
                                        areas={
                                            Array.isArray(areas) ? areas : []
                                        }
                                    />
                                );
                            } catch (error) {
                                console.error(
                                    'ProjectModal rendering error:',
                                    error
                                );
                                return null;
                            }
                        })()
                    );
                })()}

                {(() => {
                    try {
                        return (
                            <NoteModal
                                isOpen={isNoteModalOpen}
                                onClose={() => {
                                    setIsNoteModalOpen(false);
                                    setNoteToEdit(null);
                                    if (clarify.pendingModalUid) {
                                        setClarify((prev) => ({
                                            ...prev,
                                            pendingModalUid: null,
                                        }));
                                    }
                                }}
                                onSave={handleSaveNote}
                                note={noteToEdit}
                                projects={
                                    Array.isArray(projects) ? projects : []
                                }
                                onCreateProject={handleCreateProject}
                            />
                        );
                    } catch (error) {
                        console.error('NoteModal rendering error:', error);
                        return null;
                    }
                })()}
            </div>
        </div>
    );
};

export default InboxItems;

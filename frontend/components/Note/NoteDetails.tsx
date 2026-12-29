import { plannerText as lpText } from '../../utils/plannerTranslation';
import type { Project } from '../../entities/Project';
import { getCurrentUser } from '../../utils/userUtils';
import {
    assertScopeOwner,
    ScopeRouteOwnerUnavailable,
} from '../../utils/scopePlannerAdapter';
import React, { useEffect, useState, useRef } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    PencilSquareIcon,
    TrashIcon,
    TagIcon,
    FolderIcon,
} from '@heroicons/react/24/solid';
import { DocumentDuplicateIcon, MapPinIcon } from '@heroicons/react/24/outline';
import { useToast } from '../Shared/ToastContext';
import ConfirmDialog from '../Shared/ConfirmDialog';
import NoteModal from './NoteModal';
import MarkdownRenderer from '../Shared/MarkdownRenderer';
import BacklinksPanel from './BacklinksPanel';
import { Note } from '../../entities/Note';
import {
    fetchNoteBySlug,
    updateNote as apiUpdateNote,
} from '../../utils/notesService';
import { deleteNoteWithStoreUpdate } from '../../utils/noteDeleteUtils';
import {
    createProject,
    ScopePreviewCancelled,
    upsertProjectsByUid,
    fetchProjects,
} from '../../utils/projectsService';
import { useStore } from '../../store/useStore';

const NoteDetails: React.FC = () => {
    const { t } = useTranslation();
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

    const { showSuccessToast } = useToast();
    const { uidSlug } = useParams<{ uidSlug: string }>();
    const [note, setNote] = useState<Note | null>(null);
    const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);
    const [isConfirmDialogOpen, setIsConfirmDialogOpen] =
        useState<boolean>(false);
    const [noteToDelete, setNoteToDelete] = useState<Note | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isError, setIsError] = useState(false);
    const projects = useStore((state: any) => state.projectsStore.projects);
    const storeNotes = useStore((state) => state.notesStore.notes);
    const setStoreNotes = useStore((state) => state.notesStore.setNotes);
    const navigate = useNavigate();

    // Dispatch global modal events

    useEffect(() => {
        const fetchNote = async () => {
            try {
                setIsLoading(true);
                const foundNote = await fetchNoteBySlug(uidSlug!);
                setNote(foundNote || null);
                if (!foundNote) {
                    setIsError(true);
                }
            } catch (err) {
                setIsError(true);
                console.error('Error fetching note:', err);
            } finally {
                setIsLoading(false);
            }
        };
        fetchNote();
    }, [uidSlug]);

    // Projects are now loaded by Layout component into global store

    const handleDeleteNote = async () => {
        if (!noteToDelete) return;
        try {
            await deleteNoteWithStoreUpdate(noteToDelete, showSuccessToast, t);
            navigate('/notes');
        } catch (err) {
            console.error('Error deleting note:', err);
        }
    };

    const handleSaveNote = async (updatedNote: Note) => {
        try {
            const noteIdentifier =
                updatedNote.uid ??
                (updatedNote.id !== undefined ? String(updatedNote.id) : null);

            if (noteIdentifier) {
                const savedNote = await apiUpdateNote(
                    noteIdentifier,
                    updatedNote
                );
                setNote(savedNote);
            } else {
                console.error('Error: Note identifier is undefined.');
            }
        } catch (err) {
            console.error('Error saving note:', err);
        }
        setIsNoteModalOpen(false);
    };

    const handleEditNote = () => {
        setIsNoteModalOpen(true);
    };

    const handleCopyNote = async () => {
        if (!note) return;
        try {
            await navigator.clipboard.writeText(note.content);
            showSuccessToast(
                t(
                    'notes.copiedToClipboard',
                    lpText('Note content copied to clipboard')
                )
            );
        } catch (err) {
            console.error('Error copying to clipboard:', err);
        }
    };
    const handleCreateProject = async (name: string) => {
        const mutation = captureProjectMutation();
        try {
            return await createProject(
                { name, priority: 'low' },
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
                    mutation.publish(rows);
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
                    mutation.publish(upsertProjectsByUid(rows, saved));
                }
            );
        } catch (error) {
            if (error instanceof ScopePreviewCancelled) throw error;
            throw error;
        }
    };

    const handleTogglePin = async () => {
        if (!note?.uid) return;
        const newValue = !note.pin_to_sidebar;
        const updated = { ...note, pin_to_sidebar: newValue };
        setNote(updated);
        setStoreNotes(
            storeNotes.map((n) =>
                n.uid === note.uid ? { ...n, pin_to_sidebar: newValue } : n
            )
        );
        try {
            await apiUpdateNote(note.uid, { pin_to_sidebar: newValue } as any);
        } catch {
            setNote(note);
            setStoreNotes(
                storeNotes.map((n) =>
                    n.uid === note.uid ? { ...n, pin_to_sidebar: !newValue } : n
                )
            );
        }
    };

    const handleOpenConfirmDialog = (note: Note) => {
        setNoteToDelete(note);
        setIsConfirmDialogOpen(true);
    };

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-screen bg-gray-100 dark:bg-gray-900">
                <div className="text-xl font-semibold text-gray-700 dark:text-gray-200">
                    {lpText('Loading note details...')}
                </div>
            </div>
        );
    }

    if (isError || !note) {
        return (
            <div className="flex items-center justify-center h-screen bg-gray-100 dark:bg-gray-900">
                <div className="text-red-500 text-lg">
                    {isError
                        ? t('notes.loadError', 'Error loading note details.')
                        : lpText('Note not found.')}
                </div>
            </div>
        );
    }

    return (
        <div className="lp-lib-page lp-note-detail flex justify-center px-4 lg:px-2">
            <div className="w-full max-w-5xl">
                {/* Header Section with Title and Action Buttons */}
                <div className="lp-lib-heading flex items-center justify-between mb-4">
                    <div className="flex items-center">
                        <div className="flex flex-col">
                            <h2 className="text-2xl font-light text-gray-900 dark:text-gray-100">
                                {note.title}
                            </h2>
                            {/* Project and Tags under title */}
                            {(note.project ||
                                note.Project ||
                                (note.tags && note.tags.length > 0) ||
                                (note.Tags && note.Tags.length > 0)) && (
                                <div className="flex items-center text-xs text-gray-500 dark:text-gray-400 mt-1">
                                    {(note.project || note.Project) && (
                                        <div className="flex items-center">
                                            <FolderIcon className="h-3 w-3 mr-1" />
                                            <Link
                                                to={
                                                    (
                                                        note.project ||
                                                        note.Project
                                                    )?.uid
                                                        ? `/project/${(note.project || note.Project)?.uid}-${(
                                                              note.project ||
                                                              note.Project
                                                          )?.name
                                                              .toLowerCase()
                                                              .replace(
                                                                  /[^a-z0-9]+/g,
                                                                  '-'
                                                              )
                                                              .replace(
                                                                  /^-|-$/g,
                                                                  ''
                                                              )}`
                                                        : `/project/${(note.project || note.Project)?.id}`
                                                }
                                                className="text-gray-500 dark:text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 hover:underline"
                                            >
                                                {
                                                    (
                                                        note.project ||
                                                        note.Project
                                                    )?.name
                                                }
                                            </Link>
                                        </div>
                                    )}
                                    {(note.project || note.Project) &&
                                        ((note.tags && note.tags.length > 0) ||
                                            (note.Tags &&
                                                note.Tags.length > 0)) && (
                                            <span className="mx-2">•</span>
                                        )}
                                    {((note.tags && note.tags.length > 0) ||
                                        (note.Tags &&
                                            note.Tags.length > 0)) && (
                                        <div className="flex items-center">
                                            <TagIcon className="h-3 w-3 mr-1" />
                                            <span>
                                                {(note.tags || note.Tags || [])
                                                    .map((tag) => tag.name)
                                                    .join(', ')}
                                            </span>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                    {/* Action Buttons */}
                    <div className="flex space-x-2">
                        <button
                            onClick={handleTogglePin}
                            className={`focus:outline-none ${note?.pin_to_sidebar ? 'text-blue-500 hover:text-blue-700 dark:hover:text-blue-300' : 'text-gray-500 hover:text-blue-600 dark:hover:text-blue-300'}`}
                            aria-label={
                                note?.pin_to_sidebar
                                    ? t(
                                          'notes.unpinFromSidebar',
                                          'Unpin from sidebar'
                                      )
                                    : t('notes.pinToSidebar', 'Pin to sidebar')
                            }
                            title={
                                note?.pin_to_sidebar
                                    ? t(
                                          'notes.unpinFromSidebar',
                                          'Unpin from sidebar'
                                      )
                                    : t('notes.pinToSidebar', 'Pin to sidebar')
                            }
                        >
                            <MapPinIcon className="h-5 w-5" />
                        </button>
                        <button
                            onClick={handleCopyNote}
                            className="text-gray-500 hover:text-green-700 dark:hover:text-green-300 focus:outline-none"
                            aria-label={t(
                                'notes.copyContent',
                                lpText('Copy note content')
                            )}
                            title={t(
                                'notes.copyContent',
                                lpText('Copy note content')
                            )}
                        >
                            <DocumentDuplicateIcon className="h-5 w-5" />
                        </button>
                        <button
                            onClick={handleEditNote}
                            className="text-gray-500 hover:text-blue-700 dark:hover:text-blue-300 focus:outline-none"
                            aria-label={`${lpText('Edit')} ${note.title}`}
                            title={`${lpText('Edit')} ${note.title}`}
                        >
                            <PencilSquareIcon className="h-5 w-5" />
                        </button>
                        <button
                            onClick={() => handleOpenConfirmDialog(note)}
                            className="text-gray-500 hover:text-red-700 dark:hover:text-red-300 focus:outline-none"
                            aria-label={`${lpText('Delete')} ${note.title}`}
                            title={`${lpText('Delete')} ${note.title}`}
                        >
                            <TrashIcon className="h-5 w-5" />
                        </button>
                    </div>
                </div>
                {/* Note Content */}
                <div className="lp-reading mb-6 bg-white dark:bg-gray-900 shadow-md rounded-lg p-6">
                    <MarkdownRenderer
                        content={note.content}
                        onContentChange={async (newContent) => {
                            // Update local state immediately
                            const updatedNote = {
                                ...note,
                                content: newContent,
                            };
                            setNote(updatedNote);

                            // Auto-save
                            try {
                                const noteIdentifier =
                                    note.uid ??
                                    (note.id !== undefined
                                        ? String(note.id)
                                        : null);

                                if (noteIdentifier) {
                                    await apiUpdateNote(
                                        noteIdentifier,
                                        updatedNote
                                    );
                                }
                            } catch (err) {
                                console.error(
                                    'Error auto-saving checkbox:',
                                    err
                                );
                            }
                        }}
                    />
                    {note.uid && (
                        <BacklinksPanel
                            noteUid={note.uid}
                            noteTitle={note.title}
                        />
                    )}
                </div>
                {/* NoteModal for editing */}
                {isNoteModalOpen && (
                    <NoteModal
                        isOpen={isNoteModalOpen}
                        onClose={() => setIsNoteModalOpen(false)}
                        onSave={handleSaveNote}
                        onDelete={async (noteUid) => {
                            try {
                                await deleteNoteWithStoreUpdate(
                                    noteUid,
                                    showSuccessToast,
                                    t
                                );
                                navigate('/notes');
                            } catch (err) {
                                console.error('Error deleting note:', err);
                            }
                        }}
                        note={note}
                        projects={projects}
                        onCreateProject={handleCreateProject}
                    />
                )}
                {/* ConfirmDialog */}
                {isConfirmDialogOpen && noteToDelete && (
                    <ConfirmDialog
                        title={t('modals.deleteNote.title')}
                        message={`Are you sure you want to delete the note "${noteToDelete.title}"?`}
                        onConfirm={handleDeleteNote}
                        onCancel={() => {
                            setIsConfirmDialogOpen(false);
                            setNoteToDelete(null);
                        }}
                    />
                )}
            </div>
        </div>
    );
};

export default NoteDetails;

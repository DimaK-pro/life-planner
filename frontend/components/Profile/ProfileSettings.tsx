import {
    plannerText,
    usePlannerLanguage,
} from '../../utils/plannerTranslation';
import React, {
    useState,
    useEffect,
    ChangeEvent,
    FormEvent,
    useCallback,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useLocation } from 'react-router-dom';
import { getLocalesPath, getApiPath } from '../../config/paths';
import { useStore } from '../../store/useStore';
import { getCsrfToken } from '../../utils/csrfService';
import {
    UserIcon,
    ShieldCheckIcon,
    KeyIcon,
    CheckIcon,
    BellIcon,
    CommandLineIcon,
    CalendarIcon,
    SwatchIcon,
} from '@heroicons/react/24/outline';
import { useToast } from '../Shared/ToastContext';
import { getCurrentUser } from '../../utils/userUtils';
import { getLocaleFirstDayOfWeek } from '../../utils/profileService';
import { setUserTimezone } from '../../utils/dateUtils';
import type { ApiKeySummary } from '../../utils/apiKeysService';
import { fetchApiKeys, revokeApiKey } from '../../utils/apiKeysService';
import TabsNav, { type TabConfig } from './tabs/TabsNav';
import AppearanceTab from './tabs/AppearanceTab';
import GeneralTab from './tabs/GeneralTab';
import SecurityTab from './tabs/SecurityTab';
import ApiKeysTab from './tabs/ApiKeysTab';
import LifePlannerAccessTab from './tabs/LifePlannerAccessTab';
import LifePlannerPlanningTab from './tabs/LifePlannerPlanningTab';
import LifePlannerNotificationsTab from './tabs/LifePlannerNotificationsTab';
import KeyboardShortcutsTab from './tabs/KeyboardShortcutsTab';
import { getDefaultConfig } from '../../utils/keyboardShortcutsService';
import type { ProfileSettingsProps, Profile, ProfileFormData } from './types';

const ProfileSettings: React.FC<ProfileSettingsProps> = ({
    isDarkMode,
    toggleDarkMode,
    setAppearance,
}) => {
    usePlannerLanguage();

    const { t, i18n } = useTranslation();
    const { showSuccessToast, showErrorToast } = useToast();
    const navigate = useNavigate();
    const location = useLocation();

    const tabs: TabConfig[] = [
        {
            id: 'general',
            name: t('profile.tabs.general', 'General'),
            icon: <UserIcon className="w-5 h-5" />,
        },
        {
            id: 'life-planner',
            name: t('profile.tabs.lifePlanner', 'Life Planner'),
            icon: <CalendarIcon className="w-5 h-5" />,
        },
        {
            id: 'life-planner-notifications',
            name: plannerText('Life Planner reminders'),
            icon: <BellIcon className="w-5 h-5" />,
        },
        {
            id: 'appearance',
            name: t('profile.tabs.appearance', 'Appearance'),
            icon: <SwatchIcon className="w-5 h-5" />,
        },
        {
            id: 'keyboard-shortcuts',
            name: t('profile.tabs.keyboardShortcuts', 'Shortcuts'),
            icon: <CommandLineIcon className="w-5 h-5" />,
        },
        {
            id: 'security',
            name: t('profile.tabs.security', 'Security'),
            icon: <ShieldCheckIcon className="w-5 h-5" />,
        },
        {
            id: 'life-planner-access',
            name: plannerText('Life Planner access'),
            icon: <KeyIcon className="w-5 h-5" />,
        },
    ];

    const section = new URLSearchParams(location.search).get('section');
    // Keep revocation for owners with an old bookmark. Never offer legacy
    // credentials for new connections or retrieve them on ordinary visits.
    const activeTab =
        section === 'api-keys'
            ? section
            : (tabs.find((tab) => tab.id === section)?.id ?? 'general');
    const selectTab = (id: string) => {
        const params = new URLSearchParams(location.search);
        if (id === 'general') params.delete('section');
        else params.set('section', id);
        navigate({ search: params.toString() }, { replace: true });
    };
    const usesPreferencesForm = [
        'general',
        'appearance',
        'security',
        'keyboard-shortcuts',
    ].includes(activeTab);

    const [showCurrentPassword, setShowCurrentPassword] = useState(false);
    const [showNewPassword, setShowNewPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);

    const [profile, setProfile] = useState<Profile | null>(null);
    const [formData, setFormData] = useState<ProfileFormData>({
        name: '',
        surname: '',
        appearance: isDarkMode ? 'dark' : 'light',
        language: 'en',
        timezone: 'UTC',
        first_day_of_week: 1,
        avatar_image: '',
        ui_settings: {
            appearance: {
                theme: isDarkMode ? 'dark' : 'light',
                showTaskContextMenu: false,
            },
        },
        keyboard_shortcuts: null,
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
    });
    const [loading, setLoading] = useState(true);
    const [updateKey, setUpdateKey] = useState(0);
    const [isChangingLanguage, setIsChangingLanguage] = useState(false);
    const [apiKeys, setApiKeys] = useState<ApiKeySummary[]>([]);
    const [apiKeysLoading, setApiKeysLoading] = useState(false);
    const [apiKeysLoaded, setApiKeysLoaded] = useState(false);
    const credentialOwner = React.useRef(getCurrentUser()?.uid ?? null),
        credentialMounted = React.useRef(true),
        credentialLoadGeneration = React.useRef(0),
        credentialRows = React.useRef<ApiKeySummary[]>([]),
        credentialRevokeClaim = React.useRef<number | null>(null);
    const sameCredentialOwner = () =>
        !!credentialOwner.current &&
        getCurrentUser()?.uid === credentialOwner.current;
    credentialRows.current = apiKeys;
    useEffect(() => {
        credentialMounted.current = true;
        return () => {
            credentialMounted.current = false;
            credentialLoadGeneration.current++;
        };
    }, []);
    const [revokeInFlightId, setRevokeInFlightId] = useState<number | null>(
        null
    );
    const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
    const [avatarFile, setAvatarFile] = useState<File | null>(null);
    const [removeAvatar, setRemoveAvatar] = useState(false);

    const forceUpdate = useCallback(() => {
        setUpdateKey((prevKey) => prevKey + 1);
    }, []);

    const loadApiKeys = useCallback(async () => {
        if (!sameCredentialOwner() || !credentialMounted.current) return;
        const request = ++credentialLoadGeneration.current;
        setApiKeysLoading(true);
        try {
            const keys = await fetchApiKeys();
            if (
                !sameCredentialOwner() ||
                !credentialMounted.current ||
                request !== credentialLoadGeneration.current
            )
                return;
            credentialRows.current = keys;
            setApiKeys(keys);
        } catch (error) {
            if (
                sameCredentialOwner() &&
                credentialMounted.current &&
                request === credentialLoadGeneration.current
            )
                showErrorToast((error as Error).message);
        } finally {
            if (
                sameCredentialOwner() &&
                credentialMounted.current &&
                request === credentialLoadGeneration.current
            ) {
                setApiKeysLoading(false);
                setApiKeysLoaded(true);
            }
        }
    }, [showErrorToast]);

    useEffect(() => {
        if (activeTab === 'api-keys' && !apiKeysLoaded) {
            loadApiKeys();
        }
    }, [activeTab, apiKeysLoaded, loadApiKeys]);

    const validatePasswordForm = (): {
        valid: boolean;
        errors: { [key: string]: string };
    } => {
        const errors: { [key: string]: string } = {};
        const hasPassword = profile?.has_password ?? false;

        if (
            formData.currentPassword ||
            formData.newPassword ||
            formData.confirmPassword
        ) {
            if (hasPassword && !formData.currentPassword) {
                errors.currentPassword = t(
                    'profile.currentPasswordRequired',
                    'Current password is required'
                );
            }

            if (!formData.newPassword) {
                errors.newPassword = t(
                    'profile.newPasswordRequired',
                    'New password is required'
                );
            } else if (formData.newPassword.length < 6) {
                errors.newPassword = t(
                    'profile.passwordTooShort',
                    'Password must be at least 6 characters'
                );
            }

            if (formData.newPassword !== formData.confirmPassword) {
                errors.confirmPassword = t(
                    'profile.passwordMismatch',
                    'Passwords do not match'
                );
            }
        }

        return { valid: Object.keys(errors).length === 0, errors };
    };

    const handleChange = (
        e: ChangeEvent<HTMLInputElement | HTMLSelectElement>
    ) => {
        const { name, value } = e.target;
        setFormData((prev) => ({ ...prev, [name]: value }));
    };

    const handleLanguageChange = async (value: string) => {
        try {
            setIsChangingLanguage(true);

            await i18n.changeLanguage(value);

            document.documentElement.lang = value;

            const resources = i18n.getResourceBundle(value, 'translation');

            if (!resources || Object.keys(resources).length === 0) {
                const loadPath = getLocalesPath(`${value}/translation.json`);
                try {
                    const response = await fetch(loadPath, {
                        cache: 'no-store',
                    });
                    if (response.ok) {
                        const data = await response.json();
                        i18n.addResourceBundle(
                            value,
                            'translation',
                            data,
                            true,
                            true
                        );

                        if (window.forceLanguageReload) {
                            window.forceLanguageReload(value);
                        }
                    }
                } catch (error) {
                    console.error('Failed to load language resources', error);
                }
            }

            setTimeout(() => {
                forceUpdate();

                const checkAndLoadResources = i18n.getResourceBundle(
                    value,
                    'translation'
                );
                if (
                    !checkAndLoadResources ||
                    Object.keys(checkAndLoadResources).length === 0
                ) {
                    if (window.forceLanguageReload) {
                        window.forceLanguageReload(value);
                    }
                }

                setTimeout(() => {
                    if (isChangingLanguage) {
                        setIsChangingLanguage(false);
                    }
                }, 800);
            }, 200);
        } catch {
            setIsChangingLanguage(false);
        }
    };

    const handleRevokeApiKey = async (apiKey: ApiKeySummary) => {
        if (
            !sameCredentialOwner() ||
            !credentialMounted.current ||
            credentialRevokeClaim.current !== null
        )
            return;
        const displayed = credentialRows.current.find(
            (row) => row.id === apiKey.id && row.etag === apiKey.etag
        );
        if (!displayed || displayed.revoked_at) return;
        const { id, etag, token_prefix } = displayed;
        credentialRevokeClaim.current = id;
        credentialLoadGeneration.current++;
        setRevokeInFlightId(id);
        try {
            const updatedKey = await revokeApiKey({ id, etag });
            if (!sameCredentialOwner() || !credentialMounted.current) return;
            if (
                updatedKey.id !== id ||
                updatedKey.token_prefix !== token_prefix ||
                !updatedKey.revoked_at
            )
                throw new Error('API_KEY_RECEIPT_INVALID');
            const rows = credentialRows.current;
            if (!rows.some((row) => row.id === id && row.etag === etag)) return;
            const next = rows.map((row) => (row.id === id ? updatedKey : row));
            credentialRows.current = next;
            setApiKeys(next);
            showSuccessToast(
                t('profile.apiKeys.revokedMessage', 'API key revoked.')
            );
        } catch (error) {
            if (sameCredentialOwner() && credentialMounted.current)
                showErrorToast((error as Error).message);
        } finally {
            if (credentialRevokeClaim.current === id)
                credentialRevokeClaim.current = null;
            if (sameCredentialOwner() && credentialMounted.current)
                setRevokeInFlightId(null);
        }
    };

    const getApiKeyStatus = (apiKey: ApiKeySummary) => {
        if (apiKey.revoked_at) {
            return {
                label: t('profile.apiKeys.status.revoked', 'Revoked'),
                className: 'text-red-600 dark:text-red-400',
            };
        }

        if (apiKey.expires_at && new Date(apiKey.expires_at) < new Date()) {
            return {
                label: t('profile.apiKeys.status.expired', 'Expired'),
                className: 'text-yellow-600 dark:text-yellow-400',
            };
        }

        return {
            label: t('profile.apiKeys.status.active', 'Active'),
            className: 'text-green-600 dark:text-green-400',
        };
    };

    const formatDateTime = (value: string | null) => {
        if (!value) {
            return t('profile.apiKeys.never', 'Never');
        }
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) {
            return value;
        }
        return parsed.toLocaleString();
    };

    useEffect(() => {
        const fetchProfile = async () => {
            try {
                setLoading(true);

                const response = await fetch(getApiPath('profile'));

                if (!response.ok) {
                    throw new Error(
                        t('profile.fetchError', 'Failed to fetch profile data.')
                    );
                }

                const data = await response.json();
                setProfile(data);
                setFormData({
                    name: data.name || '',
                    surname: data.surname || '',
                    appearance: (data.ui_settings?.appearance?.theme ??
                        data.appearance ??
                        (isDarkMode ? 'dark' : 'light')) as
                        | 'light'
                        | 'dark'
                        | 'system',
                    language: data.language || 'en',
                    timezone: data.timezone || 'UTC',
                    first_day_of_week:
                        data.first_day_of_week !== undefined
                            ? data.first_day_of_week
                            : 1,
                    avatar_image: data.avatar_image || '',
                    features: data.features,
                    ui_settings: {
                        ...(data.ui_settings || {}),
                        appearance: {
                            theme: (data.ui_settings?.appearance?.theme ??
                                data.appearance ??
                                (isDarkMode ? 'dark' : 'light')) as
                                | 'light'
                                | 'dark'
                                | 'system',
                            showTaskContextMenu:
                                data.ui_settings?.appearance
                                    ?.showTaskContextMenu ?? false,
                        },
                    },
                    keyboard_shortcuts:
                        data.keyboard_shortcuts || getDefaultConfig(),
                });
            } catch (error) {
                showErrorToast((error as Error).message);
            } finally {
                setLoading(false);
            }
        };

        fetchProfile();
    }, []);

    useEffect(() => {}, [updateKey, i18n.language]);

    useEffect(() => {
        setFormData((prev) => ({
            ...prev,
            appearance: isDarkMode ? 'dark' : 'light',
            ui_settings: {
                ...(prev.ui_settings || {}),
                appearance: {
                    ...(prev.ui_settings?.appearance || {}),
                    theme: isDarkMode ? 'dark' : 'light',
                },
            },
        }));
    }, [isDarkMode]);

    useEffect(() => {
        const handleLanguageChanged = () => {
            forceUpdate();
        };

        const handleAppLanguageChanged = () => {
            forceUpdate();
            setTimeout(() => {
                setIsChangingLanguage(false);
            }, 300);
        };

        i18n.on('languageChanged', handleLanguageChanged);
        window.addEventListener(
            'app-language-changed',
            handleAppLanguageChanged as EventListener
        );

        return () => {
            i18n.off('languageChanged', handleLanguageChanged);
            window.removeEventListener(
                'app-language-changed',
                handleAppLanguageChanged as EventListener
            );
        };
    }, []);

    const handleAvatarSelect = (file: File) => {
        if (!file) return;

        if (!file.type.startsWith('image/')) {
            showErrorToast(
                t('profile.avatarUploadError', 'Please upload an image file')
            );
            return;
        }

        if (file.size > 5 * 1024 * 1024) {
            showErrorToast(
                t('profile.avatarSizeError', 'Image must be smaller than 5MB')
            );
            return;
        }

        setAvatarFile(file);
        setRemoveAvatar(false);

        const reader = new FileReader();
        reader.onloadend = () => {
            setAvatarPreview(reader.result as string);
        };
        reader.readAsDataURL(file);
    };

    const handleAvatarRemove = async () => {
        try {
            await deleteAvatar();

            setAvatarFile(null);
            setAvatarPreview(null);
            setRemoveAvatar(false);
            setFormData((prev) => ({ ...prev, avatar_image: '' }));

            if (profile) {
                setProfile({ ...profile, avatar_image: null });
            }

            showSuccessToast(plannerText('Avatar removed successfully'));
        } catch (error) {
            showErrorToast(
                (error as Error).message ||
                    plannerText('Failed to remove avatar')
            );
        }
    };

    const uploadAvatar = async (file: File): Promise<string> => {
        const formData = new FormData();
        formData.append('avatar', file);

        const response = await fetch(getApiPath('profile/avatar'), {
            method: 'POST',
            credentials: 'include',
            headers: {
                'x-csrf-token': await getCsrfToken(),
            },
            body: formData,
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(
                error.error || plannerText('Failed to upload avatar')
            );
        }

        const data = await response.json();
        return data.avatar_image;
    };

    const deleteAvatar = async (): Promise<void> => {
        const response = await fetch(getApiPath('profile/avatar'), {
            method: 'DELETE',
            credentials: 'include',
            headers: {
                'x-csrf-token': await getCsrfToken(),
            },
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(
                error.error || plannerText('Failed to remove avatar')
            );
        }
    };

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        if (!usesPreferencesForm) return;

        const hasPassword = profile?.has_password ?? false;
        const isPasswordChange = hasPassword
            ? formData.currentPassword ||
              formData.newPassword ||
              formData.confirmPassword
            : formData.newPassword || formData.confirmPassword;

        if (isPasswordChange) {
            const passwordValidation = validatePasswordForm();
            if (!passwordValidation.valid) {
                showErrorToast(Object.values(passwordValidation.errors)[0]);
                return;
            }
        }

        try {
            if (formData.timezone !== profile?.timezone) {
                showErrorToast(
                    t(
                        'planner.profileTimezone',
                        'Change timezone in Planning using the preview.'
                    )
                );
                return;
            }
            const dataToSend = { ...formData };
            if (!isPasswordChange) {
                delete dataToSend.currentPassword;
                delete dataToSend.newPassword;
                delete dataToSend.confirmPassword;
            }
            // 'system' is not a valid value for the appearance DB column — the preference
            // is stored in ui_settings.appearance.theme instead.
            if (dataToSend.appearance === 'system') {
                delete dataToSend.appearance;
            }

            // Planner rules/timezone have their own preview/apply editor.
            // General preferences use a closed path which cannot overwrite them.
            const preferences = Object.fromEntries(
                [
                    'name',
                    'surname',
                    'language',
                    'appearance',
                    'first_day_of_week',
                    'keyboard_shortcuts',
                ]
                    .filter((key) => key in dataToSend)
                    .map((key) => [
                        key,
                        (dataToSend as unknown as Record<string, unknown>)[key],
                    ])
            );
            const timer = dataToSend.features?.pomodoro_enabled;
            if (
                typeof timer === 'boolean' &&
                timer !== profile?.features?.pomodoro_enabled
            ) {
                preferences.features = { pomodoro_enabled: timer };
            }
            if (dataToSend.ui_settings) {
                const { life_planner: _planner, ...ordinary } =
                    dataToSend.ui_settings;
                void _planner; // Planner settings use their own reviewed update.
                preferences.ui_settings = ordinary;
            }
            const response = await fetch(getApiPath('profile/preferences'), {
                method: 'PATCH',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    'x-csrf-token': await getCsrfToken(),
                    Accept: 'application/json',
                },
                body: JSON.stringify(preferences),
            });

            if (!response.ok) {
                const data = await response.json();
                throw new Error(
                    data.error || plannerText('Failed to update profile.')
                );
            }

            const updatedProfile: Profile = await response.json();
            if (isPasswordChange) {
                const passwordResponse = await fetch(
                    getApiPath('profile/change-password'),
                    {
                        method: 'POST',
                        credentials: 'include',
                        headers: {
                            'Content-Type': 'application/json',
                            'x-csrf-token': await getCsrfToken(),
                        },
                        body: JSON.stringify({
                            currentPassword: formData.currentPassword,
                            newPassword: formData.newPassword,
                        }),
                    }
                );
                if (!passwordResponse.ok)
                    throw new Error(t('errors.somethingWentWrong'));
            }

            if (avatarFile) {
                const avatarUrl = await uploadAvatar(avatarFile);
                updatedProfile.avatar_image = avatarUrl;
                setAvatarFile(null);
                setAvatarPreview(null);
            }
            // Avatar removal is now handled immediately by handleAvatarRemove
            // No need to handle it here anymore

            // Update timezone for date formatting
            if (updatedProfile.timezone) {
                setUserTimezone(updatedProfile.timezone);
            }

            setProfile(updatedProfile);

            setFormData((prev) => ({
                ...prev,
                appearance:
                    updatedProfile.appearance || prev.appearance || 'light',
                language: updatedProfile.language || prev.language || 'en',
                timezone: updatedProfile.timezone || prev.timezone || 'UTC',
                avatar_image:
                    updatedProfile.avatar_image !== undefined
                        ? updatedProfile.avatar_image
                        : prev.avatar_image || '',
                features: {
                    ...prev.features,
                    ...updatedProfile.features,
                },
                ui_settings: {
                    ...(prev.ui_settings || {}),
                    ...(updatedProfile.ui_settings || {}),
                    appearance: {
                        ...(prev.ui_settings?.appearance || {}),
                        ...(updatedProfile.ui_settings?.appearance || {}),
                    },
                },
            }));

            if (setAppearance && updatedProfile.appearance) {
                setAppearance(updatedProfile.appearance);
            } else if (
                updatedProfile.appearance !== (isDarkMode ? 'dark' : 'light') &&
                toggleDarkMode
            ) {
                toggleDarkMode();
            }

            if (updatedProfile.language !== i18n.language) {
                await handleLanguageChange(updatedProfile.language);
            }

            if (updatedProfile.features?.pomodoro_enabled !== undefined) {
                window.dispatchEvent(
                    new CustomEvent('pomodoroSettingChanged', {
                        detail: {
                            enabled: updatedProfile.features.pomodoro_enabled,
                        },
                    })
                );
            }

            if (
                updatedProfile.ui_settings?.appearance?.showTaskContextMenu !==
                undefined
            ) {
                useStore
                    .getState()
                    .userSettingsStore.setShowTaskContextMenu(
                        Boolean(
                            updatedProfile.ui_settings.appearance
                                .showTaskContextMenu
                        )
                    );
            }

            if (isPasswordChange) {
                setFormData((prev) => ({
                    ...prev,
                    currentPassword: '',
                    newPassword: '',
                    confirmPassword: '',
                }));
            }

            const successMessage = isPasswordChange
                ? t(
                      'profile.passwordChangeSuccess',
                      'Password changed successfully!'
                  )
                : t('profile.successMessage', 'Profile updated successfully!');
            showSuccessToast(successMessage);

            if (avatarFile || removeAvatar) {
                setTimeout(() => {
                    window.location.reload();
                }, 1000);
            }
        } catch (err) {
            showErrorToast((err as Error).message);
        }
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center h-screen bg-gray-100 dark:bg-gray-900">
                <div className="text-xl font-semibold text-gray-700 dark:text-gray-200">
                    {t('common.loading')}
                </div>
            </div>
        );
    }

    return (
        <>
            <div
                className="lp-preferences lp-profile-page"
                key={`profile-settings-${updateKey}`}
            >
                <h2 className="lp-pref-title" id="lp-profile-title">
                    {t('profile.title')}
                </h2>

                <div className="lp-profile-grid">
                    {/* Left Sidebar */}
                    <aside className="lp-profile-sections">
                        <div>
                            <TabsNav
                                tabs={tabs}
                                activeTab={activeTab}
                                onChange={selectTab}
                            />
                        </div>
                    </aside>

                    {/* Main Content */}
                    <div className="lp-profile-content">
                        <div>
                            <form
                                onSubmit={handleSubmit}
                                className="lp-profile-form"
                            >
                                <GeneralTab
                                    isActive={activeTab === 'general'}
                                    formData={formData}
                                    onChange={handleChange}
                                    onLanguageChange={(languageCode) => {
                                        const localeFirstDay =
                                            getLocaleFirstDayOfWeek(
                                                languageCode
                                            );
                                        setFormData((prev) => ({
                                            ...prev,
                                            language: languageCode,
                                            first_day_of_week: localeFirstDay,
                                        }));
                                    }}
                                    onFirstDayChange={(value) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            first_day_of_week: value,
                                        }))
                                    }
                                    avatarPreview={avatarPreview}
                                    onAvatarSelect={handleAvatarSelect}
                                    onAvatarRemove={handleAvatarRemove}
                                />

                                <AppearanceTab
                                    isActive={activeTab === 'appearance'}
                                    formData={formData}
                                    onAppearanceChange={(appearance) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            appearance,
                                            ui_settings: {
                                                ...(prev.ui_settings || {}),
                                                appearance: {
                                                    ...(prev.ui_settings
                                                        ?.appearance || {}),
                                                    theme: appearance,
                                                },
                                            },
                                        }))
                                    }
                                    onTogglePomodoro={() =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            features: {
                                                ...prev.features,
                                                pomodoro_enabled: !(
                                                    prev.features
                                                        ?.pomodoro_enabled ??
                                                    true
                                                ),
                                            },
                                        }))
                                    }
                                    showTaskContextMenu={Boolean(
                                        formData.ui_settings?.appearance
                                            ?.showTaskContextMenu
                                    )}
                                    onToggleTaskContextMenu={() =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            ui_settings: {
                                                ...(prev.ui_settings || {}),
                                                appearance: {
                                                    ...(prev.ui_settings
                                                        ?.appearance || {}),
                                                    showTaskContextMenu:
                                                        !prev.ui_settings
                                                            ?.appearance
                                                            ?.showTaskContextMenu,
                                                },
                                            },
                                        }))
                                    }
                                />

                                <SecurityTab
                                    isActive={activeTab === 'security'}
                                    hasPassword={profile?.has_password ?? false}
                                    formData={formData}
                                    showCurrentPassword={showCurrentPassword}
                                    showNewPassword={showNewPassword}
                                    showConfirmPassword={showConfirmPassword}
                                    onChange={handleChange}
                                    onToggleCurrentPassword={() =>
                                        setShowCurrentPassword((prev) => !prev)
                                    }
                                    onToggleNewPassword={() =>
                                        setShowNewPassword((prev) => !prev)
                                    }
                                    onToggleConfirmPassword={() =>
                                        setShowConfirmPassword((prev) => !prev)
                                    }
                                />

                                {activeTab === 'api-keys' &&
                                    !sameCredentialOwner() && (
                                        <p role="alert">
                                            {plannerText(
                                                'Owner session changed. Reopen Profile.'
                                            )}
                                        </p>
                                    )}
                                <ApiKeysTab
                                    isActive={
                                        activeTab === 'api-keys' &&
                                        sameCredentialOwner()
                                    }
                                    apiKeys={apiKeys}
                                    apiKeysLoading={apiKeysLoading}
                                    revokeInFlightId={revokeInFlightId}
                                    onRevokeApiKey={handleRevokeApiKey}
                                    getApiKeyStatus={getApiKeyStatus}
                                    formatDateTime={formatDateTime}
                                />
                                <LifePlannerAccessTab
                                    isActive={
                                        activeTab === 'life-planner-access'
                                    }
                                />

                                <LifePlannerPlanningTab
                                    isActive={activeTab === 'life-planner'}
                                />
                                <LifePlannerNotificationsTab
                                    isActive={
                                        activeTab ===
                                        'life-planner-notifications'
                                    }
                                />

                                <KeyboardShortcutsTab
                                    isActive={
                                        activeTab === 'keyboard-shortcuts'
                                    }
                                    config={formData.keyboard_shortcuts}
                                    onChange={(config) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            keyboard_shortcuts: config,
                                        }))
                                    }
                                />

                                {usesPreferencesForm && (
                                    <div className="lp-profile-submit">
                                        <button
                                            type="submit"
                                            className="lp-pref-primary"
                                        >
                                            <CheckIcon className="w-5 h-5" />
                                            <span>
                                                {t(
                                                    'profile.saveChanges',
                                                    'Save Changes'
                                                )}
                                            </span>
                                        </button>
                                    </div>
                                )}
                            </form>
                        </div>
                    </div>
                </div>
            </div>
        </>
    );
};

export default ProfileSettings;

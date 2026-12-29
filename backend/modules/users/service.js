'use strict';

const FEATURE_KEYS = [
    'task_intelligence_enabled',
    'auto_suggest_next_actions_enabled',
    'productivity_assistant_enabled',
    'next_task_suggestion_enabled',
    'ai_assistant_enabled',
    'pomodoro_enabled',
    'eisenhower_enabled',
    'kanban_enabled',
    'habits_enabled',
    'calendar_enabled',
    'templates_enabled',
];

function sanitizeFeatures(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const result = {};
    const toBool = (v) =>
        v === 'false' || v === '0' || v === 0 || v === false
            ? false
            : Boolean(v);
    for (const key of FEATURE_KEYS) {
        if (key in raw) result[key] = toBool(raw[key]);
    }
    return result;
}

const usersRepository = require('./repository');
const {
    validateFirstDayOfWeek,
    validatePassword,
    validateFrequency,
    validateApiKeyId,
    validateApiKeyName,
    validateExpiresAt,
    validateSidebarSettings,
} = require('./validation');
const { NotFoundError, ValidationError } = require('../../shared/errors');
const { User } = require('../../models');
const {
    createApiToken,
    revokeApiToken,
    deleteApiToken,
    serializeApiToken,
    listLegacyApiTokens,
    revokeLegacyApiTokenConditionally,
} = require('./apiTokenService');
const taskSummaryService = require('../tasks/taskSummaryService');
const { logError } = require('../../services/logService');
const fs = require('fs').promises;
const path = require('path');
const { getConfig } = require('../../config/config');

const config = getConfig();

function plainObject(value) {
    return value && Object.getPrototypeOf(value) === Object.prototype;
}

function parsedUiSettings(value) {
    if (plainObject(value)) return value;
    if (typeof value !== 'string') return {};
    try {
        const parsed = JSON.parse(value);
        return plainObject(parsed) ? parsed : {};
    } catch (_error) {
        return {};
    }
}

function assertNoLegacyPlannerUiSettings(data) {
    const input = plainObject(data) ? data : {};
    if (Object.hasOwn(input, 'life_planner')) {
        assertLifePlannerCapabilityAllowed('profile.planner_fields.overwrite');
    }
}

function mergeNonPlannerUiSettings(currentValue, patch) {
    if (!plainObject(patch))
        throw new ValidationError('Invalid UI settings', 'ui_settings');
    const current = parsedUiSettings(currentValue);
    const next = { ...current, ...patch };
    if (plainObject(patch.project)) {
        next.project = {
            ...(current.project || {}),
            ...patch.project,
            details: {
                ...(current.project?.details || {}),
                ...(patch.project.details || {}),
            },
        };
    }
    if (plainObject(patch.appearance))
        next.appearance = {
            ...(current.appearance || {}),
            ...patch.appearance,
        };
    if (Object.hasOwn(current, 'life_planner'))
        next.life_planner = structuredClone(current.life_planner);
    else delete next.life_planner;
    return next;
}

async function safeDeleteFile(filePath) {
    if (!filePath) return;

    const uploadDir = path.resolve(config.uploadPath);
    const resolvedPath = path.resolve(filePath);
    const relativePath = path.relative(uploadDir, resolvedPath);

    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        logError('Attempt to delete file outside upload directory:', filePath);
        return;
    }

    await fs.unlink(resolvedPath).catch(() => {});
}

class UsersService {
    /**
     * List all users with roles.
     */
    async listUsers() {
        const users = await usersRepository.findAllBasic();
        const roles = await usersRepository.findAllRoles();
        const userIdToRole = new Map(roles.map((r) => [r.user_id, r.is_admin]));

        return users.map((u) => ({
            id: u.id,
            email: u.email,
            name: u.name,
            surname: u.surname,
            role: userIdToRole.get(u.id) ? 'admin' : 'user',
        }));
    }

    /**
     * Get user profile.
     */
    async getProfile(userId) {
        const user = await usersRepository.findProfileById(userId);
        if (!user) {
            throw new NotFoundError('Profile not found.');
        }

        if (user.features && typeof user.features === 'string') {
            try {
                user.features = JSON.parse(user.features);
            } catch (error) {
                logError('Error parsing features:', error);
                user.features = null;
            }
        }
        user.features = sanitizeFeatures(user.features);
        if (user.today_settings && typeof user.today_settings === 'string') {
            try {
                user.today_settings = JSON.parse(user.today_settings);
            } catch (error) {
                logError('Error parsing today_settings:', error);
                user.today_settings = null;
            }
        }
        if (user.ui_settings && typeof user.ui_settings === 'string') {
            try {
                user.ui_settings = JSON.parse(user.ui_settings);
            } catch (error) {
                logError('Error parsing ui_settings:', error);
                user.ui_settings = null;
            }
        }

        const profile = user.toJSON();
        profile.has_password = !!user.password_digest;
        delete profile.password_digest;
        return profile;
    }

    /**
     * Update user profile.
     */
    async updateProfile(userId, data) {
        const user = await usersRepository.findByIdWithPassword(userId);
        if (!user) {
            throw new NotFoundError('Profile not found.');
        }

        const {
            name,
            surname,
            appearance,
            language,
            timezone,
            first_day_of_week,
            avatar_image,
            telegram_bot_token,
            telegram_allowed_users,
            features,
            task_summary_enabled,
            task_summary_frequency,
            ui_settings,
            notification_preferences,
            keyboard_shortcuts,
            ai_profile,
            currentPassword,
            newPassword,
        } = data;

        const allowedUpdates = {};
        if (name !== undefined) allowedUpdates.name = name;
        if (surname !== undefined) allowedUpdates.surname = surname;
        if (appearance !== undefined) allowedUpdates.appearance = appearance;
        if (language !== undefined) allowedUpdates.language = language;
        if (timezone !== undefined) allowedUpdates.timezone = timezone;
        if (first_day_of_week !== undefined) {
            validateFirstDayOfWeek(first_day_of_week);
            allowedUpdates.first_day_of_week = first_day_of_week;
        }
        if (avatar_image !== undefined)
            allowedUpdates.avatar_image = avatar_image;
        if (telegram_bot_token !== undefined)
            allowedUpdates.telegram_bot_token = telegram_bot_token;
        if (telegram_allowed_users !== undefined)
            allowedUpdates.telegram_allowed_users = telegram_allowed_users;
        if (features !== undefined) {
            let currentFeatures = user.features;
            if (typeof currentFeatures === 'string') {
                try {
                    currentFeatures = JSON.parse(currentFeatures);
                } catch {
                    currentFeatures = {};
                }
            }
            allowedUpdates.features = {
                ...sanitizeFeatures(currentFeatures),
                ...sanitizeFeatures(features),
            };
        }
        if (task_summary_enabled !== undefined)
            allowedUpdates.task_summary_enabled = task_summary_enabled;
        if (task_summary_frequency !== undefined)
            allowedUpdates.task_summary_frequency = task_summary_frequency;
        if (ui_settings !== undefined) {
            allowedUpdates.ui_settings = config.lifePlannerEnabled
                ? mergeNonPlannerUiSettings(user.ui_settings, ui_settings)
                : ui_settings;
        }
        if (notification_preferences !== undefined)
            allowedUpdates.notification_preferences = notification_preferences;
        if (keyboard_shortcuts !== undefined)
            allowedUpdates.keyboard_shortcuts = keyboard_shortcuts;
        if (ai_profile !== undefined)
            allowedUpdates.ai_profile = ai_profile || null;

        // Handle password change/set if provided
        if (newPassword) {
            validatePassword(newPassword, 'newPassword');

            if (user.password_digest) {
                if (!currentPassword) {
                    throw new ValidationError(
                        'Current password is required',
                        'currentPassword'
                    );
                }
                const isValidPassword = await User.checkPassword(
                    currentPassword,
                    user.password_digest
                );
                if (!isValidPassword) {
                    throw new ValidationError(
                        'Current password is incorrect',
                        'currentPassword'
                    );
                }
            }

            const hashedNewPassword = await User.hashPassword(newPassword);
            allowedUpdates.password_digest = hashedNewPassword;
        }

        await usersRepository.update(user, allowedUpdates);
        const updated = await usersRepository.findUpdatedProfile(user.id);
        if (updated) {
            if (typeof updated.features === 'string') {
                try {
                    updated.features = JSON.parse(updated.features);
                } catch {
                    updated.features = {};
                }
            }
            updated.features = sanitizeFeatures(updated.features);
            if (typeof updated.ui_settings === 'string') {
                try {
                    updated.ui_settings = JSON.parse(updated.ui_settings);
                } catch {
                    updated.ui_settings = null;
                }
            }
        }
        return updated;
    }

    /** Save ordinary preferences without entering the legacy planner writer. */
    async updatePreferences(userId, input) {
        const allowed = new Set([
            'name',
            'surname',
            'language',
            'appearance',
            'first_day_of_week',
            'features',
            'ui_settings',
            'notification_preferences',
            'keyboard_shortcuts',
            'ai_profile',
        ]);
        if (
            !input ||
            Object.getPrototypeOf(input) !== Object.prototype ||
            Object.keys(input).some((key) => !allowed.has(key))
        ) {
            throw new ValidationError(
                'Only ordinary profile preferences may be saved here.'
            );
        }
        for (const key of ['name', 'surname', 'ai_profile']) {
            if (
                input[key] !== undefined &&
                input[key] !== null &&
                (typeof input[key] !== 'string' || input[key].length > 20000)
            ) {
                throw new ValidationError('Invalid preference value', key);
            }
        }
        if (
            input.language !== undefined &&
            ![
                'en',
                'es',
                'el',
                'jp',
                'ua',
                'de',
                'it',
                'fr',
                'ru',
                'tr',
                'ko',
                'vi',
                'ar',
                'nl',
                'ro',
                'zh',
                'pt',
                'id',
                'no',
                'fi',
                'da',
                'sv',
                'pl',
                'bg',
                'sl',
            ].includes(input.language)
        ) {
            throw new ValidationError('Unsupported language', 'language');
        }
        if (
            input.appearance !== undefined &&
            !['light', 'dark'].includes(input.appearance)
        ) {
            throw new ValidationError('Invalid appearance', 'appearance');
        }
        if (input.ui_settings !== undefined) {
            assertNoLegacyPlannerUiSettings(input.ui_settings);
        }
        for (const key of [
            'features',
            'notification_preferences',
            'keyboard_shortcuts',
        ]) {
            if (
                input[key] !== undefined &&
                !(input[key] === null && key !== 'features') &&
                !plainObject(input[key])
            ) {
                throw new ValidationError('Invalid preference value', key);
            }
        }
        if (input.first_day_of_week !== undefined)
            validateFirstDayOfWeek(input.first_day_of_week);
        // Serialize read/merge/write with planner updates: a stale preference
        // snapshot must never replace a newer life_planner settings document.
        await User.sequelize.transaction(
            { type: 'IMMEDIATE' },
            async (transaction) => {
                const user = await User.findByPk(userId, { transaction });
                if (!user) throw new NotFoundError('Profile not found.');
                const updates = { ...input };
                if (input.ui_settings !== undefined)
                    updates.ui_settings = mergeNonPlannerUiSettings(
                        user.ui_settings,
                        input.ui_settings
                    );
                if (input.features !== undefined)
                    updates.features = {
                        ...sanitizeFeatures(parsedUiSettings(user.features)),
                        ...sanitizeFeatures(input.features),
                    };
                await user.update(updates, { transaction });
            }
        );
        return this.getProfile(userId);
    }

    /**
     * Upload avatar.
     */
    async uploadAvatar(userId, file) {
        if (!file) {
            throw new ValidationError('No file uploaded');
        }

        const user = await usersRepository.findById(userId);
        if (!user) {
            await safeDeleteFile(file.path);
            throw new NotFoundError('User not found');
        }

        if (user.avatar_image) {
            const oldAvatarPath = path.join(
                __dirname,
                '../../uploads/avatars',
                path.basename(user.avatar_image)
            );
            await safeDeleteFile(oldAvatarPath);
        }

        const avatarUrl = `/uploads/avatars/${path.basename(file.path)}`;
        await usersRepository.update(user, { avatar_image: avatarUrl });

        return {
            success: true,
            avatar_image: avatarUrl,
            message: 'Avatar uploaded successfully',
        };
    }

    /**
     * Delete avatar.
     */
    async deleteAvatar(userId) {
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found');
        }

        if (user.avatar_image) {
            const avatarPath = path.join(
                __dirname,
                '../../uploads/avatars',
                path.basename(user.avatar_image)
            );
            await safeDeleteFile(avatarPath);
        }

        await usersRepository.update(user, { avatar_image: null });

        return { success: true, message: 'Avatar removed successfully' };
    }

    /**
     * Change password.
     */
    async changePassword(userId, currentPassword, newPassword) {
        if (!newPassword) {
            throw new ValidationError('New password is required');
        }

        validatePassword(newPassword, 'newPassword');

        const user = await usersRepository.findByIdWithPassword(userId);
        if (!user) {
            throw new NotFoundError('User not found');
        }

        if (user.password_digest) {
            if (!currentPassword) {
                throw new ValidationError(
                    'Current password is required',
                    'currentPassword'
                );
            }
            const isValidPassword = await User.checkPassword(
                currentPassword,
                user.password_digest
            );
            if (!isValidPassword) {
                throw new ValidationError(
                    'Current password is incorrect',
                    'currentPassword'
                );
            }
        }

        const hashedNewPassword = await User.hashPassword(newPassword);
        await usersRepository.update(user, {
            password_digest: hashedNewPassword,
        });

        return { message: 'Password changed successfully' };
    }

    /**
     * List API keys.
     */
    async listApiKeys(userId, ownerUid = null) {
        if (config.lifePlannerEnabled) {
            return listLegacyApiTokens({ userId, ownerUid });
        }
        const tokens = await usersRepository.findApiTokens(userId);
        return tokens.map(serializeApiToken);
    }

    /**
     * Create API key.
     */
    async createApiKey(userId, name, expires_at) {
        assertLifePlannerCapabilityAllowed('api_token.general.create');
        const validatedName = validateApiKeyName(name);
        const expiresAtDate = validateExpiresAt(expires_at);

        const { rawToken, tokenRecord } = await createApiToken({
            userId,
            name: validatedName,
            expiresAt: expiresAtDate,
        });

        return {
            token: rawToken,
            apiKey: serializeApiToken(tokenRecord),
        };
    }

    /**
     * Revoke API key.
     */
    async revokeApiKey(
        userId,
        keyId,
        { ownerUid = null, expectedEtag = null } = {}
    ) {
        const tokenId = validateApiKeyId(keyId);
        if (config.lifePlannerEnabled) {
            const token = await revokeLegacyApiTokenConditionally({
                tokenId,
                userId,
                ownerUid,
                expectedEtag,
            });
            if (!token) throw new NotFoundError('API key not found.');
            return token;
        }
        const token = await revokeApiToken(tokenId, userId);
        if (!token) {
            throw new NotFoundError('API key not found.');
        }
        return serializeApiToken(token);
    }

    /**
     * Delete API key.
     */
    async deleteApiKey(userId, keyId) {
        assertLifePlannerCapabilityAllowed('api_token.general.delete');
        const tokenId = validateApiKeyId(keyId);
        const deleted = await deleteApiToken(tokenId, userId);
        if (!deleted) {
            throw new NotFoundError('API key not found.');
        }
        return null;
    }

    /**
     * Toggle task summary.
     */
    async toggleTaskSummary(userId) {
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        const enabled = !user.task_summary_enabled;
        await usersRepository.update(user, { task_summary_enabled: enabled });

        return {
            success: true,
            enabled,
            message: enabled
                ? 'Task summary notifications have been enabled.'
                : 'Task summary notifications have been disabled.',
        };
    }

    /**
     * Update task summary frequency.
     */
    async updateTaskSummaryFrequency(userId, frequency) {
        const validatedFrequency = validateFrequency(frequency);

        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        await usersRepository.update(user, {
            task_summary_frequency: validatedFrequency,
        });

        return {
            success: true,
            frequency: validatedFrequency,
            message: `Task summary frequency has been set to ${validatedFrequency}.`,
        };
    }

    /**
     * Send task summary now.
     */
    async sendTaskSummaryNow(userId) {
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        if (!user.telegram_bot_token || !user.telegram_chat_id) {
            throw new ValidationError(
                'Telegram bot is not properly configured.'
            );
        }

        const success = await taskSummaryService.sendSummaryToUser(user.id);

        if (!success) {
            throw new ValidationError('Failed to send message to Telegram.');
        }

        return {
            success: true,
            message: 'Task summary was sent to your Telegram.',
        };
    }

    /**
     * Get task summary status.
     */
    async getTaskSummaryStatus(userId) {
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        return {
            success: true,
            enabled: user.task_summary_enabled,
            frequency: user.task_summary_frequency,
            last_run: user.task_summary_last_run,
            next_run: user.task_summary_next_run,
        };
    }

    /**
     * Update today settings.
     */
    async updateTodaySettings(userId, data) {
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        const {
            showMetrics,
            projectShowMetrics,
            showProductivity,
            showNextTaskSuggestion,
            showDailyBrief,
            showAreaBalance,
            showActiveProjects,
            showSuggestions,
            showDueToday,
            showCompleted,
            showDailyQuote,
        } = data;

        const todaySettings = {
            projectShowMetrics:
                projectShowMetrics !== undefined
                    ? projectShowMetrics
                    : (user.today_settings?.projectShowMetrics ?? true),
            showMetrics:
                showMetrics !== undefined
                    ? showMetrics
                    : user.today_settings?.showMetrics || false,
            showAreaBalance:
                showAreaBalance !== undefined
                    ? showAreaBalance
                    : (user.today_settings?.showAreaBalance ?? true),
            showActiveProjects:
                showActiveProjects !== undefined
                    ? showActiveProjects
                    : (user.today_settings?.showActiveProjects ?? true),
            showProductivity:
                showProductivity !== undefined
                    ? showProductivity
                    : user.today_settings?.showProductivity || false,
            showNextTaskSuggestion:
                showNextTaskSuggestion !== undefined
                    ? showNextTaskSuggestion
                    : user.today_settings?.showNextTaskSuggestion || false,
            showDailyBrief:
                showDailyBrief !== undefined
                    ? showDailyBrief
                    : user.today_settings?.showDailyBrief || false,
            showSuggestions:
                showSuggestions !== undefined
                    ? showSuggestions
                    : user.today_settings?.showSuggestions || false,
            showDueToday:
                showDueToday !== undefined
                    ? showDueToday
                    : user.today_settings?.showDueToday || true,
            showCompleted:
                showCompleted !== undefined
                    ? showCompleted
                    : user.today_settings?.showCompleted || true,
            showProgressBar: true,
            showDailyQuote:
                showDailyQuote !== undefined
                    ? showDailyQuote
                    : user.today_settings?.showDailyQuote || true,
        };

        const profileUpdates = { today_settings: todaySettings };
        if (
            showProductivity !== undefined ||
            showNextTaskSuggestion !== undefined
        ) {
            let currentFeatures = user.features;
            if (typeof currentFeatures === 'string') {
                try {
                    currentFeatures = JSON.parse(currentFeatures);
                } catch {
                    currentFeatures = {};
                }
            }
            const featureUpdates = {};
            if (showProductivity !== undefined) {
                featureUpdates.productivity_assistant_enabled =
                    showProductivity;
            }
            if (showNextTaskSuggestion !== undefined) {
                featureUpdates.next_task_suggestion_enabled =
                    showNextTaskSuggestion;
            }
            profileUpdates.features = {
                ...sanitizeFeatures(currentFeatures),
                ...featureUpdates,
            };
        }

        await usersRepository.update(user, profileUpdates);

        return { success: true, today_settings: todaySettings };
    }

    /**
     * Update sidebar settings.
     */
    async updateSidebarSettings(userId, data) {
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        const { pinnedViewsOrder } = validateSidebarSettings(data);
        const sidebarSettings = { pinnedViewsOrder };

        await usersRepository.update(user, {
            sidebar_settings: sidebarSettings,
        });

        return { success: true, sidebar_settings: sidebarSettings };
    }

    /**
     * Update UI settings.
     */
    async updateUiSettings(userId, data) {
        assertNoLegacyPlannerUiSettings(data);
        const user = await usersRepository.findById(userId);
        if (!user) {
            throw new NotFoundError('User not found.');
        }

        const { project, appearance } = data;

        const currentSettings =
            user.ui_settings && typeof user.ui_settings === 'object'
                ? user.ui_settings
                : { project: { details: {} } };

        const newSettings = {
            ...currentSettings,
            project: {
                ...(currentSettings.project || {}),
                ...(project || {}),
                details: {
                    ...((currentSettings.project &&
                        currentSettings.project.details) ||
                        {}),
                    ...((project && project.details) || {}),
                },
            },
        };

        if (appearance !== undefined) {
            newSettings.appearance = {
                ...(currentSettings.appearance || {}),
                ...appearance,
            };
        }

        await usersRepository.update(user, { ui_settings: newSettings });

        return { success: true, ui_settings: newSettings };
    }
}

const {
    assertLifePlannerCapabilityAllowed,
    installLifePlannerMethodGuards,
} = require('../planner/legacyWriteGate');

module.exports = installLifePlannerMethodGuards(new UsersService(), {
    updateProfile: 'profile.planner_fields.overwrite',
    updateTodaySettings: 'profile.planner_fields.overwrite',
    updateSidebarSettings: 'profile.planner_fields.overwrite',
    createApiKey: 'api_token.general.create',
    deleteApiKey: 'api_token.general.delete',
});

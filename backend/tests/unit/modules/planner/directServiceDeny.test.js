'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const cron = require('node-cron');
const models = require('../../../../models');
const { getConfig } = require('../../../../config/config');
const systemTags = require('../../../../modules/tags/systemTags');
const {
    getLifePlannerGuardManifest,
} = require('../../../../modules/planner/legacyWriteGate');

const guardedModules = [
    [
        'auth',
        require('../../../../modules/auth/service'),
        {
            getRegistrationStatus: 'auth.register',
            register: 'auth.register',
            verifyEmail: 'auth.register',
        },
    ],
    [
        'registration',
        require('../../../../modules/auth/registrationService'),
        {
            isRegistrationEnabled: 'auth.register',
            createUnverifiedUser: 'auth.register',
            setRegistrationEnabled: 'admin.registration.toggle',
            verifyUserEmail: 'auth.register',
            sendVerificationEmail: 'auth.register',
            cleanupExpiredTokens: 'scheduler.baseline',
        },
    ],
    [
        'task-builders',
        require('../../../../modules/tasks/core/builders'),
        {
            buildTaskAttributes: 'task.legacy_create',
            buildUpdateAttributes: 'task.legacy_update',
        },
    ],
    [
        'task-parent-child',
        require('../../../../modules/tasks/operations/parent-child'),
        {
            checkAndUpdateParentTaskCompletion: 'task.parent_status_cascade',
            undoneParentTaskIfNeeded: 'task.parent_status_cascade',
            completeAllSubtasks: 'task.parent_status_cascade',
            undoneAllSubtasks: 'task.parent_status_cascade',
            cancelAllSubtasks: 'task.parent_status_cascade',
            uncancelAllSubtasks: 'task.parent_status_cascade',
            handleParentChildOnStatusChange: 'task.parent_status_cascade',
        },
    ],
    [
        'task-subtasks',
        require('../../../../modules/tasks/operations/subtasks'),
        {
            createSubtasks: 'task.subtasks.replace',
            updateSubtasks: 'task.subtasks.replace',
        },
    ],
    [
        'task-tags',
        require('../../../../modules/tasks/operations/tags'),
        { updateTaskTags: 'task.tags.replace' },
    ],
    [
        'task-recurring',
        require('../../../../modules/tasks/operations/recurring'),
        { handleRecurrenceUpdate: 'task.legacy_update' },
    ],
    [
        'task-change-logging',
        require('../../../../modules/tasks/utils/logging'),
        { logTaskChanges: 'task.legacy_update' },
    ],
    [
        'task-event-legacy-aliases',
        require('../../../../modules/tasks/taskEventService'),
        {
            logTaskCreated: 'task.legacy_create',
            logStatusChange: 'task.legacy_update',
            logPriorityChange: 'task.legacy_update',
            logDueDateChange: 'task.legacy_update',
            logProjectChange: 'task.legacy_update',
            logNameChange: 'task.legacy_update',
            logDescriptionChange: 'task.legacy_update',
            logTaskUpdate: 'task.legacy_update',
        },
    ],
    [
        'task-attachment-utils',
        require('../../../../utils/attachment-utils'),
        {
            deleteFileFromDisk: 'task.attachment.delete',
            deleteAttachmentFiles: 'task.attachment.delete',
            ensureUploadDir: 'task.attachment.upload',
        },
    ],
    [
        'projects',
        require('../../../../modules/projects/service'),
        {
            create: 'project.create',
            update: 'project.update',
            delete: 'project.purge',
            updateProjectTags: 'project.update',
        },
    ],
    [
        'due-project-service',
        require('../../../../modules/projects/dueProjectService'),
        { checkDueProjects: 'scheduler.baseline' },
    ],
    [
        'goals',
        require('../../../../modules/goals/service'),
        {
            create: 'goal.create',
            update: 'goal.update',
            delete: 'goal.purge',
        },
    ],
    [
        'areas',
        require('../../../../modules/areas/service'),
        {
            create: 'area.create',
            update: 'area.update',
            delete: 'area.purge',
        },
    ],
    [
        'tags',
        require('../../../../modules/tags/service'),
        {
            create: 'tag.create',
            update: 'tag.update',
            delete: 'tag.delete',
        },
    ],
    [
        'system-tags',
        require('../../../../modules/tags/systemTags'),
        { seedSystemTagsForUser: 'tag.create' },
    ],
    [
        'notes',
        require('../../../../modules/notes/service'),
        {
            update: 'note.update_without_planner_cas',
            delete: 'note.delete',
        },
    ],
    [
        'users',
        require('../../../../modules/users/service'),
        {
            updateProfile: 'profile.planner_fields.overwrite',
            updateTodaySettings: 'profile.planner_fields.overwrite',
            updateSidebarSettings: 'profile.planner_fields.overwrite',
            createApiKey: 'api_token.general.create',
            deleteApiKey: 'api_token.general.delete',
        },
    ],
    [
        'legacy-user-service',
        require('../../../../modules/users/userService'),
        { createOrUpdateUser: 'admin.user.create' },
    ],
    [
        'api-tokens',
        require('../../../../modules/users/apiTokenService'),
        {
            createApiToken: 'api_token.general.create',
            revokeApiToken: 'api_token.general.delete',
            deleteApiToken: 'api_token.general.delete',
        },
    ],
    [
        'backup',
        require('../../../../modules/backup/service'),
        {
            exportData: 'backup.json',
            importData: 'backup.json',
            validateBackup: 'backup.json',
            listBackups: 'backup.json',
            downloadBackup: 'backup.json',
            restoreBackup: 'backup.json',
            deleteBackup: 'backup.json',
        },
    ],
    [
        'backup-low-level',
        require('../../../../services/backupService'),
        {
            exportUserData: 'backup.json',
            importUserData: 'backup.json',
            saveBackup: 'backup.json',
            listBackups: 'backup.json',
            getBackup: 'backup.json',
            deleteBackup: 'backup.json',
            getBackupsDirectory: 'backup.json',
        },
    ],
    [
        'caldav-scheduler',
        require('../../../../modules/caldav/services/sync-scheduler'),
        {
            initialize: 'caldav.scheduler',
            syncAllDueCalendars: 'caldav.use',
            _syncCalendar: 'caldav.use',
            syncCalendarById: 'caldav.use',
            syncUserCalendars: 'caldav.use',
        },
    ],
    [
        'caldav-engine',
        require('../../../../modules/caldav/sync/sync-engine'),
        {
            syncCalendar: 'caldav.use',
            syncAllCalendars: 'caldav.use',
            getSyncStatus: 'caldav.use',
        },
    ],
    [
        'caldav-webdav',
        require('../../../../modules/caldav/webdav/task-handlers'),
        {
            handleGetTask: 'caldav.use',
            handlePutTask: 'caldav.use',
            handleDeleteTask: 'caldav.use',
        },
    ],
    [
        'caldav-calendar-controller',
        require('../../../../modules/caldav/api/calendar-controller'),
        {
            listCalendars: 'caldav.use',
            getCalendar: 'caldav.use',
            createCalendar: 'caldav.use',
            updateCalendar: 'caldav.use',
            deleteCalendar: 'caldav.use',
        },
    ],
    [
        'caldav-remote-calendar-controller',
        require('../../../../modules/caldav/api/remote-calendar-controller'),
        {
            listRemoteCalendars: 'caldav.use',
            getRemoteCalendar: 'caldav.use',
            createRemoteCalendar: 'caldav.use',
            updateRemoteCalendar: 'caldav.use',
            deleteRemoteCalendar: 'caldav.use',
            testConnection: 'caldav.use',
        },
    ],
    [
        'caldav-sync-controller',
        require('../../../../modules/caldav/api/sync-controller'),
        {
            syncCalendar: 'caldav.use',
            syncAllCalendars: 'caldav.use',
            getSyncStatus: 'caldav.use',
            listConflicts: 'caldav.use',
            getConflict: 'caldav.use',
            resolveConflict: 'caldav.use',
            getSchedulerStatus: 'caldav.use',
        },
    ],
    [
        'caldav-protocol-discovery',
        require('../../../../modules/caldav/protocol/discovery'),
        {
            handleWellKnown: 'caldav.use',
            handleRootPropfind: 'caldav.use',
            handlePrincipalPropfind: 'caldav.use',
        },
    ],
    [
        'caldav-protocol-capabilities',
        require('../../../../modules/caldav/protocol/capabilities'),
        { handleOptions: 'caldav.use' },
    ],
    [
        'caldav-task-deletion',
        require('../../../../modules/caldav/services/task-deletion-service'),
        { deleteTaskFromRemotes: 'caldav.use' },
    ],
    [
        'caldav-encryption',
        require('../../../../modules/caldav/services/encryption-service'),
        {
            encrypt: 'caldav.use',
            decrypt: 'caldav.use',
        },
    ],
    [
        'caldav-push-phase',
        require('../../../../modules/caldav/sync/push-phase').prototype,
        {
            execute: 'caldav.use',
            _findLocalChanges: 'caldav.use',
            _pushTaskToRemote: 'caldav.use',
            deleteTaskFromRemote: 'caldav.use',
        },
    ],
    [
        'caldav-pull-phase',
        require('../../../../modules/caldav/sync/pull-phase').prototype,
        {
            execute: 'caldav.use',
            _fetchChangesFromRemote: 'caldav.use',
            _parseReportResponse: 'caldav.use',
            _fetchTaskData: 'caldav.use',
        },
    ],
    [
        'caldav-merge-phase',
        require('../../../../modules/caldav/sync/merge-phase').prototype,
        {
            execute: 'caldav.use',
            _handleDeletion: 'caldav.use',
            _handleCreateOrUpdate: 'caldav.use',
            _createNewTask: 'caldav.use',
            _updateTaskFromRemote: 'caldav.use',
            _handleConflict: 'caldav.use',
            getConflicts: 'caldav.use',
            resolveConflict: 'caldav.use',
        },
    ],
    [
        'caldav-propfind',
        require('../../../../modules/caldav/webdav/propfind'),
        { handlePropfind: 'caldav.use' },
    ],
    [
        'caldav-report',
        require('../../../../modules/caldav/webdav/report'),
        { handleReport: 'caldav.use' },
    ],
    [
        'caldav-projects',
        require('../../../../modules/caldav/webdav/projects'),
        {
            handleCalendarHomePropfind: 'caldav.use',
            handleProjectPropfind: 'caldav.use',
            handleProjectReport: 'caldav.use',
            resolveProjectIdForPut: 'caldav.use',
        },
    ],
    [
        'templates',
        require('../../../../modules/templates/service'),
        {
            create: 'template.create',
            saveProjectAsTemplate: 'template.save_project',
            cloneTemplate: 'template.clone',
            _copyTasksToProject: 'template.clone',
            update: 'template.update',
            delete: 'template.delete',
            installMarketplaceTemplate: 'template.marketplace_install',
        },
    ],
    [
        'habits',
        require('../../../../modules/habits/service'),
        {
            create: 'habit.create',
            update: 'habit.update',
            delete: 'habit.delete',
            logCompletion: 'habit.completion.create',
            deleteCompletion: 'habit.completion.delete',
        },
    ],
    [
        'habit-low-level',
        require('../../../../modules/habits/habitService'),
        { logCompletion: 'habit.completion.create' },
    ],
    [
        'mcp-http',
        require('../../../../modules/mcp/httpTransport'),
        { handleMcpHttpRequest: 'mcp.default' },
    ],
    [
        'mcp-controller',
        require('../../../../modules/mcp/controller'),
        {
            getMcpConfig: 'mcp.default',
            getMcpStatus: 'mcp.default',
            listMcpTools: 'mcp.default',
            handleMcpMessage: 'mcp.default',
        },
    ],
    [
        'mcp-middleware',
        require('../../../../modules/mcp/middleware'),
        { authenticateMcpRequest: 'mcp.default' },
    ],
    [
        'mcp-tool-registry',
        require('../../../../modules/mcp/toolRegistry'),
        { registerAllTools: 'mcp.default' },
    ],
    [
        'mcp-area-tools',
        require('../../../../modules/mcp/tools/areaTools'),
        { registerAreaTools: 'mcp.default' },
    ],
    [
        'mcp-goal-tools',
        require('../../../../modules/mcp/tools/goalTools'),
        { registerGoalTools: 'mcp.default' },
    ],
    [
        'mcp-habit-tools',
        require('../../../../modules/mcp/tools/habitTools'),
        { registerHabitTools: 'mcp.default' },
    ],
    [
        'mcp-inbox-tools',
        require('../../../../modules/mcp/tools/inboxTools'),
        { registerInboxTools: 'mcp.default' },
    ],
    [
        'mcp-misc-tools',
        require('../../../../modules/mcp/tools/miscTools'),
        { registerMiscTools: 'mcp.default' },
    ],
    [
        'mcp-note-tools',
        require('../../../../modules/mcp/tools/noteTools'),
        { registerNoteTools: 'mcp.default' },
    ],
    [
        'mcp-people-tools',
        require('../../../../modules/mcp/tools/peopleTools'),
        { registerPeopleTools: 'mcp.default' },
    ],
    [
        'mcp-project-tools',
        require('../../../../modules/mcp/tools/projectTools'),
        { registerProjectTools: 'mcp.default' },
    ],
    [
        'mcp-tag-tools',
        require('../../../../modules/mcp/tools/tagTools'),
        { registerTagTools: 'mcp.default' },
    ],
    [
        'mcp-task-tools',
        require('../../../../modules/mcp/tools/taskTools'),
        { registerTaskTools: 'mcp.default' },
    ],
    [
        'mcp-view-tools',
        require('../../../../modules/mcp/tools/viewTools'),
        { registerViewTools: 'mcp.default' },
    ],
    [
        'telegram-service',
        require('../../../../modules/telegram/service'),
        {
            startPolling: 'telegram.use',
            stopPolling: 'telegram.use',
            getPollingStatus: 'telegram.use',
            setup: 'telegram.use',
            sendWelcome: 'telegram.use',
        },
    ],
    [
        'telegram-initializer',
        require('../../../../modules/telegram/telegramInitializer'),
        { initializeTelegramPolling: 'telegram.poller' },
    ],
    [
        'telegram-poller',
        require('../../../../modules/telegram/telegramPoller'),
        {
            addUser: 'telegram.poller',
            removeUser: 'telegram.poller',
            startPolling: 'telegram.poller',
            stopPolling: 'telegram.poller',
            sendTelegramMessage: 'telegram.use',
            _processMessage: 'telegram.poller',
        },
    ],
    [
        'telegram-api',
        require('../../../../modules/telegram/telegramApi'),
        { getBotInfo: 'telegram.use' },
    ],
    [
        'telegram-notification',
        require('../../../../modules/telegram/telegramNotificationService'),
        { sendTelegramNotification: 'telegram.use' },
    ],
    [
        'ai-assistant',
        require('../../../../modules/ai-assistant/service'),
        {
            isAIConfigured: 'ai_assistant.use',
            generateDailyBrief: 'ai_assistant.use',
            getCachedBrief: 'ai_assistant.use',
            generateTaskInsights: 'ai_assistant.use',
            getCachedTaskInsights: 'ai_assistant.use',
            updateTaskInsightsDismissed: 'ai_assistant.use',
            generateProjectInsights: 'ai_assistant.use',
            getCachedProjectInsights: 'ai_assistant.use',
            updateProjectInsightsDismissed: 'ai_assistant.use',
        },
    ],
    [
        'shares',
        require('../../../../modules/shares/service'),
        {
            createShare: 'share.use',
            deleteShare: 'share.use',
            getShares: 'share.use',
        },
    ],
    [
        'share-permission-calculators',
        require('../../../../services/permissionsCalculators'),
        {
            calculateProjectPerms: 'share.use',
            calculateTaskPerms: 'share.use',
            calculateNotePerms: 'share.use',
            calculateAreaPerms: 'share.use',
            calculateTagPerms: 'share.use',
        },
    ],
    [
        'shares-exec-action',
        require('../../../../services/execAction'),
        { execAction: 'share.use' },
    ],
    [
        'shares-apply-perms',
        require('../../../../services/applyPerms'),
        { applyPerms: 'share.use' },
    ],
    [
        'oidc',
        require('../../../../modules/oidc/service'),
        {
            discoverProvider: 'oidc.use',
            initiateAuthFlow: 'oidc.use',
            handleCallback: 'oidc.use',
            validateIdToken: 'oidc.use',
            refreshAccessToken: 'oidc.use',
            validateAccessToken: 'oidc.use',
        },
    ],
    [
        'oidc-provisioning',
        require('../../../../modules/oidc/provisioningService'),
        {
            findOrCreateIdentity: 'oidc.use',
            provisionUser: 'oidc.use',
            linkIdentityToUser: 'oidc.use',
        },
    ],
    [
        'oidc-identities',
        require('../../../../modules/oidc/oidcIdentityService'),
        {
            getUserIdentities: 'oidc.use',
            getIdentityById: 'oidc.use',
            unlinkIdentity: 'oidc.use',
            canUnlink: 'oidc.use',
            updateIdentityClaims: 'oidc.use',
        },
    ],
    [
        'oidc-state-manager',
        require('../../../../modules/oidc/stateManager'),
        {
            createState: 'oidc.use',
            validateState: 'oidc.use',
            consumeState: 'oidc.use',
            cleanupExpiredStates: 'oidc.use',
        },
    ],
    [
        'oidc-provider-config',
        require('../../../../modules/oidc/providerConfig'),
        {
            getAllProviders: 'oidc.use',
            getProvider: 'oidc.use',
            reloadProviders: 'oidc.use',
        },
    ],
    [
        'oidc-audit',
        require('../../../../modules/oidc/auditService'),
        {
            logEvent: 'oidc.use',
            logLoginSuccess: 'oidc.use',
            logLoginFailed: 'oidc.use',
            logLogout: 'oidc.use',
            logOidcLinked: 'oidc.use',
            logOidcUnlinked: 'oidc.use',
            logOidcProvision: 'oidc.use',
            getRecentEvents: 'oidc.use',
            cleanupOldLogs: 'oidc.use',
        },
    ],
    [
        'admin',
        require('../../../../modules/admin/service'),
        {
            setAdminRole: 'admin.role.set',
            createUser: 'admin.user.create',
            updateUser: 'admin.user.update',
            deleteUser: 'admin.user.delete',
            toggleRegistration: 'admin.registration.toggle',
        },
    ],
    [
        'people-self-bootstrap',
        require('../../../../modules/people/service'),
        { createSelfPerson: 'admin.user.create' },
    ],
    [
        'task-scheduler',
        require('../../../../modules/tasks/taskScheduler'),
        {
            initialize: 'scheduler.baseline',
            restart: 'scheduler.baseline',
            processSummariesForFrequency: 'scheduler.baseline',
            cleanupExpiredTokens: 'scheduler.baseline',
            processDeferredTasks: 'scheduler.baseline',
            processDueTasks: 'scheduler.baseline',
            processDueProjects: 'scheduler.baseline',
        },
    ],
    [
        'deferred-task-service',
        require('../../../../modules/tasks/deferredTaskService'),
        { checkDeferredTasks: 'scheduler.baseline' },
    ],
    [
        'due-task-service',
        require('../../../../modules/tasks/dueTaskService'),
        { checkDueTasks: 'scheduler.baseline' },
    ],
];

const guardedFunctionModules = [
    [
        'mcp-stdio',
        require('../../../../modules/mcp/server'),
        { '<call>': 'mcp.stdio' },
    ],
    [
        'oauth-protected-resource',
        require('../../../../modules/oauth/protectedResource')
            .handleProtectedResource,
        { '<call>': 'oidc.use' },
    ],
    [
        'caldav-auth-middleware',
        require('../../../../modules/caldav/middleware/caldav-auth'),
        { '<call>': 'caldav.use' },
    ],
    [
        'caldav-xml-parser',
        require('../../../../modules/caldav/middleware/xml-parser'),
        { '<call>': 'caldav.use' },
    ],
];

const GUARDED_METHOD_COUNT = 245;

function allGuardedSurfaces() {
    return [...guardedModules, ...guardedFunctionModules];
}

function installSideEffectProbes() {
    const probes = [];
    const spy = (target, method) => {
        if (target && typeof target[method] === 'function') {
            probes.push(jest.spyOn(target, method));
        }
    };

    for (const modelName of [
        'User',
        'Task',
        'Project',
        'Goal',
        'Area',
        'Tag',
        'Note',
        'InboxItem',
        'Notification',
        'TaskEvent',
        'View',
        'RecurringCompletion',
        'TaskAttachment',
        'ApiToken',
        'Setting',
        'Backup',
        'Action',
        'Permission',
        'OIDCIdentity',
        'OIDCStateNonce',
        'AuthAuditLog',
        'Role',
        'CalDAVCalendar',
        'CalDAVRemoteCalendar',
    ]) {
        for (const method of [
            'findOne',
            'findByPk',
            'findAll',
            'findOrCreate',
            'create',
            'bulkCreate',
            'update',
            'upsert',
            'destroy',
        ]) {
            spy(models[modelName], method);
        }
    }
    spy(models.sequelize, 'query');
    spy(models.sequelize, 'transaction');
    spy(crypto, 'randomBytes');

    for (const method of [
        'readFileSync',
        'writeFileSync',
        'unlinkSync',
        'mkdirSync',
    ]) {
        spy(fs, method);
    }
    for (const method of [
        'access',
        'readFile',
        'writeFile',
        'unlink',
        'mkdir',
        'stat',
    ]) {
        spy(fs.promises, method);
    }
    for (const target of [http, https]) {
        spy(target, 'get');
        spy(target, 'request');
    }
    spy(cron, 'schedule');
    spy(global, 'setTimeout');
    spy(global, 'setInterval');
    if (typeof global.fetch === 'function') spy(global, 'fetch');

    return probes;
}

function captureSynchronousCall(target, method) {
    let caught;
    let returned;
    try {
        returned = target[method]();
    } catch (error) {
        caught = error;
    }
    if (returned && typeof returned.then === 'function') {
        returned.catch(() => undefined);
    }
    return { caught, returned };
}

test('every reviewed direct surface has an exact frozen guard manifest', () => {
    const identities = [];
    let guardedMethodCount = 0;

    for (const [label, target, expected] of allGuardedSurfaces()) {
        const manifest = getLifePlannerGuardManifest(target);
        expect({ label, manifest }).toEqual({ label, manifest: expected });
        expect(Object.isFrozen(manifest)).toBe(true);

        for (const method of Object.keys(expected)) {
            guardedMethodCount += 1;
            identities.push(`${label}.${method}`);
            const guarded = method === '<call>' ? target : target[method];
            expect(typeof guarded).toBe('function');
            expect(method === '<call>' || Object.hasOwn(target, method)).toBe(
                true
            );
        }
    }

    expect(guardedMethodCount).toBe(GUARDED_METHOD_COUNT);
    expect(new Set(identities).size).toBe(GUARDED_METHOD_COUNT);
});

test('reviewed teardown, pure helpers, and canonical logEvent remain deliberate admissions', () => {
    const byLabel = new Map(
        guardedModules.map(([label, target, expected]) => [
            label,
            { target, expected },
        ])
    );

    expect(typeof byLabel.get('caldav-scheduler').target.shutdown).toBe(
        'function'
    );
    expect(byLabel.get('caldav-scheduler').expected).not.toHaveProperty(
        'shutdown'
    );
    expect(typeof byLabel.get('task-scheduler').target.stop).toBe('function');
    expect(byLabel.get('task-scheduler').expected).not.toHaveProperty('stop');

    const lowLevelBackup = byLabel.get('backup-low-level');
    for (const method of ['validateBackupData', 'checkVersionCompatibility']) {
        expect(typeof lowLevelBackup.target[method]).toBe('function');
        expect(lowLevelBackup.expected).not.toHaveProperty(method);
    }

    const oidcProvisioning = byLabel.get('oidc-provisioning');
    expect(typeof oidcProvisioning.target.shouldBeAdmin).toBe('function');
    expect(oidcProvisioning.expected).not.toHaveProperty('shouldBeAdmin');

    const oidcProviderConfig = byLabel.get('oidc-provider-config');
    expect(typeof oidcProviderConfig.target.isOidcEnabled).toBe('function');
    expect(oidcProviderConfig.expected).not.toHaveProperty('isOidcEnabled');

    const taskEventAliases = byLabel.get('task-event-legacy-aliases');
    expect(typeof taskEventAliases.target.logEvent).toBe('function');
    expect(taskEventAliases.expected).not.toHaveProperty('logEvent');
});

test('Life Planner User and Person hooks skip all legacy Role, Person, and tag side effects', async () => {
    const user = {
        id: 501,
        name: 'Ada',
        surname: 'Lovelace',
        email: 'ada@example.test',
        changed: jest.fn(() => true),
    };
    const person = {
        id: 601,
        user_id: user.id,
        linked_user_id: user.id,
        name: 'Grace Hopper',
        changed: jest.fn(() => true),
    };
    const probes = [
        jest.spyOn(models.Role, 'count').mockResolvedValue(0),
        jest.spyOn(models.Role, 'create').mockResolvedValue({}),
        jest.spyOn(models.Person, 'findOne').mockResolvedValue(null),
        jest.spyOn(models.Person, 'create').mockResolvedValue({}),
        jest.spyOn(models.User, 'findByPk').mockResolvedValue(null),
        jest.spyOn(systemTags, 'seedSystemTagsForUser').mockResolvedValue(),
    ];

    try {
        expect(getConfig().lifePlannerEnabled).toBe(true);

        await models.User.runHooks('afterCreate', user, {
            transaction: { id: 'planner-transaction' },
        });
        await models.User.runHooks('afterUpdate', user, {
            transaction: { id: 'planner-transaction' },
        });
        await models.Person.runHooks('afterUpdate', person, {
            transaction: { id: 'planner-transaction' },
        });

        for (const probe of probes) expect(probe).not.toHaveBeenCalled();
        expect(user.changed).not.toHaveBeenCalled();
        expect(person.changed).not.toHaveBeenCalled();
    } finally {
        for (const probe of probes.reverse()) probe.mockRestore();
    }
});

test('legacy User and Person hooks keep their baseline Role, Person, and tag behavior', async () => {
    const config = getConfig();
    const previousLifePlannerEnabled = config.lifePlannerEnabled;
    const transaction = { id: 'baseline-transaction' };
    const selfPersonUpdate = jest.fn().mockResolvedValue();
    const linkedUserUpdate = jest.fn().mockResolvedValue();
    const selfPerson = { update: selfPersonUpdate };
    const linkedUser = { update: linkedUserUpdate };
    const user = {
        id: 501,
        name: 'Ada',
        surname: 'Lovelace',
        email: 'ada@example.test',
        changed: jest.fn(() => true),
    };
    const person = {
        id: 601,
        user_id: user.id,
        linked_user_id: user.id,
        name: 'Grace Hopper',
        changed: jest.fn((field) => field === 'name'),
    };
    const roleCount = jest.spyOn(models.Role, 'count').mockResolvedValue(0);
    const roleCreate = jest.spyOn(models.Role, 'create').mockResolvedValue({});
    const personFindOne = jest
        .spyOn(models.Person, 'findOne')
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(selfPerson);
    const personCreate = jest
        .spyOn(models.Person, 'create')
        .mockResolvedValue({});
    const userFindByPk = jest
        .spyOn(models.User, 'findByPk')
        .mockResolvedValue(linkedUser);
    const seedSystemTagsForUser = jest
        .spyOn(systemTags, 'seedSystemTagsForUser')
        .mockResolvedValue();
    const probes = [
        roleCount,
        roleCreate,
        personFindOne,
        personCreate,
        userFindByPk,
        seedSystemTagsForUser,
    ];

    config.lifePlannerEnabled = false;
    try {
        await models.User.runHooks('afterCreate', user, { transaction });
        await models.User.runHooks('afterUpdate', user, { transaction });
        await models.Person.runHooks('afterUpdate', person, { transaction });

        expect(roleCount).toHaveBeenCalledWith({
            where: { is_admin: true },
            transaction,
        });
        expect(roleCreate).toHaveBeenCalledWith(
            { user_id: user.id, is_admin: true },
            { transaction }
        );
        expect(personFindOne).toHaveBeenCalledTimes(3);
        expect(personCreate).toHaveBeenCalledWith(
            {
                user_id: user.id,
                linked_user_id: user.id,
                name: 'Ada Lovelace',
                email: user.email,
                relationship_type: 'other',
                archived: false,
            },
            { transaction }
        );
        expect(selfPersonUpdate).toHaveBeenCalledWith(
            { name: 'Ada Lovelace', email: user.email },
            { transaction }
        );
        expect(userFindByPk).toHaveBeenCalledWith(user.id, { transaction });
        expect(linkedUserUpdate).toHaveBeenCalledWith(
            { name: 'Grace', surname: 'Hopper' },
            { transaction }
        );
        expect(seedSystemTagsForUser).toHaveBeenCalledWith(
            user.id,
            transaction
        );
    } finally {
        config.lifePlannerEnabled = previousLifePlannerEnabled;
        for (const probe of probes.reverse()) probe.mockRestore();
    }
});

test('Telegram denial cannot mark a notification channel as sent', async () => {
    const notification = {
        wasChannelRecentlySent: jest.fn(() => false),
        markChannelAsSent: jest.fn(),
    };
    const create = jest
        .spyOn(models.Notification, 'create')
        .mockResolvedValue(notification);
    const findUser = jest.spyOn(models.User, 'findByPk').mockResolvedValue({
        id: 501,
        name: 'Ada',
        telegram_bot_token: 'forbidden-token',
        telegram_chat_id: 'forbidden-chat',
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation();

    try {
        await expect(
            models.Notification.createNotification({
                userId: 501,
                type: 'system',
                title: 'Denied Telegram',
                message: 'Must not be marked as sent',
                sources: ['telegram'],
            })
        ).resolves.toBe(notification);

        expect(findUser).toHaveBeenCalledTimes(1);
        expect(notification.markChannelAsSent).not.toHaveBeenCalled();
    } finally {
        consoleError.mockRestore();
        findUser.mockRestore();
        create.mockRestore();
    }
});

test('user-create CLI denies before loading any model module', () => {
    const backendRoot = path.resolve(__dirname, '../../../..');
    const modelsDirectory = path.join(backendRoot, 'models');
    const scriptPath = path.join(backendRoot, 'scripts/user-create.js');
    const childSource = `
        const Module = require('node:module');
        const path = require('node:path');
        const originalLoad = Module._load;
        const modelsDirectory = ${JSON.stringify(modelsDirectory)} + path.sep;
        let modelsLoaded = false;

        Module._load = function interceptedLoad(request, parent, isMain) {
            const resolved = Module._resolveFilename(request, parent, isMain);
            if (resolved.startsWith(modelsDirectory)) {
                modelsLoaded = true;
                const error = new Error('MODELS_LOADED_BEFORE_DENIAL');
                error.code = 'MODELS_LOADED_BEFORE_DENIAL';
                throw error;
            }
            return originalLoad.apply(this, arguments);
        };

        try {
            require(${JSON.stringify(scriptPath)});
        } catch (error) {
            const result = {
                code: error.code,
                message: error.message,
                capability: error.capability,
                modelsLoaded,
            };
            process.stderr.write(
                'DIRECT_CLI_RESULT:' + JSON.stringify(result) + '\\n'
            );
            const deniedBeforeModels =
                error.code === 'ABILITY_DENIED' &&
                error.message === 'ABILITY_DENIED' &&
                error.capability === 'admin.user.create' &&
                modelsLoaded === false;
            process.exit(deniedBeforeModels ? 86 : 87);
        }

        process.exit(88);
    `;

    const child = spawnSync(process.execPath, ['-e', childSource], {
        cwd: backendRoot,
        encoding: 'utf8',
        env: {
            ...process.env,
            LIFE_PLANNER_ENABLED: 'true',
            NODE_ENV: 'test',
        },
        timeout: 10_000,
    });

    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(86);

    const marker = child.stderr.match(/DIRECT_CLI_RESULT:(\{[^\n]+\})/);
    expect(marker).not.toBeNull();
    expect(JSON.parse(marker[1])).toEqual({
        code: 'ABILITY_DENIED',
        message: 'ABILITY_DENIED',
        capability: 'admin.user.create',
        modelsLoaded: false,
    });
    expect(child.stderr).not.toContain('MODELS_LOADED_BEFORE_DENIAL');
});

test('MCP executable denies before loading SDK, models, tokens, or tool registry', () => {
    const backendRoot = path.resolve(__dirname, '../../../..');
    const preloadPath = path.join(
        backendRoot,
        'tests/helpers/denyMcpImportsPreload.js'
    );
    const serverPath = path.join(backendRoot, 'modules/mcp/server.js');
    const child = spawnSync(
        process.execPath,
        ['--require', preloadPath, serverPath],
        {
            cwd: backendRoot,
            encoding: 'utf8',
            env: {
                ...process.env,
                LIFE_PLANNER_ENABLED: 'true',
                NODE_ENV: 'test',
            },
            timeout: 10_000,
        }
    );

    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(86);

    const marker = child.stderr.match(/MCP_DIRECT_RESULT:(\{[^\n]+\})/);
    expect(marker).not.toBeNull();
    expect(JSON.parse(marker[1])).toEqual({
        code: 'ABILITY_DENIED',
        message: 'ABILITY_DENIED',
        capability: 'mcp.stdio',
    });
    expect(child.stderr).not.toContain('MCP_FORBIDDEN_IMPORT:');
});

test('every direct guard throws synchronously before model, file, timer, or network work', () => {
    const probes = installSideEffectProbes();
    try {
        for (const [label, target, manifest] of guardedModules) {
            for (const [method, capability] of Object.entries(manifest)) {
                const { caught, returned } = captureSynchronousCall(
                    target,
                    method
                );
                expect({ label, method, caught, returned }).toEqual({
                    label,
                    method,
                    caught: expect.objectContaining({
                        status: 403,
                        code: 'ABILITY_DENIED',
                        capability,
                        message: 'ABILITY_DENIED',
                    }),
                    returned: undefined,
                });
            }
        }

        for (const [label, guarded, manifest] of guardedFunctionModules) {
            const { caught, returned } = captureSynchronousCall(
                { '<call>': guarded },
                '<call>'
            );
            expect({ label, caught, returned }).toEqual({
                label,
                caught: expect.objectContaining({
                    status: 403,
                    code: 'ABILITY_DENIED',
                    capability: manifest['<call>'],
                    message: 'ABILITY_DENIED',
                }),
                returned: undefined,
            });
        }

        for (const probe of probes) expect(probe).not.toHaveBeenCalled();
    } finally {
        for (const probe of probes.reverse()) probe.mockRestore();
    }
});

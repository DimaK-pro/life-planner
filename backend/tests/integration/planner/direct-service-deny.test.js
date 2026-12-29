process.env.LIFE_PLANNER_ENABLED = 'true';
const {
    DENIED_LIFE_PLANNER_CAPABILITIES,
} = require('../../../modules/planner/legacyWriteGate');
const { sequelize } = require('../../../models');
const parentChild = require('../../../modules/tasks/operations/parent-child');
const subtasks = require('../../../modules/tasks/operations/subtasks');
const taskTags = require('../../../modules/tasks/operations/tags');
const areasService = require('../../../modules/areas/service');
const goalsService = require('../../../modules/goals/service');
const projectsService = require('../../../modules/projects/service');
const projectsRepository = require('../../../modules/projects/repository');
const notesService = require('../../../modules/notes/service');
const usersService = require('../../../modules/users/service');
const apiTokenService = require('../../../modules/users/apiTokenService');
const tagsService = require('../../../modules/tags/service');
const templatesService = require('../../../modules/templates/service');
const habitsService = require('../../../modules/habits/service');
const backupService = require('../../../modules/backup/service');
const caldavSyncScheduler = require('../../../modules/caldav/services/sync-scheduler');

const owner = Object.freeze({
    id: 1,
    uid: '00000000-0000-4000-8000-000000000971',
});
const boundNote = Object.freeze({
    uid: '00000000-0000-4000-8000-000000000991',
});

afterEach(() => jest.restoreAllMocks());

test('uses the one complete foundation deny registry', () => {
    expect([...DENIED_LIFE_PLANNER_CAPABILITIES]).toEqual([
        'auth.register',
        'task.legacy_create',
        'task.legacy_update',
        'task.purge',
        'task.subtasks.replace',
        'task.parent_status_cascade',
        'task.tags.replace',
        'task.attachment.upload',
        'task.attachment.delete',
        'project.create',
        'project.update',
        'project.purge',
        'goal.create',
        'goal.update',
        'goal.purge',
        'area.create',
        'area.update',
        'area.purge',
        'tag.create',
        'tag.update',
        'tag.delete',
        'note.update_without_planner_cas',
        'note.delete',
        'profile.planner_fields.overwrite',
        'backup.json',
        'caldav.use',
        'template.create',
        'template.save_project',
        'template.clone',
        'template.update',
        'template.delete',
        'template.marketplace_install',
        'habit.create',
        'habit.update',
        'habit.delete',
        'habit.completion.create',
        'habit.completion.delete',
        'mcp.default',
        'mcp.stdio',
        'telegram.use',
        'ai_assistant.use',
        'share.use',
        'oidc.use',
        'api_token.general.create',
        'api_token.general.delete',
        'admin.user.create',
        'admin.user.update',
        'admin.user.delete',
        'admin.registration.toggle',
        'admin.role.set',
        'scheduler.baseline',
        'caldav.scheduler',
        'telegram.poller',
        'service_worker.planner.offline',
        'hermes.block.locked_create',
        'hermes.block.locked_move',
        'hermes.block.locked_resize',
        'hermes.block.locked_cancel',
        'hermes.block.locked_restore',
        'hermes.block.unlock',
    ]);
});

const DENIED_DIRECT_CALLS = Object.freeze([
    [
        'task.parent_status_cascade',
        () => parentChild.handleParentChildOnStatusChange({}, 0, 2, owner.id),
    ],
    ['task.subtasks.replace', () => subtasks.updateSubtasks(1, [], owner.id)],
    ['task.tags.replace', () => taskTags.updateTaskTags({}, [], owner.id)],
    ['area.create', () => areasService.create(owner.id, { name: 'Area' })],
    [
        'area.update',
        () => areasService.update(owner.id, 'area-a', { name: 'Area' }),
    ],
    ['area.purge', () => areasService.delete(owner.id, 'area-a')],
    ['goal.create', () => goalsService.create(owner.id, { title: 'Goal' })],
    [
        'goal.update',
        () => goalsService.update(owner.id, 'goal-a', { title: 'Goal' }),
    ],
    ['goal.purge', () => goalsService.delete(owner.id, 'goal-a')],
    [
        'project.create',
        () => projectsService.create(owner.id, { name: 'Project' }),
    ],
    [
        'project.update',
        () =>
            projectsService.update(owner.id, 'project-a', { name: 'Project' }),
    ],
    ['project.purge', () => projectsService.delete(owner.id, 'project-a')],
    [
        'note.update_without_planner_cas',
        () =>
            notesService.update(owner.id, boundNote.uid, { content: 'unsafe' }),
    ],
    ['note.delete', () => notesService.delete(boundNote.uid)],
    [
        'profile.planner_fields.overwrite',
        () => usersService.updateProfile(owner.id, { timezone: 'UTC' }),
    ],
    [
        'profile.planner_fields.overwrite',
        () => usersService.updateUiSettings(owner.id, { life_planner: {} }),
    ],
    [
        'api_token.general.create',
        () => usersService.createApiKey(owner.id, 'broad', null),
    ],
    [
        'api_token.general.delete',
        () => usersService.deleteApiKey(owner.id, '1'),
    ],
    [
        'api_token.general.create',
        () =>
            apiTokenService.createApiToken({ userId: owner.id, name: 'broad' }),
    ],
    [
        'api_token.general.delete',
        () => apiTokenService.revokeApiToken(1, owner.id),
    ],
    [
        'api_token.general.delete',
        () => apiTokenService.deleteApiToken(1, owner.id),
    ],
    ['tag.create', () => tagsService.create(owner.id, 'tag')],
    [
        'tag.update',
        () => tagsService.update(owner.id, 'tag', { name: 'renamed' }),
    ],
    ['tag.delete', () => tagsService.delete(owner.id, 'tag')],
    ['template.create', () => templatesService.create(owner.id, { name: 'x' })],
    [
        'template.save_project',
        () => templatesService.saveProjectAsTemplate('p', owner.id),
    ],
    ['template.clone', () => templatesService.cloneTemplate('t', owner.id)],
    [
        'template.update',
        () => templatesService.update('t', owner.id, { name: 'x' }),
    ],
    ['template.delete', () => templatesService.delete('t', owner.id)],
    [
        'template.marketplace_install',
        () => templatesService.installMarketplaceTemplate('t', owner.id),
    ],
    ['habit.create', () => habitsService.create(owner.id, {})],
    [
        'habit.completion.create',
        () => habitsService.logCompletion(owner.id, 'h', new Date()),
    ],
    [
        'habit.completion.delete',
        () => habitsService.deleteCompletion(owner.id, 'h', 1),
    ],
    ['habit.update', () => habitsService.update(owner.id, 'h', {})],
    ['habit.delete', () => habitsService.delete(owner.id, 'h')],
    ['backup.json', () => backupService.exportData(owner.id)],
    ['backup.json', () => backupService.importData(owner.id, {})],
    ['backup.json', () => backupService.validateBackup(owner.id, {})],
    ['backup.json', () => backupService.listBackups(owner.id)],
    ['backup.json', () => backupService.downloadBackup(owner.id, 'b')],
    ['backup.json', () => backupService.restoreBackup(owner.id, 'b')],
    ['backup.json', () => backupService.deleteBackup(owner.id, 'b')],
    ['caldav.scheduler', () => caldavSyncScheduler.initialize()],
    ['caldav.scheduler', () => caldavSyncScheduler.syncAllDueCalendars()],
    [
        'caldav.scheduler',
        () => caldavSyncScheduler.syncCalendarById(1, owner.id),
    ],
    ['caldav.scheduler', () => caldavSyncScheduler.syncUserCalendars(owner.id)],
]);

test.each(DENIED_DIRECT_CALLS)(
    '%s is denied before a collaborator call',
    async (_capability, invoke) => {
        const querySpy = jest.spyOn(sequelize, 'query');
        await expect(Promise.resolve().then(invoke)).rejects.toMatchObject({
            status: 403,
            code: 'ABILITY_DENIED',
        });
        expect(querySpy).not.toHaveBeenCalled();
    }
);

test('project repository purge gates before opening a transaction or touching a collaborator', async () => {
    const transactionSpy = jest.spyOn(sequelize, 'transaction');
    const querySpy = jest.spyOn(sequelize, 'query');
    const project = {
        getTasks: jest.fn(() => {
            throw new Error('ORPHANING_REACHED');
        }),
    };
    await expect(
        projectsRepository.deleteWithOrphaning(project, owner.id)
    ).rejects.toMatchObject({
        status: 403,
        code: 'ABILITY_DENIED',
        capability: 'project.purge',
    });
    expect(transactionSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
    expect(project.getTasks).not.toHaveBeenCalled();
});

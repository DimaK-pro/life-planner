'use strict';

const BaseRepository = require('../../shared/database/BaseRepository');
const {
    Project,
    Task,
    Tag,
    Area,
    Goal,
    Note,
    User,
    Permission,
    TaskAttachment,
    UserProjectArea,
    Person,
    sequelize,
} = require('../../models');
const { Op } = require('sequelize');
const {
    assertLifePlannerCapabilityAllowed,
} = require('../planner/legacyWriteGate');
const {
    deleteFileFromDisk,
    deleteAttachmentFiles,
} = require('../../utils/attachment-utils');
const path = require('path');
const { getConfig } = require('../../config/config');
const { logError } = require('../../services/logService');
const { buildOrdinaryTaskWhere } = require('../planner/domain/archiveFilter');
const {
    buildCanonicalTaskReadWhere,
} = require('../planner/domain/lifecycleState');

const config = getConfig();

function scopedTaskLinkIncludes(scopeWhere, ownerUserId) {
    if (ownerUserId === null) return [];
    return [
        {
            model: Project,
            attributes: ['id', 'uid', 'name', 'status'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Area,
            attributes: ['id', 'uid', 'name', 'color'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Goal,
            as: 'Goal',
            attributes: ['id', 'uid', 'title', 'status'],
            where: scopeWhere,
            required: false,
        },
        {
            model: Person,
            as: 'AssignedTo',
            attributes: ['uid', 'name', 'color', 'relationship_type'],
            where: { user_id: ownerUserId },
            required: false,
        },
    ];
}

class ProjectsRepository extends BaseRepository {
    constructor() {
        super(Project);
    }

    /**
     * Find all projects with filters and includes.
     */
    async findAllWithFilters(whereClause, ordinaryTaskWhere = {}) {
        const plannerMode = getConfig().lifePlannerEnabled;
        const ownerUserId = plannerMode ? ordinaryTaskWhere.user_id : null;
        const readableTaskWhere = plannerMode
            ? buildCanonicalTaskReadWhere(ordinaryTaskWhere)
            : ordinaryTaskWhere;
        const scopeWhere = plannerMode
            ? { user_id: ownerUserId, archived_at: null }
            : undefined;
        return this.model.findAll({
            where: whereClause,
            include: [
                {
                    model: Task,
                    required: false,
                    attributes: ['id', 'status'],
                    where: {
                        ...readableTaskWhere,
                        parent_task_id: null,
                        recurring_parent_id: null,
                    },
                },
                {
                    model: Area,
                    required: false,
                    attributes: ['id', 'uid', 'name', 'color'],
                    where: scopeWhere,
                },
                {
                    model: Goal,
                    as: 'Goal',
                    required: false,
                    attributes: [
                        'id',
                        'uid',
                        'title',
                        'status',
                        'horizon',
                        'target_date',
                        ...(plannerMode ? [] : ['area_id']),
                    ],
                    where: scopeWhere,
                },
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                    where:
                        ownerUserId === null
                            ? undefined
                            : { user_id: ownerUserId },
                    required: false,
                },
                {
                    model: User,
                    required: false,
                    attributes: ['uid'],
                },
            ],
            order: [['name', 'ASC']],
        });
    }

    /**
     * Get share counts for multiple projects.
     */
    async getShareCounts(projectUids) {
        if (projectUids.length === 0) return {};

        const shareCounts = await Permission.findAll({
            attributes: [
                'resource_uid',
                [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
            ],
            where: {
                resource_type: 'project',
                resource_uid: { [Op.in]: projectUids },
            },
            group: ['resource_uid'],
            raw: true,
        });

        const uidToCount = {};
        shareCounts.forEach((item) => {
            uidToCount[item.resource_uid] = parseInt(item.count, 10);
        });

        return uidToCount;
    }

    /**
     * Find project by UID (simple).
     */
    async findByUid(uid, ownerUserId = null) {
        return this.model.findOne({
            where:
                ownerUserId === null
                    ? { uid }
                    : { uid, user_id: ownerUserId, archived_at: null },
            attributes: ['id', 'uid', 'user_id'],
        });
    }

    /**
     * Find project by UID with full includes.
     */
    async findByUidWithIncludes(uid, ownerUserId = null) {
        const ordinaryTaskWhere =
            ownerUserId === null ? {} : buildOrdinaryTaskWhere({ ownerUserId });
        const readableTaskWhere =
            ownerUserId === null
                ? ordinaryTaskWhere
                : buildCanonicalTaskReadWhere(ordinaryTaskWhere);
        const scopeWhere =
            ownerUserId === null
                ? undefined
                : { user_id: ownerUserId, archived_at: null };
        const tagWhere =
            ownerUserId === null ? undefined : { user_id: ownerUserId };
        return this.model.findOne({
            where:
                ownerUserId === null
                    ? { uid }
                    : { uid, user_id: ownerUserId, archived_at: null },
            include: [
                {
                    model: Task,
                    required: false,
                    where: {
                        ...readableTaskWhere,
                        parent_task_id: null,
                        recurring_parent_id: null,
                    },
                    include: [
                        {
                            model: Tag,
                            attributes: ['id', 'name', 'uid', 'color'],
                            through: { attributes: [] },
                            where: tagWhere,
                            required: false,
                        },
                        {
                            model: Task,
                            as: 'Subtasks',
                            where: readableTaskWhere,
                            include: [
                                {
                                    model: Tag,
                                    attributes: ['id', 'name', 'uid', 'color'],
                                    through: { attributes: [] },
                                    where: tagWhere,
                                    required: false,
                                },
                                ...scopedTaskLinkIncludes(
                                    scopeWhere,
                                    ownerUserId
                                ),
                            ],
                            required: false,
                        },
                        ...scopedTaskLinkIncludes(scopeWhere, ownerUserId),
                    ],
                },
                {
                    model: Note,
                    required: false,
                    where:
                        ownerUserId === null
                            ? undefined
                            : { user_id: ownerUserId },
                    attributes: [
                        'id',
                        'uid',
                        'title',
                        'content',
                        'created_at',
                        'updated_at',
                    ],
                    include: [
                        {
                            model: Tag,
                            attributes: ['id', 'name', 'uid', 'color'],
                            through: { attributes: [] },
                            where: tagWhere,
                            required: false,
                        },
                    ],
                },
                {
                    model: Area,
                    required: false,
                    attributes: ['id', 'uid', 'name'],
                    where: scopeWhere,
                },
                {
                    model: Goal,
                    as: 'Goal',
                    required: false,
                    attributes: [
                        'id',
                        'uid',
                        'title',
                        'status',
                        'horizon',
                        'target_date',
                        ...(ownerUserId === null ? ['area_id'] : []),
                    ],
                    where: scopeWhere,
                },
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                    where: tagWhere,
                    required: false,
                },
            ],
        });
    }

    /**
     * Find project by UID with tags and area.
     */
    async findByUidWithTagsAndArea(uid) {
        return this.model.findOne({
            where: { uid },
            include: [
                {
                    model: Tag,
                    attributes: ['id', 'name', 'uid', 'color'],
                    through: { attributes: [] },
                },
                {
                    model: Area,
                    required: false,
                    attributes: ['id', 'uid', 'name'],
                },
                {
                    model: Goal,
                    as: 'Goal',
                    required: false,
                    attributes: [
                        'id',
                        'uid',
                        'title',
                        'status',
                        'horizon',
                        'target_date',
                        'area_id',
                    ],
                },
            ],
        });
    }

    /**
     * Get share count for a single project.
     */
    async getShareCount(projectUid) {
        return Permission.count({
            where: {
                resource_type: 'project',
                resource_uid: projectUid,
            },
        });
    }

    /**
     * Find area by UID.
     */
    async findAreaByUid(uid, ownerUserId = null) {
        return Area.findOne({
            where: {
                uid,
                ...(ownerUserId === null
                    ? {}
                    : { user_id: ownerUserId, archived_at: null }),
            },
            attributes: ['id'],
        });
    }

    async findAreaById(id, ownerUserId) {
        return Area.findOne({
            where: { id, user_id: ownerUserId, archived_at: null },
            attributes: ['id'],
        });
    }

    /**
     * Delete project with cascade deletion of tasks and cleanup of files.
     * Notes are orphaned (project_id set to null) as they are reference material.
     */
    async deleteWithOrphaning(project, userId) {
        assertLifePlannerCapabilityAllowed('project.purge');
        await sequelize.transaction(async (transaction) => {
            await sequelize.query('PRAGMA foreign_keys = OFF', { transaction });

            try {
                // Find all tasks belonging to this project (parent tasks only)
                const tasks = await Task.findAll({
                    where: {
                        project_id: project.id,
                        user_id: userId,
                        parent_task_id: null, // Only get parent tasks
                    },
                    include: [
                        {
                            model: TaskAttachment,
                            as: 'Attachments',
                            required: false,
                        },
                        {
                            model: Task,
                            as: 'Subtasks',
                            include: [
                                {
                                    model: TaskAttachment,
                                    as: 'Attachments',
                                    required: false,
                                },
                            ],
                            required: false,
                        },
                    ],
                    transaction,
                });

                // Helper function to delete attachments for a task
                const deleteTaskAttachments = async (task) => {
                    if (task.Attachments && task.Attachments.length > 0) {
                        await deleteAttachmentFiles(task.Attachments);
                        for (const attachment of task.Attachments) {
                            await attachment.destroy({ transaction });
                        }
                    }
                };

                // Delete attachments for tasks and subtasks
                for (const task of tasks) {
                    // Delete parent task attachments
                    await deleteTaskAttachments(task);

                    // Delete subtask attachments
                    if (task.Subtasks && task.Subtasks.length > 0) {
                        for (const subtask of task.Subtasks) {
                            await deleteTaskAttachments(subtask);
                        }
                    }
                }

                // Delete tasks (including subtasks)
                await Task.destroy({
                    where: { project_id: project.id, user_id: userId },
                    transaction,
                });

                // Orphan notes (they are reference material and may be useful without the project)
                await Note.update(
                    { project_id: null },
                    {
                        where: { project_id: project.id, user_id: userId },
                        transaction,
                    }
                );

                // Delete project cover image if it exists
                if (project.image_url) {
                    // Extract filename from URL like /api/uploads/projects/filename.jpg
                    const urlMatch = project.image_url.match(
                        /\/api\/uploads\/projects\/(.+)$/
                    );
                    if (urlMatch) {
                        const filename = urlMatch[1];
                        const imagePath = path.join(
                            config.uploadPath,
                            'projects',
                            filename
                        );
                        await deleteFileFromDisk(imagePath);
                    }
                }

                // Delete the project
                await project.destroy({ transaction });
            } catch (error) {
                logError('Error deleting project:', error);
                throw error;
            } finally {
                await sequelize.query('PRAGMA foreign_keys = ON', {
                    transaction,
                });
            }
        });
    }

    /**
     * Find existing tags by names for a user.
     */
    async findTagsByNames(userId, tagNames) {
        return Tag.findAll({
            where: { user_id: userId, name: tagNames },
        });
    }

    /**
     * Create a tag.
     */
    async createTag(name, userId) {
        return Tag.create({ name, user_id: userId });
    }

    /**
     * Upsert a per-user area override for a shared project.
     * area_id may be null to remove the project from the user's area.
     */
    async upsertUserProjectArea(userId, projectId, areaId) {
        const [record] = await UserProjectArea.upsert(
            { user_id: userId, project_id: projectId, area_id: areaId },
            { conflictFields: ['user_id', 'project_id'] }
        );
        return record;
    }

    /**
     * Get all per-user area overrides for a given user indexed by project_id.
     */
    async getUserProjectAreaOverrides(userId) {
        const rows = await UserProjectArea.findAll({
            where: { user_id: userId },
            include: [
                {
                    model: Area,
                    as: 'Area',
                    required: false,
                    attributes: ['id', 'uid', 'name', 'color'],
                },
            ],
            raw: false,
        });
        const map = {};
        rows.forEach((row) => {
            map[row.project_id] = {
                area_id: row.area_id,
                Area: row.Area ? row.Area.toJSON() : null,
            };
        });
        return map;
    }
}

module.exports = new ProjectsRepository();

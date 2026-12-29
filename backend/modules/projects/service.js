'use strict';

const { Op } = require('sequelize');
const projectsRepository = require('./repository');
const { validateUid, validateName, formatDate } = require('./validation');
const { NotFoundError, ValidationError } = require('../../shared/errors');
const { validateTagName } = require('../tags/tagsService');
const permissionsService = require('../../services/permissionsService');
const {
    sortTags,
    loadOwnerInvolvedPersonUids,
    loadRecurringParentUidMap,
    plannerSafeLinkIds,
} = require('../tasks/core/serializers');
const {
    getSafeTimezone,
    processDueDateForResponse,
} = require('../../utils/timezone-utils');
const { uid: generateUid } = require('../../utils/uid');
const { extractUidFromSlug } = require('../../utils/slug-utils');
const { logError } = require('../../services/logService');
const { getConfig } = require('../../config/config');
const {
    normalizeArchiveMode,
    buildArchivedAtWhere,
    buildOrdinaryTaskWhere,
} = require('../planner/domain/archiveFilter');
const {
    aggregateTaskLifecycleRows,
    projectTaskLifecycleRow,
} = require('../planner/domain/lifecycleState');

/**
 * Update project tags.
 */
async function updateProjectTags(project, tagsData, userId) {
    if (!tagsData) return;

    const validTagNames = [];
    const invalidTags = [];

    for (const tag of tagsData) {
        const validation = validateTagName(tag.name);
        if (validation.valid) {
            if (!validTagNames.includes(validation.name)) {
                validTagNames.push(validation.name);
            }
        } else {
            invalidTags.push({ name: tag.name, error: validation.error });
        }
    }

    if (invalidTags.length > 0) {
        throw new ValidationError(
            `Invalid tag names: ${invalidTags.map((t) => `"${t.name}" (${t.error})`).join(', ')}`
        );
    }

    if (validTagNames.length === 0) {
        await project.setTags([]);
        return;
    }

    const existingTags = await projectsRepository.findTagsByNames(
        userId,
        validTagNames
    );
    const existingTagNames = existingTags.map((tag) => tag.name);
    const newTagNames = validTagNames.filter(
        (name) => !existingTagNames.includes(name)
    );

    const createdTags = await Promise.all(
        newTagNames.map((name) => projectsRepository.createTag(name, userId))
    );

    await project.setTags([...existingTags, ...createdTags]);
}

/**
 * Calculate task status counts.
 */
function calculateTaskStatus(tasks, plannerMode = false) {
    const taskList = tasks || [];
    if (plannerMode) return aggregateTaskLifecycleRows(taskList);
    return {
        total: taskList.length,
        done: taskList.filter((t) => t.status === 2).length,
        in_progress: taskList.filter((t) => t.status === 1).length,
        not_started: taskList.filter((t) => t.status === 0).length,
    };
}

class ProjectsService {
    /**
     * Get all projects for a user with filters.
     */
    async getAll(userId, query) {
        const {
            status,
            state,
            active,
            pin_to_sidebar,
            area_id,
            area,
            grouped,
            archive,
        } = query;
        const plannerMode = getConfig().lifePlannerEnabled;
        const archiveMode = plannerMode ? normalizeArchiveMode(archive) : 'all';
        const statusFilter = status || state;

        // Resolve area filter target ID (used after applying per-user overrides)
        let areaFilterId = null;
        if (area && area !== '') {
            const uid = extractUidFromSlug(area);
            if (uid) {
                const areaRecord = await projectsRepository.findAreaByUid(
                    uid,
                    plannerMode ? userId : null
                );
                if (areaRecord) {
                    areaFilterId = areaRecord.id;
                } else if (plannerMode) {
                    return grouped === 'true' ? {} : { projects: [] };
                }
            } else if (plannerMode) {
                return grouped === 'true' ? {} : { projects: [] };
            }
        } else if (area_id && area_id !== '') {
            if (plannerMode) {
                const numericAreaId = Number(area_id);
                const areaRecord = Number.isSafeInteger(numericAreaId)
                    ? await projectsRepository.findAreaById(
                          numericAreaId,
                          userId
                      )
                    : null;
                if (!areaRecord) {
                    return grouped === 'true' ? {} : { projects: [] };
                }
                areaFilterId = areaRecord.id;
            } else {
                areaFilterId = parseInt(area_id, 10) || area_id;
            }
        }

        let whereClause = plannerMode
            ? { user_id: userId, ...buildArchivedAtWhere(archiveMode) }
            : await permissionsService.ownershipOrPermissionWhere(
                  'project',
                  userId
              );

        if (statusFilter && statusFilter !== 'all') {
            if (Array.isArray(statusFilter)) {
                whereClause.status = { [Op.in]: statusFilter };
            } else {
                whereClause.status = statusFilter;
            }
        }

        if (active === 'true') {
            whereClause.status = {
                [Op.in]: ['planned', 'in_progress', 'waiting'],
            };
        } else if (active === 'false') {
            whereClause.status = { [Op.in]: ['not_started', 'done'] };
        }

        if (pin_to_sidebar === 'true') {
            whereClause.pin_to_sidebar = true;
        } else if (pin_to_sidebar === 'false') {
            whereClause.pin_to_sidebar = false;
        }

        // When filtering by area, owned projects can be filtered at the DB level.
        // Shared projects use per-user overrides, so we apply the area filter in-memory
        // after resolving overrides. We omit the DB-level area filter here and handle
        // it below to ensure shared projects' personal area placements are respected.

        const ordinaryTaskWhere = plannerMode
            ? buildOrdinaryTaskWhere({ ownerUserId: userId })
            : {};
        const projects = await projectsRepository.findAllWithFilters(
            whereClause,
            ordinaryTaskWhere
        );

        const projectUids = projects.map((p) => p.uid).filter(Boolean);
        const shareCountMap =
            await projectsRepository.getShareCounts(projectUids);

        // Load per-user area overrides (covers shared projects assigned to user's areas)
        const areaOverrides =
            await projectsRepository.getUserProjectAreaOverrides(userId);

        const enhancedProjects = projects
            .map((project) => {
                const taskStatus = calculateTaskStatus(
                    project.Tasks,
                    plannerMode
                );
                const projectJson = project.toJSON();
                const shareCount = shareCountMap[project.uid] || 0;

                const isOwner = project.user_id === userId;

                // Apply per-user area override for shared (non-owned) projects
                if (!isOwner && areaOverrides[project.id] !== undefined) {
                    const override = areaOverrides[project.id];
                    projectJson.area_id = override.area_id;
                    projectJson.Area = override.Area;
                }

                if (plannerMode) {
                    if (!projectJson.Area) projectJson.area_id = null;
                    if (!projectJson.Goal) projectJson.goal_id = null;
                    projectJson.source_template_id = null;
                    delete projectJson.Tasks;
                }

                const isActiveStatus =
                    project.status === 'planned' ||
                    project.status === 'in_progress';
                const activeTaskCount = plannerMode
                    ? taskStatus.open
                    : taskStatus.in_progress + taskStatus.not_started;
                const isStalled = isActiveStatus && activeTaskCount === 0;

                return {
                    ...projectJson,
                    tags: sortTags(projectJson.Tags),
                    due_date_at: formatDate(project.due_date_at),
                    task_status: taskStatus,
                    completion_percentage:
                        taskStatus.total > 0
                            ? Math.round(
                                  (taskStatus.done / taskStatus.total) * 100
                              )
                            : 0,
                    user_uid: projectJson.User?.uid,
                    share_count: shareCount,
                    is_shared: shareCount > 0,
                    is_stalled: isStalled,
                };
            })
            .filter((project) => {
                if (areaFilterId === null) return true;
                return project.area_id == areaFilterId;
            });

        if (grouped === 'true') {
            const groupedProjects = {};
            enhancedProjects.forEach((project) => {
                const areaName = project.Area ? project.Area.name : 'No Area';
                if (!groupedProjects[areaName]) {
                    groupedProjects[areaName] = [];
                }
                groupedProjects[areaName].push(project);
            });
            return groupedProjects;
        }

        return { projects: enhancedProjects };
    }

    /**
     * Get project by UID.
     */
    async getByUid(ownerUserId, uid, userTimezone) {
        const validatedUid = validateUid(uid);
        const project = await projectsRepository.findByUidWithIncludes(
            validatedUid,
            getConfig().lifePlannerEnabled ? ownerUserId : null
        );

        if (!project) {
            throw new NotFoundError('Project not found');
        }

        const safeTimezone = getSafeTimezone(userTimezone);
        const projectJson = project.toJSON();
        const plannerMode = getConfig().lifePlannerEnabled;
        if (plannerMode) {
            if (!projectJson.Area) projectJson.area_id = null;
            if (!projectJson.Goal) projectJson.goal_id = null;
            projectJson.source_template_id = null;
        }
        const ordinaryTaskWhere = plannerMode
            ? buildOrdinaryTaskWhere({ ownerUserId })
            : null;
        const ownerInvolvedPersonUids = plannerMode
            ? await loadOwnerInvolvedPersonUids(projectJson.Tasks || [], {
                  ordinaryTaskWhere,
              })
            : null;
        const recurringParentUidMap = plannerMode
            ? await loadRecurringParentUidMap(
                  projectJson.Tasks || [],
                  ordinaryTaskWhere
              )
            : null;
        const projectLifecycle = (task) =>
            plannerMode ? projectTaskLifecycleRow(task) : task;
        const safeTaskLinks = (task, safeParentTaskId = null) => {
            if (!plannerMode) return task;
            const recurringParentUid =
                recurringParentUidMap[task.recurring_parent_id] || null;
            return {
                ...task,
                ...plannerSafeLinkIds(task, true, ownerInvolvedPersonUids),
                parent_task_id:
                    task.parent_task_id === safeParentTaskId
                        ? task.parent_task_id
                        : null,
                recurring_parent_id: recurringParentUid
                    ? task.recurring_parent_id
                    : null,
                recurring_parent_uid: recurringParentUid,
            };
        };

        const normalizedTasks = projectJson.Tasks
            ? projectJson.Tasks.map((task) => {
                  const projectedTask = safeTaskLinks(projectLifecycle(task));
                  const normalizedTask = {
                      ...projectedTask,
                      tags: sortTags(task.Tags),
                      subtasks: (task.Subtasks || []).map((subtask) => ({
                          ...safeTaskLinks(projectLifecycle(subtask), task.id),
                          tags: sortTags(subtask.Tags),
                      })),
                      due_date: processDueDateForResponse(
                          task.due_date,
                          safeTimezone
                      ),
                  };
                  delete normalizedTask.Tags;
                  delete normalizedTask.Subtasks;
                  return normalizedTask;
              })
            : [];

        const normalizedNotes = projectJson.Notes
            ? projectJson.Notes.map((note) => {
                  const normalizedNote = { ...note, tags: sortTags(note.Tags) };
                  delete normalizedNote.Tags;
                  return normalizedNote;
              })
            : [];

        const shareCount = project.uid
            ? await projectsRepository.getShareCount(project.uid)
            : 0;

        return {
            ...projectJson,
            tags: sortTags(projectJson.Tags),
            Tasks: normalizedTasks,
            Notes: normalizedNotes,
            due_date_at: formatDate(project.due_date_at),
            user_id: project.user_id,
            share_count: shareCount,
            is_shared: shareCount > 0,
        };
    }

    /**
     * Check if project exists and return UID (for authorization).
     */
    async getProjectUidIfExists(uidOrSlug, ownerUserId = null) {
        const uid = extractUidFromSlug(uidOrSlug);
        const project = await projectsRepository.findByUid(
            uid,
            getConfig().lifePlannerEnabled ? ownerUserId : null
        );
        return project ? project.uid : null;
    }

    /**
     * Create a new project.
     */
    async create(userId, data) {
        const {
            name,
            description,
            area_id,
            goal_id,
            is_maintenance,
            priority,
            due_date_at,
            image_url,
            color,
            status,
            state,
            tags,
            Tags,
        } = data;

        const validatedName = validateName(name);
        const tagsData = tags || Tags;
        const projectUid = generateUid();

        const projectData = {
            uid: projectUid,
            name: validatedName,
            description: description || '',
            area_id: area_id || null,
            goal_id: goal_id || null,
            is_maintenance: is_maintenance || false,
            pin_to_sidebar: false,
            priority: priority || null,
            due_date_at: due_date_at || null,
            image_url: image_url || null,
            color: color || null,
            status: status || state || 'not_started',
            user_id: userId,
        };

        const project = await projectsRepository.create(projectData);

        try {
            await updateProjectTags(project, tagsData, userId);
        } catch (tagError) {
            logError(
                'Tag update failed, but project created successfully:',
                tagError.message
            );
        }

        return {
            ...project.toJSON(),
            uid: projectUid,
            tags: [],
            due_date_at: formatDate(project.due_date_at),
        };
    }

    /**
     * Update a project.
     */
    async update(userId, uid, data) {
        const validatedUid = validateUid(uid);
        const project = await projectsRepository.findOne({ uid: validatedUid });

        if (!project) {
            throw new NotFoundError('Project not found.');
        }

        const isOwner = project.user_id === userId;

        const {
            name,
            description,
            area_id,
            goal_id,
            is_maintenance,
            pin_to_sidebar,
            priority,
            due_date_at,
            image_url,
            color,
            status,
            state,
            tags,
            Tags,
        } = data;

        const tagsData = tags || Tags;
        const updateData = {};

        if (name !== undefined) updateData.name = name;
        if (description !== undefined) updateData.description = description;
        if (goal_id !== undefined)
            updateData.goal_id =
                goal_id === '' || goal_id === null ? null : goal_id;
        if (is_maintenance !== undefined)
            updateData.is_maintenance = is_maintenance;
        if (pin_to_sidebar !== undefined)
            updateData.pin_to_sidebar = pin_to_sidebar;
        if (priority !== undefined)
            updateData.priority = priority === '' ? null : priority;
        if (due_date_at !== undefined)
            updateData.due_date_at = due_date_at === '' ? null : due_date_at;
        if (image_url !== undefined)
            updateData.image_url = image_url === '' ? null : image_url;
        if (color !== undefined) updateData.color = color === '' ? null : color;
        if (status !== undefined) updateData.status = status;
        else if (state !== undefined) updateData.status = state;

        if (area_id !== undefined) {
            const resolvedAreaId = area_id === '' ? null : area_id;
            if (isOwner) {
                // Owner controls the canonical area for all users
                updateData.area_id = resolvedAreaId;
            } else {
                // Non-owners store their personal area placement without touching the project
                await projectsRepository.upsertUserProjectArea(
                    userId,
                    project.id,
                    resolvedAreaId
                );
            }
        }

        await projectsRepository.update(project, updateData);
        await updateProjectTags(project, tagsData, userId);

        const projectWithAssociations =
            await projectsRepository.findByUidWithTagsAndArea(validatedUid);
        const projectJson = projectWithAssociations.toJSON();

        return {
            ...projectJson,
            tags: sortTags(projectJson.Tags),
            due_date_at: formatDate(projectWithAssociations.due_date_at),
        };
    }

    /**
     * Delete a project.
     */
    async delete(userId, uid) {
        const validatedUid = validateUid(uid);
        const project = await projectsRepository.findOne({ uid: validatedUid });

        if (!project) {
            throw new NotFoundError('Project not found.');
        }

        await projectsRepository.deleteWithOrphaning(project, userId);
        return { message: 'Project successfully deleted' };
    }
}

module.exports = new ProjectsService();
module.exports.updateProjectTags = updateProjectTags;

const {
    installLifePlannerMethodGuards,
} = require('../planner/legacyWriteGate');

installLifePlannerMethodGuards(module.exports, {
    create: 'project.create',
    update: 'project.update',
    delete: 'project.purge',
    updateProjectTags: 'project.update',
});

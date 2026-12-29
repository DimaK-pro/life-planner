'use strict';

const goalsRepository = require('./repository');
const { Area } = require('../../models');
const { NotFoundError, ValidationError } = require('../../shared/errors');
const { getConfig } = require('../../config/config');
const {
    normalizeArchiveMode,
    buildArchivedAtWhere,
    buildOrdinaryTaskWhere,
} = require('../planner/domain/archiveFilter');
const { projectTaskLifecycleRow } = require('../planner/domain/lifecycleState');
const {
    loadOwnerInvolvedPersonUids,
    plannerSafeLinkIds,
} = require('../tasks/core/serializers');

class GoalsService {
    async getAll(userId, areaId, areaUid, archive = 'active') {
        const plannerMode = getConfig().lifePlannerEnabled;
        const archivedAtWhere = plannerMode
            ? buildArchivedAtWhere(normalizeArchiveMode(archive))
            : {};
        const ordinaryTaskWhere = plannerMode
            ? buildOrdinaryTaskWhere({ ownerUserId: userId })
            : { user_id: userId };
        if (areaUid) {
            const area = await Area.findOne({
                where: plannerMode
                    ? { uid: areaUid, user_id: userId, archived_at: null }
                    : { uid: areaUid },
            });
            if (area) {
                return goalsRepository.findAllByArea(
                    userId,
                    area.id,
                    archivedAtWhere,
                    ordinaryTaskWhere
                );
            }
            return [];
        }
        if (areaId) {
            if (plannerMode) {
                const numericAreaId = Number(areaId);
                const area = Number.isSafeInteger(numericAreaId)
                    ? await Area.findOne({
                          where: {
                              id: numericAreaId,
                              user_id: userId,
                              archived_at: null,
                          },
                          attributes: ['id'],
                      })
                    : null;
                if (!area) return [];
                areaId = area.id;
            }
            return goalsRepository.findAllByArea(
                userId,
                areaId,
                archivedAtWhere,
                ordinaryTaskWhere
            );
        }
        return goalsRepository.findAllByUser(
            userId,
            archivedAtWhere,
            ordinaryTaskWhere
        );
    }

    async getByUid(userId, uid) {
        const goal = await goalsRepository.findByUid(userId, uid);
        if (!goal) throw new NotFoundError('Goal not found');
        if (!getConfig().lifePlannerEnabled) return goal;
        const plain = goal.toJSON();
        if (!plain.Area) plain.area_id = null;
        const ordinaryTaskWhere = buildOrdinaryTaskWhere({
            ownerUserId: userId,
        });
        const ownerInvolvedPersonUids = await loadOwnerInvolvedPersonUids(
            plain.Tasks || [],
            { ordinaryTaskWhere }
        );
        const safeTaskLinks = (task) => ({
            ...task,
            ...plannerSafeLinkIds(task, true, ownerInvolvedPersonUids),
        });
        return {
            ...plain,
            Tasks: (plain.Tasks || []).map((task) => ({
                ...safeTaskLinks(projectTaskLifecycleRow(task)),
                Subtasks: (task.Subtasks || []).map((subtask) =>
                    safeTaskLinks(projectTaskLifecycleRow(subtask))
                ),
            })),
        };
    }

    async create(userId, data) {
        const { title, area_id, why, horizon, target_date, status, color } =
            data;
        if (!title || !title.trim()) {
            throw new ValidationError('Goal title is required');
        }
        return goalsRepository.create({
            user_id: userId,
            area_id: area_id || null,
            title: title.trim(),
            why: why || null,
            horizon: horizon || 'season',
            target_date: target_date || null,
            status: status || 'active',
            color: color || null,
        });
    }

    async update(userId, uid, data) {
        const goal = await goalsRepository.findByUid(userId, uid);
        if (!goal) throw new NotFoundError('Goal not found');

        const { title, area_id, why, horizon, target_date, status, color } =
            data;
        const updates = {};
        if (title !== undefined) updates.title = title.trim();
        if (area_id !== undefined) updates.area_id = area_id;
        if (why !== undefined) updates.why = why;
        if (horizon !== undefined) updates.horizon = horizon;
        if (target_date !== undefined)
            updates.target_date = target_date || null;
        if (status !== undefined) updates.status = status;
        if (color !== undefined) updates.color = color || null;

        return goalsRepository.update(goal, updates);
    }

    async delete(userId, uid) {
        const goal = await goalsRepository.findByUid(userId, uid);
        if (!goal) throw new NotFoundError('Goal not found');
        await goalsRepository.delete(goal);
    }

    async countActive(userId) {
        return goalsRepository.countActiveByUser(userId);
    }
}

const {
    installLifePlannerMethodGuards,
} = require('../planner/legacyWriteGate');

module.exports = installLifePlannerMethodGuards(new GoalsService(), {
    create: 'goal.create',
    update: 'goal.update',
    delete: 'goal.purge',
});

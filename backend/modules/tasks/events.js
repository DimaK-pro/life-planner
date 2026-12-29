const express = require('express');
const { Op } = require('sequelize');
const { Task, Project } = require('../../models');
const { isValidUid } = require('../../utils/slug-utils');
const { isValidTaskUid } = require('./utils/validation');
const {
    getTaskTimeline,
    getTaskCompletionTime,
    getUserProductivityMetrics,
    getTaskActivitySummary,
} = require('./taskEventService');
const { logError } = require('../../services/logService');
const permissionsService = require('../../services/permissionsService');
const { getConfig } = require('../../config/config');
const { buildOrdinaryTaskWhere } = require('../planner/domain/archiveFilter');
const {
    buildCanonicalTaskReadWhere,
} = require('../planner/domain/lifecycleState');
const router = express.Router();

function eventOrdinaryTaskWhere(req) {
    return getConfig().lifePlannerEnabled
        ? buildCanonicalTaskReadWhere(
              buildOrdinaryTaskWhere({ ownerUserId: req.currentUser.id })
          )
        : null;
}

async function findReadableTask(req, ordinaryTaskWhere) {
    if (ordinaryTaskWhere !== null) {
        return Task.findOne({
            where: { uid: req.params.uid, ...ordinaryTaskWhere },
        });
    }

    const access = await permissionsService.getAccess(
        req.currentUser.id,
        'task',
        req.params.uid
    );
    if (access === 'none') return null;
    return Task.findOne({ where: { uid: req.params.uid } });
}

// GET /api/task/:uid/timeline - Get task event timeline
router.get('/task/:uid/timeline', async (req, res) => {
    try {
        if (!isValidTaskUid(req.params.uid))
            return res.status(400).json({ error: 'Invalid UID' });

        const ordinaryTaskWhere = eventOrdinaryTaskWhere(req);
        const task = await findReadableTask(req, ordinaryTaskWhere);
        if (!task) return res.status(404).json({ error: 'Task not found' });

        const timeline = await getTaskTimeline(task.id, ordinaryTaskWhere);

        res.json(timeline);
    } catch (error) {
        logError('Error fetching task timeline:', error);
        res.status(500).json({ error: 'Failed to fetch task timeline' });
    }
});

// GET /api/task/:uid/completion-time - Get task completion analytics
router.get('/task/:uid/completion-time', async (req, res) => {
    try {
        if (!isValidTaskUid(req.params.uid))
            return res.status(400).json({ error: 'Invalid UID' });

        const ordinaryTaskWhere = eventOrdinaryTaskWhere(req);
        const task = await findReadableTask(req, ordinaryTaskWhere);
        if (!task) return res.status(404).json({ error: 'Task not found' });

        const completionTime = await getTaskCompletionTime(
            task.id,
            ordinaryTaskWhere
        );

        if (!completionTime) {
            return res
                .status(404)
                .json({ error: 'Task completion data not found' });
        }

        res.json(completionTime);
    } catch (error) {
        logError('Error fetching task completion time:', error);
        res.status(500).json({ error: 'Failed to fetch task completion time' });
    }
});

// GET /api/user/productivity-metrics - Get user productivity metrics
router.get('/user/productivity-metrics', async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        const metrics = await getUserProductivityMetrics(
            req.currentUser.id,
            startDate ? new Date(startDate) : null,
            endDate ? new Date(endDate) : null,
            eventOrdinaryTaskWhere(req)
        );

        res.json(metrics);
    } catch (error) {
        logError('Error fetching productivity metrics:', error);
        res.status(500).json({ error: 'Failed to fetch productivity metrics' });
    }
});

// GET /api/user/activity-summary - Get task activity summary
router.get('/user/activity-summary', async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        if (!startDate || !endDate) {
            return res
                .status(400)
                .json({ error: 'startDate and endDate are required' });
        }

        const activitySummary = await getTaskActivitySummary(
            req.currentUser.id,
            new Date(startDate),
            new Date(endDate),
            eventOrdinaryTaskWhere(req)
        );

        res.json(activitySummary);
    } catch (error) {
        logError('Error fetching activity summary:', error);
        res.status(500).json({ error: 'Failed to fetch activity summary' });
    }
});

// GET /api/tasks/completion-analytics - Get completion time analytics for multiple tasks
router.get('/tasks/completion-analytics', async (req, res) => {
    try {
        const { limit = 50, offset = 0, projectUid } = req.query;
        const ordinaryTaskWhere = eventOrdinaryTaskWhere(req);
        const projectFilter = {};

        // If projectUid is provided, find the project and filter by its ID
        if (projectUid) {
            if (!isValidUid(projectUid)) {
                return res.status(400).json({ error: 'Invalid project UID' });
            }

            const project = await Project.findOne({
                where: {
                    uid: projectUid,
                    user_id: req.currentUser.id,
                    ...(ordinaryTaskWhere === null
                        ? {}
                        : { archived_at: null }),
                },
            });

            if (!project) {
                return res.status(404).json({ error: 'Project not found' });
            }

            projectFilter.project_id = project.id;
        }

        const where =
            ordinaryTaskWhere === null
                ? { user_id: req.currentUser.id, status: 2, ...projectFilter }
                : {
                      [Op.and]: [
                          ordinaryTaskWhere,
                          {
                              status: Task.STATUS.DONE,
                              ...projectFilter,
                          },
                      ],
                  };

        const completedTasks = await Task.findAll({
            where,
            include: [
                {
                    model: Project,
                    attributes: ['name'],
                    where:
                        ordinaryTaskWhere === null
                            ? undefined
                            : {
                                  user_id: req.currentUser.id,
                                  archived_at: null,
                              },
                    required: false,
                },
            ],
            order: [['completed_at', 'DESC']],
            limit: parseInt(limit),
            offset: parseInt(offset),
        });

        // Get completion time analytics for each task
        const analytics = [];
        for (const task of completedTasks) {
            const completionTime = await getTaskCompletionTime(
                task.id,
                ordinaryTaskWhere
            );
            if (completionTime) {
                analytics.push({
                    task_id: task.id,
                    task_name: task.name,
                    project_name: task.Project?.name || null,
                    ...completionTime,
                });
            }
        }

        // Calculate summary statistics
        const hours = analytics
            .map((row) => row.duration_hours)
            .sort((a, b) => a - b);
        const middle = Math.floor(hours.length / 2);
        const summary = {
            total_tasks: analytics.length,
            average_completion_hours: analytics.length
                ? analytics.reduce(
                      (sum, item) => sum + item.duration_hours,
                      0
                  ) / analytics.length
                : 0,
            median_completion_hours: hours.length
                ? hours.length % 2
                    ? hours[middle]
                    : (hours[middle - 1] + hours[middle]) / 2
                : 0,
            fastest_completion: hours.length ? hours[0] : 0,
            slowest_completion: hours.length ? hours[hours.length - 1] : 0,
        };

        res.json({
            tasks: analytics,
            summary,
        });
    } catch (error) {
        logError('Error fetching completion analytics:', error);
        res.status(500).json({ error: 'Failed to fetch completion analytics' });
    }
});

module.exports = router;

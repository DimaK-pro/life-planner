const { hasAccess } = require('../../../middleware/authorize');
const { Task } = require('../../../models');
const { getConfig } = require('../../../config/config');
const {
    buildOrdinaryTaskWhere,
} = require('../../planner/domain/archiveFilter');
const { getTaskIncludesWithSubtasks } = require('../utils/constants');
const {
    buildCanonicalTaskReadWhere,
} = require('../../planner/domain/lifecycleState');

const baselineTaskReadAccess = hasAccess(
    'ro',
    'task',
    async (req) => {
        return req.params.uid;
    },
    { notFoundMessage: 'Task not found.' }
);

async function requireTaskReadAccess(req, res, next) {
    if (!getConfig().lifePlannerEnabled) {
        return baselineTaskReadAccess(req, res, next);
    }

    try {
        const ownerUserId = req.authUserId || req.currentUser?.id;
        const ordinaryTaskWhere = buildOrdinaryTaskWhere({ ownerUserId });
        const task = await Task.findOne({
            where: {
                uid: req.params.uid,
                ...buildCanonicalTaskReadWhere(ordinaryTaskWhere),
            },
            include: getTaskIncludesWithSubtasks(ordinaryTaskWhere),
        });
        if (!task) return res.status(404).json({ error: 'Task not found.' });
        req.plannerTask = task;
        req.ordinaryTaskWhere = ordinaryTaskWhere;
        return next();
    } catch (error) {
        return next(error);
    }
}

const requireTaskWriteAccess = hasAccess(
    'rw',
    'task',
    async (req) => {
        return req.params.uid;
    },
    { notFoundMessage: 'Task not found.' }
);

module.exports = {
    requireTaskReadAccess,
    requireTaskWriteAccess,
};

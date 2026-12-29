'use strict';
const routes = require('./routes');
const {
    createLifePlannerMcpLimiters,
    requireLifePlannerMcpMedia,
    authenticateLifePlannerMcp,
} = require('./lifePlannerMiddleware');
const { createLifePlannerTools } = require('./lifePlannerToolRegistry');
const {
    handleLifePlannerMcpHttpRequest,
} = require('./lifePlannerHttpTransport');

module.exports = {
    routes,
    startMcpServer: require('./server'),
    createLifePlannerMcpRouter: routes.createLifePlannerMcpRouter,
    createLifePlannerMcpLimiters,
    requireLifePlannerMcpMedia,
    authenticateLifePlannerMcp,
    createLifePlannerTools,
    handleLifePlannerMcpHttpRequest,
};

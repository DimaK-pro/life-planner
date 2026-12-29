'use strict';

const express = require('express');

const PLANNER_JSON_LIMIT_BYTES = 262144;
const PLANNER_MUTATION_PATHS = Object.freeze([
    '/changes/preview',
    '/changes/apply',
    '/mcp-token',
]);
const PLANNER_MUTATION_PATH_SET = new Set(PLANNER_MUTATION_PATHS);

function isPlannerMutationRequest(req) {
    return (
        req?.method === 'POST' &&
        typeof req.path === 'string' &&
        PLANNER_MUTATION_PATH_SET.has(req.path)
    );
}

function createPlannerJsonBodyParser() {
    const parser = express.json({
        limit: PLANNER_JSON_LIMIT_BYTES,
        inflate: true,
        strict: true,
        type: 'application/json',
    });

    return function plannerJsonBody(req, res, next) {
        if (!isPlannerMutationRequest(req)) return next();

        if (
            !req.get('Content-Type') ||
            req.is('application/json') !== 'application/json'
        ) {
            return res.status(415).json({
                code: 'UNSUPPORTED_MEDIA_TYPE',
                allowed: 'application/json',
            });
        }

        return parser(req, res, (error) => {
            if (error?.type === 'entity.too.large') {
                return res.status(413).json({
                    code: 'PAYLOAD_TOO_LARGE',
                    limit_bytes: PLANNER_JSON_LIMIT_BYTES,
                });
            }
            return error ? next(error) : next();
        });
    };
}

module.exports = {
    PLANNER_JSON_LIMIT_BYTES,
    PLANNER_MUTATION_PATHS,
    isPlannerMutationRequest,
    createPlannerJsonBodyParser,
};

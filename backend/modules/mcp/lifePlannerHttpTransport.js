'use strict';

const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const {
    StreamableHTTPServerTransport,
} = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const {
    CallToolRequestSchema,
    ListToolsRequestSchema,
    McpError,
    ErrorCode,
} = require('@modelcontextprotocol/sdk/types.js');
const { PlannerError } = require('../planner/domain/errors');
const { canonicalize } = require('../planner/domain/canonical-json');

let activeConnections = 0;

function publicDefinition({ handler: _handler, ...definition }) {
    return definition;
}
function toolResult(value) {
    return {
        content: [{ type: 'text', text: canonicalize(value) }],
        structuredContent: value,
    };
}
function toolError(error) {
    const safe = error instanceof PlannerError;
    const body = {
        error: {
            code: safe ? error.code : 'INTERNAL_ERROR',
            message: safe ? error.message : 'Planner request failed',
            details: safe ? error.details || {} : {},
        },
    };
    return { ...toolResult(body), isError: true };
}

function handleLifePlannerMcpHttpRequest({ tools }) {
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    if (
        byName.size !== tools.length ||
        [...byName.keys()].join(',') !==
            'get_planner_context,preview_planner_changes,apply_planner_changes'
    ) {
        throw new Error('INVALID_LIFE_PLANNER_TOOL_REGISTRY');
    }
    return async (req, res, next) => {
        const server = new Server(
            { name: 'tududi-life-planner', version: '1.0.0' },
            { capabilities: { tools: {} } }
        );
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
        });
        activeConnections += 1;
        let cleanupPromise = null;
        const cleanup = () => {
            if (cleanupPromise) return cleanupPromise;
            cleanupPromise = Promise.allSettled([
                Promise.resolve().then(() => transport.close()),
                Promise.resolve().then(() => server.close()),
            ]).then(() => {
                activeConnections -= 1;
            });
            return cleanupPromise;
        };
        res.once('finish', () => {
            void cleanup();
        });
        res.once('close', () => {
            void cleanup();
        });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: tools.map(publicDefinition),
        }));
        server.setRequestHandler(CallToolRequestSchema, async (request) => {
            const tool = byName.get(request.params.name);
            if (!tool)
                throw new McpError(
                    ErrorCode.InvalidParams,
                    `Unknown tool: ${request.params.name}`
                );
            try {
                const value = await tool.handler(
                    request.params.arguments || {},
                    { actor: req.plannerActor }
                );
                return toolResult(value);
            } catch (error) {
                return toolError(error);
            }
        });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (error) {
            await cleanup();
            if (res.headersSent) return;
            return next(error);
        } finally {
            if (res.writableEnded) await cleanup();
        }
    };
}

function getActiveLifePlannerMcpConnectionCount() {
    return activeConnections;
}

module.exports = {
    handleLifePlannerMcpHttpRequest,
    getActiveLifePlannerMcpConnectionCount,
    toolError,
};

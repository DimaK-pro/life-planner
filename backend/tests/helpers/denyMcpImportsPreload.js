'use strict';

const Module = require('node:module');
const path = require('node:path');

const backendRoot = path.resolve(__dirname, '../..');
const modelsDirectory = path.join(backendRoot, 'models') + path.sep;
const forbiddenFiles = new Set([
    path.join(backendRoot, 'modules/users/apiTokenService.js'),
    path.join(backendRoot, 'modules/mcp/toolRegistry.js'),
]);
const originalLoad = Module._load;

Module._load = function denyMcpRuntimeImports(request, parent, isMain) {
    let forbidden = String(request).startsWith('@modelcontextprotocol/sdk/');

    if (!forbidden) {
        const resolved = Module._resolveFilename(request, parent, isMain);
        forbidden =
            resolved.startsWith(modelsDirectory) ||
            forbiddenFiles.has(resolved);
    }

    if (forbidden) {
        process.stderr.write(`MCP_FORBIDDEN_IMPORT:${request}\n`);
        process.exit(90);
    }

    return originalLoad.apply(this, arguments);
};

process.on('uncaughtException', (error) => {
    const result = {
        code: error.code,
        message: error.message,
        capability: error.capability,
    };
    process.stderr.write(`MCP_DIRECT_RESULT:${JSON.stringify(result)}\n`);
    const denied =
        error.code === 'ABILITY_DENIED' &&
        error.message === 'ABILITY_DENIED' &&
        error.capability === 'mcp.stdio';
    process.exit(denied ? 86 : 87);
});

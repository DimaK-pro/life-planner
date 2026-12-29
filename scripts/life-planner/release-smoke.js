#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { validateLoopbackHttp } = require('./validate-loopback-url');
const { verifyArtifactBindings } = require('./verify-release');
const MAX_RESPONSE_BYTES = 262144,
    RELEASE_SMOKE_APPLY_REQUEST_ID = '00000000-0000-4000-8000-0000000000eb';
function arg(name) {
    const index = process.argv.indexOf(name);
    if (index < 0 || !process.argv[index + 1])
        throw new Error(`missing ${name}`);
    return process.argv[index + 1];
}
async function readBounded(response, limit = MAX_RESPONSE_BYTES) {
    if (!response.body) return '';
    const reader = response.body.getReader(),
        decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0,
        text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > limit) {
                await reader.cancel();
                throw new Error('MCP_RESPONSE_TOO_LARGE');
            }
            text += decoder.decode(value, { stream: true });
        }
        return text + decoder.decode();
    } finally {
        reader.releaseLock();
    }
}
function parseSse(text) {
    const payloads = [];
    for (const event of text
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split(/\n\n+/)) {
        const data = [];
        for (const line of event.split('\n')) {
            if (
                !line ||
                line.startsWith(':') ||
                /^(event|id|retry):/.test(line)
            )
                continue;
            if (!line.startsWith('data:')) throw new Error('MCP_SSE_FIELD');
            data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length) payloads.push(JSON.parse(data.join('\n')));
    }
    if (payloads.length !== 1) throw new Error('MCP_RESPONSE_COUNT');
    return payloads[0];
}
async function parseMcpHttpResponse(response, expectedId) {
    if (!response.ok) {
        await readBounded(response);
        throw new Error(`MCP_HTTP_${response.status}`);
    }
    const type = (response.headers.get('content-type') || '')
        .split(';', 1)[0]
        .trim()
        .toLowerCase();
    if (!['application/json', 'text/event-stream'].includes(type)) {
        await readBounded(response);
        throw new Error('MCP_CONTENT_TYPE');
    }
    const text = await readBounded(response),
        envelope =
            type === 'text/event-stream' ? parseSse(text) : JSON.parse(text);
    if (
        !envelope ||
        envelope.jsonrpc !== '2.0' ||
        envelope.id !== expectedId ||
        Object.hasOwn(envelope, 'result') === Object.hasOwn(envelope, 'error')
    )
        throw new Error('MCP_RESPONSE_ID');
    if (envelope.error)
        throw new Error(`MCP_RPC_${String(envelope.error.code)}`);
    return envelope.result;
}
function decodeToolResult(result) {
    if (
        !result ||
        result.isError === true ||
        !Array.isArray(result.content) ||
        result.content.length !== 1 ||
        result.content[0]?.type !== 'text' ||
        typeof result.content[0].text !== 'string'
    )
        throw new Error('MCP_TOOL_CONTENT');
    const decoded = JSON.parse(result.content[0].text);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded))
        throw new Error('MCP_TOOL_CONTENT');
    if (
        result.structuredContent !== undefined &&
        !isDeepStrictEqual(result.structuredContent, decoded)
    )
        throw new Error('MCP_TOOL_CONTENT_MISMATCH');
    return decoded;
}
function readToken(file) {
    const before = fs.lstatSync(file);
    if (
        !before.isFile() ||
        before.isSymbolicLink() ||
        (before.mode & 0o077) !== 0
    )
        throw new Error('SMOKE_TOKEN_FILE');
    const fd = fs.openSync(
        file,
        fs.constants.O_RDONLY |
            fs.constants.O_NONBLOCK |
            fs.constants.O_NOFOLLOW
    );
    try {
        const opened = fs.fstatSync(fd),
            token = fs.readFileSync(fd, 'utf8').trim(),
            after = fs.lstatSync(file);
        if (
            opened.dev !== before.dev ||
            opened.ino !== before.ino ||
            after.dev !== opened.dev ||
            after.ino !== opened.ino ||
            !/^tt_[0-9a-f]{64}$/.test(token)
        )
            throw new Error('SMOKE_TOKEN_FILE_CHANGED');
        return token;
    } finally {
        fs.closeSync(fd);
    }
}
async function main() {
    const root = path.resolve(arg('--repo-root')),
        manifest = path.resolve(arg('--manifest')),
        base = validateLoopbackHttp(arg('--base-url')),
        token = readToken(path.resolve(arg('--token-file')));
    verifyArtifactBindings({
        root,
        file: manifest,
        imageArchive: path.resolve(arg('--image-archive')),
        hermesArchive: path.resolve(arg('--hermes-archive')),
        backupPair: path.resolve(arg('--backup-pair')),
        previousManifest: path.resolve(arg('--previous-manifest')),
        previousImageArchive: path.resolve(arg('--previous-image-archive')),
        previousHermesArchive: path.resolve(arg('--previous-hermes-archive')),
        previousBackupPair: path.resolve(arg('--previous-backup-pair')),
    });
    const expected = JSON.parse(fs.readFileSync(manifest, 'utf8')).app
        .local_image_id;
    if (arg('--running-image-id') !== expected)
        throw new Error('RUNNING_IMAGE_ID_MISMATCH');
    const healthResponse = await fetch(new URL('api/health', base), {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { accept: 'application/json' },
    });
    if (
        !healthResponse.ok ||
        !(healthResponse.headers.get('content-type') || '')
            .toLowerCase()
            .startsWith('application/json')
    )
        throw new Error(`HEALTH_${healthResponse.status}`);
    const health = JSON.parse(await readBounded(healthResponse));
    if (health.status !== 'ok') throw new Error('HEALTH_NOT_READY');
    let id = 0;
    async function rpc(method, params) {
        const requestId = ++id;
        let response;
        try {
            response = await fetch(new URL('api/mcp/life-planner', base), {
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.timeout(10000),
                headers: {
                    authorization: `Bearer ${token}`,
                    'content-type': 'application/json',
                    accept: 'application/json, text/event-stream',
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: requestId,
                    method,
                    params,
                }),
            });
        } catch (error) {
            throw new Error(`MCP_TRANSPORT_${method}_${error.name}`);
        }
        return parseMcpHttpResponse(response, requestId);
    }
    const listed = await rpc('tools/list', {}),
        names = listed.tools.map((tool) => tool.name);
    if (
        JSON.stringify(names) !==
        JSON.stringify([
            'get_planner_context',
            'preview_planner_changes',
            'apply_planner_changes',
        ])
    )
        throw new Error('THREE_TOOL_SURFACE_MISMATCH');
    const context = decodeToolResult(
        await rpc('tools/call', {
            name: 'get_planner_context',
            arguments: {
                from: '2026-09-01',
                to: '2026-09-08',
                query: null,
                include_archived: false,
            },
        })
    );
    const operation = {
        type: 'task_create',
        uid: '00000000-0000-4000-8000-0000000000ea',
        name: 'Disposable release smoke',
        expected_absent: true,
    };
    const preview = decodeToolResult(
        await rpc('tools/call', {
            name: 'preview_planner_changes',
            arguments: {
                contract_version: 1,
                context_from: '2026-09-01',
                context_to: '2026-09-08',
                context_etag: context.context_etag,
                operations: [operation],
            },
        })
    );
    const applied = decodeToolResult(
        await rpc('tools/call', {
            name: 'apply_planner_changes',
            arguments: {
                contract_version: 1,
                request_id: RELEASE_SMOKE_APPLY_REQUEST_ID,
                context_from: '2026-09-01',
                context_to: '2026-09-08',
                context_etag: context.context_etag,
                operations: [operation],
                preview_hash: preview.preview_hash,
                impact_hash: preview.impact_hash,
                protected_choices: {},
            },
        })
    );
    if (
        applied.contract_version !== 1 ||
        applied.request_id !== RELEASE_SMOKE_APPLY_REQUEST_ID ||
        !Array.isArray(applied.effects) ||
        typeof applied.context_etag !== 'string'
    )
        throw new Error('APPLY_RESPONSE_INVALID');
    process.stdout.write(
        JSON.stringify({
            health: 'ready',
            tools: names,
            request_id: applied.request_id,
        }) + '\n'
    );
}
if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
module.exports = {
    readBounded,
    parseMcpHttpResponse,
    decodeToolResult,
    releaseSmokeApplyRequestId: RELEASE_SMOKE_APPLY_REQUEST_ID,
};

#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validateLoopbackHttp } = require('./validate-loopback-url');
const {
    parseMcpHttpResponse,
    releaseSmokeApplyRequestId,
} = require('./release-smoke');
const RO =
    fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;
const IDS = [
    '00000000-0000-4000-8000-0000000002e1',
    '00000000-0000-4000-8000-0000000002e2',
    '00000000-0000-4000-8000-0000000002e3',
    '00000000-0000-4000-8000-0000000002e4',
    '00000000-0000-4000-8000-0000000002e5',
    '00000000-0000-4000-8000-0000000002e6',
    '00000000-0000-4000-8000-0000000002e7',
    '00000000-0000-4000-8000-0000000002e8',
    '00000000-0000-4000-8000-0000000002e9',
    '00000000-0000-4000-8000-0000000002ea',
    '00000000-0000-4000-8000-0000000002eb',
    '00000000-0000-4000-8000-0000000002ec',
    '00000000-0000-4000-8000-0000000002ef',
    '00000000-0000-4000-8000-0000000002f0',
];
const RECOVERY_FLOWS = Object.freeze({
    seed: Object.freeze({
        issue: IDS[11],
        apply: IDS[10],
        revoke: IDS[9],
    }),
    stage: Object.freeze({
        issue: IDS[0],
        task: IDS[1],
        apply: IDS[2],
        revoke: IDS[3],
    }),
    postPromote: Object.freeze({
        issue: IDS[4],
        task: IDS[5],
        apply: IDS[6],
        push: IDS[13],
    }),
    rollback: Object.freeze({
        issue: IDS[7],
        task: IDS[8],
        apply: IDS[9],
        revoke: IDS[12],
    }),
});
const RECOVERY_RECEIPT_KEY_SETS = Object.freeze({
    restored: Object.freeze([
        RECOVERY_FLOWS.seed.issue,
        RECOVERY_FLOWS.seed.apply,
        RECOVERY_FLOWS.seed.revoke,
        RECOVERY_FLOWS.stage.issue,
        RECOVERY_FLOWS.stage.apply,
        RECOVERY_FLOWS.stage.revoke,
        RECOVERY_FLOWS.postPromote.issue,
        RECOVERY_FLOWS.postPromote.apply,
        RECOVERY_FLOWS.postPromote.push,
    ]),
    rollback: Object.freeze([
        releaseSmokeApplyRequestId,
        RECOVERY_FLOWS.seed.issue,
        RECOVERY_FLOWS.seed.apply,
        RECOVERY_FLOWS.rollback.issue,
        RECOVERY_FLOWS.rollback.apply,
        RECOVERY_FLOWS.rollback.revoke,
    ]),
});
const SEED_TASK = '00000000-0000-4000-8000-0000000002ed',
    SEED_BLOCK = '00000000-0000-4000-8000-0000000002ee',
    PRE_BACKUP_ABSENT = '00000000-0000-4000-8000-0000000000ea';
function arg(name) {
    const index = process.argv.indexOf(name);
    if (index < 0 || !process.argv[index + 1])
        throw new Error(`missing ${name}`);
    return process.argv[index + 1];
}
function optionalArg(name) {
    const index = process.argv.indexOf(name);
    return index < 0 ? null : process.argv[index + 1] || null;
}
function secret(file) {
    const before = fs.lstatSync(file);
    if (
        !before.isFile() ||
        before.isSymbolicLink() ||
        (before.mode & 0o077) !== 0
    )
        throw new Error('RECOVERY_SECRET_FILE');
    const fd = fs.openSync(file, RO);
    try {
        const opened = fs.fstatSync(fd),
            value = fs.readFileSync(fd),
            after = fs.lstatSync(file);
        if (
            opened.dev !== before.dev ||
            opened.ino !== before.ino ||
            after.dev !== opened.dev ||
            after.ino !== opened.ino ||
            value.length < 1 ||
            value.length > 1024 * 1024
        )
            throw new Error('RECOVERY_SECRET_CHANGED');
        return value.toString('utf8').trim();
    } finally {
        fs.closeSync(fd);
    }
}
async function body(response) {
    const value = Buffer.from(await response.arrayBuffer());
    if (value.length > 262144) throw new Error('RECOVERY_HTTP_TOO_LARGE');
    if (!value.length) return {};
    try {
        return JSON.parse(value.toString('utf8'));
    } catch {
        throw new Error('RECOVERY_HTTP_JSON');
    }
}
function responseCookies(response) {
    const rows =
        typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie()
            : [response.headers.get('set-cookie')].filter(Boolean);
    return rows.map((row) => row.split(';', 1)[0]).join('; ');
}
async function request(base, pathname, options = {}) {
    const headers = { accept: 'application/json' };
    if (options.cookie) headers.cookie = options.cookie;
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    if (options.csrf) headers['x-csrf-token'] = options.csrf;
    if (options.body !== undefined)
        headers['content-type'] = 'application/json';
    Object.assign(headers, options.headers || {});
    const response = await fetch(new URL(pathname, base), {
        method: options.method || 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers,
        body:
            options.body === undefined
                ? undefined
                : JSON.stringify(options.body),
    });
    return { response, value: await body(response) };
}
async function ownerSession(base, emailFile, passwordFile) {
    const login = await request(base, 'api/login', {
        method: 'POST',
        body: { email: secret(emailFile), password: secret(passwordFile) },
    });
    if (!login.response.ok)
        throw new Error(`RECOVERY_LOGIN_${login.response.status}`);
    const cookie = responseCookies(login.response);
    if (!cookie) throw new Error('RECOVERY_LOGIN_COOKIE');
    const csrf = await request(base, 'api/csrf-token', { cookie });
    if (
        !csrf.response.ok ||
        typeof csrf.value.csrfToken !== 'string' ||
        !csrf.value.csrfToken
    )
        throw new Error('RECOVERY_CSRF');
    return { cookie, csrf: csrf.value.csrfToken };
}
async function issueToken(base, session, key) {
    const listed = await request(base, 'api/planner/mcp-token', {
            cookie: session.cookie,
        }),
        etag = listed.response.headers.get('etag');
    if (!listed.response.ok || !etag) throw new Error('RECOVERY_TOKEN_LIST');
    const issued = await request(base, 'api/planner/mcp-token', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        headers: { 'if-match': etag, 'idempotency-key': key },
        body: { name: 'Restored Hermes', expires_at: null },
    });
    if (
        !issued.response.ok ||
        !/^tt_[0-9a-f]{64}$/.test(issued.value.token || '') ||
        !Number.isSafeInteger(issued.value.credential?.id)
    )
        throw new Error('RECOVERY_TOKEN_ISSUE');
    return { raw: issued.value.token, id: issued.value.credential.id };
}
async function revokeToken(base, session, id, key) {
    const listed = await request(base, 'api/planner/mcp-token', {
            cookie: session.cookie,
        }),
        etag = listed.response.headers.get('etag');
    if (!listed.response.ok || !etag) throw new Error('RECOVERY_TOKEN_RELOAD');
    const revoked = await request(base, `api/planner/mcp-token/${id}`, {
        method: 'DELETE',
        cookie: session.cookie,
        csrf: session.csrf,
        headers: { 'if-match': etag, 'idempotency-key': key },
    });
    if (!revoked.response.ok) throw new Error('RECOVERY_TOKEN_REVOKE');
}
async function rpc(base, token, id, method, params) {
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
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
    } catch (error) {
        throw new Error(`RECOVERY_MCP_TRANSPORT_${method}_${error.name}`);
    }
    return parseMcpHttpResponse(response, id);
}
function decoded(result) {
    if (
        result?.isError ||
        !Array.isArray(result?.content) ||
        result.content.length !== 1 ||
        result.content[0]?.type !== 'text'
    )
        throw new Error('RECOVERY_MCP_CONTENT');
    return JSON.parse(result.content[0].text);
}
async function plannerSmoke(base, token, taskUid, requestId) {
    const listed = await rpc(base, token, 1, 'tools/list', {}),
        names = listed.tools.map((row) => row.name);
    if (
        JSON.stringify(names) !==
        JSON.stringify([
            'get_planner_context',
            'preview_planner_changes',
            'apply_planner_changes',
        ])
    )
        throw new Error('RECOVERY_TOOL_SURFACE');
    const context = decoded(
        await rpc(base, token, 2, 'tools/call', {
            name: 'get_planner_context',
            arguments: {
                from: '2026-09-01',
                to: '2026-09-08',
                query: null,
                include_archived: false,
            },
        })
    );
    if (!Array.isArray(context.tasks)) throw new Error('RECOVERY_TASK_CONTEXT');
    const matches = context.tasks.filter((row) => row?.uid === taskUid);
    if (matches.length > 1) throw new Error('RECOVERY_TASK_DUPLICATE');
    const current = matches[0],
        firstName = 'Restored acceptance task',
        retryName = 'Restored acceptance task (retry)';
    let operation, applyRequestId;
    if (!current) {
        operation = {
            type: 'task_create',
            uid: taskUid,
            name: firstName,
            expected_absent: true,
        };
        applyRequestId = requestId;
    } else {
        if (
            ![firstName, retryName].includes(current.name) ||
            !Number.isSafeInteger(current.planner_revision) ||
            current.planner_revision < 1
        )
            throw new Error('RECOVERY_TASK_CONFLICT');
        const nextName = current.name === firstName ? retryName : firstName,
            digest = crypto
                .createHash('sha256')
                .update(
                    `${taskUid}\n${current.planner_revision}\n${nextName}\n`,
                    'utf8'
                )
                .digest();
        digest[6] = (digest[6] & 0x0f) | 0x40;
        digest[8] = (digest[8] & 0x3f) | 0x80;
        const hex = digest.subarray(0, 16).toString('hex');
        applyRequestId = [
            hex.slice(0, 8),
            hex.slice(8, 12),
            hex.slice(12, 16),
            hex.slice(16, 20),
            hex.slice(20),
        ].join('-');
        operation = {
            type: 'task_update',
            uid: taskUid,
            name: nextName,
            expected_revision: current.planner_revision,
        };
    }
    const preview = decoded(
        await rpc(base, token, 3, 'tools/call', {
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
    const applied = decoded(
        await rpc(base, token, 4, 'tools/call', {
            name: 'apply_planner_changes',
            arguments: {
                contract_version: 1,
                request_id: applyRequestId,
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
    if (applied.request_id !== applyRequestId)
        throw new Error('RECOVERY_APPLY');
    return names;
}
async function seedRecoveryState(base, token) {
    const context = decoded(
            await rpc(base, token, 20, 'tools/call', {
                name: 'get_planner_context',
                arguments: {
                    from: '2026-09-01',
                    to: '2026-09-08',
                    query: null,
                    include_archived: false,
                },
            })
        ),
        operations = [
            {
                type: 'task_create',
                uid: SEED_TASK,
                name: 'Recovery seed task',
                estimated_minutes: 45,
                expected_absent: true,
            },
            {
                type: 'block_create',
                uid: SEED_BLOCK,
                task_uid: SEED_TASK,
                kind: 'task',
                start_at: '2026-09-01T20:00:00.000Z',
                end_at: '2026-09-01T20:45:00.000Z',
                lock_policy: 'flexible',
                notification_mode: 'default',
                expected_absent: true,
            },
        ],
        baseArgs = {
            contract_version: 1,
            context_from: '2026-09-01',
            context_to: '2026-09-08',
            context_etag: context.context_etag,
            operations,
        },
        preview = decoded(
            await rpc(base, token, 21, 'tools/call', {
                name: 'preview_planner_changes',
                arguments: baseArgs,
            })
        ),
        applied = decoded(
            await rpc(base, token, 22, 'tools/call', {
                name: 'apply_planner_changes',
                arguments: {
                    ...baseArgs,
                    request_id: RECOVERY_FLOWS.seed.apply,
                    preview_hash: preview.preview_hash,
                    impact_hash: preview.impact_hash,
                    protected_choices: {},
                },
            })
        );
    if (applied.request_id !== RECOVERY_FLOWS.seed.apply)
        throw new Error('RECOVERY_SEED_APPLY');
}
async function assertRecoveredSeed(base, token) {
    const context = decoded(
            await rpc(base, token, 30, 'tools/call', {
                name: 'get_planner_context',
                arguments: {
                    from: '2026-09-01',
                    to: '2026-09-08',
                    query: null,
                    include_archived: false,
                },
            })
        ),
        tasks = Array.isArray(context.tasks) ? context.tasks : [],
        blocks = Array.isArray(context.blocks) ? context.blocks : [];
    if (
        !tasks.some((row) => row.uid === SEED_TASK) ||
        !blocks.some(
            (row) => row.uid === SEED_BLOCK && row.task_uid === SEED_TASK
        ) ||
        tasks.some((row) => row.uid === PRE_BACKUP_ABSENT)
    )
        throw new Error('RECOVERY_SEEDED_STATE_MISMATCH');
}
async function deniedOld(base, cookieFile, tokenFile) {
    const oldCookie = secret(cookieFile),
        oldToken = secret(tokenFile);
    const session = await request(base, 'api/current_user', {
        cookie: oldCookie,
    });
    const http = await request(
        base,
        'api/planner/context?from=2026-09-01&to=2026-09-08',
        { token: oldToken }
    );
    const mcp = await request(base, 'api/mcp/life-planner', {
        method: 'POST',
        token: oldToken,
        body: { jsonrpc: '2.0', id: 90, method: 'tools/list', params: {} },
    });
    if (
        session.response.status !== 401 ||
        session.value?.code !== 'AUTHENTICATION_REQUIRED' ||
        ![401, 403].includes(http.response.status) ||
        ![401, 403].includes(mcp.response.status)
    )
        throw new Error('RECOVERY_OLD_CREDENTIAL_ACCEPTED');
}
function writeReceipt(file, value) {
    if (fs.existsSync(file)) throw new Error('RECOVERY_RECEIPT_EXISTS');
    const parent = path.dirname(path.resolve(file)),
        temporary = path.join(parent, `.recovery-receipt-${process.pid}.tmp`),
        fd = fs.openSync(
            temporary,
            fs.constants.O_WRONLY |
                fs.constants.O_CREAT |
                fs.constants.O_EXCL |
                fs.constants.O_NOFOLLOW,
            0o600
        );
    try {
        fs.writeFileSync(fd, JSON.stringify(value) + '\n');
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
    const parentFd = fs.openSync(
        parent,
        fs.constants.O_RDONLY |
            fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW
    );
    try {
        fs.fsyncSync(parentFd);
    } finally {
        fs.closeSync(parentFd);
    }
}
function writeSecret(file, value) {
    if (fs.existsSync(file)) throw new Error('RECOVERY_TOKEN_OUTPUT_EXISTS');
    const fd = fs.openSync(
        file,
        fs.constants.O_WRONLY |
            fs.constants.O_CREAT |
            fs.constants.O_EXCL |
            fs.constants.O_NOFOLLOW,
        0o600
    );
    try {
        fs.writeFileSync(fd, value + '\n');
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
    const parent = fs.openSync(
        path.dirname(path.resolve(file)),
        fs.constants.O_RDONLY |
            fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW
    );
    try {
        fs.fsyncSync(parent);
    } finally {
        fs.closeSync(parent);
    }
}
async function main() {
    const mode = arg('--mode'),
        base = validateLoopbackHttp(arg('--base-url')),
        session = await ownerSession(
            base,
            path.resolve(arg('--owner-email-file')),
            path.resolve(arg('--owner-password-file'))
        );
    if (mode === 'seed-predecessor') {
        const token = await issueToken(
            base,
            session,
            RECOVERY_FLOWS.seed.issue
        );
        await seedRecoveryState(base, token.raw);
        await revokeToken(base, session, token.id, RECOVERY_FLOWS.seed.revoke);
        return;
    }
    if (mode === 'capture-old') {
        const token = await issueToken(
            base,
            session,
            RECOVERY_FLOWS.seed.issue
        );
        await seedRecoveryState(base, token.raw);
        writeSecret(
            path.resolve(arg('--old-session-cookie-output')),
            session.cookie
        );
        writeSecret(path.resolve(arg('--old-api-token-output')), token.raw);
        return;
    }
    const restoreId = arg('--restore-id'),
        appCommit = arg('--expected-app-commit'),
        imageId = arg('--expected-image-id'),
        output = path.resolve(arg('--output'));
    if (mode === 'post-promote')
        await deniedOld(
            base,
            path.resolve(arg('--old-session-cookie-file')),
            path.resolve(arg('--old-api-token-file'))
        );
    const flow =
        mode === 'stage'
            ? RECOVERY_FLOWS.stage
            : mode === 'post-promote'
              ? RECOVERY_FLOWS.postPromote
              : mode === 'rollback'
                ? RECOVERY_FLOWS.rollback
                : null;
    if (!flow) throw new Error('RECOVERY_SMOKE_MODE');
    const existingTokenFile =
            mode === 'post-promote'
                ? optionalArg('--existing-hermes-token-file')
                : null,
        token = existingTokenFile
            ? { raw: secret(path.resolve(existingTokenFile)), id: null }
            : await issueToken(base, session, flow.issue);
    if (mode !== 'rollback') await assertRecoveredSeed(base, token.raw);
    const names = await plannerSmoke(base, token.raw, flow.task, flow.apply);
    if (mode === 'stage') {
        await revokeToken(base, session, token.id, flow.revoke);
        writeReceipt(output, {
            schema: 'life-planner-stage-acceptance-v1',
            restore_id: restoreId,
            app_commit: appCommit,
            image_id: imageId,
            migrations: 'passed',
            readiness: 'passed',
            planner_get_preview_apply: 'passed',
            hermes_read: names.length === 3 ? 'passed' : 'failed',
            finalization: 'passed',
        });
        return;
    }
    if (mode === 'rollback') {
        await revokeToken(base, session, token.id, flow.revoke);
        writeReceipt(output, {
            schema: 'life-planner-post-rollback-v1',
            restore_id: restoreId,
            app_commit: appCommit,
            image_id: imageId,
            session: 'original-accepted',
            planner_smoke: 'get-preview-apply-passed',
            readiness: 'passed',
        });
        return;
    }
    const reenroll = arg('--push-reenrollment-required') === 'true',
        subscriptions = await request(base, 'api/planner/push-subscriptions', {
            cookie: session.cookie,
        }),
        subscriptionEtag = subscriptions.response.headers.get('etag');
    if (!subscriptions.response.ok || !subscriptionEtag)
        throw new Error('RECOVERY_PUSH_SUBSCRIPTION_SET');
    const push = await request(base, 'api/planner/push-test', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrf,
        headers: {
            'if-match': subscriptionEtag,
            'idempotency-key': flow.push,
        },
        body: { title: 'Restored push check' },
    });
    if (
        !push.response.ok ||
        (!reenroll && push.value.accepted < 1) ||
        (reenroll && push.value.accepted !== 0)
    )
        throw new Error('RECOVERY_PUSH_RESULT');
    writeSecret(path.resolve(arg('--new-hermes-token-output')), token.raw);
    writeReceipt(output, {
        schema: 'life-planner-post-promote-v1',
        restore_id: restoreId,
        app_commit: appCommit,
        image_id: imageId,
        old_session: 'denied-http',
        old_api_token: 'denied-http-mcp',
        hermes_token: 'issued-by-owner-and-three-tools-passed',
        planner_smoke: 'get-preview-apply-passed',
        push: reenroll ? 'reenrollment-required' : 'tested',
    });
}
if (require.main === module)
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
module.exports = {
    deniedOld,
    ownerSession,
    parseMcpHttpResponse,
    plannerSmoke,
    recoveryFlows: RECOVERY_FLOWS,
    recoveryReceiptKeySets: RECOVERY_RECEIPT_KEY_SETS,
    revokeToken,
};

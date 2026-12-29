#!/usr/bin/env node
'use strict';
const fs = require('node:fs'),
    path = require('node:path'),
    { spawn } = require('node:child_process'),
    {
        openVerifiedGeneration,
        readChild,
        openDirectory,
    } = require('../startup/verifyRuntimeGeneration');
function decoded(snapshot, name) {
    if (typeof snapshot[name] !== 'string')
        throw new Error(`RUNTIME_SNAPSHOT_MISSING:${name}`);
    return Buffer.from(snapshot[name], 'base64');
}
function line(snapshot, name) {
    const value = decoded(snapshot, name);
    if (value.at(-1) === 0x0a) {
        if (value.length > 1 && value.at(-2) === 0x0d)
            throw new Error(`RUNTIME_TEXT_INVALID:${name}`);
        return value.subarray(0, -1).toString('utf8');
    }
    return value.toString('utf8');
}
function environmentFromSnapshot(opened, base = process.env) {
    const directory = path.join(opened.rootDirectory.path, opened.marker.child),
        snapshot = opened.runtimeBytes,
        env = {
            ...base,
            DB_FILE: path.join(directory, 'database.sqlite3'),
            TUDUDI_UPLOAD_PATH: path.join(directory, 'uploads'),
            WEB_PUSH_ENABLED: 'true',
            TUDUDI_SESSION_SECRET: decoded(snapshot, 'session.secret').toString(
                'ascii'
            ),
            WEB_PUSH_SUBSCRIPTION_KEY: decoded(
                snapshot,
                'subscription.key'
            ).toString('base64'),
            WEB_PUSH_VAPID_PRIVATE_KEY: line(snapshot, 'vapid.private'),
            WEB_PUSH_VAPID_PUBLIC_KEY: line(snapshot, 'vapid.public'),
            WEB_PUSH_VAPID_SUBJECT: line(snapshot, 'vapid.subject'),
        };
    if (opened.marker.caldav_source === 'ENCRYPTION_KEY') {
        env.ENCRYPTION_KEY = line(snapshot, 'encryption.key');
        delete env.SECRET_KEY;
    } else {
        env.SECRET_KEY = line(snapshot, 'secret.key');
        delete env.ENCRYPTION_KEY;
    }
    return env;
}
function main() {
    const root = fs.realpathSync(
            process.env.LIFE_PLANNER_OPERATIONS_ROOT || ''
        ),
        restoreId = process.env.LIFE_PLANNER_RECOVERY_RESTORE_ID || '',
        child = process.env.LIFE_PLANNER_INSTANCE_CHILD || 'live-instance',
        allowed =
            child === 'live-instance' ||
            (/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(restoreId) &&
                child === `restore-staged-${restoreId}`);
    if (!allowed) throw new Error('RUNTIME_GENERATION_CHILD');
    const opened = openVerifiedGeneration({
            operationsRoot: root,
            child,
            expectedImageId: process.env.LIFE_PLANNER_RUNNING_IMAGE_ID || null,
        }),
        { rootDirectory, generationDirectory: generation, runtime } = opened;
    try {
        const env = environmentFromSnapshot(opened);
        const ownerRoot = openDirectory(
            path.dirname(process.env.LIFE_PLANNER_OWNER_EMAIL_FILE)
        );
        try {
            env.TUDUDI_USER_EMAIL = readChild(
                ownerRoot,
                path.basename(process.env.LIFE_PLANNER_OWNER_EMAIL_FILE),
                1024 * 1024
            )
                .value.toString('utf8')
                .trim();
            env.TUDUDI_USER_PASSWORD = readChild(
                ownerRoot,
                path.basename(process.env.LIFE_PLANNER_OWNER_PASSWORD_FILE),
                1024 * 1024
            )
                .value.toString('utf8')
                .trim();
        } finally {
            fs.closeSync(ownerRoot.fd);
        }
        const childProcess = spawn('/app/backend/cmd/start.sh', [], {
            env,
            stdio: 'inherit',
        });
        childProcess.once('error', (error) => {
            console.error(error.message);
            process.exit(70);
        });
        childProcess.once('exit', (code, signal) => {
            if (signal) process.kill(process.pid, signal);
            else process.exit(code ?? 1);
        });
    } finally {
        fs.closeSync(runtime.fd);
        fs.closeSync(generation.fd);
        fs.closeSync(rootDirectory.fd);
    }
}
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(64);
    }
}
module.exports = { main, environmentFromSnapshot };

#!/usr/bin/env node
'use strict';
const fs = require('node:fs'),
    path = require('node:path');
const COMMIT = /^[0-9a-f]{40}$/,
    SHA = /^[0-9a-f]{64}$/,
    IMAGE = /^sha256:[0-9a-f]{64}$/;
const KEYS = [
        'acceptance_sha256',
        'app_commit',
        'carrier_commit',
        'image_id',
        'phase',
        'prospective_sha256',
        'schema',
    ],
    PHASES = [
        'declared',
        'pair-complete',
        'prospective-complete',
        'carrier-object',
        'accepted',
        'staged',
    ],
    NEXT = new Map(
        PHASES.slice(0, -1).map((phase, index) => [phase, PHASES[index + 1]])
    );
function arg(name, required = true) {
    const index = process.argv.indexOf(name);
    if (index < 0) {
        if (!required) return null;
        throw new Error(`missing ${name}`);
    }
    if (!process.argv[index + 1]) throw new Error(`missing ${name}`);
    return process.argv[index + 1];
}
function exact(value) {
    return (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        JSON.stringify(Object.keys(value).sort()) === JSON.stringify(KEYS)
    );
}
function validate(value, app) {
    if (
        !exact(value) ||
        value.schema !== 'life-planner-release-state-v1' ||
        value.app_commit !== app ||
        !COMMIT.test(app) ||
        !PHASES.includes(value.phase) ||
        !(value.image_id === null || IMAGE.test(value.image_id)) ||
        ![value.prospective_sha256, value.acceptance_sha256].every(
            (item) => item === null || SHA.test(item)
        ) ||
        !(value.carrier_commit === null || COMMIT.test(value.carrier_commit))
    )
        throw new Error('RELEASE_STATE_INVALID');
    const index = PHASES.indexOf(value.phase);
    if (index >= 1 && !value.image_id) throw new Error('RELEASE_STATE_IMAGE');
    if (index >= 2 && !value.prospective_sha256)
        throw new Error('RELEASE_STATE_MANIFEST');
    if (index >= 3 && !value.carrier_commit)
        throw new Error('RELEASE_STATE_CARRIER');
    if (index >= 4 && !value.acceptance_sha256)
        throw new Error('RELEASE_STATE_ACCEPTANCE');
    return value;
}
function load(file, app) {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink())
        throw new Error('RELEASE_STATE_TYPE');
    const fd = fs.openSync(
        file,
        fs.constants.O_RDONLY |
            fs.constants.O_NONBLOCK |
            fs.constants.O_NOFOLLOW
    );
    try {
        const opened = fs.fstatSync(fd),
            value = JSON.parse(fs.readFileSync(fd, 'utf8')),
            after = fs.lstatSync(file);
        if (
            opened.dev !== before.dev ||
            opened.ino !== before.ino ||
            after.dev !== opened.dev ||
            after.ino !== opened.ino
        )
            throw new Error('RELEASE_STATE_CHANGED');
        return validate(value, app);
    } finally {
        fs.closeSync(fd);
    }
}
function store(file, value, { create = false } = {}) {
    const parent = path.dirname(path.resolve(file)),
        temporary = path.join(
            parent,
            `.release-state-${process.pid}-${Date.now()}.tmp`
        ),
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
    if (create && fs.existsSync(file)) {
        fs.unlinkSync(temporary);
        throw new Error('RELEASE_STATE_EXISTS');
    }
    fs.renameSync(temporary, file);
    const directory = fs.openSync(
        parent,
        fs.constants.O_RDONLY |
            fs.constants.O_DIRECTORY |
            fs.constants.O_NOFOLLOW
    );
    try {
        fs.fsyncSync(directory);
    } finally {
        fs.closeSync(directory);
    }
}
function declare(file, app) {
    const value = {
        schema: 'life-planner-release-state-v1',
        app_commit: app,
        phase: 'declared',
        image_id: null,
        prospective_sha256: null,
        carrier_commit: null,
        acceptance_sha256: null,
    };
    validate(value, app);
    store(file, value, { create: true });
    return value;
}
function transition(file, app, from, to, patch = {}) {
    const value = load(file, app);
    if (value.phase !== from || NEXT.get(from) !== to)
        throw new Error('RELEASE_STATE_TRANSITION');
    const next = validate({ ...value, ...patch, phase: to }, app);
    store(file, next);
    return next;
}
function main() {
    const command = process.argv[2],
        file = path.resolve(arg('--file')),
        app = arg('--app-commit');
    if (command === 'declare') {
        declare(file, app);
        return;
    }
    if (command === 'read') {
        process.stdout.write(`${load(file, app).phase}\n`);
        return;
    }
    if (command !== 'transition') throw new Error('RELEASE_STATE_COMMAND');
    const patch = {},
        mapping = [
            ['--image-id', 'image_id'],
            ['--prospective-sha256', 'prospective_sha256'],
            ['--carrier-commit', 'carrier_commit'],
            ['--acceptance-sha256', 'acceptance_sha256'],
        ];
    for (const [flag, key] of mapping) {
        const value = arg(flag, false);
        if (value !== null) patch[key] = value;
    }
    transition(file, app, arg('--from'), arg('--to'), patch);
}
if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exit(64);
    }
}
module.exports = { declare, load, transition, validate, PHASES };

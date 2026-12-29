'use strict';
const crypto = require('node:crypto'),
    fs = require('node:fs'),
    fsp = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path');
const { execFile } = require('node:child_process'),
    { promisify } = require('node:util'),
    exec = promisify(execFile);
const {
    finalizeRestoredInstance,
} = require('../../../cmd/finalize-restored-instance');
const digest = (value) =>
    crypto.createHash('sha256').update(value).digest('hex');
async function fixture() {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'lp-finalize-')),
        dbPath = path.join(root, 'database.sqlite3'),
        marker = path.join(root, 'finalize-restored-instance.json'),
        sessionSecret = crypto.randomBytes(48),
        transaction = { id: 'tx' },
        sequelize = {
            transaction: jest.fn(async (options, work) => work(transaction)),
            query: jest.fn(async () => [undefined, undefined]),
        },
        ApiToken = { update: jest.fn(async () => [2]) };
    await fsp.writeFile(dbPath, 'db');
    await fsp.writeFile(
        marker,
        JSON.stringify({
            schema: 'life-planner-restore-finalization-v1',
            restore_id: 'restore-1',
            new_session_fingerprint: digest(sessionSecret),
            revoke_all_api_tokens: true,
            revoke_push: true,
        }) + '\n'
    );
    return {
        root,
        dbPath,
        marker,
        sessionSecret,
        transaction,
        sequelize,
        ApiToken,
    };
}
async function matching(root, fragment) {
    return (await fsp.readdir(root)).filter((name) => name.includes(fragment));
}
test('proves new session, revokes all API tokens and required push rows in one IMMEDIATE transaction, then durably retires the marker', async () => {
    const f = await fixture();
    await expect(finalizeRestoredInstance(f)).resolves.toBe(true);
    expect(f.sequelize.transaction).toHaveBeenCalledWith(
        { type: 'IMMEDIATE' },
        expect.any(Function)
    );
    expect(f.ApiToken.update).toHaveBeenCalledWith(
        { revoked_at: expect.any(Date) },
        { where: { revoked_at: null }, transaction: f.transaction }
    );
    expect(f.sequelize.query).toHaveBeenCalledWith(
        expect.stringMatching(
            /UPDATE web_push_subscriptions[\s\S]*WHERE revoked_at IS NULL/
        ),
        { transaction: f.transaction }
    );
    await expect(fsp.access(f.marker)).rejects.toMatchObject({
        code: 'ENOENT',
    });
    expect(await matching(f.root, '.consumed-')).toHaveLength(1);
});
test('commit-before-retirement crash replays idempotently and never skips token revocation', async () => {
    const f = await fixture(),
        crash = Object.create(fs),
        nativeRename = fs.renameSync,
        rename = jest.fn((source, destination) => {
            if (rename.mock.calls.length === 2)
                throw new Error('crash-after-commit');
            nativeRename(source, destination);
        });
    crash.renameSync = rename;
    await expect(
        finalizeRestoredInstance({ ...f, fsApi: crash })
    ).rejects.toThrow('crash-after-commit');
    await expect(fsp.access(f.marker)).rejects.toMatchObject({
        code: 'ENOENT',
    });
    expect(await matching(f.root, '.consuming-')).toHaveLength(1);
    await expect(finalizeRestoredInstance(f)).resolves.toBe(true);
    expect(f.ApiToken.update).toHaveBeenCalledTimes(2);
    expect(await matching(f.root, '.consumed-')).toHaveLength(1);
});
test('retirement never unlinks a validated marker by path', async () => {
    const f = await fixture(),
        noUnlink = Object.create(fs);
    noUnlink.unlinkSync = jest.fn(() => {
        throw new Error('must-not-unlink-by-path');
    });
    await expect(
        finalizeRestoredInstance({ ...f, fsApi: noUnlink })
    ).resolves.toBe(true);
    expect(noUnlink.unlinkSync).not.toHaveBeenCalled();
    expect(await matching(f.root, '.consumed-')).toHaveLength(1);
});
test('a marker replacement during quarantine is preserved and fails closed', async () => {
    const f = await fixture(),
        swapping = Object.create(fs),
        held = `${f.marker}.held`;
    swapping.renameSync = jest.fn((source, destination) => {
        fs.renameSync(source, held);
        fs.copyFileSync(held, source);
        fs.renameSync(source, destination);
    });
    await expect(
        finalizeRestoredInstance({ ...f, fsApi: swapping })
    ).rejects.toThrow('RESTORE_FINALIZATION_MARKER_CHANGED');
    expect(await matching(f.root, '.consuming-')).toHaveLength(1);
    await expect(fsp.access(held)).resolves.toBeUndefined();
});
test('wrong new session, malformed marker, and FIFO marker fail before any transaction without blocking', async () => {
    const f = await fixture();
    await expect(
        finalizeRestoredInstance({
            ...f,
            sessionSecret: crypto.randomBytes(48),
        })
    ).rejects.toThrow('RESTORE_FINALIZATION_CONTRACT');
    expect(f.sequelize.transaction).not.toHaveBeenCalled();
    await fsp.unlink(f.marker);
    await exec('mkfifo', [f.marker]);
    await expect(
        Promise.race([
            finalizeRestoredInstance(f),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('blocked')), 500)
            ),
        ])
    ).rejects.toThrow('RESTORE_FINALIZATION_MARKER_NOT_REGULAR');
});
test('trusted push material leaves push rows untouched but still revokes every restored API token', async () => {
    const f = await fixture(),
        value = JSON.parse(await fsp.readFile(f.marker, 'utf8'));
    value.revoke_push = false;
    await fsp.writeFile(f.marker, JSON.stringify(value) + '\n');
    await finalizeRestoredInstance(f);
    expect(f.ApiToken.update).toHaveBeenCalledTimes(1);
    expect(f.sequelize.query).not.toHaveBeenCalled();
});

'use strict';

const fs = require('node:fs'),
    fsp = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path'),
    { execFile } = require('node:child_process'),
    { promisify } = require('node:util'),
    exec = promisify(execFile);
const {
    consumeRestoredPushRevocation,
} = require('../../../startup/consumeRestoredPushRevocation');
async function fixture() {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'restored-push-')),
        dbPath = path.join(dir, 'database.sqlite3'),
        marker = path.join(dir, 'revoke-push-subscriptions-on-start');
    await fsp.writeFile(dbPath, 'db');
    await fsp.writeFile(marker, 'required\n');
    const transaction = { id: 'immediate' },
        sequelize = {
            query: jest.fn(async () => [[], { changes: 1 }]),
            transaction: jest.fn(async (options, callback) =>
                callback(transaction)
            ),
        };
    return { dir, dbPath, marker, transaction, sequelize };
}
test('revokes every active restored row in one IMMEDIATE transaction before removing and syncing the marker', async () => {
    const f = await fixture();
    await expect(consumeRestoredPushRevocation(f)).resolves.toBe(true);
    expect(f.sequelize.transaction).toHaveBeenCalledWith(
        { type: 'IMMEDIATE' },
        expect.any(Function)
    );
    expect(f.sequelize.query).toHaveBeenCalledWith(
        expect.stringMatching(
            /version=version\+1[\s\S]*WHERE revoked_at IS NULL/
        ),
        { transaction: f.transaction }
    );
    await expect(fsp.access(f.marker)).rejects.toMatchObject({
        code: 'ENOENT',
    });
});
test('commit-before-retirement crash is safely repeatable and never reactivates rows', async () => {
    const f = await fixture(),
        first = Object.create(fs),
        nativeRename = fs.renameSync,
        rename = jest.fn((source, destination) => {
            if (rename.mock.calls.length === 2)
                throw new Error('crash-after-commit');
            nativeRename(source, destination);
        });
    first.renameSync = rename;
    await expect(
        consumeRestoredPushRevocation({ ...f, fsApi: first })
    ).rejects.toThrow('crash-after-commit');
    await expect(fsp.access(f.marker)).rejects.toMatchObject({
        code: 'ENOENT',
    });
    const quarantined = (await fsp.readdir(f.dir)).filter((name) =>
        name.startsWith('.revoke-push-subscriptions-on-start.consuming-')
    );
    expect(quarantined).toHaveLength(1);
    await expect(
        fsp.readFile(path.join(f.dir, quarantined[0]), 'utf8')
    ).resolves.toBe('required\n');
    await expect(consumeRestoredPushRevocation(f)).resolves.toBe(true);
    expect(f.sequelize.query).toHaveBeenCalledTimes(2);
    for (const [sql] of f.sequelize.query.mock.calls)
        expect(sql).toMatch(/WHERE revoked_at IS NULL/);
});
test('retires the retained marker as an inert tombstone without any path unlink', async () => {
    const f = await fixture(),
        noUnlink = Object.create(fs);
    noUnlink.unlinkSync = jest.fn(() => {
        throw new Error('must-not-unlink-by-path');
    });
    await expect(
        consumeRestoredPushRevocation({ ...f, fsApi: noUnlink })
    ).resolves.toBe(true);
    expect(noUnlink.unlinkSync).not.toHaveBeenCalled();
    const consumed = (await fsp.readdir(f.dir)).filter((name) =>
        name.startsWith('.revoke-push-subscriptions-on-start.consumed-')
    );
    expect(consumed).toHaveLength(1);
    await expect(
        fsp.readFile(path.join(f.dir, consumed[0]), 'utf8')
    ).resolves.toBe('required\n');
});
test('a marker replacement during quarantine is preserved and fails closed', async () => {
    const f = await fixture(),
        swapping = Object.create(fs),
        held = `${f.marker}.held`;
    swapping.renameSync = jest.fn((source, destination) => {
        fs.renameSync(source, held);
        fs.writeFileSync(source, 'required\n');
        fs.renameSync(source, destination);
    });
    swapping.unlinkSync = jest.fn(fs.unlinkSync);
    await expect(
        consumeRestoredPushRevocation({ ...f, fsApi: swapping })
    ).rejects.toThrow('RESTORE_PUSH_MARKER_CHANGED');
    expect(swapping.unlinkSync).not.toHaveBeenCalled();
    const quarantined = (await fsp.readdir(f.dir)).filter((name) =>
        name.startsWith('.revoke-push-subscriptions-on-start.consuming-')
    );
    expect(quarantined).toHaveLength(1);
    await expect(
        fsp.readFile(path.join(f.dir, quarantined[0]), 'utf8')
    ).resolves.toBe('required\n');
    await expect(fsp.readFile(held, 'utf8')).resolves.toBe('required\n');
});
test('missing marker is an idempotent no-op; FIFO marker rejects without blocking', async () => {
    const f = await fixture();
    await fsp.unlink(f.marker);
    await expect(consumeRestoredPushRevocation(f)).resolves.toBe(false);
    await exec('mkfifo', [f.marker]);
    await expect(
        Promise.race([
            consumeRestoredPushRevocation(f),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('blocked')), 500)
            ),
        ])
    ).rejects.toThrow('RESTORE_PUSH_MARKER_NOT_REGULAR');
});

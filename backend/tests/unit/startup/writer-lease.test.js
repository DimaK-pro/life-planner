const fs = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path'),
    { EventEmitter } = require('node:events'),
    { spawn, execFile } = require('node:child_process'),
    { promisify } = require('node:util');
const exec = promisify(execFile),
    repo = path.resolve(__dirname, '../../../..'),
    holder = path.join(repo, 'scripts/life-planner/writer-lease.py');
const waitLine = (stream) =>
    new Promise((resolve, reject) => {
        let text = '';
        stream.on('data', (chunk) => {
            text += chunk;
            if (text.includes('\n')) resolve(text.split('\n')[0]);
        });
        stream.once('error', reject);
    });
test('exec-chain lease permits first boot and Node adopts the exact inherited descriptors', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'writer-lease-')),
        lease = path.join(dir, 'writer.lease'),
        db = path.join(dir, 'new.sqlite3'),
        modulePath = path.join(repo, 'backend/startup/writerLease.js');
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    const code =
        "const fs=require('node:fs');fs.writeFileSync(process.argv[1],'db');const h=require(process.argv[2]).adoptInheritedWriterLease({dbPath:process.argv[1]});process.stdout.write(JSON.stringify(h.evidence)+'\\n');process.stdin.resume();process.stdin.once('end',()=>h.stop());";
    const child = spawn(
            'python3',
            [
                holder,
                'exec',
                '--lease',
                lease,
                '--db',
                db,
                '--',
                process.execPath,
                '-e',
                code,
                db,
                modulePath,
            ],
            { cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] }
        ),
        evidence = JSON.parse(await waitLine(child.stdout));
    expect(evidence).toMatchObject({
        lease_id: '00000000-0000-4000-8000-0000000000e7',
        db_name: 'new.sqlite3',
    });
    await expect(
        exec('python3', [
            '-c',
            'import fcntl,os,sys;f=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW);fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)',
            lease,
        ])
    ).rejects.toBeTruthy();
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
    await expect(
        exec('python3', [
            '-c',
            'import fcntl,os,sys;f=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW);fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)',
            lease,
        ])
    ).resolves.toBeTruthy();
});
test('first-boot adoption seals the created database inode and rejects replacement', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'writer-first-boot-')),
        lease = path.join(dir, 'writer.lease'),
        db = path.join(dir, 'new.sqlite3'),
        modulePath = path.join(repo, 'backend/startup/writerLease.js');
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    const code =
        "const fs=require('node:fs');fs.writeFileSync(process.argv[1],'original');const h=require(process.argv[2]).adoptInheritedWriterLease({dbPath:process.argv[1]});fs.renameSync(process.argv[1],process.argv[1]+'.old');fs.writeFileSync(process.argv[1],'replacement');try{h.assertHeld();process.exit(91)}catch(e){if(e.message!=='WRITER_LEASE_IDENTITY_MISMATCH')throw e}h.stop();";
    await expect(
        exec(
            'python3',
            [
                holder,
                'exec',
                '--lease',
                lease,
                '--db',
                db,
                '--',
                process.execPath,
                '-e',
                code,
                db,
                modulePath,
            ],
            { cwd: repo }
        )
    ).resolves.toBeTruthy();
});
test.each([
    ['relative', 'writer.lease'],
    ['missing', '/tmp/definitely-missing-life-planner-lease'],
    ['symlink', null],
    ['fifo', null],
])('rejects %s lease without blocking or exec', async (kind, value) => {
    const dir = await fs.mkdtemp(
            path.join(os.tmpdir(), 'writer-lease-negative-')
        ),
        real = path.join(dir, 'real'),
        db = path.join(dir, 'db'),
        lease = value || path.join(dir, kind);
    await fs.writeFile(real, '00000000-0000-4000-8000-0000000000e7\n');
    if (kind === 'symlink') await fs.symlink(real, lease);
    if (kind === 'fifo') await exec('mkfifo', [lease]);
    await expect(
        exec(
            'python3',
            [holder, 'exec', '--lease', lease, '--db', db, '--', '/bin/true'],
            { cwd: repo, timeout: 1000 }
        )
    ).rejects.toBeTruthy();
});
test('server close releases once, while a post-listening error retains the inherited lease', async () => {
    const {
            bindWriterLeaseToServer,
        } = require('../../../startup/bindWriterLeaseToServer'),
        server = new EventEmitter(),
        writerLease = { stop: jest.fn(async () => undefined) };
    server.on('error', () => {});
    bindWriterLeaseToServer({ server, writerLease });
    server.emit('error', new Error('post-listen'));
    await new Promise(setImmediate);
    expect(writerLease.stop).not.toHaveBeenCalled();
    server.emit('close');
    server.emit('close');
    await new Promise(setImmediate);
    expect(writerLease.stop).toHaveBeenCalledTimes(1);
});
test('pre-listening asynchronous bind failure rejects and releases readiness and lease', async () => {
    jest.resetModules();
    const readiness = require('../../../modules/planner/readiness');
    readiness.setLifePlannerReadiness({
        ownerUserId: 1,
        ownerUid: 'owner',
        sqliteVersion: '3.42.0',
    });
    const app = require('../../../app'),
        server = new EventEmitter(),
        writerLease = {
            assertHeld: jest.fn(),
            stop: jest.fn(async () => undefined),
        },
        initializeLifePlanner = jest.fn(async () => null),
        pending = app.startServer({
            initializeLifePlanner,
            adoptLease: () => writerLease,
            listen: jest.fn(() => server),
        });
    queueMicrotask(() =>
        server.emit(
            'error',
            Object.assign(new Error('EADDRINUSE'), { code: 'EADDRINUSE' })
        )
    );
    await expect(pending).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(writerLease.stop).toHaveBeenCalledTimes(1);
    expect(readiness.getLifePlannerReadiness()).toBeNull();
});
test('post-listening lease assertion failure closes the server before releasing the lease', async () => {
    jest.resetModules();
    const readiness = require('../../../modules/planner/readiness');
    readiness.setLifePlannerReadiness({
        ownerUserId: 1,
        ownerUid: 'owner',
        sqliteVersion: '3.42.0',
    });
    const app = require('../../../app'),
        server = new EventEmitter();
    server.listening = true;
    server.close = jest.fn((callback) => {
        server.listening = false;
        server.emit('close');
        callback?.();
    });
    let assertions = 0;
    const writerLease = {
            assertHeld: jest.fn(() => {
                assertions += 1;
                if (assertions === 2)
                    throw new Error('WRITER_LEASE_LOST_AFTER_LISTEN');
            }),
            stop: jest.fn(async () => undefined),
        },
        initializeLifePlanner = jest.fn(async () => null),
        listen = jest.fn((_port, _host, callback) => {
            queueMicrotask(callback);
            return server;
        });
    await expect(
        app.startServer({
            initializeLifePlanner,
            adoptLease: () => writerLease,
            listen,
        })
    ).rejects.toThrow('WRITER_LEASE_LOST_AFTER_LISTEN');
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(server.close.mock.invocationCallOrder[0]).toBeLessThan(
        writerLease.stop.mock.invocationCallOrder[0]
    );
    expect(readiness.getLifePlannerReadiness()).toBeNull();
});

const fs = require('node:fs/promises'),
    os = require('node:os'),
    path = require('node:path'),
    { spawn, execFile } = require('node:child_process'),
    { promisify } = require('node:util');
const exec = promisify(execFile),
    repo = path.resolve(__dirname, '../../..');
async function waitFor(file, needle) {
    for (let i = 0; i < 200; i += 1) {
        const value = await fs.readFile(file, 'utf8').catch(() => '');
        if (value.includes(needle)) return value;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`TIMEOUT:${needle}`);
}
test('real start.sh holds one inherited lease before db-init, migrate, owner-write, and app', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'real-start-lease-')),
        bin = path.join(dir, 'bin'),
        db = path.join(dir, 'first.sqlite3'),
        lease = path.join(dir, 'writer.lease'),
        log = path.join(dir, 'calls'),
        stop = path.join(dir, 'stop');
    await fs.mkdir(bin);
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    const stub = `#!/bin/sh\npython3 -c 'import fcntl,os,sys;f=os.open(os.environ["LIFE_PLANNER_WRITER_LEASE_PATH"],os.O_RDONLY|os.O_NOFOLLOW);\ntry:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);sys.exit(90)\nexcept BlockingIOError:sys.exit(0)' || exit $?\nprintf '%s\\n' "$*" >> "$LIFE_PLANNER_STARTUP_TEST_LOG"\ncase "$*" in *db-init.js*) : > "$DB_FILE";; *app.js*) while [ ! -f "$LIFE_PLANNER_STARTUP_TEST_STOP" ]; do sleep 0.01; done;; esac\n`;
    await Promise.all(
        ['node', 'npx'].map((name) =>
            fs.writeFile(path.join(bin, name), stub, { mode: 0o755 })
        )
    );
    const child = spawn('/bin/sh', [path.join(repo, 'backend/cmd/start.sh')], {
        cwd: path.join(repo, 'backend'),
        env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            NODE_ENV: 'test',
            DB_FILE: db,
            LIFE_PLANNER_ENABLED: 'true',
            LIFE_PLANNER_WRITER_LEASE_PATH: lease,
            LIFE_PLANNER_WRITER_LEASE_HELPER: path.join(
                repo,
                'scripts/life-planner/writer-lease.py'
            ),
            LIFE_PLANNER_STARTUP_TEST_LOG: log,
            LIFE_PLANNER_STARTUP_TEST_STOP: stop,
            TUDUDI_USER_EMAIL: 'owner@example.test',
            TUDUDI_USER_PASSWORD: 'fixture',
        },
    });
    const calls = await waitFor(log, 'app.js');
    expect(calls).toMatch(
        /db-init\.js[\s\S]*sequelize-cli db:migrate[\s\S]*user-create\.js[\s\S]*app\.js/
    );
    await expect(
        exec('python3', [
            '-c',
            'import fcntl,os,sys;f=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW);fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)',
            lease,
        ])
    ).rejects.toBeTruthy();
    await fs.writeFile(stop, 'stop');
    await new Promise((resolve) => child.once('exit', resolve));
    await expect(
        exec('python3', [
            '-c',
            'import fcntl,os,sys;f=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW);fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)',
            lease,
        ])
    ).resolves.toBeTruthy();
});
test('forged held marker without inherited descriptors performs zero startup writes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forged-start-lease-')),
        bin = path.join(dir, 'bin'),
        db = path.join(dir, 'db.sqlite3'),
        lease = path.join(dir, 'writer.lease'),
        log = path.join(dir, 'calls');
    await fs.mkdir(bin);
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    const stub = `#!/bin/sh\nprintf called >> "$LIFE_PLANNER_STARTUP_TEST_LOG"\nexit 99\n`;
    await Promise.all(
        ['node', 'npx'].map((name) =>
            fs.writeFile(path.join(bin, name), stub, { mode: 0o755 })
        )
    );
    await expect(
        exec('/bin/sh', [path.join(repo, 'backend/cmd/start.sh')], {
            cwd: path.join(repo, 'backend'),
            env: {
                ...process.env,
                PATH: `${bin}:${process.env.PATH}`,
                NODE_ENV: 'test',
                DB_FILE: db,
                LIFE_PLANNER_ENABLED: 'true',
                LIFE_PLANNER_WRITER_LEASE_PATH: lease,
                LIFE_PLANNER_WRITER_LEASE_HELPER: path.join(
                    repo,
                    'scripts/life-planner/writer-lease.py'
                ),
                LIFE_PLANNER_WRITER_LEASE_HELD: '1',
                LIFE_PLANNER_STARTUP_TEST_LOG: log,
            },
        })
    ).rejects.toBeTruthy();
    await expect(fs.readFile(log, 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
    });
});
test('same database basename under a substituted parent fails before every writer', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'parent-swap-')),
        first = path.join(dir, 'first'),
        second = path.join(dir, 'second'),
        bin = path.join(dir, 'bin'),
        lease = path.join(first, 'writer.lease'),
        dbA = path.join(first, 'database.sqlite3'),
        dbB = path.join(second, 'database.sqlite3'),
        log = path.join(dir, 'calls'),
        helper = path.join(repo, 'scripts/life-planner/writer-lease.py');
    await Promise.all([fs.mkdir(first), fs.mkdir(second), fs.mkdir(bin)]);
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    const stub =
        '#!/bin/sh\nprintf called >> "$LIFE_PLANNER_STARTUP_TEST_LOG"\nexit 99\n';
    await Promise.all(
        ['node', 'npx'].map((name) =>
            fs.writeFile(path.join(bin, name), stub, { mode: 0o755 })
        )
    );
    await expect(
        exec(
            'python3',
            [
                helper,
                'exec',
                '--lease',
                lease,
                '--db',
                dbA,
                '--',
                '/usr/bin/env',
                `DB_FILE=${dbB}`,
                'LIFE_PLANNER_WRITER_LEASE_HELD=1',
                '/bin/sh',
                path.join(repo, 'backend/cmd/start.sh'),
            ],
            {
                cwd: path.join(repo, 'backend'),
                env: {
                    ...process.env,
                    PATH: `${bin}:${process.env.PATH}`,
                    NODE_ENV: 'test',
                    LIFE_PLANNER_ENABLED: 'true',
                    LIFE_PLANNER_WRITER_LEASE_PATH: lease,
                    LIFE_PLANNER_WRITER_LEASE_HELPER: helper,
                    LIFE_PLANNER_STARTUP_TEST_LOG: log,
                },
            }
        )
    ).rejects.toBeTruthy();
    await expect(fs.readFile(log, 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
    });
});

test('Life Planner bootstrap creates the owner once through the controlled false-mode seam', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'owner-bootstrap-')),
        bin = path.join(dir, 'bin'),
        db = path.join(dir, 'database.sqlite3'),
        lease = path.join(dir, 'writer.lease'),
        log = path.join(dir, 'calls'),
        helper = path.join(repo, 'scripts/life-planner/writer-lease.py'),
        start = path.join(repo, 'backend/cmd/start.sh');
    await fs.mkdir(bin);
    await fs.writeFile(lease, '00000000-0000-4000-8000-0000000000e7\n');
    const stub = `#!/bin/sh\nprintf 'life_planner=%s %s\\n' "$LIFE_PLANNER_ENABLED" "$*" >> "$LIFE_PLANNER_STARTUP_TEST_LOG"\ncase "$*" in *db-init.js*) : > "$DB_FILE";; esac\n`;
    await Promise.all(
        ['node', 'npx'].map((name) =>
            fs.writeFile(path.join(bin, name), stub, { mode: 0o755 })
        )
    );
    const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        NODE_ENV: 'test',
        DB_FILE: db,
        LIFE_PLANNER_ENABLED: 'true',
        LIFE_PLANNER_WRITER_LEASE_PATH: lease,
        LIFE_PLANNER_WRITER_LEASE_HELPER: helper,
        LIFE_PLANNER_STARTUP_TEST_LOG: log,
        TUDUDI_USER_EMAIL: 'owner@example.test',
        TUDUDI_USER_PASSWORD: 'fixture',
    };
    await exec('/bin/sh', [start], { cwd: path.join(repo, 'backend'), env });
    const first = await fs.readFile(log, 'utf8');
    expect(first).toMatch(/life_planner=false .*user-create\.js/);
    await fs.writeFile(log, '');
    await exec('/bin/sh', [start], { cwd: path.join(repo, 'backend'), env });
    const second = await fs.readFile(log, 'utf8');
    expect(second).not.toContain('user-create.js');
});

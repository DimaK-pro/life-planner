const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const helper = path.join(__dirname, 'focused-e2e-supervisor.sh');
const wrapper = fs.readFileSync(path.join(__dirname, '../../scripts/run-node22.sh'), 'utf8');
const runner = fs.readFileSync(path.join(__dirname, 'run-single-test.sh'), 'utf8');
assert.match(wrapper, /COMMON=\(--rm --init --interactive /);
assert.match(runner, /RUNTIME_DIR="\$\(mktemp -d /);
assert.match(runner, /focused_cleanup_files=/);
assert.match(runner, /focused_start_session test_session test_waiter/);
assert.match(runner, /focused_assert_port_closed "\$BACKEND_PORT"/);
assert.match(runner, /focused_assert_port_closed "\$FRONTEND_PORT"/);
assert.match(runner, /focused_wait_ready "http:\/\/127\.0\.0\.1:\$BACKEND_PORT\/api\/health" "\$backend_session" "\$backend_waiter"/);
assert.match(runner, /focused_wait_ready "http:\/\/127\.0\.0\.1:\$FRONTEND_PORT\/" "\$frontend_session" "\$frontend_waiter"/);
assert.doesNotMatch(runner, /backend\/db\/test\.sqlite3/);
const harness = String.raw`
set -euo pipefail
source "$1"
ROOT_DIR="$2"; LOG_DIR="$3"; DB_FILE="$4"
RUNTIME_DIR="$ROOT_DIR/runtime"
mkdir -p "$RUNTIME_DIR/uploads/avatars"
printf 'disposable upload' > "$RUNTIME_DIR/uploads/avatars/fixture.txt"
printf 'unrelated storage' > "$ROOT_DIR/keep.txt"
backend_session=''; backend_waiter=''; frontend_session=''; frontend_waiter=''; test_session=''; test_waiter=''; focused_cleanup_ran=0
focused_install_traps
focused_start_session backend_session backend_waiter "$ROOT_DIR" "$LOG_DIR/backend.log" bash -c 'trap "exit 0" INT TERM; while :; do sleep 1; done'
focused_start_session frontend_session frontend_waiter "$ROOT_DIR" "$LOG_DIR/frontend.log" bash -c 'trap "exit 0" INT TERM; while :; do sleep 1; done'
focused_start_session test_session test_waiter "$ROOT_DIR" "$LOG_DIR/playwright.log" bash -c 'trap "exit 0" INT TERM; while :; do sleep 1; done'
printf '%s\n' "$backend_session $frontend_session $test_session" > "$FOCUSED_CHILD_PID_FILE"
wait "$test_waiter"
`;

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function waitForFile(file, child) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim()) return;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('signal harness exited before readiness');
    await delay(10);
  }
  throw new Error('signal harness readiness timed out');
}
async function runCase(signal, expectedCode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focused-e2e-signal-'));
  const logDir = path.join(root, 'logs');
  const dbDir = path.join(root, 'backend', 'db');
  const audit = path.join(root, 'cleanup.log');
  const childPids = path.join(root, 'children');
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(dbDir, { recursive: true });
  const database = path.join(dbDir, 'test.sqlite3');
  const child = spawn('bash', ['-c', harness, 'focused-e2e-harness', helper, root, logDir, database], {
    detached: true,
    env: { ...process.env, FOCUSED_CLEANUP_AUDIT_LOG: audit, FOCUSED_CHILD_PID_FILE: childPids },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, exitSignal) => resolve({ code, exitSignal }));
  });
  try {
    await waitForFile(childPids, child);
    const pids = fs.readFileSync(childPids, 'utf8').trim().split(/\s+/).map(Number);
    process.kill(child.pid, signal);
    const result = await exited;
    assert.deepEqual(result, { code: expectedCode, exitSignal: null });
    assert.equal(fs.readFileSync(audit, 'utf8'), `cleanup:${expectedCode}\n`);
    assert.equal(fs.existsSync(path.join(root, 'runtime/uploads')), false, 'signal cleanup must remove owned nested uploads');
    assert.equal(fs.readFileSync(path.join(root, 'keep.txt'), 'utf8'), 'unrelated storage');
    for (const pid of pids) {
      assert.throws(() => process.kill(pid, 0), error => error && error.code === 'ESRCH');
      assert.notEqual(spawnSync('pgrep', ['-s', String(pid)]).status, 0, `session ${pid} still has a process`);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      await exited;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function runReadinessTimeoutCase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focused-e2e-readiness-'));
  const logDir = path.join(root, 'logs');
  fs.mkdirSync(logDir);
  const sockets = new Set();
  const server = net.createServer(socket => sockets.add(socket));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const script = String.raw`
set -euo pipefail
source "$1"
ROOT_DIR="$2"; LOG_DIR="$3"; DB_FILE="$ROOT_DIR/test.sqlite3"
backend_session=''; backend_waiter=''; focused_cleanup_ran=0
focused_install_traps
focused_start_session backend_session backend_waiter "$ROOT_DIR" "$LOG_DIR/backend.log" sleep 60
focused_wait_ready "$4" "$backend_session" "$backend_waiter" 1
`;
  const child = spawn('bash', ['-c', script, 'focused-readiness', helper, root, logDir, `http://127.0.0.1:${server.address().port}`], { detached: true, stdio: 'ignore' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; process.kill(-child.pid, 'SIGTERM'); }, 4000);
  try {
    const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); });
    assert.equal(timedOut, false, 'readiness must time out when a listener accepts without responding');
    assert.deepEqual(result, { code: 1, signal: null });
  } finally {
    clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function runStartupSignalCase(signal, expectedCode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focused-e2e-startup-'));
  const logDir = path.join(root, 'logs');
  const audit = path.join(root, 'cleanup.log');
  const starting = path.join(root, 'starting');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(logDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'setsid'), '#!/usr/bin/env bash\nprintf "%s\\n" "$$" > "$FOCUSED_STARTING_PID_FILE"\nsleep 0.4\nexec /usr/bin/setsid "$@"\n', { mode: 0o755 });
  const child = spawn('bash', ['-c', harness, 'focused-startup', helper, root, logDir, path.join(root, 'test.sqlite3')], {
    detached: true,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FOCUSED_STARTING_PID_FILE: starting, FOCUSED_CLEANUP_AUDIT_LOG: audit, FOCUSED_CHILD_PID_FILE: path.join(root, 'children') },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, exitSignal) => resolve({ code, exitSignal })); });
  let pid;
  try {
    await waitForFile(starting, child);
    pid = Number(fs.readFileSync(starting, 'utf8').trim());
    process.kill(child.pid, signal);
    assert.deepEqual(await exited, { code: expectedCode, exitSignal: null });
    await delay(650);
    assert.equal(fs.readFileSync(audit, 'utf8'), `cleanup:${expectedCode}\n`);
    assert.equal(fs.existsSync(path.join(root, 'runtime/uploads')), false, 'startup signal cleanup must remove owned nested uploads');
    assert.equal(fs.readFileSync(path.join(root, 'keep.txt'), 'utf8'), 'unrelated storage');
    assert.throws(() => process.kill(pid, 0), error => error && error.code === 'ESRCH', 'startup signal must not orphan the session being established');
    assert.notEqual(spawnSync('pgrep', ['-s', String(pid)]).status, 0);
  } finally {
    if (pid) { spawnSync('pkill', ['-KILL', '-s', String(pid)]); try { process.kill(pid, 'SIGKILL'); } catch {} }
    if (child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} await exited; }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function runSuccessfulDescendantCase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focused-e2e-success-'));
  const logDir = path.join(root, 'logs');
  const descendantFile = path.join(root, 'descendant');
  const sessionFile = path.join(root, 'session');
  fs.mkdirSync(logDir);
  const suffix = runner.slice(runner.lastIndexOf('wait "$test_waiter"'));
  assert.match(suffix, /^wait "\$test_waiter"/);
  const script = String.raw`
set -euo pipefail
source "$1"
ROOT_DIR="$2"; LOG_DIR="$3"; DB_FILE="$ROOT_DIR/test.sqlite3"
test_session=''; test_waiter=''; focused_cleanup_ran=0
focused_install_traps
focused_start_session test_session test_waiter "$ROOT_DIR" "$LOG_DIR/playwright.log" bash -c 'sleep 60 & printf "%s\n" "$!" > "$1"; sleep 0.2' focused-descendant "$4"
printf '%s\n' "$test_session" > "$5"
` + suffix;
  const child = spawn('bash', ['-c', script, 'focused-success', helper, root, logDir, descendantFile, sessionFile], { detached: true, stdio: 'ignore' });
  let sid;
  try {
    const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); });
    sid = Number(fs.readFileSync(sessionFile, 'utf8').trim());
    const descendant = Number(fs.readFileSync(descendantFile, 'utf8').trim());
    assert.deepEqual(result, { code: 0, signal: null });
    assert.throws(() => process.kill(descendant, 0), error => error && error.code === 'ESRCH', 'successful test completion must clean its surviving browser descendants');
    assert.notEqual(spawnSync('pgrep', ['-s', String(sid)]).status, 0);
  } finally {
    if (sid) spawnSync('pkill', ['-KILL', '-s', String(sid)]);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function runRunnerConfigurationCase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focused-e2e-runner-'));
  const bin = path.join(root, 'bin');
  const capture = path.join(root, 'playwright-command.json');
  for (const directory of [bin, path.join(root, 'e2e/bin'), path.join(root, 'backend/cmd'), path.join(root, 'backend/scripts'), path.join(root, 'runtime')]) fs.mkdirSync(directory, { recursive: true });
  fs.copyFileSync(helper, path.join(root, 'e2e/bin/focused-e2e-supervisor.sh'));
  fs.writeFileSync(path.join(root, 'e2e/bin/run-single-test.sh'), runner, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'frontend:start': 'node server.js' } }));
  fs.writeFileSync(path.join(root, 'server.js'), "const fs=require('node:fs'),path=require('node:path');if(process.env.PORT){const configured=process.env.TUDUDI_UPLOAD_PATH||null,uploads=configured||path.join(__dirname,'backend/uploads'),file=path.join(uploads,'avatars','fixture.txt');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'disposable upload');fs.writeFileSync(path.join(__dirname,'backend-storage.json'),JSON.stringify({configured,uploads,written:fs.readFileSync(file,'utf8')}));}require('node:http').createServer((_req,res)=>res.end('ready')).listen(Number(process.env.PORT||process.env.FRONTEND_PORT),'127.0.0.1');\n");
  // Reproduce the real administrator deny before allowing a strict-mode server.
  fs.writeFileSync(path.join(root, 'backend/cmd/start.sh'), '#!/usr/bin/env bash\nif [ "$LIFE_PLANNER_ENABLED" = true ]; then printf "ABILITY_DENIED: admin.user.create\\n" >&2; exit 1; fi\nexec node "$FOCUSED_RUNNER_SERVER"\n', { mode: 0o755 });
  const bootstrapStage = stage => `const fs=require('node:fs'),assert=require('node:assert/strict');assert.equal(process.env.LIFE_PLANNER_ENABLED,'false');fs.appendFileSync(process.env.FOCUSED_BOOTSTRAP_CAPTURE,JSON.stringify({stage:${JSON.stringify(stage)},mode:process.env.LIFE_PLANNER_ENABLED,database:process.env.DB_FILE,uploads:process.env.TUDUDI_UPLOAD_PATH})+'\\n');`;
  fs.writeFileSync(path.join(root, 'backend/scripts/db-init.js'), bootstrapStage('model-init'));
  fs.writeFileSync(path.join(root, 'backend/scripts/user-create.js'), bootstrapStage('synthetic-owner'));
  fs.writeFileSync(path.join(root, 'backend/app.js'), "const fs=require('node:fs'),assert=require('node:assert/strict');assert.equal(process.env.LIFE_PLANNER_ENABLED,'true');const rows=fs.readFileSync(process.env.FOCUSED_BOOTSTRAP_CAPTURE,'utf8').trim().split('\\n').map(JSON.parse);assert.deepEqual(rows.map(row=>row.stage),['model-init','migrate','undo','undo','undo','migrate','synthetic-owner']);for(const row of rows){assert.equal(row.mode,'false');assert.equal(row.database,process.env.DB_FILE);assert.equal(row.uploads,process.env.TUDUDI_UPLOAD_PATH);}require(process.env.FOCUSED_RUNNER_SERVER);\n");
  fs.writeFileSync(path.join(bin, 'npx'), "#!/usr/bin/env node\nconst args=process.argv.slice(2);if(args[0]==='sequelize-cli'){if(args[1]==='db:migrate:undo'){" + bootstrapStage('undo') + "}else{" + bootstrapStage('migrate') + "}process.exit(0);}const fs=require('node:fs'),path=require('node:path'),output=args.find(value=>value.startsWith('--output='))?.slice(9)||path.resolve('test-results');fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'fixture-result.txt'),'isolated result');fs.writeFileSync(process.env.FOCUSED_RUNNER_CAPTURE,JSON.stringify({args,output,appUrl:process.env.APP_URL}));setTimeout(()=>{},200);\n", { mode: 0o755 });
  const listeners = [net.createServer(), net.createServer()];
  await Promise.all(listeners.map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))));
  const ports = listeners.map(server => String(server.address().port));
  await Promise.all(listeners.map(server => new Promise(resolve => server.close(resolve))));
  const child = spawn('bash', [path.join(root, 'e2e/bin/run-single-test.sh'), '^selected owner flow$', 'Chromium'], {
    detached: true,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: path.join(root, 'runtime'), BACKEND_PORT: ports[0], FRONTEND_PORT: ports[1], FOCUSED_RUNNER_SERVER: path.join(root, 'server.js'), FOCUSED_RUNNER_CAPTURE: capture, FOCUSED_BOOTSTRAP_CAPTURE: path.join(root, 'bootstrap.jsonl') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '', output;
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const timer = setTimeout(() => process.kill(-child.pid, 'SIGTERM'), 15000);
  try {
    const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); });
    assert.deepEqual(result, { code: 0, signal: null }, logs);
    const command = JSON.parse(fs.readFileSync(capture, 'utf8'));
    output = command.output;
    assert.ok(command.args.includes('--workers=1'), 'one disposable database requires one Playwright worker');
    assert.equal(command.args[command.args.indexOf('--grep') + 1], '(^| )selected owner flow$', 'anchored scenario names must allow the Playwright project/file prefix');
    assert.equal(command.appUrl, `http://127.0.0.1:${ports[1]}`);
    assert.match(output, /^\/artifacts\/life-planner-focused-results\.[^/]+$/, 'Playwright results must stay outside the repository');
    assert.equal(fs.readFileSync(path.join(output, 'fixture-result.txt'), 'utf8'), 'isolated result');
    assert.equal(fs.existsSync(path.join(root, 'test-results')), false);
    const storage = JSON.parse(fs.readFileSync(path.join(root, 'backend-storage.json'), 'utf8'));
    assert.equal(typeof storage.configured, 'string', 'backend must receive an explicit disposable TUDUDI_UPLOAD_PATH');
    const uploadRelative = path.relative(path.join(root, 'runtime'), storage.configured);
    assert.match(uploadRelative, /^life-planner-focused-e2e\.[^/]+\/uploads$/, 'uploads must be beneath the owned fresh runtime');
    assert.equal(storage.written, 'disposable upload');
    assert.equal(fs.existsSync(storage.uploads), false, 'runner must remove its nested disposable upload storage');
    assert.equal(fs.existsSync(path.join(root, 'backend/uploads')), false, 'fixture repository uploads must remain untouched');
    assert.deepEqual(fs.readdirSync(path.join(root, 'runtime')).filter(name => name.startsWith('life-planner-focused-e2e.')), [], 'runner must remove its own disposable database and logs');
  } finally {
    clearTimeout(timer);
    if (output && /^\/artifacts\/life-planner-focused-results\.[^/]+$/.test(output)) fs.rmSync(output, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function runImmediateLeaderExitCase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'focused-e2e-immediate-'));
  const logDir = path.join(root, 'logs');
  const bin = path.join(root, 'bin');
  const descendantFile = path.join(root, 'descendant');
  const sessionFile = path.join(root, 'session');
  const audit = path.join(root, 'cleanup.log');
  fs.mkdirSync(logDir);
  fs.mkdirSync(bin);
  // Model a scheduler delay between the handshake and its first process inspection.
  fs.writeFileSync(path.join(bin, 'ps'), '#!/usr/bin/env bash\nsleep 0.1\nexec /bin/ps "$@"\n', { mode: 0o755 });
  const script = String.raw`
set -euo pipefail
source "$1"
ROOT_DIR="$2"; LOG_DIR="$3"; DB_FILE="$ROOT_DIR/test.sqlite3"
test_session=''; test_waiter=''; focused_cleanup_ran=0
focused_install_traps
focused_start_session test_session test_waiter "$ROOT_DIR" "$LOG_DIR/playwright.log" bash -c 'sleep 60 & printf "%s\n" "$!" > "$1"; printf "%s\n" "$$" > "$2"' focused-immediate "$4" "$5"
wait "$test_waiter"
`;
  const child = spawn('bash', ['-c', script, 'focused-immediate', helper, root, logDir, descendantFile, sessionFile], {
    detached: true,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FOCUSED_CLEANUP_AUDIT_LOG: audit },
    stdio: 'ignore',
  });
  const timer = setTimeout(() => process.kill(-child.pid, 'SIGTERM'), 4000);
  let sid;
  try {
    const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code, signal) => resolve({ code, signal })); });
    sid = Number(fs.readFileSync(sessionFile, 'utf8').trim());
    const descendant = Number(fs.readFileSync(descendantFile, 'utf8').trim());
    assert.deepEqual(result, { code: 1, signal: null }, 'a command that exits before session validation must fail closed');
    assert.equal(fs.readFileSync(audit, 'utf8'), 'cleanup:1\n');
    assert.throws(() => process.kill(descendant, 0), error => error && error.code === 'ESRCH', 'an immediate leader exit must not orphan its descendant before ownership registration');
    assert.notEqual(spawnSync('pgrep', ['-s', String(sid)]).status, 0);
  } finally {
    clearTimeout(timer);
    if (sid) spawnSync('pkill', ['-KILL', '-s', String(sid)]);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

(async () => {
  await runCase('SIGINT', 130);
  await runCase('SIGTERM', 143);
  await runReadinessTimeoutCase();
  await runStartupSignalCase('SIGINT', 130);
  await runStartupSignalCase('SIGTERM', 143);
  await runSuccessfulDescendantCase();
  await runRunnerConfigurationCase();
  await runImmediateLeaderExitCase();
  console.log('PASS: active/startup SIGINT=130 and SIGTERM=143; single cleanup; no surviving sessions; bounded readiness; successful/immediate-exit descendant cleanup; workers=1; disposable database/logs/uploads; external Playwright artifacts.');
})().catch(error => { console.error(error); process.exitCode = 1; });

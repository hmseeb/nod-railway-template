// Contract tests for the docker-exec replacement: the `docker` shim (server side)
// talking to nod-relay-agent (workspace and browser side) over TCP.
// Run: node --test test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const agentPath = join(root, 'relay', 'nod-relay-agent.mjs');
const shimPath = join(root, 'relay', 'docker');
const token = 'a'.repeat(64);
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nod-relay-')));
const workspaceRoot = join(scratch, 'workspace');
mkdirSync(workspaceRoot);
const agents = [];

function startAgent(mode, port, extraEnv = {}) {
  const child = spawn(process.execPath, [agentPath], {
    env: {
      PATH: process.env.PATH,
      NOD_RELAY_MODE: mode,
      NOD_RELAY_TOKEN: token,
      NOD_RELAY_PORT: String(port),
      NOD_RELAY_TEST: '1',
      NOD_RELAY_WORKSPACE_ROOT: workspaceRoot,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  agents.push(child);
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => d.toString().includes('listening') && resolve(child));
    child.on('exit', (code) => reject(new Error(`agent exited ${code}`)));
  });
}

const config = join(scratch, 'docker-config');
before(async () => {
  mkdirSync(config);
  writeFileSync(
    join(config, 'nod-relay.json'),
    JSON.stringify({
      token,
      workspace: '127.0.0.1:47101',
      browser: '127.0.0.1:47102',
      connectTimeoutMs: 3000,
    }),
  );
  await startAgent('workspace', 47101);
  await startAgent('browser', 47102, { NOD_RELAY_BROWSER_BRIDGE: join(scratch, 'bridge.mjs') });
  writeFileSync(
    join(scratch, 'bridge.mjs'),
    "process.stdin.on('data', d => process.stdout.write('bridge:' + d));",
  );
});
after(() => agents.forEach((a) => a.kill('SIGKILL')));

function docker(args, { input, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(shimPath, args, {
      env: { PATH: process.env.PATH, DOCKER_CONFIG: config, ...env },
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('close', (code) =>
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() }),
    );
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

const thread = '0b5c3a3e-6f6d-4f0e-9a51-1d2c3b4a5f60';
const wsArgs = (cmd) => [
  'exec', '-i', '--user', 'node', '--workdir', `/workspace/${thread}`, 'nod-workspace', ...cmd,
];

test('workspace exec pipes stdin to stdout byte for byte', async () => {
  const payload = Buffer.from([0, 1, 2, 255, 10, 65]);
  const r = await docker(wsArgs(['/bin/cat']), { input: payload });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.stdout, payload);
});

test('workspace exec propagates the exit code and separates stderr', async () => {
  const r = await docker(wsArgs(['/bin/sh', '-c', 'echo out; echo err >&2; exit 7']));
  assert.equal(r.code, 7);
  assert.equal(r.stdout.toString(), 'out\n');
  assert.match(r.stderr, /err/);
});

test('workspace exec creates and enters the thread workdir', async () => {
  const r = await docker(wsArgs(['/bin/pwd']));
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.toString().trim(), join(workspaceRoot, thread));
  assert.ok(existsSync(join(workspaceRoot, thread)));
});

test('the relay token never reaches the executed command', async () => {
  const r = await docker(wsArgs(['/usr/bin/env']));
  assert.equal(r.code, 0, r.stderr);
  const env = r.stdout.toString();
  assert.doesNotMatch(env, /NOD_RELAY/);
  assert.doesNotMatch(env, new RegExp(token));
  assert.match(env, /^HOME=/m);
});

test('the shim exits when the command exits even if its stdin stays open', async () => {
  // The browser bridge client never closes stdin (src/providers/container-browser/client.ts).
  const result = await new Promise((resolve) => {
    const child = spawn(shimPath, wsArgs(['/bin/sh', '-c', 'echo done; exit 3']), {
      env: { PATH: process.env.PATH, DOCKER_CONFIG: config },
    });
    const out = [];
    child.stdout.on('data', (d) => out.push(d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString() });
    });
  });
  assert.equal(result.code, 3);
  assert.equal(result.stdout, 'done\n');
});

test('workspace exec runs the 0.9.0 agent shell shape (/bin/bash --noprofile --norc -p)', async () => {
  // src/providers/docker/index.ts exec() since nod-v0.9.0: fixed PATH prelude, then the script.
  const script = 'echo "$((6*7)) $PWD"; echo warn >&2; exit 4';
  const r = await docker(
    wsArgs([
      '/bin/bash', '--noprofile', '--norc', '-p', '-c',
      `nod_workspace_path=$PATH\nexport PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'\n${script}`,
    ]),
  );
  assert.equal(r.code, 4, r.stderr);
  assert.equal(r.stdout.toString(), `42 ${join(workspaceRoot, thread)}\n`);
  assert.match(r.stderr, /warn/);
});

test('node may run in /var/tmp (0.8.3 process-stop check after an uncertain command)', async () => {
  // src/providers/docker/command.ts commandStopProgram; docker-proxy.mjs allows it since nod-v0.8.3.
  const r = await docker([
    'exec', '-i', '--user', 'node', '--workdir', '/var/tmp', 'nod-workspace', '/bin/pwd',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout.toString().trim(), /\/var\/tmp$/);
});

test('a workdir outside the workspace is refused', async () => {
  const r = await docker([
    'exec', '-i', '--user', 'node', '--workdir', '/etc', 'nod-workspace', '/bin/pwd',
  ]);
  assert.notEqual(r.code, 0);
  assert.equal(r.stdout.length, 0);
});

test('a wrong token is refused', async () => {
  const bad = join(scratch, 'bad-config');
  mkdirSync(bad);
  writeFileSync(
    join(bad, 'nod-relay.json'),
    JSON.stringify({ token: 'b'.repeat(64), workspace: '127.0.0.1:47101', browser: '127.0.0.1:47102' }),
  );
  const r = await docker(wsArgs(['/bin/echo', 'hi']), { env: { DOCKER_CONFIG: bad } });
  assert.notEqual(r.code, 0);
  assert.equal(r.stdout.length, 0);
});

test('browser exec only runs the bridge', async () => {
  const ok = await docker(['exec', '-i', '--user', 'node', 'nod-browser', 'node', '/app/bridge.mjs'], {
    input: 'ping',
  });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout.toString(), 'bridge:ping');
  const bad = await docker(['exec', '-i', '--user', 'node', 'nod-browser', '/bin/sh', '-c', 'id']);
  assert.notEqual(bad.code, 0);
  assert.equal(bad.stdout.length, 0);
});

test('browser exec allows the persistent bridge (0.10.x: bridge.mjs --multiplex), nothing else', async () => {
  // src/providers/container-browser/index.ts launchPersistent; docker-proxy.mjs allows it since nod-v0.10.0.
  const ok = await docker(['exec', '-i', '--user', 'node', 'nod-browser', 'node', '/app/bridge.mjs', '--multiplex'], {
    input: 'ping',
  });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout.toString(), 'bridge:ping');
  const bad = await docker(['exec', '-i', '--user', 'node', 'nod-browser', 'node', '/app/bridge.mjs', '--other']);
  assert.notEqual(bad.code, 0);
  assert.equal(bad.stdout.length, 0);
});

test('connected-CLI users must use /var/tmp', async () => {
  const r = await docker([
    'exec', '-i', '--user', '20001:1002', '--workdir', `/workspace/${thread}`, 'nod-workspace', '/bin/pwd',
  ]);
  assert.notEqual(r.code, 0);
});

test('an unreachable relay fails fast with a nonzero exit', async () => {
  const dead = join(scratch, 'dead-config');
  mkdirSync(dead);
  writeFileSync(
    join(dead, 'nod-relay.json'),
    JSON.stringify({ token, workspace: '127.0.0.1:47199', browser: '127.0.0.1:47199', connectTimeoutMs: 500 }),
  );
  const r = await docker(wsArgs(['/bin/echo', 'hi']), { env: { DOCKER_CONFIG: dead } });
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /relay/i);
});

// Bot chats (nod-v0.10.12): src/providers/docker/command.ts launcher() + botEnvironment(); allow rule is
// docker-proxy.mjs allowedBotEnv. The agent runs unprivileged in tests, so assert the command and env, not the uid.
const bot = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
const botHome = `/workspace/${thread}/bots/${bot}/.home`;
const botEnv = (home = botHome) => [
  `HOME=${home}`,
  `NPM_CONFIG_PREFIX=${home}/.local`,
  `PIPX_HOME=${home}/.local/pipx`,
  `PIPX_BIN_DIR=${home}/.local/bin`,
  `PATH=${home}/.local/bin:/opt/nod-artifacts/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
];
const botArgs = ({ user = '100123:1003', env = botEnv(), workdir = `/workspace/${thread}`, cmd = ['/usr/bin/env'] } = {}) => [
  'exec', '-i', '--user', user, ...env.flatMap((v) => ['--env', v]), '--workdir', workdir, 'nod-workspace', ...cmd,
];

test('bot exec passes the five allowed variables to the command', async () => {
  mkdirSync(join(workspaceRoot, thread), { recursive: true });
  const r = await docker(botArgs());
  assert.equal(r.code, 0, r.stderr);
  const out = r.stdout.toString();
  assert.match(out, new RegExp(`^HOME=${botHome}$`, 'm'));
  assert.match(out, new RegExp(`^PIPX_HOME=${botHome}/.local/pipx$`, 'm'));
  assert.match(out, new RegExp(`^PATH=${botHome}/.local/bin:/opt/nod-artifacts/bin:`, 'm'));
  assert.doesNotMatch(out, /NOD_RELAY/);
});

test('bot exec is refused for a different env, a bad uid or a foreign workdir', async () => {
  const wrong = botEnv();
  wrong[4] = 'PATH=/tmp/evil:/usr/bin';
  for (const args of [
    botArgs({ env: wrong }),
    botArgs({ env: botEnv().slice(0, 4) }),
    botArgs({ env: [...botEnv(), 'LD_PRELOAD=/tmp/x.so'] }),
    botArgs({ user: '999:1003' }),
    botArgs({ user: '100123:1002' }),
    botArgs({ workdir: '/etc' }),
    botArgs({ workdir: `/workspace/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}` }),
  ]) {
    const r = await docker(args);
    assert.notEqual(r.code, 0, args.join(' '));
    assert.equal(r.stdout.length, 0, args.join(' '));
  }
});

test('an environment is refused for node, the browser and connected CLIs', async () => {
  for (const args of [
    ['exec', '-i', '--user', 'node', '--env', 'A=1', '--workdir', `/workspace/${thread}`, 'nod-workspace', '/usr/bin/env'],
    ['exec', '-i', '--user', '20001:1002', '--env', 'A=1', '--workdir', '/var/tmp', 'nod-workspace', '/usr/bin/env'],
    ['exec', '-i', '--user', 'node', '--env', 'A=1', 'nod-browser', 'node', '/app/bridge.mjs'],
  ]) {
    const r = await docker(args, { input: 'x' });
    assert.notEqual(r.code, 0, args.join(' '));
    assert.equal(r.stdout.length, 0);
  }
});

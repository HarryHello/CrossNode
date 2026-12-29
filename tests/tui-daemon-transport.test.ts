import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { buildDesktopHost } from '../scripts/desktop-host-build.ts';
import { ensureDaemonConnection, findDaemonConnection } from '../packages/tui/src/transport/connection.ts';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket as NodeWebSocket } from 'ws';
import { CrossnodeClient } from '../packages/client/src/index.ts';
import { createNodeWsFactory } from '../packages/client/src/node-ws.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import {
  daemonEndpointPath, isPidAlive, readDaemonEndpoint, removeOwnedDaemonEndpoint, writeDaemonEndpoint,
} from '../packages/workbench/daemon-endpoint.ts';
import { createFixture } from '../scripts/fixture.ts';

async function tempDir(prefix: string) {
  return fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), prefix));
}

test('daemon discovery replaces private records and only removes its own', async (t) => {
  const dir = await tempDir('tui-record-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = daemonEndpointPath(dir);
  const record = {
    version: 1, pid: process.pid, mode: 'headless', token: 'a'.repeat(64),
    endpoint: 'http://127.0.0.1:4567', started_at: new Date().toISOString(),
  } as const;
  assert.equal(await readDaemonEndpoint(dir), null);
  await writeDaemonEndpoint(dir, record);
  const first = await fs.stat(file);
  if (process.platform !== 'win32') {
    assert.equal(first.mode & 0o777, 0o600);
    assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
  }
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(2147483647), false);
  await fs.writeFile(file, '{');
  assert.equal(await readDaemonEndpoint(dir), null);
  await fs.writeFile(file, JSON.stringify({ ...record, endpoint: 'https://example.org' }));
  assert.equal(await readDaemonEndpoint(dir), null);
  await writeDaemonEndpoint(dir, record);
  assert.notEqual((await fs.stat(file)).ino, first.ino);
  await removeOwnedDaemonEndpoint(dir, process.pid, 'wrong');
  await removeOwnedDaemonEndpoint(dir, process.pid + 1, record.token);
  assert.deepEqual(await readDaemonEndpoint(dir), record);
  await removeOwnedDaemonEndpoint(dir, process.pid, record.token);
  assert.equal(await readDaemonEndpoint(dir), null);
});

test('runtime mismatch is read-only for status, desktop, busy and legacy hosts', async t => {
  const stateDir = await tempDir('tui-mismatch-');
  const token = 'b'.repeat(64);
  let stops = 0;
  let fields: Record<string, unknown> = {};
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.equal(req.headers['x-crossnode-control'], '1');
    if (req.url === '/api/v1/tui/stop-idle') {
      assert.equal(req.method, 'POST');
      stops++;
      res.writeHead(409).end();
      return;
    }
    res.end(JSON.stringify({ endpoint, pid: process.pid, mode: 'headless',
      active_clients: 0, active_work: false, can_stop_idle: true, ...fields }));
  });
  t.after(async () => {
    server.close();
    await fs.rm(stateDir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const record = { version: 1, pid: process.pid, endpoint, mode: 'headless',
    started_at: new Date().toISOString(), token } as const;
  await writeDaemonEndpoint(stateDir, record);
  const legacy = await ensureDaemonConnection({ stateDir });
  assert.equal(legacy.status.runtimeMismatch, null);
  legacy.close();
  await writeDaemonEndpoint(stateDir, { ...record, runtime_version: 'old', build_id: 'previous' });
  const found = await findDaemonConnection({ stateDir });
  assert.ok(found);
  const cliUrl = new URL('../packages/tui/src/cli.ts', import.meta.url).href;
  const { formatStatus } = (await import(cliUrl)) as {
    formatStatus: (status: unknown, runs: unknown[], asJson?: boolean) => string;
  };
  assert.match(formatStatus(found.status, []), /版本、构建不一致/);
  const json = formatStatus(found.status, [], true);
  assert.equal(JSON.parse(json).host.runtimeMismatch.actualBuildId, 'previous');
  assert.ok(!json.includes(token));
  found.close();
  for (fields of [{ active_clients: 1 }, { active_work: true }, { mode: 'desktop' }, { can_stop_idle: false }]) {
    const attached = await ensureDaemonConnection({ stateDir });
    assert.equal(attached.status.pid, process.pid);
    assert.equal(attached.status.runtimeMismatch?.actualVersion, 'old');
    assert.deepEqual((await attached.pollStatus()).runtimeMismatch, attached.status.runtimeMismatch);
    attached.close();
  }
  assert.equal(stops, 0);
  fields = {};
  const workbenchScript = path.join(stateDir, 'custom.mjs');
  await fs.writeFile(workbenchScript, '');
  const custom = await ensureDaemonConnection({ stateDir, workbenchScript });
  assert.equal(custom.status.runtimeMismatch, null);
  custom.close();
  assert.equal(stops, 0);
  const configPath = path.join(stateDir, 'host.json');
  await fs.writeFile(configPath, JSON.stringify({ state_dir: stateDir }));
  const raced = await ensureDaemonConnection({ stateDir, configPath });
  assert.equal(stops, 1);
  assert.ok(raced.status.runtimeMismatch);
  raced.close();
});

test('local owner HTTP, WS and SSE share events while browser credentials remain isolated', { timeout: 20000 }, async (t) => {
  const dir = await tempDir('tui-host-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  const server = new WorkbenchServer(host, { connectionServiceDirectory: path.join(dir, 'service'), allowQuotaReads: false });
  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await host.listen();
  const { endpoint } = await server.listen();
  const base = endpoint + '/api/v1';
  const bearerToken = server.getTuiToken();
  const headers = { Authorization: 'Bearer ' + bearerToken, 'X-Crossnode-Control': '1' };
  for (const [extra, code] of [
    [{ Origin: endpoint }, 'SCOPE_DENIED'],
    [{ Origin: 'https://example.org' }, 'SCOPE_DENIED'],
    [{ Authorization: 'Bearer wrong' }, 'AUTH_REQUIRED'],
  ] as const) {
    const response = await fetch(base + '/tui/status', { headers: { ...headers, ...extra } });
    assert.equal((await response.json()).error.code, code);
    const status = await new Promise<number>((resolve, reject) => {
      const ws = new NodeWebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { ...headers, ...extra } });
      ws.once('unexpected-response', (_, res) => { res.resume(); resolve(res.statusCode!); });
      ws.once('error', reject);
      ws.once('open', () => { ws.close(); reject(new Error('unexpected upgrade')); });
    });
    assert.equal(status, 403);
  }
  const wrongHost = await new Promise<number>((resolve, reject) => {
    request(base + '/tui/status', { headers: { ...headers, Host: 'example.org' } }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    }).on('error', reject).end();
  });
  assert.equal(wrongHost, 403);
  const status = await (await fetch(base + '/tui/status', { headers })).json();
  assert.equal(status.pid, process.pid);
  assert.equal(status.version, JSON.parse(await fs.readFile('package.json', 'utf8')).version);
  assert.equal(status.runtime_root, await fs.realpath('.'));
  assert.equal(status.build_id, 'dev');
  assert.equal(status.active_clients, 0);
  assert.equal(status.active_ws_clients, 0);
  assert.equal(status.active_work, false);
  const preparing = t.mock.method(server.backend.conversations, 'isBusy', () => true);
  assert.equal(server.hasActiveWork(), true);
  assert.equal(server.idleDurationMs(), 0);
  preparing.mock.restore();
  assert.equal(server.hasActiveWork(), false);
  const link = await (await fetch(base + '/tui/launch-code', { method: 'POST', headers })).json();
  assert.equal(link.launch_url, endpoint + '/launch/' + link.code);
  const login = await fetch(link.launch_url, { redirect: 'manual' });
  const Cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  assert.ok(!Cookie.includes(bearerToken));
  assert.equal((await fetch(link.launch_url, { redirect: 'manual' })).headers.get('set-cookie'), null);
  const browser = { Cookie, 'X-Crossnode-Control': '1' };
  assert.equal((await fetch(base + '/schema', { headers: browser })).status, 200);
  assert.equal((await fetch(base + '/tui/status', { headers: browser })).status, 401);
  for (const transport of ['http', 'ws'] as const) {
    const client = new CrossnodeClient(base, {
      transport, bearerToken, multiplex: true, createWebSocket: createNodeWsFactory(bearerToken),
    });
    const abort = new AbortController();
    try {
      assert.ok((await client.call('projects.list', {})).length);
      const cursor = server.backend.eventState({ source: 'system' }).last_sequence;
      const events = client.managementEvents(cursor, abort.signal, () => {
        server.backend.db.prepare('INSERT INTO management_events(kind,payload_json,created_at) VALUES(?,?,?)')
          .run('conversation.archived', '{}', new Date().toISOString());
      });
      let received = false;
      for await (const event of events) {
        if (event.kind === 'conversation.archived') {
          received = true;
          break;
        }
      }
      assert.ok(received);
      assert.equal(server.activeClientCount(), 1);
      assert.equal(server.idleDurationMs(), 0);
      if (transport === 'ws') {
        assert.equal(client.wsStats.connectionsOpened, 1);
        assert.equal(client.wsStats.fallbackCount, 0);
        assert.equal(client.wsStats.eventSubscribes, 1);
      } else assert.equal(client.muxStats.connectionsOpened, 1);
    } finally {
      abort.abort();
      client.close();
    }
    for (let i = 0; server.activeClientCount() && i < 100; i++) await delay(20);
    assert.equal(server.activeClientCount(), 0);
  }
});

test('headless idle ignores settled members and idle prewarms but protects queued and running work', async t => {
  const dir = await tempDir('tui-standby-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  const server = new WorkbenchServer(host, {
    connectionServiceDirectory: path.join(dir, 'service'), allowQuotaReads: false,
    stopIdleDaemon: () => assert.fail('must not stop busy host'),
  });
  const { backend } = server;
  const prewarm = new AbortController();
  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
    assert.equal(prewarm.signal.aborted, true);
  });
  await host.listen();
  const { endpoint } = await server.listen();
  // An unclaimed prewarm has no live agent session. Exercise the real pool shutdown.
  backend.sessions.conversationRuntimes['freshPreparations'].set('idle', {
    abort: prewarm, done: Promise.resolve(), provider: 'codex', node: 'local', mode: 'fresh',
    directory: dir, profile: 'fixture', controls: '{}', claimed: false,
    expiresAt: Date.now() + 300000, valid: () => true,
  });
  backend.db.exec(`CREATE TEMP TABLE swarm_members(member_state TEXT, active_session_id TEXT);
    INSERT INTO swarm_members VALUES('waiting', NULL), ('waiting_for_user', NULL)`);
  try {
    assert.equal(backend.hasActiveWork(), true);
    assert.equal(server.hasActiveWork(), false);
    for (const state of ['spawning', 'queued', 'working', 'killing']) {
      backend.db.prepare('UPDATE swarm_members SET member_state=?').run(state);
      assert.equal(server.hasActiveWork(), true);
    }
    const busy = await fetch(endpoint + '/api/v1/tui/stop-idle', {
      method: 'POST', headers: { Authorization: 'Bearer ' + server.getTuiToken(), 'X-Crossnode-Control': '1' },
    });
    assert.equal((await busy.json()).error.code, 'BUSY');
    backend.db.exec("UPDATE swarm_members SET member_state='waiting_for_user', active_session_id='live'");
    assert.equal(server.hasActiveWork(), true);
  } finally {
    backend.db.exec('DROP TABLE temp.swarm_members');
  }
});

test('headless host stays up for a client then exits and releases discovery and lock', { timeout: 30000 }, async (t) => {
  const dir = await tempDir('tui-process-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const child = spawn(process.execPath, [
    'scripts/workbench.ts', '--config', fixture.hostFile, '--headless-daemon', '--idle-exit-ms', '100',
  ], { env: { ...process.env, CROSSNODE_SERVICE_DIR: path.join(dir, 'service') }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    await fs.rm(dir, { recursive: true, force: true });
  });
  let record = await readDaemonEndpoint(fixture.state);
  while (!record && child.exitCode === null && child.signalCode === null && !t.signal.aborted) {
    await delay(50);
    record = await readDaemonEndpoint(fixture.state);
  }
  assert.ok(record, stderr);
  assert.equal(record.mode, 'headless');
  assert.equal(record.pid, child.pid);
  const client = new CrossnodeClient(record.endpoint + '/api/v1', {
    transport: 'ws', bearerToken: record.token, createWebSocket: createNodeWsFactory(record.token),
  });
  try {
    await client.call('projects.list', {});
    await delay(5500);
    assert.equal(child.exitCode, null, stderr);
    assert.equal(client.wsStats.connected, true);
  } finally {
    client.close();
  }
  assert.equal((await exit)[0], 0, stderr);
  assert.equal(await readDaemonEndpoint(fixture.state), null);
  if (process.platform !== 'win32')
    await assert.rejects(fs.stat(path.join(fixture.state, 'workbench-runtime', 'host.lock')), { code: 'ENOENT' });
});

test('startup reports the Host error without stack frames or credentials', async (t) => {
  const dir = await tempDir('tui-error-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const workbenchScript = path.join(dir, 'host.mjs');
  const stateDir = path.join(dir, 'state');
  await fs.writeFile(path.join(dir, 'host.json'), JSON.stringify({ state_dir: stateDir }));
  await fs.writeFile(workbenchScript, "throw new Error('invalid path token=hidden-secret')");
  await assert.rejects(ensureDaemonConnection({ stateDir, workbenchScript }), (error: Error) => {
    assert.match(error.message, /退出 \(1\).*\nError: invalid path/);
    assert.doesNotMatch(error.message, /hidden-secret|at file:/);
    return true;
  });
});

test('installed TUI starts and shares the bundled Host without desktop environment', { timeout: 30000 }, async (t) => {
  // Keep external Host dependencies resolvable from the staged runtime.
  const dir = await fs.mkdtemp(path.resolve('tests/tui-installed-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, 'Resources', 'runtime');
  const entry = path.join(runtime, 'dist/tui/connect.mjs');
  await buildDesktopHost(path.join(runtime, 'dist/native/workbench-host.mjs'), { installed: true });
  if (process.platform === 'win32') {
    const nativeSrc = path.resolve('dist/native');
    const nativeDst = path.join(runtime, 'dist/native');
    for (const name of await fs.readdir(nativeSrc).catch(() => [] as string[])) {
      if (name.startsWith('crossnode-') && (name.endsWith('.exe') || name.endsWith('.json'))) {
        await fs.copyFile(path.join(nativeSrc, name), path.join(nativeDst, name));
      }
    }
  }
  await fs.writeFile(path.join(runtime, 'runtime-manifest.json'), '{}');
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import assert from 'node:assert/strict';
        import { ensureDaemonConnection } from './packages/tui/src/transport/connection.ts';
        const first = await ensureDaemonConnection({ idleExitMs: 30000 });
        assert.equal(first.status.headless, true);
        assert.equal(first.status.runtimeMismatch, null);
        const second = await ensureDaemonConnection();
        assert.equal(first.status.pid, second.status.pid);
        await second.client.call('projects.list', {});
        first.close();
        second.close();
        for (let i = 0; i < 50 && (await first.pollStatus()).activeClients; i++) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        const { writeFile } = await import('node:fs/promises');
        await writeFile(new URL('../../runtime-manifest.json', import.meta.url), '{"version":"new"}');
        const next = await ensureDaemonConnection({ idleExitMs: 500 });
        assert.notEqual(next.status.pid, first.status.pid);
        assert.equal(next.status.version, 'new');
        assert.equal(next.status.runtimeMismatch, null);
        await next.client.call('projects.list', {});
        next.close();
        console.log(next.status.pid);
      `,
    },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    bundle: true, platform: 'node', format: 'esm', outfile: entry,
  });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir };
  delete env.CROSSNODE_INSTALLED_DATA;
  delete env.CROSSNODE_PACKAGED;
  delete env.CROSSNODE_WORKBENCH_ENTRY;
  const { stdout } = await promisify(execFile)(process.execPath, [entry], { env, cwd: dir });
  const pid = Number(stdout.trim());
  assert.ok(pid > 0);
  for (let i = 0; i < 100 && isPidAlive(pid); i++) await delay(100);
  assert.equal(isPidAlive(pid), false);
});

test('macOS desktop attaches to a TUI Host and detaches without taking its lock', {
  skip: process.platform !== 'darwin', timeout: 30000,
}, async t => {
  const dir = await tempDir('tui-desktop-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const runtime = await fs.mkdtemp(path.resolve('tests/tui-handoff-'));
  t.after(() => fs.rm(runtime, { recursive: true, force: true }));
  const entry = await buildDesktopHost(path.join(runtime, 'dist/native/workbench-host.mjs'), { installed: true });
  const manifest = path.join(runtime, 'runtime-manifest.json');
  await fs.writeFile(manifest, JSON.stringify({ version: '0.4.1' }));
  const args = [entry, '--config', fixture.hostFile];
  const env = { ...process.env, CROSSNODE_SERVICE_DIR: path.join(dir, 'service') };
  const daemon = spawn(process.execPath, [...args, '--headless-daemon'], {
    env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const stopped = once(daemon, 'exit');
  t.after(async () => {
    if (daemon.connected) daemon.send({ type: 'shutdown' });
    await stopped;
    await fs.rm(dir, { recursive: true, force: true });
  });
  let record = await readDaemonEndpoint(fixture.state);
  while (!record && daemon.exitCode === null && !t.signal.aborted) {
    await delay(50);
    record = await readDaemonEndpoint(fixture.state);
  }
  assert.ok(record);
  const desktop = () => spawn(process.execPath, [...args, '--desktop'], { env });
  const lock = path.join(fixture.state, 'workbench-runtime', 'host.lock');
  const original = await fs.readFile(lock, 'utf8');
  for (const invalid of [{pid: process.pid}, {token: '0'.repeat(64)}, {mode: 'desktop' as const}]) {
    await writeDaemonEndpoint(fixture.state, { ...record, ...invalid });
    const denied = desktop();
    denied.stdin.end();
    assert.notEqual((await once(denied, 'exit'))[0], 0);
    assert.equal(denied.stdout.read(), null);
    assert.equal(await fs.readFile(lock, 'utf8'), original);
  }
  await writeDaemonEndpoint(fixture.state, record);
  for (const shutdown of ['shutdown\n', '']) {
    const shell = desktop();
    t.after(() => { shell.stdin.end(); });
    const exited = once(shell, 'exit');
    const lines = createInterface({ input: shell.stdout });
    const [frame] = await once(lines, 'line');
    const launch = new URL(JSON.parse(frame).desktop_launch);
    assert.equal(launch.origin, record.endpoint);
    assert.equal(frame.includes(record.token), false);
    assert.equal((await fetch(launch, { redirect: 'manual' })).status, 303);
    shell.stdin.end(shutdown);
    assert.equal((await exited)[0], 0);
    assert.equal(daemon.exitCode, null);
    assert.deepEqual(await readDaemonEndpoint(fixture.state), record);
    assert.equal(await fs.readFile(lock, 'utf8'), original);
  }

  assert.equal(record.runtime_version, '0.4.1');
  assert.match(record.build_id!, /^[a-f0-9]{64}$/);
  assert.equal(record.runtime_root, await fs.realpath(runtime));
  const headers = { Authorization: 'Bearer ' + record.token, 'X-Crossnode-Control': '1' };
  const ws = new NodeWebSocket(record.endpoint.replace('http:', 'ws:') + '/api/v1/ws', { headers });
  await once(ws, 'open');
  try {
    await fs.writeFile(manifest, JSON.stringify({ version: '0.4.1', revision: 2 }));
    const denied = desktop();
    let error = '';
    denied.stderr.on('data', chunk => { error += chunk; });
    denied.stdin.end();
    assert.notEqual((await once(denied, 'close'))[0], 0);
    assert.match(error, new RegExp('PID ' + daemon.pid + ' .*版本或构建不一致'));
    assert.equal(daemon.exitCode, null);
    assert.equal(await fs.readFile(lock, 'utf8'), original);
  } finally {
    ws.close();
    await once(ws, 'close');
  }
  await fs.writeFile(manifest, JSON.stringify({ version: '0.5.1' }));
  const replacement = desktop();
  const exited = once(replacement, 'exit');
  const lines = createInterface({ input: replacement.stdout });
  try {
    const [frame] = await once(lines, 'line');
    assert.ok(JSON.parse(frame).desktop_launch);
    assert.equal((await stopped)[0], 0);
    assert.equal(JSON.parse(await fs.readFile(lock, 'utf8')).pid, replacement.pid);
  } finally {
    replacement.stdin.end('shutdown\n');
    await exited;
  }
});

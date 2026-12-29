import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import {
  daemonEndpointPath,
  isPidAlive,
  readDaemonEndpoint,
  removeOwnedDaemonEndpoint,
  runtimeIdentity,
  sameRuntime,
  writeDaemonEndpoint,
} from '../packages/workbench/daemon-endpoint.ts';
import { createFixture } from '../scripts/fixture.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');

async function tempDirectory(prefix: string) {
  return fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), prefix));
}

test('daemon endpoint records enforce privacy, ownership and runtime matching', async (t) => {
  const dir = await tempDirectory('tui-m0-endpoint-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const runtimeA = path.join(dir, 'runtime-a');
  const runtimeB = path.join(dir, 'runtime-b');
  await fs.mkdir(runtimeA);
  await fs.mkdir(runtimeB);
  await fs.writeFile(path.join(runtimeA, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  await fs.writeFile(
    path.join(runtimeA, 'runtime-manifest.json'),
    JSON.stringify({ version: '1.2.4' }),
  );
  await fs.writeFile(path.join(runtimeB, 'package.json'), JSON.stringify({ version: '2.0.0' }));
  const identityA = runtimeIdentity(runtimeA);
  const identityB = runtimeIdentity(runtimeB);
  assert.equal(identityA.version, '1.2.4');
  assert.match(identityA.build_id, /^[a-f0-9]{64}$/);
  assert.equal(identityA.runtime_root, await fs.realpath(runtimeA));
  assert.equal(sameRuntime(identityA, identityA), true);
  assert.equal(sameRuntime(identityA, { ...identityA, build_id: '0'.repeat(64) }), false);
  assert.equal(sameRuntime(identityA, { ...identityA, version: '9.9.9' }), false);
  assert.equal(sameRuntime(identityA, { ...identityA, runtime_root: identityB.runtime_root }), false);
  assert.equal(identityB.version, '2.0.0');
  assert.equal(identityB.build_id, 'dev');

  const file = daemonEndpointPath(dir);
  const record = {
    version: 1 as const,
    pid: process.pid,
    mode: 'headless' as const,
    endpoint: 'http://127.0.0.1:4567',
    token: 'a'.repeat(64),
    started_at: new Date().toISOString(),
  };
  assert.equal(await readDaemonEndpoint(dir), null);
  await writeDaemonEndpoint(dir, record);
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
  }
  assert.deepEqual(await readDaemonEndpoint(dir), record);
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(2147483647), false);

  await fs.writeFile(file, '{');
  assert.equal(await readDaemonEndpoint(dir), null);
  await fs.writeFile(file, JSON.stringify({ ...record, endpoint: 'https://example.org' }));
  assert.equal(await readDaemonEndpoint(dir), null);

  await writeDaemonEndpoint(dir, record);
  const original = await fs.stat(file);
  await removeOwnedDaemonEndpoint(dir, process.pid, 'wrong');
  await removeOwnedDaemonEndpoint(dir, process.pid + 1, record.token);
  assert.deepEqual(await readDaemonEndpoint(dir), record);
  await removeOwnedDaemonEndpoint(dir, process.pid, record.token);
  assert.equal(await readDaemonEndpoint(dir), null);
  await writeDaemonEndpoint(dir, record);
  assert.notEqual((await fs.stat(file)).ino, original.ino);
});

test('TUI HTTP endpoints require bearer control auth and support launch-code, status and stop-idle', { timeout: 20000 }, async (t) => {
  const dir = await tempDirectory('tui-m0-http-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const host = await Host.open(fixture.config);
  let stops = 0;
  const server = new WorkbenchServer(host, {
    mode: 'headless',
    connectionServiceDirectory: path.join(dir, 'service'),
    allowQuotaReads: false,
    stopIdleDaemon: () => {
      stops++;
    },
  });
  t.after(async () => {
    await server.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await host.listen();
  const { endpoint } = await server.listen();
  const token = server.getTuiToken();
  const base = endpoint + '/api/v1';
  const headers = { Authorization: 'Bearer ' + token, 'X-Crossnode-Control': '1' };

  for (const [extra, code] of [
    [{ Origin: endpoint }, 'SCOPE_DENIED'],
    [{ Origin: 'https://example.org' }, 'SCOPE_DENIED'],
    [{ Authorization: 'Bearer wrong' }, 'AUTH_REQUIRED'],
  ] as const) {
    const response = await fetch(base + '/tui/status', { headers: { ...headers, ...extra } });
    assert.equal(response.ok, false);
    assert.equal((await response.json()).error.code, code);
  }
  const missingControl = await fetch(base + '/tui/status', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(missingControl.ok, false);
  assert.equal((await missingControl.json()).error.code, 'SCOPE_DENIED');

  const statusResponse = await fetch(base + '/tui/status', { headers });
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  const expected = runtimeIdentity(repoRoot);
  assert.equal(status.pid, process.pid);
  assert.equal(status.mode, 'headless');
  assert.equal(status.endpoint, endpoint);
  assert.equal(status.version, expected.version);
  assert.equal(status.build_id, expected.build_id);
  assert.equal(status.runtime_root, expected.runtime_root);
  assert.equal(status.active_clients, 0);
  assert.equal(status.active_work, false);
  assert.equal(status.can_stop_idle, true);

  const launchResponse = await fetch(base + '/tui/launch-code', { method: 'POST', headers });
  assert.equal(launchResponse.status, 200);
  const launch = await launchResponse.json();
  assert.match(launch.code, /^[\w-]+$/);
  assert.equal(launch.launch_url, endpoint + '/launch/' + launch.code);
  const login = await fetch(launch.launch_url, { redirect: 'manual' });
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  assert.ok(!cookie.includes(token));
  const reused = await fetch(launch.launch_url, { redirect: 'manual' });
  assert.equal(reused.ok, false);
  assert.equal((await reused.json()).error.code, 'AUTH_REQUIRED');

  const stop = await fetch(base + '/tui/stop-idle', { method: 'POST', headers });
  assert.equal(stop.status, 200);
  assert.deepEqual(await stop.json(), { stopping: true });
  assert.equal(stops, 1);

  const activeWork = t.mock.method(server.backend, 'hasHeadlessActiveWork', () => true);
  const busy = await fetch(base + '/tui/stop-idle', { method: 'POST', headers });
  assert.equal(busy.ok, false);
  assert.equal((await busy.json()).error.code, 'BUSY');
  assert.equal(stops, 1);
  activeWork.mock.restore();
});

test('--headless-daemon publishes discovery, serves status and exits automatically when idle', { timeout: 30000 }, async (t) => {
  const dir = await tempDirectory('tui-m0-daemon-');
  const fixture = await createFixture(path.join(dir, 'fixture'));
  const child = spawn(
    process.execPath,
    [
      path.join(repoRoot, 'scripts/workbench.ts'),
      '--config',
      fixture.hostFile,
      '--headless-daemon',
      '--idle-exit-ms',
      '100',
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, CROSSNODE_SERVICE_DIR: path.join(dir, 'service') },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    await fs.rm(dir, { recursive: true, force: true });
  });

  let record = await readDaemonEndpoint(fixture.state);
  while (!record && child.exitCode === null && child.signalCode === null && !t.signal.aborted) {
    await delay(100);
    record = await readDaemonEndpoint(fixture.state);
  }
  assert.ok(record, stderr);
  assert.equal(record.mode, 'headless');
  assert.equal(record.pid, child.pid);
  assert.equal(record.endpoint.startsWith('http://127.0.0.1:'), true);

  const statusResponse = await fetch(record.endpoint + '/api/v1/tui/status', {
    headers: { Authorization: 'Bearer ' + record.token, 'X-Crossnode-Control': '1' },
  });
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.pid, child.pid);
  assert.equal(status.mode, 'headless');
  assert.equal(status.endpoint, record.endpoint);
  assert.equal(status.can_stop_idle, true);
  assert.equal(status.active_clients, 0);
  assert.equal(status.active_work, false);

  const outcome = await Promise.race([
    exit.then(([code, signal]) => ({ exited: true as const, code, signal })),
    delay(15000).then(() => ({ exited: false as const })),
  ]);
  assert.equal(outcome.exited, true, 'headless daemon did not auto-exit while idle\n' + stderr);
  assert.equal(outcome.code, 0, stderr);
  assert.equal(await readDaemonEndpoint(fixture.state), null);
  if (process.platform !== 'win32')
    await assert.rejects(fs.stat(path.join(fixture.state, 'workbench-runtime', 'host.lock')), {
      code: 'ENOENT',
    });
});

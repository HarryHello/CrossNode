import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

test('daemon discovery replaces private records and only removes its own', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tui-record-'));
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

test('local owner HTTP, WS and SSE share events while browser credentials remain isolated', { timeout: 20000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tui-host-'));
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

test('headless host stays up for a client then exits and releases discovery and lock', { timeout: 30000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tui-process-'));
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

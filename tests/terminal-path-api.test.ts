import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { TerminalPathService } from '../packages/workbench/terminal-path.ts';
import { CrossnodeClient } from '../packages/client/src/index.ts';

test('terminal PATH is restricted to local owner sessions and accepts only the action', async (t) => {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'crossnode-path-api-'));
  const fixture = await createFixture(path.join(directory, 'fixture'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const service = new TerminalPathService({ home: directory, env: {}, platform: 'linux' });
  const mutate = t.mock.method(
    TerminalPathService.prototype,
    'mutate',
    service.mutate.bind(service),
  );
  t.mock.method(TerminalPathService.prototype, 'status', service.status.bind(service));
  const server = new WorkbenchServer(host, { mode: 'desktop' });
  const preview = new WorkbenchServer(host, { rpcGuard: () => {} });
  t.after(async () => {
    await preview.close();
    await server.close();
    await host.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const { endpoint, launch_url } = await server.listen();
  const login = await fetch(launch_url, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const url = endpoint + '/api/v1/terminal/path';
  const headers = {
    cookie,
    origin: endpoint,
    'X-Crossnode-Control': '1',
    'Content-Type': 'application/json',
  };
  const post = (body: unknown, overrides = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { ...headers, ...overrides },
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { cookie } })).status, 403);
  assert.equal(
    (
      await fetch(url, {
        headers: {
          Authorization: 'Bearer ' + server.getTuiToken(),
          'X-Crossnode-Control': '1',
        },
      })
    ).status,
    403,
  );
  assert.equal((await post({ action: 'install' }, { cookie: '' })).status, 401);
  assert.equal((await post({ action: 'install' }, { origin: 'https://example.com' })).status, 403);
  for (const body of [null, {}, { action: 'unknown' }, { action: 'install', path: '/tmp' }]) {
    const response = await post(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_REQUEST');
  }
  assert.equal(mutate.mock.callCount(), 0);
  const launch = await preview.listen();
  const auth = await fetch(launch.launch_url, { redirect: 'manual' });
  const previewResponse = await fetch(launch.endpoint + '/api/v1/terminal/path', {
    headers: { cookie: auth.headers.get('set-cookie')!.split(';')[0], 'X-Crossnode-Control': '1' },
  });
  assert.equal(previewResponse.status, 403);

  // Emulate the browser's owner cookie and Origin on the SDK's direct HTTP calls.
  const request = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input: string, init: RequestInit) =>
    request(input, { ...init, headers: { ...init.headers, cookie, origin: endpoint } }),
  );
  const client = new CrossnodeClient(endpoint + '/api/v1');
  assert.equal((await client.getTerminalPathStatus()).command_name, 'crossnode');
  assert.equal((await client.mutateTerminalPath('remove')).action, 'remove');
  assert.equal(mutate.mock.callCount(), 1);
});

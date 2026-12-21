import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CrossnodeClient } from '../packages/client/src/index.ts';
import { decodeClipboard, localFile } from '../packages/tui/src/core/clipboard.ts';

test('only native clipboard files become attachments, paths in text stay literal', async () => {
  const url = new URL('../package.json', import.meta.url);
  assert.equal(await decodeClipboard({ text: url.href }), url.href);
  const files = await decodeClipboard({ paths: [url.href] });
  assert.ok(Array.isArray(files));
  assert.equal(files[0].name, 'package.json');
  assert.ok(JSON.parse(await files[0].text()).scripts);
  await assert.rejects(localFile('.'), /目录/);
});

test('clipboard image bytes and project identity reach the authenticated upload endpoint', async (t) => {
  const files = await decodeClipboard({ png: 'iVBORw==' });
  assert.ok(Array.isArray(files));
  const client = new CrossnodeClient('http://localhost/api/v1', { bearerToken: 'test' });
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const request = new Request(url, options);
    assert.equal(new URL(url).searchParams.get('project_id'), 'p&1');
    assert.equal(request.headers.get('Authorization'), 'Bearer test');
    assert.equal(request.headers.get('Content-Type'), 'image/png');
    assert.equal(request.headers.get('X-Crossnode-Request-Id'), 'req');
    assert.deepEqual([...new Uint8Array(await request.arrayBuffer())], [137, 80, 78, 71]);
    return Response.json({ api_version: '1', request_id: 'req', ok: true, data: { id: 'saved' } });
  });
  assert.deepEqual(await client.uploadAttachment('p&1', files[0], 'req'), { id: 'saved' });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { agentControlCapabilities } from '../packages/agent-host/src/native-controls.ts';
import {
  sessionCommands,
  executeSessionCommand,
} from '../packages/tui/src/core/session-commands.ts';

function fixture(provider: 'claude' | 'codex' | 'dsh' | 'antigravity' = 'claude') {
  const caps = agentControlCapabilities(provider, { plan: true, goal: true });
  const calls: { method: string; p: Record<string, unknown> }[] = [];
  const profile = { id: 'p', provider, node_id: 'local', name: 'Tester' };
  const chat = {
    id: 'c',
    agent_profile: profile,
    agent_profile_id: 'p',
    project_id: 'proj',
    revision: 5,
    last_session_id: 'prev',
    active_session_id: '',
    settings: {
      authorization: { permission_mode: 'ask', modes: ['read'] },
      work_mode: 'default',
      native_controls:
        provider === 'codex'
          ? { provider, codex_permissions: { mode: 'profile', id: 'local' } }
          : undefined,
    },
    runtime_options: { model: 'm' },
  };
  const swarms: object[] = [];
  const client = {
    async call(method: string, p: Record<string, unknown>) {
      calls.push({ method, p });
      switch (method) {
        case 'conversations.get':
          return chat;
        case 'conversations.update':
          return { ...chat, revision: 6 };
        case 'conversations.goal.get':
          return { id: 'g', status: 'active', revision: 9, objective: 'fix' };
        case 'conversations.side_questions.create':
          return { id: 'q', sidecar_conversation_id: 'side' };
        case 'swarm.list':
          return { swarms };
        case 'dashboard.get':
          return { context: { used_tokens: 5, window_tokens: 20, quality: 'reported' } };
        case 'conversations.changes_summary':
          return { files: [{ path: 'a.ts', id: 'a', additions: 3, deletions: 1 }] };
        case 'conversations.changes_detail':
          return { changes: [{ diff: '+abc' }] };
        case 'agent_profiles.models':
          return {
            models: [{ id: 'm', name: 'Model', reasoning_efforts: [{ id: 'high', name: 'High' }] }],
          };
      }
    },
  };
  const uploads: string[] = [];
  const run = (name: string, arg = '', permission?: 'read_only' | 'workspace_full') =>
    executeSessionCommand(
      client as never,
      'c',
      name,
      arg,
      caps,
      [profile] as never,
      permission,
      async (project) => {
        uploads.push(project);
        return { attachments: [{ artifact_id: 'img' }] };
      },
    );
  return { run, calls, chat, swarms, caps, uploads, last: () => calls.at(-1)! };
}

test('desktop session commands have a TUI entry and provider commands follow capabilities', async () => {
  const desktop = await readFile('packages/workbench/src/ui-session-controls.tsx', 'utf8');
  const tui = await readFile('packages/tui/src/ui/App.tsx', 'utf8');
  const names = new Set(sessionCommands(fixture().caps).map((c) => c.name));
  for (const [, name] of desktop.matchAll(/\bname:\s*'([\w-]+)'/g))
    assert.ok(
      names.has(name) ||
        tui.includes("cmd: '/" + name + "'") ||
        tui.includes("cmd:'/" + name + "'"),
      name,
    );
  const codex = sessionCommands(fixture('codex').caps);
  assert.ok(codex.some((c) => c.name === 'fast'));
  assert.ok(!codex.some((c) => c.name === 'advisor'));
  assert.ok(!sessionCommands().some((c) => c.name === 'compact'));
  assert.ok(names.has('code-review'));
  assert.ok(
    sessionCommands(fixture().caps)
      .find((c) => c.name === 'code-review')
      ?.aliases?.includes('review'),
  );
});
test('compact dispatch uses session revision, supports Claude focus and never sends a chat message', async () => {
  const f = fixture();
  await f.run('compact', '保留进度');
  assert.equal(f.last().method, 'conversations.compact');
  assert.equal(f.last().p.instructions, '保留进度');
  assert.equal(f.last().p.expected_revision, 5);
  assert.ok(f.last().p.idempotency_key);
  f.chat.active_session_id = 'busy';
  await assert.rejects(f.run('compact'), /回合/);
  await assert.rejects(fixture('codex').run('compact', 'bad'), /不接受参数/);
  assert.ok(!f.calls.some((c) => c.method === 'conversations.send'));
});
test('plan sends with the updated revision, DSH keeps native routing and goal controls use goal revision', async () => {
  const f = fixture();
  await f.run('plan', 'task');
  assert.equal(f.last().p.text, 'task');
  assert.equal(f.last().p.expected_revision, 6);
  await f.run('goal', 'pause');
  assert.equal(f.last().p.expected_revision, 9);
  assert.equal(f.last().p.action, 'pause');
  const d = fixture('dsh');
  await d.run('plan', 'task');
  assert.equal(d.last().p.text, '/plan task');
});
test('swarm requires a ceiling before start, passes mentions and routes follow-up only to this conversation', async () => {
  const f = fixture();
  f.swarms.push({ host_conversation_id: 'other', status: 'active' });
  assert.ok((await f.run('swarm', '@Tester task'))?.swarmTask);
  assert.equal(f.last().method, 'swarm.list');
  assert.equal(f.uploads.length, 0);
  await f.run('swarm', '@Tester task', 'read_only');
  assert.equal(f.last().method, 'swarm.start');
  assert.deepEqual(f.last().p.attachments, [{ artifact_id: 'img' }]);
  assert.equal(f.last().p.permission_ceiling, 'read_only');
  assert.equal((f.last().p.authorized_slots as unknown[]).length, 1);
  f.swarms.push({ id: 's', host_conversation_id: 'c', status: 'active' });
  await f.run('swarm', 'more');
  assert.equal(f.last().method, 'swarm.send');
  assert.deepEqual(f.last().p.attachments, [{ artifact_id: 'img' }]);
  assert.equal(f.last().p.text, 'more');
});
test('context, diff, rename and side question call dedicated APIs', async () => {
  const f = fixture();
  assert.match((await f.run('context'))!.text, /25/);
  assert.match((await f.run('diff'))!.text, /a.ts/);
  assert.equal((await f.run('diff', 'a.ts'))!.text, '+abc');
  await f.run('rename', 'title');
  assert.equal(f.last().p.title, 'title');
  assert.equal((await f.run('btw', 'hi'))?.sidecar, 'side');
  assert.equal(f.last().p.side_question_id, 'q');
  assert.ok(!f.calls.some((c) => c.method === 'conversations.send'));
});
test('side command exposes panel entry and quick ask creates and sends a side question', async () => {
  const f = fixture();
  assert.ok(sessionCommands(f.caps).some((c) => c.name === 'side'));
  const report = await f.run('side', 'why?');
  const create = f.calls.find((c) => c.method === 'conversations.side_questions.create');
  assert.equal(create?.p.conversation_id, 'c');
  assert.equal(create?.p.quoted_text, '');
  const send = f.calls.find((c) => c.method === 'conversations.side_questions.send');
  assert.equal(send?.p.side_question_id, 'q');
  assert.equal(send?.p.text, 'why?');
  assert.equal(report?.sidecar, 'side');
  assert.ok(!f.calls.some((c) => c.method === 'conversations.send'));
});

test('TUI registers task, side question, plugin and archive command entries', async () => {
  const app = await readFile('packages/tui/src/ui/App.tsx', 'utf8');
  for (const command of ['/side', '/tasks', '/plugins', '/archive']) {
    assert.ok(app.includes(`cmd: '${command}'`), command);
  }
  const overlays = await readFile('packages/tui/src/ui/Overlays.tsx', 'utf8');
  for (const overlay of ['side_questions', 'plugins', 'archive']) {
    assert.ok(overlays.includes(`overlay === '${overlay}'`), overlay);
  }
});

test('modes preserve permissions, required arguments cannot be dropped and Antigravity uses catalog', async () => {
  const f = fixture('codex');
  await f.run('fast', 'on');
  assert.deepEqual((f.last().p.settings as typeof f.chat.settings).native_controls, {
    provider: 'codex',
    codex_permissions: { mode: 'profile', id: 'local' },
    fast_mode: true,
  });
  const cl = fixture();
  await assert.rejects(cl.run('batch'), /参数/);
  await cl.run('batch', 'parallel work');
  assert.equal(cl.last().p.text, '/batch parallel work');
  await assert.rejects(f.run('batch', 'bad'), /不支持/);
  const a = fixture('antigravity');
  await a.run('effort', 'High');
  assert.deepEqual(a.last().p.runtime_options, { model: 'm', reasoning_effort: 'high' });
  await assert.rejects(a.run('effort', 'oops'));
});

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend, requestErrorOutcome } from '../packages/coordinator/src/backend.ts';
import { loadLocalAgent } from '../packages/agent-host/src/agent-loader.ts';
import { readDshProviderReference } from '../packages/agent-host/src/native-config.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { refreshDshAgentConfiguration } from '../packages/coordinator/src/agent-configuration-refresh.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import { captureDshResumeEvidence } from '../packages/agent-host/src/dsh-resume-compatibility.ts';
import { compareRuntimeCompatibility } from '../packages/coordinator/src/runtime-compatibility.ts';
import { conversationProcedures } from '../packages/coordinator/src/conversation-contracts.ts';
import { canonical, hash } from '../packages/p0-host/src/hash.ts';

async function setup(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-native-refresh-'));
  const fixture = await createFixture(path.join(directory, 'project'));
  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(directory, 'service'), allowQuotaReads: false });
  t.after(async () => {
    await backend.close(); await host.close();
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(actual).startsWith('crossnode-native-refresh-'));
    await fs.rm(actual, { recursive: true });
  });
  const installation = path.join(directory, 'installation'), cli = path.join(installation, 'apps', 'cli');
  const home = path.join(directory, 'native'), web = path.join(home, 'profiles', 'web');
  await fs.mkdir(path.join(cli, 'lib'), { recursive: true }); await fs.mkdir(web, { recursive: true });
  await fs.writeFile(path.join(cli, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } }));
  const sentinel = path.join(directory, 'MUST-NOT-EXECUTE');
  await fs.writeFile(path.join(cli, 'lib', 'bin.js'), `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'executed');`);
  const provider = { api: 'openai-completions', apiKeyEnv: 'DSH_REFRESH_KEY', baseURL: 'https://gateway.example/v1', models: [
    { id: 'alpha', contextWindow: 100000, maxTokens: 4096 }, { id: 'beta', contextWindow: 100000, maxTokens: 4096 },
  ] };
  const defaults = { provider: 'route', model: 'alpha', reasoningEffort: 'high' };
  const providers = { route: provider };
  const file = path.join(web, 'cordis.patch.yml');
  const write = () => fs.writeFile(file, stringify([
    { name: '@deepseek-ai/dsh-agent-default-model', config: defaults },
    { name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers } },
  ]));
  await write();
  const loaded = await loadLocalAgent({ location: installation, profile: {
    provider: 'dsh', node_id: 'local', native_config: { kind: 'dsh', home, profile: 'web', provider: 'route' },
    dsh: { home: path.join(directory, 'controlled'), profile: 'crossnode', provider: 'route', patches: [] },
  } });
  const profile = agentProfileSchema.parse({ ...loaded.profile, id: 'refresh-dsh', name: 'Refresh DSH', model: 'alpha', model_provider: 'route', reasoning_effort: 'high' });
  const call = async (method: string, params: Record<string, unknown>, requestId = randomUUID()) =>
    (await backend.invoke({ api_version: '1', request_id: requestId, method, params }) as { data: any }).data;
  await call('agent_profiles.create', profile);
  const load = (input: typeof profile) => loadLocalAgent({ profile: input });
  const refresh = () => refreshDshAgentConfiguration(backend.agentProfiles, profile.id, load);
  const create = (id: string, revision = 1) => call('conversations.create', {
    id, project_id: fixture.config.workspace.id, agent_profile_id: profile.id, expected_profile_revision: revision,
  });
  return { directory, backend, host, profile, provider, providers, defaults, write, call, refresh, create, sentinel };
}

test('Owner creation refreshes changed DSH defaults/catalogue pins while preserving its original request fingerprint', async t => {
  const f = await setup(t), previous = f.backend.agentProfiles.get(f.profile.id);
  f.defaults.model = 'beta'; f.defaults.reasoningEffort = 'max';
  Object.assign(f.providers, { unused: { ...f.provider, models: [{ id: 'unused', contextWindow: 100000, maxTokens: 4096 }] } });
  await f.write();
  const created = await f.create('fresh-default-chat');
  const current = f.backend.agentProfiles.get(f.profile.id);
  assert.equal(current.revision, 2);
  assert.equal(created.expected_profile_revision, 2);
  assert.equal(current.model, 'alpha'); assert.equal(current.model_provider, 'route');
  assert.equal(current.native_config?.kind === 'dsh' && current.native_config.provider, 'route');
  assert.ok(f.backend.agentProfiles.matchesExecutionRevision(current, 1));
  assert.deepEqual(f.backend.agentProfiles.executionCompatibleRevisions(current), [2, 1]);
  assert.deepEqual(f.backend.agentProfiles.getRevision(f.profile.id, 1), previous);
  await readDshProviderReference(current.native_config as any);
  assert.equal((await f.create(created.id)).id, created.id);
  assert.equal(f.backend.agentProfiles.get(f.profile.id).revision, 2);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversations').get()!.n, 1);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
  assert.equal(await fs.stat(f.sentinel).catch(() => null), null);
});

test('Owner send refreshes pins before dispatch without rewriting parameters, conversation options or history', async t => {
  const f = await setup(t), chat = await f.create('send-default-chat');
  const args = conversationProcedures['conversations.send'].parse({ conversation_id: chat.id, id: 'fresh-send',
    expected_revision: chat.revision, idempotency_key: 'fresh-send-once', text: 'Synthetic explicit input',
    runtime_options: { model: 'alpha', model_provider: 'route', reasoning_effort: 'high' } });
  const before = JSON.stringify(args), saved = f.backend.db.prepare('SELECT * FROM conversations WHERE id=?').get(chat.id);
  f.defaults.model = 'beta'; await f.write();
  let dispatched = 0;
  t.mock.method(f.backend.conversations, 'send', async (received: unknown) => {
    dispatched++; assert.equal(JSON.stringify(received), before);
    const profile = f.backend.agentProfiles.get(f.profile.id);
    assert.equal(profile.revision, 2); await readDshProviderReference(profile.native_config as any);
    return { conversation: f.backend.conversations.get(chat.id), turn: null } as any;
  });
  await f.call('conversations.send', args);
  assert.equal(dispatched, 1);
  assert.deepEqual(f.backend.db.prepare('SELECT * FROM conversations WHERE id=?').get(chat.id), saved);
  assert.equal(f.backend.conversations.get(chat.id).expected_profile_revision, 2);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
});

test('recorded unknown sends bypass native refresh and are never replayed as new model work', async t => {
  const f = await setup(t), chat = await f.create('unknown-refresh-chat');
  const args = conversationProcedures['conversations.send'].parse({ conversation_id: chat.id, id: 'unknown-send',
    expected_revision: chat.revision, idempotency_key: 'unknown-once', text: 'Unconfirmed historical input' });
  const now = new Date().toISOString();
  f.backend.db.prepare('INSERT INTO conversation_turns(id,conversation_id,key,request_hash,text,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(args.id, chat.id, args.idempotency_key, hash(canonical(args)), args.text, 'unknown', now, now);
  f.backend.conversations.branchStore.append(chat.id, args.id);
  f.defaults.model = 'beta'; await f.write();
  const result = await f.call('conversations.send', args);
  assert.equal(result.turn.status, 'unknown');
  assert.equal(f.backend.agentProfiles.get(f.profile.id).revision, 1);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversation_turns').get()!.n, 1);
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM agent_sessions').get()!.n, 0);
  assert.equal(await fs.stat(f.sentinel).catch(() => null), null);
});

test('only DSH pin refreshes are execution-equivalent; actual profile changes retain their CAS requirement', async t => {
  const f = await setup(t);
  const old = f.backend.agentProfiles.get(f.profile.id);
  f.defaults.model = 'beta'; await f.write();
  const refreshed = await f.refresh();
  assert.ok(f.backend.agentProfiles.matchesExecutionRevision(refreshed, old.revision));
  const updated = f.backend.agentProfiles.update(f.profile.id, refreshed.revision, { ...f.profile, native_config: refreshed.native_config, model: 'beta' });
  assert.equal(f.backend.agentProfiles.matchesExecutionRevision(updated, old.revision), false);
  await assert.rejects(f.create('stale-real-binding', old.revision), error => {
    assert.equal((error as any).code, 'VERSION_CONFLICT'); assert.equal(requestErrorOutcome(error), 'rejected'); return true;
  });
  assert.equal(f.backend.db.prepare('SELECT COUNT(*) n FROM conversations').get()!.n, 0);
});

test('automatic refresh refuses CLI, node, home, route, credential-reference and task-model binding changes', async t => {
  const f = await setup(t);
  const changes = [
    (p: any) => ({ ...p, executable_args: [path.join(f.directory, 'different.mjs')] }),
    (p: any) => ({ ...p, node_id: 'different-node' }),
    (p: any) => ({ ...p, native_config: { ...p.native_config, home: path.join(f.directory, 'different-home') } }),
    (p: any) => ({ ...p, dsh: { ...p.dsh, home: path.join(f.directory, 'different-controlled-home') } }),
    (p: any) => ({ ...p, environment_keys: ['OTHER_KEY'] }),
    (p: any) => ({ ...p, model: 'beta' }),
    (p: any) => ({ ...p, model_provider: 'other', native_config: { ...p.native_config, provider: 'other' }, dsh: { ...p.dsh, provider: 'other' } }),
  ];
  for (const change of changes) {
    await assert.rejects(refreshDshAgentConfiguration(f.backend.agentProfiles, f.profile.id,
      async p => ({ profile: change(p), configuration_ready: true, issues: [] })), { code: 'NATIVE_CONFIG_CHANGED' });
    assert.equal(f.backend.agentProfiles.get(f.profile.id).revision, 1);
  }
});

test('pin refresh preserves immutable resume evidence and still rejects changed same-route endpoints', async t => {
  const f = await setup(t);
  const previous = previewAgentProfile(f.backend.agentProfiles.get(f.profile.id), f.backend.nodes);
  const previousEvidence = await captureDshResumeEvidence(previous);
  const frozen = JSON.stringify({ previous, previousEvidence });
  f.defaults.model = 'beta'; await f.write();
  const refreshed = await f.refresh();
  const next = previewAgentProfile(refreshed, f.backend.nodes);
  const nextEvidence = await captureDshResumeEvidence(next);
  assert.equal(compareRuntimeCompatibility(previous, next, { dshEvidence: { previous: previousEvidence, current: nextEvidence } }).compatible, true);
  assert.equal(JSON.stringify({ previous, previousEvidence }), frozen);
  f.provider.baseURL = 'https://different.example/v1'; await f.write();
  const repinned = await f.refresh();
  const changed = previewAgentProfile(repinned, f.backend.nodes);
  const changedEvidence = await captureDshResumeEvidence(changed);
  const comparison = compareRuntimeCompatibility(previous, changed, { dshEvidence: { previous: previousEvidence, current: changedEvidence } });
  assert.equal(comparison.compatible, false);
  assert.ok(comparison.changed_fields.includes('runtime.native_config.connection'));
  assert.equal(JSON.stringify({ previous, previousEvidence }), frozen);
});

test('Codex auto-refresh pins local config before creation and preserves old session identity', async t => {
  const f = await setup(t);
  const home = path.join(f.directory, 'codex-home');
  await fs.mkdir(home);
  const file = path.join(home, 'config.toml');
  await fs.writeFile(file, 'approval_policy="never"');
  const executable = path.join(f.directory, process.platform === 'win32' ? 'codex.exe' : 'codex');
  await fs.writeFile(executable, Buffer.from(process.platform === 'win32' ? '4d5a0000' : '7f454c46', 'hex'), { mode: 0o755 });
  const profile = agentProfileSchema.parse({
    id: 'auto-codex', name: 'Auto Codex', node_id: 'local', provider: 'codex',
    executable, native_config: { kind: 'codex', home, drift_policy: 'auto_refresh' },
  });
  const store = f.backend.agentProfiles;
  const before = store.create(profile);
  const previous = previewAgentProfile(before, f.backend.nodes);
  await f.call('conversations.create', {
    id: 'codex-auto-chat', project_id: f.host.config.workspace.id,
    agent_profile_id: profile.id, expected_profile_revision: before.revision,
  });
  const pinned = store.get(profile.id);
  assert.equal(pinned.revision, 2);
  assert.ok(pinned.native_config?.kind === 'codex' && pinned.native_config.config_sha256);
  assert.equal(compareRuntimeCompatibility(previous, previewAgentProfile(pinned, f.backend.nodes)).compatible, true);
  await fs.writeFile(file, 'approval_policy="on-request"');
  const next = await f.backend.refreshOwnerDshConfiguration(profile.id);
  assert.equal(next.revision, 3);
  assert.ok(store.matchesExecutionRevision(next, before.revision));
  assert.equal(compareRuntimeCompatibility(previewAgentProfile(pinned, f.backend.nodes),
    previewAgentProfile(next, f.backend.nodes)).compatible, true);
  assert.equal((await f.backend.refreshOwnerDshConfiguration(profile.id)).revision, 3);
  await fs.writeFile(file, 'invalid=[');
  await assert.rejects(f.backend.refreshOwnerDshConfiguration(profile.id), { code: 'NATIVE_CONFIG_INVALID' });
  assert.equal(store.get(profile.id).revision, 3);
  const strict = store.update(profile.id, 3, { ...profile, native_config: { kind: 'codex', home } });
  assert.equal((await f.backend.refreshOwnerDshConfiguration(profile.id)).revision, strict.revision);
});

test('auto-refresh never imports a project or credential file', async t => {
  const f = await setup(t);
  const store = f.backend.agentProfiles;
  const native = { kind: 'codex', home: f.host.config.workspace.root, drift_policy: 'auto_refresh' };
  const profile = store.create({ id: 'denied-codex', name: 'Denied', node_id: 'local',
    provider: 'codex', executable: process.execPath, native_config: native });
  await assert.rejects(f.backend.refreshOwnerDshConfiguration(profile.id), { code: 'SCOPE_DENIED' });
  assert.equal(store.get(profile.id).revision, 1);
  const file = path.join(f.directory, 'credentials.json');
  await fs.writeFile(file, '{}');
  store.update(f.profile.id, 1, { ...f.profile, native_config: {
    kind: 'dsh', provider_file: file, provider: 'route', drift_policy: 'auto_refresh',
  } });
  await assert.rejects(f.backend.refreshOwnerDshConfiguration(f.profile.id), { code: 'SCOPE_DENIED' });
  assert.equal(store.get(f.profile.id).revision, 2);
});

test('opted-in DSH refreshes endpoint and environment without replacing the conversation store', async t => {
  const f = await setup(t);
  const store = f.backend.agentProfiles;
  const previous = previewAgentProfile(store.get(f.profile.id), f.backend.nodes);
  const previousEvidence = await captureDshResumeEvidence(previous);
  store.update(f.profile.id, 1, { ...f.profile, native_config: { ...f.profile.native_config, drift_policy: 'auto_refresh' } });
  f.provider.baseURL = 'https://different.example/v1';
  f.provider.apiKeyEnv = 'UPDATED_DSH_KEY';
  await f.write();
  const next = await f.backend.refreshOwnerDshConfiguration(f.profile.id);
  assert.equal(next.revision, 3);
  assert.deepEqual(next.environment_keys, ['UPDATED_DSH_KEY']);
  assert.ok(store.matchesExecutionRevision(next, 1));
  const current = previewAgentProfile(next, f.backend.nodes);
  const currentEvidence = await captureDshResumeEvidence(current);
  assert.equal(compareRuntimeCompatibility(previous, current).compatible, true);
  assert.equal(compareRuntimeCompatibility(previous, current, {
    dshEvidence: { previous: previousEvidence, current: currentEvidence },
  }).compatible, true);
  const moved = store.update(f.profile.id, 3, { ...f.profile, native_config: next.native_config,
    dsh: { ...f.profile.dsh, home: path.join(f.directory, 'other') } });
  assert.equal(store.matchesExecutionRevision(moved, 1), false);
  assert.equal(compareRuntimeCompatibility(previous, previewAgentProfile(moved, f.backend.nodes)).compatible, false);
});

test('auto-refresh follows a replacement DSH default route only after the old route retires', async t => {
  const f = await setup(t);
  const store = f.backend.agentProfiles;
  const previous = previewAgentProfile(store.get(f.profile.id), f.backend.nodes);
  store.update(f.profile.id, 1, { ...f.profile, native_config: { ...f.profile.native_config, drift_policy: 'auto_refresh' } });
  f.defaults.provider = 'replacement';
  Object.assign(f.providers, { replacement: { ...f.provider, apiKeyEnv: 'NEW_KEY' } });
  Reflect.deleteProperty(f.providers, 'route');
  await f.write();
  const refreshed = await f.backend.refreshOwnerDshConfiguration(f.profile.id);
  assert.equal(refreshed.model_provider, 'replacement');
  assert.equal(refreshed.dsh?.provider, 'replacement');
  assert.deepEqual(refreshed.environment_keys, ['NEW_KEY']);
  const current = previewAgentProfile(refreshed, f.backend.nodes);
  assert.equal((await captureDshResumeEvidence(current)).route, 'replacement');
  assert.equal(compareRuntimeCompatibility(previous, current).compatible, true);
  await fs.rm(path.join(f.directory, 'installation'), { recursive: true });
  await assert.rejects(f.backend.refreshOwnerDshConfiguration(f.profile.id));
  assert.equal(store.get(f.profile.id).revision, refreshed.revision);
});

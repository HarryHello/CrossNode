import assert from 'node:assert/strict';
import { once, EventEmitter, on } from 'node:events';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { CrossnodeClient } from '../packages/client/src/index.ts';
import { writeDaemonEndpoint } from '../packages/workbench/daemon-endpoint.ts';
import { createTuiStore, resolveCwdProjects } from '../packages/tui/src/core/store.ts';
import { isModifiedKey } from '../packages/tui/src/core/keys.ts';
import type { TuiProject } from '../packages/tui/src/core/types.ts';
import {
  ensureDaemonConnection,
  findDaemonConnection,
  type DaemonConnection,
} from '../packages/tui/src/transport/connection.ts';

function fixture() {
  const events = new EventEmitter();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const project = (id: string, root: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    root,
    open: true,
    node_id: 'local',
    no_folder: false,
    active_worktree_count: 0,
    ...extra,
  });
  const projects = [
    project('parent', '/work'),
    project('nested', '/work/sub'),
    project('solo', '/solo'),
  ];
  const chat = (id: string, project_id: string, active_session_id: string | null) => ({
    id,
    title: id,
    project_id,
    revision: 3,
    agent_profile_id: 'profile',
    active_session_id,
    status: active_session_id ? 'running' : 'idle',
    runtime_options: {},
  });
  const chats: Array<Record<string, any>> = [
    chat('one', 'solo', 'live'),
    chat('two', 'parent', null),
  ];
  const turns: Array<Record<string, unknown>> = [
    { id: 't', session_id: 'live', text: 'hello', assistant_text: '' },
  ];
  const dashboards: unknown[] = [];
  const agentProfiles: Array<Record<string, unknown>> = [
    {
      id: 'other',
      name: 'Other',
      revision: 1,
      provider: 'claude',
      node_id: 'local',
      model: 'alternate',
      reasoning_effort: 'medium',
    },
    {
      id: 'profile',
      name: 'Local',
      revision: 2,
      provider: 'codex',
      node_id: 'local',
      model: 'model',
      reasoning_effort: 'high',
    },
  ];
  const sideQuestions: Array<Record<string, any>> = [];
  const sideTurns: Array<Record<string, unknown>> = [];
  const plugins: Array<Record<string, any>> = [
    {
      id: 'demo-plugin',
      name: 'Demo Plugin',
      version: '1.0.0',
      description: 'Demo',
      author: null,
      homepage: null,
      source: 'ATtacK030130/CrossNode',
      kind: 'git',
      path: '/plugins/demo',
      commit: 'abc',
      enabled: true,
      revision: 'r1',
      client: null,
      style: null,
      host: 'running',
      error: null,
      installed_at: '2026-12-14T00:00:00Z',
      updated_at: '2026-12-14T00:00:00Z',
    },
  ];
  const market = [
    {
      id: 'demo-plugin',
      name: 'Demo Plugin',
      version: '1.0.0',
      description: 'Demo',
      author: null,
      homepage: null,
      icon: null,
      icon_url: null,
      cover: null,
      cover_url: null,
      screenshots: [],
      screenshot_urls: [],
      tags: [],
      preview: '',
      min_crossnode: null,
      path: 'plugins/demo',
      install_source: 'ATtacK030130/CrossNode/plugins/demo',
      web_url: null,
    },
    {
      id: 'new-plugin',
      name: 'New Plugin',
      version: '1.2.0',
      description: 'Market only',
      author: null,
      homepage: null,
      icon: null,
      icon_url: null,
      cover: null,
      cover_url: null,
      screenshots: [],
      screenshot_urls: [],
      tags: [],
      preview: '',
      min_crossnode: null,
      path: 'plugins/new',
      install_source: 'owner/new-plugin',
      web_url: null,
    },
  ];
  const archived: Array<Record<string, any>> = [
    {
      ...chat('old', 'solo', null),
      archived: true,
      archived_at: '2026-12-13T00:00:00Z',
    },
  ];
  const swarm = {
    id: 'sw',
    title: 'Review',
    status: 'active',
    host_conversation_id: 'two',
    project_id: 'parent',
    overview: { decisions: ['test'], workstreams: [], goal: 'check' },
  };
  const member = { name: 'worker', active_session_id: 'worker-live', member_state: 'working' };
  async function call(method: string, params: Record<string, unknown>) {
    calls.push({ method, params });
    switch (method) {
      case 'events.state':
        return { last_sequence: 0 };
      case 'projects.list':
        return projects;
      case 'projects.register': {
        const restored = { ...project('restored', String(params.root)), name: String(params.name ?? 'restored'), open: false };
        projects.push(restored);
        return restored;
      }
      case 'projects.ensure_scratch': {
        let scratch = projects.find((v) => v.id === 'no-folder');
        if (!scratch) {
          scratch = project('no-folder', '/scratch', { name: 'No folder', no_folder: true });
          projects.push(scratch);
        }
        return scratch;
      }
      case 'projects.remove': {
        const idx = projects.findIndex((v) => v.id === params.project_id);
        if (idx >= 0) projects.splice(idx, 1);
        return { removed: true };
      }
      case 'projects.open': {
        const p = projects.find((v) => v.id === params.project_id)!;
        p.open = true;
        return p;
      }
      case 'conversations.create': {
        const created = {
          ...chat(String(params.id), String(params.project_id), null),
          agent_profile_id: String(params.agent_profile_id),
          runtime_options: params.runtime_options ?? {},
        };
        chats.unshift(created);
        return created;
      }
      case 'conversations.send': {
        const c = chats.find((v) => v.id === params.conversation_id)!;
        c.active_session_id = String(params.id);
        return { conversation: c };
      }
      case 'conversations.update': {
        const c = chats.find((v) => v.id === params.conversation_id)!;
        c.runtime_options = params.runtime_options ?? {};
        c.revision++;
        return c;
      }
      case 'conversations.list':
        return chats;
      case 'conversations.get': {
        const found =
          chats.find((c) => c.id === params.conversation_id) ??
          archived.find((c) => c.id === params.conversation_id);
        return found;
      }
      case 'conversations.messages':
        if (String(params.conversation_id).startsWith('side-'))
          return sideTurns.filter((t) => t.conversation_id === params.conversation_id);
        return turns;
      case 'conversations.side_questions.list':
        return {
          items: sideQuestions.filter(
            (q) => q.host_conversation_id === params.conversation_id,
          ),
        };
      case 'conversations.side_questions.create': {
        const existing = sideQuestions.find((q) => q.id === params.id);
        if (existing) return existing;
        const created = {
          id: String(params.id),
          project_id: 'solo',
          host_conversation_id: String(params.conversation_id),
          sidecar_conversation_id: 'side-' + params.id,
          agent_profile_id: 'profile',
          agent_name: 'Local',
          provider: 'codex',
          source_turn_id: null,
          source_role: null,
          quoted_text: String(params.quoted_text ?? ''),
          title: String(params.title ?? '旁路提问'),
          title_is_default: true,
          status: 'empty',
          turn_count: 0,
          active_session_id: null,
          last_session_id: null,
          runtime_options: {},
          created_at: '2026-12-14T00:00:00Z',
          updated_at: '2026-12-14T00:00:00Z',
        };
        sideQuestions.push(created);
        return created;
      }
      case 'conversations.side_questions.send': {
        const q = sideQuestions.find((item) => item.id === params.side_question_id);
        if (!q) throw Error('side question not found');
        q.status = 'running';
        q.turn_count = Number(q.turn_count) + 1;
        q.title =
          q.title === '旁路提问' ? String(params.text).slice(0, 44) : q.title;
        q.updated_at = '2026-12-14T00:01:00Z';
        const turn = {
          id: String(params.id),
          conversation_id: q.sidecar_conversation_id,
          session_id: String(params.id),
          text: String(params.text),
          assistant_text: 'side answer',
          status: 'succeeded',
          created_at: '2026-12-14T00:01:00Z',
          updated_at: '2026-12-14T00:02:00Z',
        };
        sideTurns.push(turn);
        return { side_question: { ...q }, turn };
      }
      case 'conversations.side_questions.cancel': {
        const q = sideQuestions.find((item) => item.id === params.side_question_id);
        if (q) {
          q.status = 'cancelled';
          q.active_session_id = null;
          q.updated_at = '2026-12-14T00:03:00Z';
        }
        return q;
      }
      case 'conversations.side_questions.delete': {
        const idx = sideQuestions.findIndex((item) => item.id === params.side_question_id);
        const q = idx >= 0 ? sideQuestions[idx]! : null;
        if (idx >= 0) sideQuestions.splice(idx, 1);
        return {
          id: String(params.side_question_id),
          host_conversation_id: String(q?.host_conversation_id ?? params.conversation_id),
          deleted: true,
        };
      }
      case 'conversations.list_archived':
        return archived.filter(
          (c) => !params.project_id || c.project_id === params.project_id,
        );
      case 'conversations.archive': {
        const id = String(params.conversation_id);
        if (params.archived) {
          const idx = chats.findIndex((c) => c.id === id);
          const c = idx >= 0 ? chats[idx]! : archived.find((v) => v.id === id);
          if (!c) throw Error('conversation not found');
          if (idx >= 0) chats.splice(idx, 1);
          c.revision = Number(c.revision) + 1;
          c.archived = true;
          c.archived_at = '2026-12-15T00:00:00Z';
          if (!archived.some((v) => v.id === id)) archived.push(c);
          return c;
        }
        const idx = archived.findIndex((c) => c.id === id);
        const c = idx >= 0 ? archived[idx]! : chats.find((v) => v.id === id);
        if (!c) throw Error('conversation not found');
        if (idx >= 0) archived.splice(idx, 1);
        c.revision = Number(c.revision) + 1;
        c.archived = false;
        c.archived_at = null;
        if (!chats.some((v) => v.id === id)) chats.push(c);
        return c;
      }
      case 'conversations.restore': {
        const c =
          chats.find((v) => v.id === params.conversation_id) ??
          archived.find((v) => v.id === params.conversation_id);
        if (c) c.revision = Number(c.revision) + 1;
        return c;
      }
      case 'conversations.delete': {
        const idx = archived.findIndex((c) => c.id === params.conversation_id);
        const c =
          idx >= 0
            ? archived[idx]!
            : chats.find((v) => v.id === params.conversation_id);
        if (!c) throw Error('conversation not found');
        return { ...c, revision: Number(c.revision) + 1 };
      }
      case 'conversations.purge': {
        const id = String(params.conversation_id);
        let idx = archived.findIndex((c) => c.id === id);
        if (idx >= 0) archived.splice(idx, 1);
        idx = chats.findIndex((c) => c.id === id);
        if (idx >= 0) chats.splice(idx, 1);
        return { id, purged: true };
      }
      case 'plugins.list':
        return plugins;
      case 'plugins.market.list':
        return {
          source: null,
          default_source: 'ATtacK030130/CrossNode',
          effective_source: 'ATtacK030130/CrossNode',
          repository: 'ATtacK030130/CrossNode',
          branch: 'main',
          plugins: market,
        };
      case 'plugins.set_enabled': {
        const plugin = plugins.find((item) => item.id === params.id);
        if (!plugin) throw Error('plugin not found');
        plugin.enabled = Boolean(params.enabled);
        return plugin;
      }
      case 'plugins.reload': {
        const plugin = plugins.find((item) => item.id === params.id);
        if (!plugin) throw Error('plugin not found');
        plugin.revision = 'r2';
        plugin.host = 'running';
        return plugin;
      }
      case 'plugins.install': {
        const source = String(params.source);
        const id = source.split('/').pop() || 'new-plugin';
        const existing = plugins.find((item) => item.id === id);
        if (existing) return existing;
        const created = {
          id,
          name: id,
          version: '2.0.0',
          description: 'installed',
          author: null,
          homepage: null,
          source,
          kind: 'git',
          path: '/plugins/' + id,
          commit: null,
          enabled: true,
          revision: 'r1',
          client: null,
          style: null,
          host: 'running',
          error: null,
          installed_at: '2026-12-14T00:00:00Z',
          updated_at: '2026-12-14T00:00:00Z',
        };
        plugins.push(created);
        return created;
      }
      case 'plugins.remove': {
        const idx = plugins.findIndex((item) => item.id === params.id);
        if (idx >= 0) plugins.splice(idx, 1);
        return { id: String(params.id), removed: true };
      }
      case 'agent_profiles.list':
        return agentProfiles;
      case 'agent_profiles.discover':
        return {
          candidates: [
            {
              candidate_id: 'cand-codex',
              name: 'Codex CLI',
              provider: 'codex',
              node_id: String(params.node_id ?? 'local'),
              executable: '/opt/homebrew/bin/codex',
              executable_args: [],
              version: '0.1.0',
              supported: true,
              adoptable: true,
              requires_configuration: [],
              profile_draft: {
                name: 'Codex CLI',
                web_search: 'live',
                provider: 'codex',
                node_id: 'local',
                executable: '/opt/homebrew/bin/codex',
                executable_args: [],
              },
            },
          ],
        };
      case 'agent_profiles.create': {
        const created = {
          ...params,
          revision: 1,
          archived_at: null,
        };
        agentProfiles.push(created);
        return created;
      }
      case 'agent_profiles.delete': {
        const idx = agentProfiles.findIndex((p) => p.id === params.id);
        if (idx >= 0) agentProfiles.splice(idx, 1);
        return { deleted: true };
      }
      case 'agent_profiles.probe':
        return { ready: true, cli_version: '1.2.3', message: 'ok' };
      case 'agent_profiles.models':
        if ((params.profile as { id: string }).id === 'other')
          return {
            models: [
              {
                id: 'alternate',
                name: 'Alternate',
                reasoning_efforts: [{ id: 'medium' }, { id: 'max' }],
              },
            ],
          };
        return { models: [{ id: 'model', name: 'Model', reasoning_efforts: [{ id: 'high' }] }] };
      case 'questions.list':
        return params.project_id === 'parent'
          ? [
              {
                id: 'q',
                conversation_id: 'two',
                questions: [{ id: 'item', question: 'OK?', secret: true, allow_custom: false }],
              },
              {
                id: 'form',
                conversation_id: 'two',
                questions: [],
                elicitation: {
                  server_name: 'data',
                  mode: 'form',
                  message: 'items',
                  requested_schema: {
                    properties: {
                      count: { type: 'integer' },
                      tags: { type: 'array', items: { enum: ['x', 'y'] } },
                    },
                  },
                },
              },
            ]
          : [];
      case 'approvals.list':
        return params.project_id === 'parent'
          ? [{ operation_id: 'op', conversation_id: 'two', tool: 'read' }]
          : [];
      case 'swarm.list':
        return { swarms: [swarm] };
      case 'swarm.snapshot':
        return { swarm, members: [member], recent_messages: [], landings: [],
          authorized_slots: [
            {
              slot_id: 'slot-1',
              swarm_id: 'sw',
              epoch: 1,
              agent_profile_id: 'other',
              provider: 'claude',
              node_id: 'local',
              model: 'claude-opus',
              reasoning_effort: 'high',
              max_instances: 1,
              spawned_count: 2,
              display_label: 'Claude Opus',
              created_at: '2026-12-14T00:00:00Z',
            },
          ],
          member_summaries: { worker: { access_scope: { filesystem_scope: 'project' } } } };
      case 'swarm.board_read':
        return { messages: [{ seq: 1, body: 'ready', sender_name: 'worker', mentions: [] }] };
      case 'swarm.member_sessions':
        return { sessions: [{ session_id: 'worker-live', assistant_text: 'working' }] };
      case 'swarm.inspect_evidence':
        return { operations: [{ op_id: 'op', tool: 'read', changed_paths: ['a'] }] };
      case 'swarm.land_plan':
        return { ready: true };
      case 'nodes.list':
        return [
          {
            id: 'ssh-dev',
            name: 'Dev Box',
            host: 'dev.example.com',
            connected: false,
            lifecycle: { state: 'disconnected' },
            remote_platform: 'linux',
          },
        ];
      case 'nodes.connect':
      case 'nodes.disconnect':
        return { ok: true };
      case 'dashboard.get':
      case 'dashboard.quota.refresh':
        return dashboards.shift() ?? {};
      case 'dashboard.profile_quota':
        return {
          quota: {
            status: 'ok',
            windows: [{ id: '5h', label: '5h', used_percent: 25 }],
          },
        };
      case 'memory.list':
        return [
          {
            scope_kind: 'project',
            scope_id: 'solo',
            slug: 'guide',
            title: 'Guide',
            summary: 'Project notes',
          },
        ];
      case 'history.search':
        return {
          hits: [
            {
              doc_id: 'conv:one',
              project_id: 'solo',
              conversation_id: 'one',
              source_kind: 'conversation',
              title: 'Session One',
              snippet: 'matched snippet',
              created_at: '2026-12-14T00:00:00Z',
            },
          ],
        };
      default:
        return [];
    }
  }
  async function* stream(name: string, signal?: AbortSignal) {
    for await (const [value] of on(events, name, { signal })) {
      if (value === null) return;
      yield value;
    }
  }
  const client = {
    async uploadAttachment(projectId: string, file: File) {
      return { id: projectId + '-' + file.name };
    },
    call: call as CrossnodeClient['call'],
    managementEvents: (_?: number, signal?: AbortSignal) => stream('system', signal),
    events: (id: string, _?: number, signal?: AbortSignal) => stream(id, signal),
    sessionEvents: (id: string, _?: number, signal?: AbortSignal) => stream(id, signal),
    close: () => events.emit('closed'),
  };
  return { client, calls, events, chats, turns, dashboards };
}

test('exact single cwd match auto-binds, session delta batching, finish refresh and stream cleanup', async (t) => {
  const { client, events, chats } = fixture();
  const store = createTuiStore({ client, cwd: '/solo' });
  t.after(() => store.dispose());
  await store.start();
  assert.equal(store.getState().activeProjectId, 'solo');
  assert.equal(store.getState().cwdResolution.kind, 'exact_single');
  assert.equal(store.getState().view, 'launchpad');
  assert.equal(store.getState().activeConversationId, null);
  assert.equal(store.getState().conversations[0].id, 'one');
  assert.equal(store.getState().selectedProfileId, 'profile');
  assert.equal(store.getState().selectedModel, 'model');
  assert.equal(store.getState().selectedReasoningEffort, 'high');
  assert.equal(events.listenerCount('live'), 0);
  await store.actions.selectConversation('one');
  assert.equal(store.getState().activeConversationId, 'one');
  assert.equal(store.getState().view, 'chat');
  let updates = 0;
  const unsubscribe = store.subscribe(() => updates++);
  for (const text of ['a', 'b', 'c'])
    events.emit('live', { kind: 'message.delta', payload: { text } });
  await delay(10);
  assert.equal(updates, 0);
  await delay(60);
  assert.equal(store.getState().streamingText, 'abc');
  assert.equal(updates, 1);
  unsubscribe();
  events.emit('live', {
    sequence: 4,
    kind: 'host.tool_result',
    payload: { tool: 'files_read', result: { data: { status: 'succeeded' } } },
  });
  events.emit('live', {
    sequence: 5,
    kind: 'stream.event',
    payload: {
      native: {
        event: {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'd' },
        },
      },
    },
  });
  await delay(60);
  assert.equal(store.getState().streamingText, 'abcd');
  assert.equal(store.getState().messages.at(-1)?.toolCalls?.[0].name, 'files_read');
  chats[0].active_session_id = null;
  events.emit('live', { kind: 'turn.finished' });
  await delay(250);
  assert.equal(store.getState().streamingText, '');
  assert.equal(events.listenerCount('live'), 0);
  await store.dispose();
  assert.equal(events.listenerCount('system'), 0);
  assert.equal(events.listenerCount('solo'), 0);
});

test('streamed receipts stay with their turns across refresh and navigation', async (t) => {
  const { client, events, chats, turns, dashboards } = fixture();
  const store = createTuiStore({ client, conversation: 'one' });
  t.after(() => store.dispose());
  await store.start();
  const emit = (session: string, sequence: number, status: string) =>
    events.emit(session, {
      sequence, kind: 'host.tool_result',
      payload: { tool: 'commands_exec', result: { data: { operation_id: 'op', status } } },
    });
  emit('live', 1, 'running');
  emit('live', 2, 'succeeded');
  emit('live', 1, 'running');
  await delay(0);
  const first = store.getState().messages.at(-1)!;
  assert.equal(first.role, 'assistant');
  assert.equal(first.turnId, 't');
  assert.equal(first.toolCalls?.length, 1);
  assert.equal(first.toolCalls[0].status, 'completed');
  Object.assign(turns[0], {
    assistant_text: 'done',
    changes_summary: { files: [{ path: 'a.ts', additions: 2, deletions: 0, kind: 'modified' }] },
  });
  chats[0].active_session_id = 'next';
  turns.push({ id: 'second', session_id: 'next', text: 'again', assistant_text: '' });
  await store.actions.refreshAll();
  emit('next', 3, 'failed');
  await delay(0);
  turns[1].assistant_text = 'second answer';
  chats[0].active_session_id = null;
  dashboards.push({ context: { used_tokens: 25, window_tokens: 100, quality: 'estimated' } });
  events.emit('next', { kind: 'turn.finished' });
  await delay(250);
  assert.equal(store.getState().contextUsage?.usedPercent, 25);
  store.actions.setView('launchpad');
  assert.equal(store.getState().contextUsage, null);
  await store.actions.selectConversation('one');
  const rows = store.getState().messages;
  assert.deepEqual(rows.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(rows[1].fileChanges, [{ path: 'a.ts', added: 2, removed: 0, status: 'modified' }]);
  assert.deepEqual(rows.map((m) => m.toolCalls?.map((c) => c.status)),
    [undefined, ['completed'], undefined, ['failed']]);
  assert.equal(rows[3].text, 'second answer');
});

test('dashboard context respects provider quality, request ordering and chat selection', async (t) => {
  const { client, dashboards, calls, events } = fixture();
  const store = createTuiStore({ client, conversation: 'one' });
  t.after(() => store.dispose());
  const reported = {
    context: { quality: 'reported', used_tokens: 20, window_tokens: 100, used_percent: 23, observed_at: 'now' },
    quota: { status: 'ok', windows: [{ used_percent: 81 }] },
  };
  dashboards.push(reported);
  await store.start();
  assert.deepEqual(calls.find((c) => c.method === 'dashboard.get')?.params,
    { project_id: 'solo', conversation_id: 'one' });
  assert.deepEqual(store.getState().contextUsage,
    { usedTokens: 20, windowTokens: 100, usedPercent: 23, quality: 'exact', updatedAt: 'now' });
  dashboards.push(once(events, 'slow').then(() => reported), { context: { ...reported.context, quality: 'unavailable' } });
  const old = store.actions.refreshContextUsage();
  await store.actions.refreshContextUsage();
  events.emit('slow');
  await old;
  assert.equal(store.getState().contextUsage?.quality, 'unavailable');
  assert.equal(store.getState().contextUsage?.usedPercent, null);
  dashboards.push({ ...reported, context: { ...reported.context, used_percent: null } });
  await store.actions.refreshDashboard();
  assert.equal(store.getState().contextUsage?.usedPercent, 20);
  dashboards.push(once(events, 'late').then(() => reported));
  const pending = store.actions.refreshContextUsage();
  await store.actions.selectConversation('two');
  events.emit('late');
  await pending;
  assert.equal(store.getState().contextUsage, null);
  dashboards.push(Promise.reject(new Error('offline')));
  await store.actions.refreshContextUsage();
  assert.equal(store.getState().toast, null);
});

test('home submit restores a cwd project, opens it and sends exactly once with the selected settings', async (t) => {
  const { client, calls, events } = fixture();
  const store = createTuiStore({ client, cwd: '/new/folder' });
  t.after(() => store.dispose());
  await store.start();
  assert.equal(store.getState().selectedProfileId, 'other');
  assert.equal(
    calls.some((c) => c.method === 'projects.register'),
    false,
  );
  await store.actions.selectAgentProfile('profile');
  await store.actions.updateConversationModel('chosen', 'medium');
  assert.equal(
    calls.some((c) => c.method === 'conversations.update'),
    false,
  );
  await store.actions.startChatWithMessage('hello');
  const flow = calls.filter((c) =>
    ['projects.register', 'projects.open', 'conversations.create', 'conversations.send'].includes(
      c.method,
    ),
  );
  assert.deepEqual(
    flow.map((c) => c.method),
    ['projects.register', 'projects.open', 'conversations.create', 'conversations.send'],
  );
  const [register, open, create, send] = flow.map((c) => c.params);
  assert.equal(register.name, 'folder');
  assert.equal(register.root, path.resolve('/new/folder'));
  assert.equal(open.project_id, 'restored');
  assert.equal(create.project_id, 'restored');
  assert.equal(create.agent_profile_id, 'profile');
  assert.equal(create.expected_profile_revision, 2);
  assert.deepEqual(create.runtime_options, { model: 'chosen', reasoning_effort: 'medium' });
  assert.equal(send.conversation_id, create.id);
  assert.equal(send.text, 'hello');
  assert.equal(send.expected_revision, 3);
  assert.equal(store.getState().view, 'chat');
  assert.equal(store.getState().activeConversationId, create.id);
  assert.equal(events.listenerCount(String(send.id)), 1);
  assert.equal(store.getState().isSending, false);
});

test('attachment-only creation reuses completed uploads after a partial failure', async (t) => {
  const {client,calls}=fixture();
  const store=createTuiStore({client,cwd:'/solo'});
  t.after(()=>store.dispose());
  await store.start();
  const uploads:string[]=[];
  client.uploadAttachment=async(project,file)=>{
    uploads.push(project+'/'+file.name);
    if(uploads.length===2)throw Error('offline');
    return {id:project+'-'+file.name};
  };
  const files=[new File(['a'],'a'),new File(['b'],'b')];
  const opts={projectId:'solo',profileId:'profile',files};
  await assert.rejects(store.actions.createConversation(opts), /offline/);
  assert.equal(calls.some(c=>c.method==='conversations.create'),false);
  await store.actions.createConversation(opts);
  const sends=calls.filter(c=>c.method==='conversations.send');
  assert.equal(sends.length,1);
  assert.deepEqual(sends[0].params.attachments,[{artifact_id:'solo-a'},{artifact_id:'solo-b'}]);
  assert.deepEqual(uploads,['solo/a','solo/b','solo/b']);
  await store.actions.selectConversation('two');
  await store.actions.interject('follow up','queue',files);
  assert.deepEqual(uploads.slice(-2),['parent/a','parent/b']);
});

test('profile defaults and effort cycling stay local on home and persist in chat', async (t) => {
  const { client, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/solo' });
  t.after(() => store.dispose());
  await store.start();
  const { actions, getState } = store;
  await actions.cycleReasoningEffort();
  assert.equal(getState().selectedReasoningEffort, 'max');
  await actions.cycleReasoningEffort();
  assert.equal(getState().selectedReasoningEffort, 'low');
  await actions.selectAgentProfile('other');
  assert.equal(getState().selectedProfileId, 'other');
  assert.equal(getState().selectedModel, 'alternate');
  assert.equal(getState().selectedReasoningEffort, 'medium');
  assert.deepEqual(getState().modelsByProfile.other[0].reasoningEfforts, ['medium', 'max']);
  await actions.cycleReasoningEffort();
  assert.equal(getState().selectedReasoningEffort, 'max');
  assert.equal(
    calls.some((c) => c.method === 'conversations.update'),
    false,
  );
  await actions.createConversation();
  const create = calls.find((c) => c.method === 'conversations.create')!.params;
  assert.equal(create.agent_profile_id, 'other');
  assert.deepEqual(create.runtime_options, { model: 'alternate', reasoning_effort: 'max' });
  await actions.cycleReasoningEffort();
  const update = calls.find((c) => c.method === 'conversations.update')!.params;
  assert.equal(update.conversation_id, create.id);
  assert.deepEqual(update.runtime_options, { model: 'alternate', reasoning_effort: 'medium' });
  assert.equal(getState().conversations[0].reasoningEffort, 'medium');
  actions.setView('launchpad');
  assert.equal(getState().activeConversationId, null);
  await actions.updateConversationModel('home-only', 'low');
  assert.equal(getState().selectedModel, 'home-only');
  assert.equal(calls.filter((c) => c.method === 'conversations.update').length, 1);
});

test('home submit during startup uses the exact matching project without resuming its latest session', async (t) => {
  const { client, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/solo' });
  t.after(() => store.dispose());
  await Promise.all([store.start(), store.actions.startChatWithMessage('new chat')]);
  assert.equal(
    calls.some((c) => c.method === 'projects.register'),
    false,
  );
  assert.equal(calls.find((c) => c.method === 'conversations.create')?.params.project_id, 'solo');
  assert.notEqual(store.getState().activeConversationId, 'one');
  assert.equal(store.getState().view, 'chat');
});

test('launchpad, background attention, inspector, board, member commands and return', async (t) => {
  const { client, events, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/work-other' });
  t.after(() => store.dispose());
  await store.start();
  const { actions, getState } = store;
  assert.equal(getState().view, 'launchpad');
  assert.equal(getState().activeProjectId, null);
  assert.equal(getState().backgroundRuns.length, 3);
  assert.equal(getState().backgroundRuns.find((r) => r.id === 'two')?.attentionCount, 3);
  assert.equal(store.getExitSummary().hasActiveWork, true);
  await actions.selectConversation('one');
  await actions.jumpToBackgroundRun(getState().backgroundRuns.find((r) => r.id === 'sw')!);
  assert.equal(getState().view, 'swarm_overview');
  assert.equal(getState().swarmSnapshot?.goal, 'check');
  assert.equal(getState().swarmSnapshot?.members[0].accessScope?.filesystem_scope, 'project');
  await actions.loadSwarmBoard({ sender: 'worker' });
  assert.equal(getState().boardMessages[0].body, 'ready');
  await actions.selectInspectorMember('worker');
  assert.equal(getState().inspectorEvidence[0].opId, 'op');
  assert.equal(getState().inspectorSessions[0].sessionId, 'worker-live');
  events.emit('worker-live', { kind: 'message.delta', payload: { text: 'progress' } });
  await delay(60);
  assert.equal(getState().inspectorLiveText, 'progress');
  assert.equal(getState().streamingText, '');
  actions.setView('chat');
  assert.equal(events.listenerCount('worker-live'), 0);
  await actions.sendSwarmMemberMessage('worker', 'review');
  await actions.cancelSwarmMember('worker');
  await actions.switchSwarmMemberModel('worker', 'model', 'high');
  await actions.killSwarmMember('worker');
  assert.equal(
    calls.find((c) => c.method === 'swarm.member_message')?.params.member_name,
    'worker',
  );
  assert.equal(
    calls.find((c) => c.method === 'swarm.member_kill')?.params.worktree_action,
    'require_landed',
  );
  assert.equal(
    calls.find((c) => c.method === 'swarm.member_switch_model')?.params.reasoning_effort,
    'high',
  );
  assert.match(await actions.runSwarmLandPlan(['worker']), /ready/);
  await actions.answerQuestion('q', [{ id: 'item', selected: ['yes'] }]);
  await actions.cancelQuestion('q');
  assert.equal(getState().pendingQuestions[0].kind, 'question');
  assert.equal(getState().pendingQuestions[0].items[0].secret, true);
  assert.equal(getState().pendingQuestions[0].items[0].allowCustom, false);
  assert.equal(getState().pendingQuestions[1].kind, 'elicitation');
  assert.equal(getState().pendingQuestions[1].items[1].multiSelect, true);
  await actions.answerQuestion('form', [
    { id: 'count', selected: [], custom: '2' },
    { id: 'tags', selected: ['x'] },
  ]);
  assert.deepEqual(calls.find((c) => c.method === 'questions.respond')?.params.response, {
    action: 'accept',
    content: { count: 2, tags: ['x'] },
  });
  await actions.decideApproval('op', false);
  assert.equal(calls.find((c) => c.method === 'questions.answer')?.params.project_id, 'parent');
  assert.equal(calls.find((c) => c.method === 'questions.cancel')?.params.question_id, 'q');
  assert.equal(calls.find((c) => c.method === 'approvals.decide')?.params.approved, false);
  await actions.returnToPreviousLocation();
  assert.equal(getState().activeConversationId, 'one');
  assert.equal(getState().view, 'chat');
  assert.equal(events.listenerCount('worker-live'), 0);
  await actions.interject('continue', 'queue');
  await actions.interject('', 'auto', [new File(['abc'], 'data.txt')]);
  const withFile = calls.filter(c => c.method === 'conversations.interject').at(-1)!;
  assert.deepEqual(withFile.params.attachments, [{ artifact_id: 'solo-data.txt' }]);
  await actions.interjectionAction('i', 'edit', 'edited');
  assert.equal(
    calls.find((c) => c.method === 'conversations.interject')?.params.expected_revision,
    3,
  );
  assert.equal(
    calls.find((c) => c.method === 'conversations.interjection.edit')?.params.text,
    'edited',
  );
  await actions.loadProfileModels('profile');
  assert.deepEqual(getState().modelsByProfile.profile[0].reasoningEfforts, ['high']);
});

test('a new cursor is followed by a snapshot for changes during a stream gap', async (t) => {
  const { client, events, chats, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/work/sub', conversation: 'one' });
  t.after(() => store.dispose());
  await store.start();
  events.emit('system', null);
  await delay(10);
  assert.equal(events.listenerCount('system'), 0);
  await store.actions.refreshAll();
  assert.equal(events.listenerCount('system'), 1);
  chats[0].active_session_id = null;
  const before = calls.length;
  await delay(250);
  assert.ok(calls.slice(before).some((c) => c.method === 'conversations.get'));
  assert.equal(store.getState().conversations[0].isRunning, false);
});

test(
  'early Host exit reports the subprocess code without the startup timeout',
  { timeout: 5000 },
  async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tui-early-exit-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const workbenchScript = path.join(dir, 'host.mjs');
    const stateDir = path.join(dir, 'state');
    await writeFile(path.join(dir, 'host.json'), JSON.stringify({ state_dir: stateDir }));
    await writeFile(workbenchScript, "process.exit(process.argv.includes('--config') ? 42 : 43)");
    await assert.rejects(ensureDaemonConnection({ stateDir, workbenchScript }), /退出.*42/);
  },
);

test('status and ps discover an existing Host without spawning or exposing its token', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'crossnode-tui-status-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await findDaemonConnection({ stateDir: dir }), null);
  const token = 'a'.repeat(64);
  let endpoint = '';
  const server = createServer((req, res) => {
    assert.equal(req.url, '/api/v1/tui/status');
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    assert.equal(req.headers['x-crossnode-control'], '1');
    assert.equal(req.headers.origin, undefined);
    res.end(
      JSON.stringify({
        pid: process.pid,
        endpoint,
        mode: 'headless',
        active_clients: 1,
        active_work: true,
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  endpoint = 'http://127.0.0.1:' + addr.port;
  await writeDaemonEndpoint(dir, {
    version: 1,
    endpoint,
    token,
    pid: process.pid,
    mode: 'headless',
    started_at: new Date().toISOString(),
  });
  const connection = await findDaemonConnection({ stateDir: dir });
  assert.ok(connection);
  const { formatStatus, main } = await import(
    new URL('../packages/tui/src/cli.ts', import.meta.url).href
  );
  const original = process.env.CROSSNODE_INSTALLED_DATA;
  try {
    process.env.CROSSNODE_INSTALLED_DATA = path.join(dir, 'unused');
    const output = t.mock.method(console, 'log', () => {});
    for (const command of ['status', 'ps']) await main([command, '--json']);
    output.mock.restore();
    assert.equal(output.mock.calls.length, 2);
    for (const call of output.mock.calls)
      assert.equal(JSON.parse(String(call.arguments[0])).running, false);
    await assert.rejects(stat(process.env.CROSSNODE_INSTALLED_DATA), { code: 'ENOENT' });
  } finally {
    if (original === undefined) delete process.env.CROSSNODE_INSTALLED_DATA;
    else process.env.CROSSNODE_INSTALLED_DATA = original;
  }
  const runs = [
    { projectName: 'demo', title: 'task', kind: 'conversation', id: 'chat', status: 'running' },
  ];
  assert.match(formatStatus(connection.status, runs), /demo.*task/);
  const output = formatStatus(await connection.pollStatus(), runs, true);
  assert.equal(JSON.parse(output).host.pid, process.pid);
  assert.equal(output.includes(token), false);
  assert.equal(JSON.parse(formatStatus(null, [], true)).running, false);
  connection.close();
});

test('isModifiedKey never treats bare Esc (meta=true, escape=true) as modified', () => {
  assert.equal(isModifiedKey({ escape: true, meta: true, ctrl: false } as never), false);
  assert.equal(isModifiedKey({ escape: false, meta: true, ctrl: false } as never), true);
  assert.equal(isModifiedKey({ escape: false, meta: false, ctrl: true } as never), true);
  assert.equal(isModifiedKey({ escape: false, meta: false, ctrl: false } as never), false);
});

test('resolveCwdProjects distinguishes none, exact_single, and ambiguous cases', () => {
  const projects: TuiProject[] = [
    { id: 'p-solo', name: 'Solo', root: '/repo/solo', nodeId: 'local' },
    { id: 'p-multi', name: 'Multi', root: '/repo/multi', nodeId: 'local', activeWorktreeCount: 2 },
    { id: 'p-parent', name: 'Parent', root: '/repo/monorepo', nodeId: 'local' },
    { id: 'p-child', name: 'Child', root: '/repo/monorepo/pkg', nodeId: 'local' },
    { id: 'no-folder', name: 'No folder', root: '/tmp/scratch', nodeId: 'local', noFolder: true },
  ];

  // Unregistered directory -> none
  const noneRes = resolveCwdProjects('/repo/brand-new', projects);
  assert.equal(noneRes.kind, 'none');
  assert.equal(noneRes.exactProject, null);
  assert.equal(noneRes.matchingProjects.length, 0);

  // Exact single root with no worktree/overlap ambiguity -> exact_single
  const exactRes = resolveCwdProjects('/repo/solo', projects);
  assert.equal(exactRes.kind, 'exact_single');
  assert.equal(exactRes.exactProject?.id, 'p-solo');

  // Subdirectory of single parent -> ambiguous (must ask user!)
  const subRes = resolveCwdProjects('/repo/solo/src', projects);
  assert.equal(subRes.kind, 'ambiguous');
  assert.equal(subRes.exactProject, null);
  assert.deepEqual(
    subRes.matchingProjects.map((p) => p.id),
    ['p-solo'],
  );

  // Directory contained by multiple projects -> ambiguous
  const overlapRes = resolveCwdProjects('/repo/monorepo/pkg', projects);
  assert.equal(overlapRes.kind, 'ambiguous');
  assert.equal(overlapRes.matchingProjects.length, 2);

  // Multi-worktree project -> ambiguous
  const multiRes = resolveCwdProjects('/repo/multi', projects);
  assert.equal(multiRes.kind, 'ambiguous');
  assert.deepEqual(
    multiRes.matchingProjects.map((p) => p.id),
    ['p-multi'],
  );

  // No-folder project root is ignored for directory matching
  const scratchRes = resolveCwdProjects('/tmp/scratch', projects);
  assert.equal(scratchRes.kind, 'none');
});

test('store agent member management, project scratch/remove, and createConversation options', async (t) => {
  const { client, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/work/sub' });
  t.after(() => store.dispose());
  await store.start();

  // Ambiguous cwd does NOT auto-select activeProjectId
  assert.equal(store.getState().cwdResolution.kind, 'ambiguous');
  assert.equal(store.getState().activeProjectId, null);

  // Discover, register, probe, and delete agent profile
  await store.actions.discoverAgents('local');
  assert.equal(store.getState().discoveredAgents.length, 1);
  assert.equal(store.getState().discoveredAgents[0].provider, 'codex');

  const webSearch = store.getState().discoveredAgents[0].profileDraft?.web_search;
  assert.equal(webSearch, 'live');
  const createdAgent = await store.actions.registerAgentProfile({
    webSearch,
    name: 'My Claude',
    provider: 'claude',
    nodeId: 'local',
    model: 'claude-sonnet',
    reasoningEffort: 'high',
  });
  assert.equal(createdAgent.name, 'My Claude');
  assert.equal(calls.find((c) => c.method === 'agent_profiles.create')?.params.web_search, 'live');
  assert.ok(store.getState().profiles.some((p) => p.id === createdAgent.id));

  const probeSummary = await store.actions.probeAgentProfile(createdAgent.id);
  assert.match(probeSummary, /可用/);

  // Create conversation explicitly targeting No folder + newly created agent + initialText
  await store.actions.createConversation({
    useNoFolder: true,
    profileId: createdAgent.id,
    model: 'claude-sonnet',
    reasoningEffort: 'high',
    initialText: 'staged hello',
  });
  assert.equal(store.getState().activeProjectId, 'no-folder');
  assert.equal(store.getState().view, 'chat');
  const sendCall = calls.find((c) => c.method === 'conversations.send');
  assert.equal(sendCall?.params.text, 'staged hello');

  // Delete agent and remove project
  await store.actions.deleteAgentProfile(createdAgent.id);
  assert.equal(store.getState().profiles.some((p) => p.id === createdAgent.id), false);

  await store.actions.removeProject('no-folder');
  assert.equal(store.getState().activeProjectId, null);
  assert.equal(store.getState().projects.some((p) => p.id === 'no-folder'), false);
});

test('symmetric CLI subcommands and aliases work end-to-end with injected daemon', async () => {
  const { resolveCliCommand, main } = await import(
    new URL('../packages/tui/src/cli.ts', import.meta.url).href
  );

  // Alias table checks
  assert.equal(resolveCliCommand('chat'), 'new');
  assert.equal(resolveCliCommand('ls'), 'sessions');
  assert.equal(resolveCliCommand('proj'), 'projects');
  assert.equal(resolveCliCommand('members'), 'agents');
  assert.equal(resolveCliCommand('profiles'), 'agents');
  assert.equal(resolveCliCommand('effort'), 'model');
  assert.equal(resolveCliCommand('team'), 'swarm');
  assert.equal(resolveCliCommand('ssh'), 'nodes');
  assert.equal(resolveCliCommand('usage'), 'quota');
  assert.equal(resolveCliCommand('mem'), 'memory');
  assert.equal(resolveCliCommand('search'), 'history');
  assert.equal(resolveCliCommand('bg'), 'status');
  assert.equal(resolveCliCommand('unknown-cmd'), null);

  const { client } = fixture();
  const mockConn: DaemonConnection = {
    client: client as unknown as CrossnodeClient,
    endpoint: { origin: 'http://127.0.0.1:1', tuiToken: 'tok' },
    status: {
      origin: 'http://127.0.0.1:1',
      pid: 123,
      headless: true,
      version: '0.4.0',
      activeClients: 1,
      hasActiveWork: false,
      idleDurationMs: 0,
      idleExitMs: 30000,
    },
    pollStatus: async () => mockConn.status,
    reconnect: async () => mockConn,
    close: () => {},
  };

  const runCli = async (argv: string[], opts: { cwd?: string; isTTY?: boolean } = {}) => {
    const lines: string[] = [];
    const launched: Array<Record<string, unknown>> = [];
    await main(argv, {
      findDaemon: async () => mockConn,
      ensureDaemon: async () => mockConn,
      launchTui: async (o: Record<string, unknown>) => {
        launched.push(o);
      },
      cwd: opts.cwd ?? '/solo',
      isTTY: opts.isTTY ?? false,
      log: (line: string) => lines.push(line),
    });
    return { output: lines.join('\n'), launched };
  };

  // projects list / add / scratch / remove (via alias 'proj')
  const projList = JSON.parse((await runCli(['proj', 'list', '--json'])).output);
  assert.equal(projList.resolution, 'exact_single');
  assert.equal(projList.exactProjectId, 'solo');

  const scratch = JSON.parse((await runCli(['projects', 'scratch', '--json'])).output);
  assert.equal(scratch.id, 'no-folder');

  // agents list / discover / add / probe / remove (via alias 'members')
  const disc = JSON.parse((await runCli(['members', 'discover', '--json'])).output);
  assert.equal(disc.candidates.length, 1);

  const addedAgent = JSON.parse(
    (
      await runCli([
        'agents',
        'add',
        '--provider',
        'claude',
        '--name',
        'CLI Claude',
        '--model',
        'sonnet',
        '--json',
      ])
    ).output,
  );
  assert.equal(addedAgent.name, 'CLI Claude');
  const pi = await runCli(['agents', 'add', '--provider', 'pi', '--name', 'CLI Pi', '--json']);
  assert.equal(JSON.parse(pi.output).provider, 'pi');

  const probed = JSON.parse((await runCli(['agents', 'probe', 'CLI Claude', '--json'])).output);
  assert.equal(probed.ready, true);

  // interactive `crossnode new` opens TUI on new_session modal with staged prompt
  const interactiveNew = await runCli(['new', '--message', 'draft via cli'], { isTTY: true });
  assert.equal(interactiveNew.launched.length, 1);
  assert.equal(interactiveNew.launched[0].initialOverlay, 'new_session');
  assert.equal(interactiveNew.launched[0].initialStagedPrompt, 'draft via cli');

  // interactive `crossnode resume` opens session_picker; `resume one` opens conversation directly
  const interactiveResume = await runCli(['resume'], { isTTY: true });
  assert.equal(interactiveResume.launched[0].initialOverlay, 'session_picker');
  const directResume = await runCli(['resume', 'one'], { isTTY: true });
  assert.equal(directResume.launched[0].conversation, 'one');

  // headless `crossnode new` refuses ambiguous cwd unless --project or --no-folder is passed
  await assert.rejects(
    () => runCli(['new', '--agent', 'profile', '--json'], { cwd: '/work/sub' }),
    /--project|--no-folder/,
  );

  // headless `crossnode new --agent profile --message hi --json` succeeds on exact cwd
  const createdConv = JSON.parse(
    (await runCli(['new', '--agent', 'profile', '--message', 'hi', '--json'], { cwd: '/solo' }))
      .output,
  );
  assert.equal(createdConv.projectId, 'solo');
  assert.equal(createdConv.sentInitialMessage, true);

  // sessions / model / swarm / nodes / quota / memory / history / bg
  const sess = JSON.parse((await runCli(['ls', '--all', '--json'])).output);
  assert.ok(sess.sessions.length >= 2);

  const models = JSON.parse((await runCli(['models', '--agent', 'other', '--json'])).output);
  assert.equal(models.models[0].id, 'alternate');

  const swarms = JSON.parse((await runCli(['team', 'list', '--json'])).output);
  assert.equal(swarms.swarms[0].id, 'sw');

  const nodes = JSON.parse((await runCli(['ssh', 'list', '--json'])).output);
  assert.equal(nodes.nodes[0].id, 'ssh-dev');

  const quota = JSON.parse((await runCli(['usage', '--json'])).output);
  assert.ok(quota.quota.length >= 2);

  const mem = JSON.parse((await runCli(['mem', 'list', '--json'])).output);
  assert.equal(mem.memories[0].slug, 'guide');

  const hist = JSON.parse((await runCli(['search', 'hello', '--json'])).output);
  assert.equal(hist.hits[0].doc_id, 'conv:one');

  const bg = JSON.parse((await runCli(['bg', '--json'])).output);
  assert.equal(bg.running, true);
});

test('TUI discards late profile capabilities after navigation and respects Host feature flags', async t => {
  const {client,events}=fixture();
  const original=client.call;
  let first=true;
  client.call=(async(method:string,params:never)=>{
    if(method==='system.capabilities')return {features:{conversation_plan_mode:true,conversation_goals:true,conversation_native_compaction:false}};
    if(method==='agent_profiles.controls'){
      const slow=first;
      first=false;
      if(slow)await once(events,'resolve-controls');
      return {provider:slow?'claude':'codex',functions:{plan:{supported:true},goal:{supported:true},compact:{supported:true}}};
    }
    return original(method as never,params);
  }) as CrossnodeClient['call'];
  const store=createTuiStore({client,cwd:'/solo'});
  t.after(()=>store.dispose());
  await store.start();
  await store.actions.selectConversation('one');
  const slow=store.actions.loadControls('one','profile');
  await store.actions.selectConversation('two');
  await store.actions.loadControls('two','profile');
  events.emit('resolve-controls');
  await slow;
  assert.equal(store.getState().controls?.provider,'codex');
  assert.equal(store.getState().controls?.functions.compact.supported,false);
  assert.equal(store.getState().controls?.functions.plan.supported,true);
  store.actions.setView('launchpad');
  assert.equal(store.getState().controls,undefined);
});

test('TUI session task plans resolve from turns, toggle, follow live events and clear on navigation', async (t) => {
  const { client, events, turns } = fixture();
  turns.splice(0, turns.length, {
    id: 't1',
    session_id: 'live',
    conversation_id: 'one',
    text: 'build',
    assistant_text: 'done',
    status: 'succeeded',
    model: 'model',
    created_at: '2026-12-14T00:00:00Z',
    updated_at: '2026-12-14T00:01:00Z',
    context_reset: false,
    error: null,
    assistant_output: {
      plan: {
        id: 'plan:1',
        sequence: 1,
        scope: 'session',
        items: [
          { key: 'task:1', taskId: '1', text: 'Write tests', status: 'in_progress' },
          { key: 'task:2', taskId: '2', text: 'Run tests', status: 'pending' },
          { key: 'task:3', taskId: '3', text: 'Finish', status: 'completed' },
        ],
      },
    },
  });
  const store = createTuiStore({ client, conversation: 'one' });
  t.after(() => store.dispose());
  await store.start();
  assert.deepEqual(store.getState().sessionPlan, {
    scope: 'session',
    items: [
      { id: '1', text: 'Write tests', status: 'in_progress' },
      { id: '2', text: 'Run tests', status: 'pending' },
      { id: '3', text: 'Finish', status: 'completed' },
    ],
  });
  store.actions.toggleSessionPlan?.();
  assert.equal(store.getState().sessionPlanOpen, true);
  store.actions.toggleSessionPlan?.();
  assert.equal(store.getState().sessionPlanOpen, false);
  store.actions.toggleSessionPlan?.();
  store.actions.setView('launchpad');
  assert.equal(store.getState().sessionPlan, null);
  assert.equal(store.getState().sessionPlanOpen, false);

  const liveFixture = fixture();
  liveFixture.turns.splice(0, liveFixture.turns.length, {
    id: 't1',
    session_id: 'live',
    conversation_id: 'one',
    text: 'go',
    assistant_text: '',
    status: 'running',
    model: 'model',
    created_at: '2026-12-14T00:00:00Z',
    updated_at: '2026-12-14T00:00:00Z',
    context_reset: false,
    error: null,
  });
  const liveStore = createTuiStore({ client: liveFixture.client, conversation: 'one' });
  t.after(() => liveStore.dispose());
  await liveStore.start();
  assert.equal(liveStore.getState().sessionPlan, null);
  liveFixture.events.emit('live', {
    sequence: 1,
    kind: 'native.event',
    payload: {
      native: {
        method: 'turn/plan/updated',
        params: {
          explanation: 'Plan',
          plan: [
            { step: 'Inspect', status: 'inProgress' },
            { step: 'Fix', status: 'pending' },
          ],
        },
      },
    },
  });
  await delay(20);
  assert.deepEqual(liveStore.getState().sessionPlan, {
    scope: 'turn',
    title: 'Plan',
    items: [
      { id: 'Inspect', text: 'Inspect', status: 'in_progress' },
      { id: 'Fix', text: 'Fix', status: 'pending' },
    ],
  });
});

test('TUI side questions actions list threads, create, follow up, cancel, delete and /side panel', async (t) => {
  const { client, calls } = fixture();
  const store = createTuiStore({ client, conversation: 'one' });
  t.after(() => store.dispose());
  await store.start();
  await store.actions.refreshSideQuestions();
  assert.deepEqual(store.getState().sideQuestions, []);
  await store.actions.createSideQuestion('Why now?', 'quoted text');
  assert.equal(
    calls.find((c) => c.method === 'conversations.side_questions.create')?.params.quoted_text,
    'quoted text',
  );
  assert.equal(
    calls.find((c) => c.method === 'conversations.side_questions.send')?.params.text,
    'Why now?',
  );
  const q = store.getState().sideQuestions![0]!;
  assert.equal(q.title, 'Why now?');
  assert.deepEqual(
    q.messages.map((m) => [m.role, m.text]),
    [
      ['user', 'Why now?'],
      ['assistant', 'side answer'],
    ],
  );
  await store.actions.sendSideQuestion(q.id, 'Follow up');
  assert.equal(
    calls.filter((c) => c.method === 'conversations.side_questions.send').at(-1)?.params.text,
    'Follow up',
  );
  await store.actions.cancelSideQuestion(q.id);
  assert.equal(store.getState().sideQuestions?.[0]?.status, 'cancelled');
  await store.actions.deleteSideQuestion(q.id);
  assert.equal(store.getState().sideQuestions?.length, 0);
  await store.actions.runCommand('side', '');
  assert.equal(store.getState().overlay, 'side_questions');
  const listCalls = calls.filter((c) => c.method === 'conversations.side_questions.list').length;
  const createCalls = calls.filter((c) => c.method === 'conversations.side_questions.create').length;
  await store.actions.runCommand('side', 'quick question');
  assert.equal(
    calls.filter((c) => c.method === 'conversations.side_questions.create').length,
    createCalls + 1,
  );
  assert.ok(
    calls.filter((c) => c.method === 'conversations.side_questions.list').length > listCalls,
  );
  assert.equal(store.getState().overlay, 'command_report');
});

test('TUI plugin actions refresh market, toggle, reload, install, remove and update overlay state', async (t) => {
  const { client, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/solo' });
  t.after(() => store.dispose());
  await store.start();
  await store.actions.refreshPlugins(true);
  assert.equal(store.getState().plugins?.[0]?.id, 'demo-plugin');
  assert.equal(store.getState().plugins?.[0]?.enabled, true);
  assert.deepEqual(
    store.getState().marketPlugins?.map((p) => [p.id, p.installed]),
    [
      ['demo-plugin', true],
      ['new-plugin', false],
    ],
  );
  assert.ok(calls.some((c) => c.method === 'plugins.market.list'));
  await store.actions.setPluginEnabled('demo-plugin', false);
  assert.deepEqual(calls.find((c) => c.method === 'plugins.set_enabled')?.params, {
    id: 'demo-plugin',
    enabled: false,
  });
  assert.equal(store.getState().plugins?.[0]?.enabled, false);
  await store.actions.reloadPlugin('demo-plugin');
  assert.equal(calls.find((c) => c.method === 'plugins.reload')?.params.id, 'demo-plugin');
  await store.actions.installPlugin('owner/new-plugin');
  assert.equal(calls.find((c) => c.method === 'plugins.install')?.params.source, 'owner/new-plugin');
  assert.ok(store.getState().plugins?.some((p) => p.id === 'new-plugin'));
  assert.equal(
    store.getState().marketPlugins?.find((p) => p.id === 'new-plugin')?.installed,
    true,
  );
  await store.actions.removePlugin('new-plugin');
  assert.equal(calls.find((c) => c.method === 'plugins.remove')?.params.id, 'new-plugin');
  assert.ok(!store.getState().plugins?.some((p) => p.id === 'new-plugin'));
  assert.equal(
    store.getState().marketPlugins?.find((p) => p.id === 'new-plugin')?.installed,
    false,
  );
});

test('TUI archive actions list, restore, archive, clear with delete/purge and map authorized slots', async (t) => {
  const { client, calls } = fixture();
  const store = createTuiStore({ client, cwd: '/solo' });
  t.after(() => store.dispose());
  await store.start();
  await store.actions.refreshArchivedConversations();
  assert.deepEqual(store.getState().archivedConversations?.map((c) => c.id), ['old']);
  await store.actions.restoreConversation('old');
  assert.equal(
    calls.filter((c) => c.method === 'conversations.archive').at(-1)?.params.archived,
    false,
  );
  assert.equal(store.getState().archivedConversations?.length, 0);
  assert.ok(store.getState().conversations.some((c) => c.id === 'old'));

  await store.actions.archiveConversation('one');
  assert.equal(
    calls.filter((c) => c.method === 'conversations.archive').at(-1)?.params.archived,
    true,
  );
  assert.ok(store.getState().archivedConversations?.some((c) => c.id === 'one'));
  assert.ok(!store.getState().conversations.some((c) => c.id === 'one'));

  const beforeClear = calls.length;
  await store.actions.clearArchivedConversations();
  assert.equal(store.getState().archivedConversations?.length, 0);
  const clearCalls = calls.slice(beforeClear);
  assert.ok(clearCalls.some((c) => c.method === 'conversations.delete'));
  assert.ok(clearCalls.some((c) => c.method === 'conversations.purge'));
  assert.ok(!clearCalls.some((c) => c.method === 'trash.clear'));

  const { client: swarmClient } = fixture();
  const swarmStore = createTuiStore({ client: swarmClient, conversation: 'two' });
  t.after(() => swarmStore.dispose());
  await swarmStore.start();
  assert.deepEqual(swarmStore.getState().swarmSnapshot?.authorizedSlots, [
    {
      slotId: 'slot-1',
      provider: 'claude',
      model: 'claude-opus',
      reasoningEffort: 'high',
      displayLabel: 'Claude Opus',
      spawnedCount: 2,
    },
  ]);
});

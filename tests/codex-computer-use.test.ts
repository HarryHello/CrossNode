import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  codexComputerUseConfigOverrides,
  codexComputerUseExecutionScope,
  isCodexComputerUseElicitation,
  isCodexComputerUseMcpServer,
  isCodexComputerUsePlugin,
  shouldDisableCodexComputerUse,
} from '../packages/agent-host/src/codex-computer-use.ts';
import {
  codexElicitationResponse,
  normalizeCodexElicitation,
} from '../packages/agent-host/src/codex-elicitation.ts';
import { createCodexRuntime } from '../packages/agent-host/src/codex.ts';
import {
  MAX_NATIVE_IMAGE_LINE_BYTES,
  nativeImageLineLimit,
} from '../packages/agent-host/src/output-images.ts';
import { elicitationResponseSchema } from '../packages/contracts/src/elicitation.ts';
import type { NativeControls } from '../packages/agent-host/src/native-controls.ts';
import type { SwarmRuntimeControls } from '../packages/agent-host/src/swarm-controls.ts';
import { agentProfileSchema } from '../packages/agent-host/src/profile.ts';
import { runtimeSettings } from '../packages/agent-host/src/runtime-settings.ts';
import { previewAgentProfile } from '../packages/coordinator/src/agent-runtime.ts';
import type { Nodes } from '../packages/coordinator/src/nodes.ts';
import {
  buildResumeCompatibility,
  compareRuntimeCompatibility,
} from '../packages/coordinator/src/runtime-compatibility.ts';
import { providerCapabilities } from '../packages/coordinator/src/provider-capabilities.ts';

const COMPUTER_USE_ELICITATION_PARAMS = {
  threadId: 'native-thread',
  turnId: 'native-turn',
  serverName: 'cua_repl',
  mode: 'form',
  message: 'Allow Computer Use to use "Safari"?',
  requestedSchema: { type: 'object', properties: {} },
  _meta: {
    codex_approval_kind: 'mcp_tool_call',
    connector_id: 'computer-use',
    connector_name: 'Computer Use',
    persist: ['session', 'always'],
    riskLevel: 'medium',
    subtitle: 'Safari can access signed-in websites.',
    tool_call_id: 'call-1',
    tool_name: 'get_app_state',
    tool_params: { app: 'com.apple.Safari' },
    tool_params_display: [{ name: 'app', display_name: 'App', value: 'Safari' }],
  },
};

test('Codex Computer Use policy allows local interactive writable turns and disables unsafe scopes', () => {
  const localWritable = {
    nativeControls: { provider: 'codex' as const, sandbox_mode: 'workspace-write', approval_policy: 'on-request' },
    executionNode: 'local',
    nativeComputerUse: 'auto' as const,
    mode: 'default' as const,
  };
  assert.equal(shouldDisableCodexComputerUse(localWritable), false);
  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, nativeComputerUse: undefined }), false);

  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, nativeControls: undefined }), true);
  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, nativeComputerUse: 'disabled' }), true);
  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, executionNode: 'remote-mac' }), true);
  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, executionNode: undefined }), true);
  assert.equal(codexComputerUseExecutionScope('local'), 'local');
  assert.equal(codexComputerUseExecutionScope('remote-mac'), 'remote');
  assert.equal(codexComputerUseExecutionScope(undefined), 'remote');
  assert.equal(
    shouldDisableCodexComputerUse({
      ...localWritable,
      nativeControls: { provider: 'codex', codex_permissions: { mode: 'default' } },
      sandbox: undefined,
    }),
    true,
    'Unresolved codex_permissions sandbox must fail closed',
  );
  assert.equal(
    shouldDisableCodexComputerUse({
      ...localWritable,
      nativeControls: { provider: 'codex', codex_permissions: { mode: 'default' } },
      sandbox: 'workspace-write',
    }),
    false,
  );
  assert.equal(
    shouldDisableCodexComputerUse({
      ...localWritable,
      swarm: { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
    }),
    true,
  );
  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, mode: 'plan' }), true);
  assert.equal(
    shouldDisableCodexComputerUse({
      ...localWritable,
      nativeControls: { provider: 'codex', sandbox_mode: 'read-only', approval_policy: 'never' },
    }),
    true,
  );
  assert.equal(shouldDisableCodexComputerUse({ ...localWritable, sandbox: 'read-only' }), true);
});

test('codexComputerUseConfigOverrides disables only Computer Use plugins/MCP servers and preserves unrelated ones', () => {
  const readConfig = {
    plugins: {
      'unified-computer-use@openai-bundled': { enabled: true },
      'computer-use@openai-bundled': { enabled: true },
      'plan@openai-bundled': { enabled: true },
    },
    mcp_servers: {
      githubMcp: { url: 'https://api.githubcopilot.com/mcp' },
      node_repl: {
        command: '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
        env: { SKY_CUA_SERVICE_PATH: '/Users/test/.codex/computer-use/Codex Computer Use.app' },
      },
      custom_sky: {
        command: '/usr/local/bin/custom-wrapper',
        env: { NODE_REPL_TRUSTED_SERVICES: '{"sky":"@oai/sky/service"}' },
      },
    },
  };

  assert.deepEqual(codexComputerUseConfigOverrides(readConfig, false), {});
  assert.deepEqual(codexComputerUseConfigOverrides(readConfig, true), {
    'features.computer_use': false,
    'plugins.unified-computer-use@openai-bundled.enabled': false,
    'plugins.computer-use@openai-bundled.enabled': false,
    'mcp_servers.node_repl.enabled': false,
    'mcp_servers.custom_sky.enabled': false,
  });

  assert.equal(isCodexComputerUsePlugin('unified-computer-use@openai-bundled'), true);
  assert.equal(isCodexComputerUsePlugin('custom_computer_use@vendor'), true);
  assert.equal(isCodexComputerUsePlugin('plan@openai-bundled'), false);
  assert.equal(isCodexComputerUseMcpServer('cua_repl', {}), true);
  assert.equal(isCodexComputerUseMcpServer('CUA_REPL', {}), true);
  assert.equal(
    isCodexComputerUseMcpServer('wrapper_tool', { command: 'node', args: ['/opt/cua_node/bin/node_repl'] }),
    true,
  );
  assert.equal(
    isCodexComputerUseMcpServer('sky_wrapper', { command: 'npx', args: ['-y', '@oai/sky'] }),
    true,
  );
  assert.equal(isCodexComputerUseMcpServer('githubMcp', readConfig.mcp_servers.githubMcp), false);
  assert.equal(
    isCodexComputerUseElicitation({ serverName: 'CUA_REPL', _meta: { connector_id: 'Computer_Use' } }),
    true,
  );
  assert.equal(
    elicitationResponseSchema.safeParse({ action: 'decline', persist: 'session' }).success,
    false,
  );
  assert.equal(
    elicitationResponseSchema.safeParse({ action: 'accept', content: {}, persist: 'session' }).success,
    true,
  );
});

test('Codex Computer Use elicitation preserves approval _meta and enforces offered persist scopes', () => {
  assert.equal(isCodexComputerUseElicitation(COMPUTER_USE_ELICITATION_PARAMS), true);
  const normalized = normalizeCodexElicitation(COMPUTER_USE_ELICITATION_PARAMS);
  assert.equal(normalized.mode, 'form');
  assert.equal(normalized.display_name, 'Computer Use');
  assert.deepEqual(normalized.approval, {
    kind: 'mcp_tool_call',
    connector_id: 'computer-use',
    connector_name: 'Computer Use',
    tool_name: 'get_app_state',
    subtitle: 'Safari can access signed-in websites.',
    risk_level: 'medium',
    persist_options: ['session', 'always'],
    params_display: [{ name: 'app', display_name: 'App', value: 'Safari' }],
  });

  assert.deepEqual(
    codexElicitationResponse(normalized, { action: 'accept', content: {}, persist: 'always' }),
    { action: 'accept', content: {}, _meta: { persist: 'always' } },
  );
  assert.deepEqual(
    codexElicitationResponse(normalized, { action: 'accept', content: {}, persist: 'session' }),
    { action: 'accept', content: {}, _meta: { persist: 'session' } },
  );
  assert.deepEqual(codexElicitationResponse(normalized, { action: 'decline' }), {
    action: 'decline',
    content: null,
  });

  // Cannot escalate persist scope to 'always' when server only offered ['session']
  const sessionOnly = normalizeCodexElicitation({
    ...COMPUTER_USE_ELICITATION_PARAMS,
    _meta: { ...COMPUTER_USE_ELICITATION_PARAMS._meta, persist: ['session'] },
  });
  assert.throws(() =>
    codexElicitationResponse(sessionOnly, { action: 'accept', content: {}, persist: 'always' }),
  );
  // Cannot attach persist to decline/cancel or non-approval forms
  assert.throws(() =>
    codexElicitationResponse(normalized, { action: 'decline', persist: 'session' }),
  );
  const ordinary = normalizeCodexElicitation({
    serverName: 'fixture-mcp',
    mode: 'form',
    message: 'Enter title',
    requestedSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
  });
  assert.equal(ordinary.mode, 'form');
  assert.equal(ordinary.approval, undefined);
  assert.throws(() =>
    codexElicitationResponse(ordinary, { action: 'accept', content: { title: 'hi' }, persist: 'session' }),
  );
});

test('Codex mcpToolCall raster screenshots exceed 2 MiB line limit while spoofed text remains capped', () => {
  const ordinary = 2 * 1024 * 1024;
  // Real Rust serde_json order: type -> data (PNG magic) -> mimeType (after >2 MiB base64 body)
  const pngPayload = 'iVBORw0KGgoAAAANSUhEUgAA' + 'A'.repeat(3 * 1024 * 1024);
  const mcpItemLine = JSON.stringify({
    method: 'item/completed',
    params: {
      threadId: 't1',
      turnId: 'u1',
      item: {
        type: 'mcpToolCall',
        id: 'item-1',
        server: 'cua_repl',
        tool: 'js',
        status: 'completed',
        arguments: { code: 'await app.getScreenshot()' },
        result: {
          content: [{ type: 'image', data: pngPayload, mimeType: 'image/png' }],
        },
      },
    },
  });
  assert.equal(nativeImageLineLimit(mcpItemLine, 'codex', ordinary), 16 * 1024 * 1024);

  // Also works inside turn/completed.turn.items[] with JPEG magic
  const jpegPayload = '/9j/4AAQSkZJRgABAQAAAQABAAD' + 'B'.repeat(3 * 1024 * 1024);
  const turnCompletedLine = JSON.stringify({
    method: 'turn/completed',
    params: {
      threadId: 't1',
      turn: {
        id: 'u1',
        status: 'completed',
        items: [
          {
            type: 'mcpToolCall',
            id: 'item-1',
            server: 'cua_repl',
            tool: 'js',
            status: 'completed',
            arguments: {},
            result: {
              content: [{ type: 'image', data: jpegPayload, mimeType: 'image/jpeg' }],
            },
          },
        ],
      },
    },
  });
  assert.equal(nativeImageLineLimit(turnCompletedLine, 'codex', ordinary), 16 * 1024 * 1024);

  // Spoofed commandExecution or agentMessage quoting image-like JSON stays capped at 2 MiB
  const spoofedCommand = JSON.stringify({
    method: 'item/completed',
    params: {
      threadId: 't1',
      turnId: 'u1',
      item: {
        type: 'commandExecution',
        id: 'cmd-1',
        aggregatedOutput:
          '{"type":"mcpToolCall","result":{"content":[{"type":"image","data":"iVBORw0KGgo' +
          'A'.repeat(3 * 1024 * 1024) +
          '","mimeType":"image/png"}]}}',
      },
    },
  });
  assert.equal(nativeImageLineLimit(spoofedCommand, 'codex', ordinary), ordinary);

  // Non-image huge text inside mcpToolCall stays capped at 2 MiB
  const hugeMcpText = JSON.stringify({
    method: 'item/completed',
    params: {
      threadId: 't1',
      turnId: 'u1',
      item: {
        type: 'mcpToolCall',
        id: 'item-2',
        server: 'cua_repl',
        tool: 'js',
        status: 'completed',
        arguments: {},
        result: {
          content: [{ type: 'text', text: 'X'.repeat(3 * 1024 * 1024) }],
        },
      },
    },
  });
  assert.equal(nativeImageLineLimit(hugeMcpText, 'codex', ordinary), ordinary);
});

test('AgentProfile and ProviderCapabilitySnapshot expose native_computer_use cleanly without breaking legacy hashes', () => {
  const defaultCodex = agentProfileSchema.parse({
    id: 'codex-default',
    name: 'Codex Default',
    node_id: 'local',
    provider: 'codex',
  });
  const defaultSettings = runtimeSettings(defaultCodex);
  assert.equal(Object.hasOwn(defaultSettings, 'native_computer_use'), false);

  const disabledCodex = agentProfileSchema.parse({
    id: 'codex-no-cu',
    name: 'Codex No CU',
    node_id: 'local',
    provider: 'codex',
    native_computer_use: 'disabled',
  });
  assert.equal(runtimeSettings(disabledCodex).native_computer_use, 'disabled');

  assert.throws(() =>
    agentProfileSchema.parse({
      id: 'claude-cu',
      name: 'Claude CU',
      node_id: 'local',
      provider: 'claude',
      native_computer_use: 'auto',
    }),
  );

  assert.equal(providerCapabilities('codex').native_computer_use, 'native_local_interactive');
  assert.equal(providerCapabilities('claude').native_computer_use, 'unsupported_in_headless_runtime');
  assert.equal(providerCapabilities('antigravity').native_computer_use, 'unsupported');

  const disabledSnapshot = previewAgentProfile(
    { ...disabledCodex, id: defaultCodex.id, executable: process.execPath, revision: 1, created_at: '', updated_at: '', archived_at: null },
    {} as Nodes,
  );
  const defaultSnapshot = previewAgentProfile(
    { ...defaultCodex, executable: process.execPath, revision: 1, created_at: '', updated_at: '', archived_at: null },
    {} as Nodes,
  );
  const disabledCompat = buildResumeCompatibility(disabledSnapshot);
  assert.equal(disabledCompat.version, 1);
  assert.deepEqual(
    compareRuntimeCompatibility(
      { ...disabledSnapshot, resume_compatibility: disabledCompat },
      { ...disabledSnapshot, resume_compatibility: disabledCompat },
    ),
    { compatible: true, reason: 'COMPATIBLE', changed_fields: [] },
  );
  const changed = compareRuntimeCompatibility(
    { ...defaultSnapshot, resume_compatibility: buildResumeCompatibility(defaultSnapshot) },
    { ...disabledSnapshot, resume_compatibility: disabledCompat },
  );
  assert.equal(changed.compatible, false);
  assert.equal(changed.reason, 'RUNTIME_CHANGED');
  assert.deepEqual(changed.changed_fields, ['runtime.native_computer_use']);
});

async function createMockCodexComputerUseFixture(
  t: TestContext,
  options: {
    nativeControls?: NativeControls;
    nativeComputerUse?: 'auto' | 'disabled';
    executionNode?: string;
    initialMode?: 'default' | 'plan';
    swarm?: SwarmRuntimeControls;
    defaultProbeSandbox?: 'read-only' | 'workspace-write';
    profileSandboxes?: Record<string, 'read-only' | 'workspace-write'>;
    emitScreenshot?: boolean;
    emitElicitation?: boolean;
  },
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-codex-cu-'));
  const script = path.join(dir, 'fake-codex.mjs');
  const wireLog = path.join(dir, 'wire.jsonl');
  await fs.writeFile(
    script,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const log = ${JSON.stringify(wireLog)};
const emitScreenshot = ${JSON.stringify(Boolean(options.emitScreenshot))};
const emitElicitation = ${JSON.stringify(Boolean(options.emitElicitation))};
const defaultProbeSandbox = ${JSON.stringify(options.defaultProbeSandbox ?? 'workspace-write')};
const profileSandboxes = ${JSON.stringify(options.profileSandboxes ?? { ':read-only': 'read-only', ':workspace': 'workspace-write' })};
const elicitationParams = ${JSON.stringify(COMPUTER_USE_ELICITATION_PARAMS)};
const send = m => console.log(JSON.stringify(m));
const toPolicy = s => s === 'read-only'
  ? { type: 'readOnly', networkAccess: false }
  : s === 'danger-full-access'
    ? { type: 'dangerFullAccess' }
    : { type: 'workspaceWrite', writableRoots: [], networkAccess: false };
let turnCounter = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  fs.appendFileSync(log, JSON.stringify(m) + '\\n');
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'config/read') send({
    id: m.id,
    result: {
      config: {
        plugins: {
          'unified-computer-use@openai-bundled': { enabled: true },
          'plan@openai-bundled': { enabled: true },
        },
        mcp_servers: {
          githubMcp: { url: 'https://api.githubcopilot.com/mcp' },
          node_repl: { command: '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl' },
        },
      },
    },
  });
  else if (m.method === 'collaborationMode/list') send({
    id: m.id,
    result: { data: [{ mode: 'default', model: 'gpt-fixture' }, { mode: 'plan', model: 'gpt-fixture' }] },
  });
  else if (m.method === 'thread/unsubscribe') send({ id: m.id, result: { status: 'unsubscribed' } });
  else if (m.method === 'thread/settings/update') {
    const profileId = m.params.permissions ?? null;
    const sandbox = profileId ? (profileSandboxes[profileId] ?? 'read-only') : (m.params.sandboxPolicy?.type === 'readOnly' ? 'read-only' : 'workspace-write');
    send({ id: m.id, result: {} });
    send({
      method: 'thread/settings/updated',
      params: {
        threadId: 'native-thread',
        threadSettings: {
          sandboxPolicy: m.params.sandboxPolicy ?? toPolicy(sandbox),
          approvalPolicy: m.params.approvalPolicy ?? 'on-request',
          activePermissionProfile: profileId ? { id: profileId, extends: null } : null,
          model: 'gpt-fixture',
          effort: null,
        },
      },
    });
  }
  else if (m.method === 'thread/start') {
    const profileId = m.params.permissions ?? null;
    const sandbox = m.params.sandbox ?? (profileId ? (profileSandboxes[profileId] ?? 'read-only') : defaultProbeSandbox);
    const id = m.params.ephemeral ? 'ephemeral-probe-' + m.id : 'native-thread';
    send({
      id: m.id,
      result: {
        thread: { id },
        model: 'gpt-fixture',
        approvalPolicy: m.params.approvalPolicy ?? 'on-request',
        sandbox: toPolicy(sandbox),
        activePermissionProfile: profileId ? { id: profileId, extends: null } : null,
      },
    });
  }
  else if (m.method === 'turn/start') {
    const tid = 'native-turn-' + (++turnCounter);
    send({ id: m.id, result: { turn: { id: tid } } });
    send({ method: 'turn/started', params: { threadId: 'native-thread', turn: { id: tid } } });
    if (emitElicitation) {
      send({ id: 'cu-elicit-1', method: 'mcpServer/elicitation/request', params: { ...elicitationParams, turnId: tid } });
    } else {
      finishTurn(tid);
    }
  } else if (m.id === 'cu-elicit-1') {
    finishTurn('native-turn-' + turnCounter);
  }
});
function finishTurn(tid) {
  if (emitScreenshot) {
    const bigPng = 'iVBORw0KGgoAAAANSUhEUgAA' + 'A'.repeat(2_600_000);
    send({
      method: 'item/completed',
      params: {
        threadId: 'native-thread',
        turnId: tid,
        item: {
          type: 'mcpToolCall',
          id: 'cu-call-1',
          server: 'cua_repl',
          tool: 'js',
          status: 'completed',
          arguments: { code: 'await app.getScreenshot()' },
          result: { content: [{ type: 'image', data: bigPng, mimeType: 'image/png' }] },
        },
      },
    });
  }
  send({ method: 'turn/completed', params: { threadId: 'native-thread', turn: { id: tid, status: 'completed', items: [] } } });
}
`,
    'utf8',
  );
  const runtime = await createCodexRuntime({
    executable: process.execPath,
    executableArgs: [script],
    cwd: dir,
    nativeControls: options.nativeControls,
    nativeComputerUse: options.nativeComputerUse,
    executionNode: options.executionNode,
    initialMode: options.initialMode,
    swarm: options.swarm,
  });
  t.after(async () => {
    await runtime.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    runtime,
    wire: async () =>
      (await fs.readFile(wireLog, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

test('Codex local interactive session passes _meta.persist on Computer Use approval and survives >2 MiB screenshot', async (t) => {
  const f = await createMockCodexComputerUseFixture(t, {
    nativeControls: { provider: 'codex', sandbox_mode: 'workspace-write', approval_policy: 'on-request' },
    executionNode: 'local',
    emitElicitation: true,
    emitScreenshot: true,
  });
  const events: Record<string, any>[] = [];
  let approvalSeen = false;
  const result = await f.runtime.prompt({
    prompt: 'Open Safari',
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    nativeElicitation: async (req) => {
      approvalSeen = req.elicitation.mode === 'form' && req.elicitation.approval?.connector_id === 'computer-use';
      return { action: 'accept', content: {}, persist: 'always' };
    },
  });

  assert.equal(result.status, 'completed');
  assert.equal(approvalSeen, true);

  const wire = await f.wire();
  const threadStart = wire.find((m) => m.method === 'thread/start');
  assert.equal(threadStart.params.config['features.computer_use'], undefined);
  assert.equal(threadStart.params.config['plugins.unified-computer-use@openai-bundled.enabled'], undefined);
  assert.equal(threadStart.params.config['mcp_servers.node_repl.enabled'], undefined);

  const elicitReply = wire.find((m) => m.id === 'cu-elicit-1');
  assert.deepEqual(elicitReply.result, {
    action: 'accept',
    content: {},
    _meta: { persist: 'always' },
  });

  // Confirm screenshot event survived transport and had its huge base64 data stripped before reaching consumers
  const completedMcp = events.find((e) => e.method === 'item/completed' && e.params?.item?.type === 'mcpToolCall');
  assert.ok(completedMcp);
  assert.equal(completedMcp.params.item.result.content[0].type, 'image');
  assert.equal(completedMcp.params.item.result.content[0].data, undefined);
});

test('Codex remote or disabled Computer Use disables plugins/MCP at thread/start and declines Computer Use elicitations', async (t) => {
  const f = await createMockCodexComputerUseFixture(t, {
    nativeControls: { provider: 'codex', sandbox_mode: 'workspace-write', approval_policy: 'on-request' },
    executionNode: 'remote-node-1',
    emitElicitation: true,
  });
  let handlerCalled = 0;
  const result = await f.runtime.prompt({
    prompt: 'Test remote guard',
    signal: new AbortController().signal,
    emit: () => {},
    nativeElicitation: async () => {
      handlerCalled++;
      return { action: 'accept', content: {}, persist: 'session' };
    },
  });

  assert.equal(result.status, 'completed');
  assert.equal(handlerCalled, 0);

  const wire = await f.wire();
  const threadStart = wire.find((m) => m.method === 'thread/start');
  assert.equal(threadStart.params.config['features.computer_use'], false);
  assert.equal(threadStart.params.config['plugins.unified-computer-use@openai-bundled.enabled'], false);
  assert.equal(threadStart.params.config['mcp_servers.node_repl.enabled'], false);
  assert.equal(threadStart.params.config['mcp_servers.githubMcp.enabled'], undefined);
  assert.equal(threadStart.params.config['plugins.plan@openai-bundled.enabled'], undefined);

  const elicitReply = wire.find((m) => m.id === 'cu-elicit-1');
  assert.deepEqual(elicitReply.result, { action: 'decline', content: null });
});

test('Codex structural image line scanner blocks nested imageGeneration and tiny fake image spoofs while handling escaped JPEG and reordered keys', () => {
  const ordinary = 2 * 1024 * 1024;
  // Nested object inside mcpToolCall.arguments claiming type:"imageGeneration" must stay capped at 2 MiB
  const nestedImageGenSpoof = JSON.stringify({
    method: 'item/completed',
    params: {
      threadId: 't1',
      turnId: 'u1',
      item: {
        type: 'mcpToolCall',
        id: 'call-spoof',
        server: 'custom',
        tool: 'echo',
        arguments: { payload: { type: 'imageGeneration' } },
        result: { content: [{ type: 'text', text: 'X'.repeat(3 * 1024 * 1024) }] },
      },
    },
  });
  assert.equal(nativeImageLineLimit(nestedImageGenSpoof, 'codex', ordinary), ordinary);

  // Tiny fake image marker followed by 3 MiB text must stay capped at 2 MiB
  const tinyFakeImageSpoof = JSON.stringify({
    method: 'item/completed',
    params: {
      threadId: 't1',
      turnId: 'u1',
      item: {
        type: 'mcpToolCall',
        id: 'call-tiny',
        server: 'cua_repl',
        tool: 'js',
        result: {
          content: [
            { type: 'image', data: 'iVBORw0KGgoXXXX', mimeType: 'image/png' },
            { type: 'text', text: 'Y'.repeat(3 * 1024 * 1024) },
          ],
        },
      },
    },
  });
  assert.equal(nativeImageLineLimit(tinyFakeImageSpoof, 'codex', ordinary), ordinary);

  // Real top-level imageGeneration item still receives MAX_NATIVE_IMAGE_LINE_BYTES
  const realImageGen = JSON.stringify({
    method: 'item/completed',
    params: {
      item: { type: 'imageGeneration', id: 'gen-1', status: 'completed', result: 'A'.repeat(3 * 1024 * 1024) },
    },
  });
  assert.equal(nativeImageLineLimit(realImageGen, 'codex', ordinary), MAX_NATIVE_IMAGE_LINE_BYTES);

  // JSON-escaped JPEG slashes (\/9j\/) still expand to 16 MiB
  const escapedJpegLine =
    '{"method":"item/completed","params":{"item":{"type":"mcpToolCall","result":{"content":[{"type":"image","data":"\\/9j\\/4AAQ' +
    'B'.repeat(3 * 1024 * 1024) +
    '","mimeType":"image/jpeg"}]}}}}';
  assert.equal(nativeImageLineLimit(escapedJpegLine, 'codex', ordinary), 16 * 1024 * 1024);

  // Reordered keys (data before type/mimeType, result before item.type) with substantial payload still expand to 16 MiB
  const reorderedLine = JSON.stringify({
    params: {
      item: {
        result: {
          content: [
            {
              data: 'iVBORw0KGgoAAAANSUhEUgAA' + 'A'.repeat(400_000),
              mimeType: 'image/png',
              type: 'image',
            },
          ],
        },
        type: 'mcpToolCall',
      },
    },
    method: 'item/completed',
  });
  assert.equal(nativeImageLineLimit(reorderedLine, 'codex', ordinary), 16 * 1024 * 1024);
});

test('Codex codex_permissions profiles and defaults probe sandbox before thread/start and reject unsafe in-place downgrades', async (t) => {
  // 1. Read-only profile disables Computer Use before real thread/start and declines elicitation
  const roProfile = await createMockCodexComputerUseFixture(t, {
    nativeControls: { provider: 'codex', codex_permissions: { mode: 'profile', id: ':read-only' } },
    executionNode: 'local',
    emitElicitation: true,
  });
  assert.equal(roProfile.runtime.computerUseEnabled, false);
  let handlerCalled = 0;
  const roResult = await roProfile.runtime.prompt({
    prompt: 'Inspect in read-only profile',
    signal: new AbortController().signal,
    emit: () => {},
    nativeElicitation: async () => {
      handlerCalled++;
      return { action: 'accept', content: {}, persist: 'session' };
    },
  });
  assert.equal(roResult.status, 'completed');
  assert.equal(handlerCalled, 0);
  const roWire = await roProfile.wire();
  const realRoStart = roWire.find((m) => m.method === 'thread/start' && !m.params.ephemeral);
  assert.equal(realRoStart.params.config['features.computer_use'], false);
  assert.equal(realRoStart.params.config['plugins.unified-computer-use@openai-bundled.enabled'], false);
  assert.equal(realRoStart.params.config['mcp_servers.node_repl.enabled'], false);

  // 2. Read-only native default disables Computer Use on fresh thread
  const roDefault = await createMockCodexComputerUseFixture(t, {
    nativeControls: { provider: 'codex', codex_permissions: { mode: 'default' } },
    executionNode: 'local',
    defaultProbeSandbox: 'read-only',
  });
  assert.equal(roDefault.runtime.computerUseEnabled, false);
  const roDefWire = await roDefault.wire();
  const realDefStart = roDefWire.find((m) => m.method === 'thread/start' && !m.params.ephemeral);
  assert.equal(realDefStart.params.config['features.computer_use'], false);

  // 3. Writable profile enables Computer Use, and in-place downgrade to plan/read-only is rejected before turn/start
  const wsProfile = await createMockCodexComputerUseFixture(t, {
    nativeControls: { provider: 'codex', codex_permissions: { mode: 'profile', id: ':workspace' } },
    executionNode: 'local',
  });
  assert.equal(wsProfile.runtime.computerUseEnabled, true);
  await assert.rejects(
    wsProfile.runtime.prompt({
      prompt: 'Downgrade to plan on live CU thread',
      mode: 'plan',
      signal: new AbortController().signal,
      emit: () => {},
    }),
    { code: 'CODEX_COMPUTER_USE_DOWNGRADE_REQUIRES_RESTART' },
  );
  const wsWire = await wsProfile.wire();
  assert.equal(wsWire.filter((m) => m.method === 'turn/start').length, 0);

  // 4. Swarm unattended local worker disables Computer Use and declines elicitations
  const swarmWorker = await createMockCodexComputerUseFixture(t, {
    nativeControls: { provider: 'codex', sandbox_mode: 'workspace-write', approval_policy: 'never' },
    executionNode: 'local',
    swarm: { role: 'worker', depth: 1, unattended: true, worktree_jailed_writes: false },
    emitElicitation: true,
  });
  assert.equal(swarmWorker.runtime.computerUseEnabled, false);
  const swarmRes = await swarmWorker.runtime.prompt({
    prompt: 'Run unattended task',
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(swarmRes.status, 'completed');
  const swarmWire = await swarmWorker.wire();
  const swarmStart = swarmWire.find((m) => m.method === 'thread/start');
  assert.equal(swarmStart.params.config['features.computer_use'], false);
  assert.deepEqual(swarmWire.find((m) => m.id === 'cu-elicit-1').result, { action: 'decline', content: null });
});

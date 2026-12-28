import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Host } from '../packages/p0-host/src/host.ts';
import { createFixture } from '../scripts/fixture.ts';
import {
  classifyActionNotification,
  shouldSendActionNotification,
} from '../packages/workbench/src/lib-approval-notifications.ts';

const en = (_zh: string, text: string) => text;
const zh = (text: string) => text;

test('classifyActionNotification identifies Computer Use elicitation requests with rich detail', () => {
  const notice = classifyActionNotification(
    'question.requested',
    {
      native_tool: 'mcp_elicitation',
      elicitation_mode: 'form',
      server_name: 'computer_use',
      title: 'Computer Use Permission',
      subtitle: 'Allow Codex to click inside Safari',
      message: 'Approve desktop control?',
      approval_kind: 'mcp_tool_call',
    },
    zh,
  );
  assert.ok(notice);
  assert.equal(notice.isComputerUse, true);
  assert.equal(notice.isApproval, true);
  assert.equal(notice.title, 'Crossnode · Computer Use 请求权限');
  assert.equal(notice.body, 'Allow Codex to click inside Safari');
});

test('shouldSendActionNotification notifies for Computer Use in background mode while respecting never', () => {
  assert.equal(
    shouldSendActionNotification({
      notifyMode: 'background',
      windowHiddenOrUnfocused: false,
      isComputerUse: true,
      isOtherProject: false,
    }),
    true,
  );
  assert.equal(
    shouldSendActionNotification({
      notifyMode: 'never',
      windowHiddenOrUnfocused: true,
      isComputerUse: true,
      isOtherProject: true,
    }),
    false,
  );
  assert.equal(
    shouldSendActionNotification({
      notifyMode: 'background',
      windowHiddenOrUnfocused: false,
      isComputerUse: false,
      isOtherProject: false,
    }),
    false,
  );
  assert.equal(
    shouldSendActionNotification({
      notifyMode: 'background',
      windowHiddenOrUnfocused: true,
      isComputerUse: false,
      isOtherProject: false,
    }),
    true,
  );
});

test('classifyActionNotification handles generic MCP elicitation, approval.requested, and agent questions', () => {
  const mcpNotice = classifyActionNotification(
    'question.requested',
    {
      native_tool: 'mcp_elicitation',
      server_name: 'github',
      connector_name: 'GitHub',
      message: 'Authorize repo access',
    },
    en,
  );
  assert.ok(mcpNotice);
  assert.equal(mcpNotice.isComputerUse, false);
  assert.equal(mcpNotice.isApproval, true);
  assert.equal(mcpNotice.body, 'Authorize repo access');

  const approvalNotice = classifyActionNotification('approval.requested', { tool: 'commands_exec' }, en);
  assert.ok(approvalNotice);
  assert.equal(approvalNotice.isApproval, true);
  assert.match(approvalNotice.body, /commands_exec/);

  const questionNotice = classifyActionNotification('question.requested', {}, en);
  assert.ok(questionNotice);
  assert.equal(questionNotice.isApproval, false);
});

test('Host.awaitUserElicitation emits enriched question.requested event metadata for Computer Use', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-cu-notif-'));
  const fixture = await createFixture(path.join(root, 'fixture'));
  const host = await Host.open(fixture.config);
  t.after(async () => {
    await host.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const grant = fixture.config.grants[0];
  const controller = new AbortController();
  const pending = host.awaitUserElicitation(
    grant,
    {
      idempotency_key: 'elicitation-cu-notif-1',
      provider: 'codex',
      native_tool: 'mcp_elicitation',
      execution_node: 'local',
      questions: [],
      elicitation: {
        mode: 'form',
        server_name: 'computer_use',
        title: 'Computer Use',
        message: 'Allow Codex to interact with Safari?',
        requested_schema: { type: 'object', properties: {} },
        approval: {
          kind: 'mcp_tool_call',
          connector_id: 'computer_use',
          connector_name: 'Computer Use',
          tool_name: 'computer_use.click',
          subtitle: 'Click button in Safari',
        },
      },
    },
    controller.signal,
  );
  await new Promise((r) => setTimeout(r, 30));
  controller.abort();
  const res = await pending;
  assert.equal(res.action, 'cancel');

  const events = host.store.events(grant.id, 0, 100);
  const reqEvent = events.find((e) => e.kind === 'question.requested');
  assert.ok(reqEvent, 'Expected question.requested event');
  assert.equal(reqEvent.payload.native_tool, 'mcp_elicitation');
  assert.equal(reqEvent.payload.server_name, 'computer_use');
  assert.equal(reqEvent.payload.approval_kind, 'mcp_tool_call');
  assert.equal(reqEvent.payload.subtitle, 'Click button in Safari');
});

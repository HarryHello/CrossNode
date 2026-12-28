import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Elicitation, ElicitationFormSchema } from '../packages/contracts/src/elicitation.ts';
import { validateElicitationResponse } from '../packages/contracts/src/elicitation-response.ts';
import {
  elicitationAcceptResponse,
  elicitationDraftResponse, elicitationFieldNames, elicitationOptions,
  elicitationUrlTarget, initialElicitationDrafts,
  invalidElicitationFields, isApprovalElicitation,
} from '../packages/workbench/src/lib-elicitation.ts';
import { intents, mutate, replayIntent } from '../packages/workbench/src/lib-api.ts';

const schema: ElicitationFormSchema = {
  type: 'object', required: ['title', 'count', 'enabled', 'tags'], properties: {
    title: { type: 'string', default: '' },
    count: { type: 'integer', default: 0 },
    enabled: { type: 'boolean', default: false },
    tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, default: [] },
    notes: { type: 'string' },
    color: { type: 'string', oneOf: [{ const: 'r', title: 'Red' }, { const: 'g', title: 'Green' }] },
  },
};

test('elicitation defaults retain typed zero, false and empty values; omitted optional fields stay absent', () => {
  const draft = initialElicitationDrafts(schema);
  assert.equal(draft.notes.included, false);
  assert.equal(draft.color.value, undefined, 'A choice without a default must not silently select the first option');
  assert.deepEqual(elicitationDraftResponse(schema, draft), {
    action: 'accept', content: { title: '', count: 0, enabled: false, tags: [] },
  });
  draft.notes = { included: true, value: '' };
  draft.color = { included: true, value: 'g' };
  assert.deepEqual(elicitationDraftResponse(schema, draft).content, { title: '', count: 0, enabled: false, tags: [], notes: '', color: 'g' });
  (draft.tags.value as string[]).push('a');
  assert.deepEqual(initialElicitationDrafts(schema).tags.value, [], 'Editing a draft cannot mutate the requesting schema default');
});

test('elicitation options preserve protocol values and field ordering cannot hide or duplicate fields', () => {
  assert.deepEqual(elicitationOptions(schema.properties.color), [{ value: 'r', label: 'Red' }, { value: 'g', label: 'Green' }]);
  assert.deepEqual(elicitationOptions({ type: 'array', items: { anyOf: [{ const: 'x', title: 'First choice' }] } }), [{ value: 'x', label: 'First choice' }]);
  assert.deepEqual(elicitationFieldNames(schema, ['color', 'color', 'unknown', 'title']), ['color', 'title', 'count', 'enabled', 'tags', 'notes']);
  const requiredBoolean: ElicitationFormSchema = { type: 'object', required: ['continue'], properties: { continue: { type: 'boolean' } } };
  assert.deepEqual(elicitationDraftResponse(requiredBoolean, initialElicitationDrafts(requiredBoolean)).content, {}, 'An unanswered boolean must not become false');
});

test('URL elicitation displays the actual destination without signed paths, credentials or executable schemes', () => {
  const target = elicitationUrlTarget('https://example.test:8443/authorize/private?code=synthetic-secret#private');
  assert.equal(target?.host, 'example.test:8443');
  assert.equal(target?.origin, 'https://example.test:8443');
  for (const value of ['javascript:alert(1)', 'data:text/html,test', 'file:///C:/secret', 'https://user:secret@example.test/', 'http://example.test/'])
    assert.equal(elicitationUrlTarget(value), null);
  assert.equal(elicitationUrlTarget('http://127.0.0.1:6000/callback')?.host, '127.0.0.1:6000');
});

test('field errors reuse shared validation without running server-supplied regex on the UI thread', () => {
  const request = { mode: 'form' as const, server_name: 'fixture', message: 'Check fields', requested_schema: {
    type: 'object' as const, required: ['count', 'choice'], properties: {
      count: { type: 'integer' as const, minimum: 0 },
      choice: { type: 'string' as const, enum: ['yes', 'no'] },
      notes: { type: 'string' as const, pattern: '(' },
    },
  } };
  assert.deepEqual(invalidElicitationFields(request, { action: 'accept', content: { count: -1, choice: 'maybe', notes: 'test' } }), ['count', 'choice']);
  assert.deepEqual(invalidElicitationFields(request, { action: 'accept', content: { count: 0, notes: '' } }), ['choice']);
});

test('uncertain elicitation submission stays in memory and retries only the original response identity', async context => {
  const requests: Array<{ request_id: string; params: unknown }> = [];
  let fail = true;
  context.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    requests.push(request);
    if (fail) throw new TypeError('Disconnected after response dispatch');
    return new Response(JSON.stringify({ api_version: '1', request_id: request.request_id, ok: true, data: { id: 'elicitation', status: 'answered' } }), { headers: { 'Content-Type': 'application/json' } });
  });
  intents.set([]);
  try {
    const params = { project_id: 'project', question_id: 'elicitation', response: { action: 'accept' as const, content: { title: 'private draft', count: 0, enabled: false } } };
    await assert.rejects(mutate('questions.respond', params, 'Submit information'), (error: { uncertain?: boolean }) => error.uncertain === true);
    const original = intents.get()[0]!;
    assert.equal(original.persisted, false);
    fail = false;
    await replayIntent(original);
    assert.equal(requests[1].request_id, requests[0].request_id);
    assert.deepEqual(requests[1].params, requests[0].params);
    assert.deepEqual(intents.get(), []);
  } finally { intents.set([]); }
});

test('approval elicitation helpers identify mcp_tool_call requests and validate persist scopes', () => {
  const ordinaryForm: Elicitation = {
    mode: 'form',
    server_name: 'forms',
    message: 'Enter a name',
    requested_schema: { type: 'object', properties: { name: { type: 'string' } } },
  };
  const urlRequest: Elicitation = {
    mode: 'url',
    server_name: 'oauth',
    message: 'Sign in',
    url: 'https://example.test/auth',
    elicitation_id: 'req-1',
  };
  const approvalRequest: Extract<Elicitation, { mode: 'form' }> = {
    mode: 'form',
    server_name: 'computer-use',
    title: 'Allow Safari control',
    message: 'Codex wants to control Safari.',
    requested_schema: { type: 'object', properties: {} },
    approval: {
      kind: 'mcp_tool_call',
      connector_id: 'computer-use',
      connector_name: 'Computer Use',
      tool_name: 'click',
      subtitle: 'Click button',
      risk_level: 'high',
      persist_options: ['session', 'always'],
      params_display: [{ name: 'app', display_name: 'App', value: 'Safari' }],
    },
  };
  const sessionOnlyApproval: Extract<Elicitation, { mode: 'form' }> = {
    ...approvalRequest,
    approval: { ...approvalRequest.approval!, persist_options: ['session'] },
  };

  assert.equal(isApprovalElicitation(ordinaryForm), false);
  assert.equal(isApprovalElicitation(urlRequest), false);
  assert.equal(isApprovalElicitation(approvalRequest), true);

  const drafts = initialElicitationDrafts(approvalRequest.requested_schema);
  const plainAccept = elicitationAcceptResponse(approvalRequest, drafts);
  assert.deepEqual(plainAccept, { action: 'accept', content: {} });
  assert.deepEqual(validateElicitationResponse(approvalRequest, plainAccept), plainAccept);

  const sessionAccept = elicitationAcceptResponse(approvalRequest, drafts, 'session');
  assert.deepEqual(sessionAccept, { action: 'accept', content: {}, persist: 'session' });
  assert.deepEqual(validateElicitationResponse(approvalRequest, sessionAccept), sessionAccept);

  const alwaysAccept = elicitationAcceptResponse(approvalRequest, drafts, 'always');
  assert.deepEqual(alwaysAccept, { action: 'accept', content: {}, persist: 'always' });
  assert.deepEqual(validateElicitationResponse(approvalRequest, alwaysAccept), alwaysAccept);

  // Unoffered persist scope must be rejected by shared validation.
  const unofferedAlways = elicitationAcceptResponse(sessionOnlyApproval, drafts, 'always');
  assert.throws(
    () => validateElicitationResponse(sessionOnlyApproval, unofferedAlways),
    /persistence scope/i,
  );
  // Plain form requests never accept persist.
  assert.throws(
    () => validateElicitationResponse(ordinaryForm, elicitationAcceptResponse(ordinaryForm, initialElicitationDrafts(ordinaryForm.requested_schema), 'session')),
    /persistence scope/i,
  );
});

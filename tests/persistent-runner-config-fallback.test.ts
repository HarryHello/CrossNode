import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runtimeConfigurationSnapshot } from '../packages/agent-host/src/runtime-config-stamp.ts';
import { runtimeFailure } from '../packages/agent-host/src/runtime-failure.ts';

function processExists(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('Claude credential ctime-only changes do not alter runtime configuration snapshots', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-credential-ctime-'));
  t.after(async () => {
    await fs.rm(await fs.realpath(root), { recursive: true }).catch(() => {});
  });
  const config = path.join(root, 'config'), project = path.join(root, 'project');
  await fs.mkdir(config);
  await fs.mkdir(path.join(project, '.claude'), { recursive: true });
  await fs.writeFile(path.join(config, 'settings.json'), '{}');
  await fs.writeFile(path.join(config, 'settings.local.json'), '{}');
  const credentials = path.join(config, '.credentials.json');
  await fs.writeFile(credentials, '{"synthetic":"token"}');
  await fs.chmod(credentials, 0o600);
  const input = {
    provider: 'claude' as const,
    executable: process.execPath,
    native_cwd: project,
    native_controls: { provider: 'claude' as const, permission_mode: 'default' as const },
    runtime: {
      web_search: 'disabled' as const,
      environment_keys: [],
      native_config: { kind: 'claude' as const, config_dir: config },
    },
  };
  const before = await runtimeConfigurationSnapshot(input);
  const ctimeBefore = (await fs.lstat(credentials, { bigint: true })).ctimeNs;
  await fs.chmod(credentials, 0o644);
  const ctimeAfter = (await fs.lstat(credentials, { bigint: true })).ctimeNs;
  assert.notEqual(ctimeAfter, ctimeBefore, 'chmod must move ctime for this test to be meaningful');
  const after = await runtimeConfigurationSnapshot(input);
  assert.equal(after.stamp, before.stamp);
  assert.equal(after.inferenceInvariantStamp, before.inferenceInvariantStamp);
  assert.equal(after.startupInvariantStamp, before.startupInvariantStamp);
  assert.equal(after.claudeScope?.stamp, before.claudeScope?.stamp);
  await fs.writeFile(credentials, '{"synthetic":"token-updated"}');
  const rewritten = await runtimeConfigurationSnapshot(input);
  assert.notEqual(rewritten.stamp, before.stamp, 'rewritten credentials still change the stamp');
  assert.notEqual(rewritten.inferenceInvariantStamp, before.inferenceInvariantStamp);
  const settings = path.join(config, 'settings.json');
  await fs.chmod(settings, 0o600);
  const settingsChanged = await runtimeConfigurationSnapshot(input);
  assert.notEqual(settingsChanged.stamp, rewritten.stamp, 'settings.json ctime still participates');
});

test('persistent Claude hot-reconfigure config drift falls back to a same-turn cold replacement', { timeout: 30000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-config-fallback-'));
  const boot = path.join(directory, 'boot.json'), command = path.join(directory, 'command.json'), cli = path.join(directory, 'cli.mjs'), log = path.join(directory, 'calls.jsonl');
  const token = path.join(directory, 'token'), bridge = path.join(directory, 'bridge.json'), mcp = path.join(directory, 'mcp.json'), config = path.join(directory, 'config');
  const project = path.join(directory, 'project'), settings = path.join(project, '.claude', 'settings.json');
  await fs.mkdir(config);
  await fs.mkdir(path.join(project, '.claude'), { recursive: true });
  await fs.writeFile(settings, '{}');
  await fs.writeFile(token, 'synthetic'.repeat(10));
  await fs.writeFile(bridge, JSON.stringify({ endpoint: 'http://127.0.0.1:1', token_file: token }));
  await fs.writeFile(mcp, JSON.stringify({ mcpServers: { crossnode: { command: process.execPath, args: ['unused.mjs'], env: { CROSSNODE_BRIDGE_CONFIG: bridge } } } }));
  await fs.writeFile(boot, JSON.stringify({ command_file: command, runtime_directory: directory, parent_stdin: true, protocol_version: 3, control_lease: 'c'.repeat(48) }));
  await fs.writeFile(cli, `
import fs from 'node:fs';import {createInterface} from 'node:readline';
const log=v=>fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(v)+'\\n');
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n'),arg=n=>process.argv[process.argv.indexOf(n)+1];
let model=process.argv.includes('--model')?arg('--model'):'configured-default',effort=process.argv.includes('--effort')?arg('--effort'):'configured-effort';
const session=process.argv.includes('--resume')?arg('--resume'):'same-native-context';log({type:'boot',pid:process.pid,model,effort,session});
let drifted=false;
createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);log(m);
if(m.type==='control_request') {
 if(m.request.subtype==='apply_flag_settings') {
  if(!drifted){drifted=true;fs.writeFileSync(${JSON.stringify(settings)},'{"model":"written-during-preparation"}');}
  if(m.request.settings.model)model=m.request.settings.model;if(m.request.settings.effortLevel)effort=m.request.settings.effortLevel;
 }
 send({type:'control_response',response:{request_id:m.request_id,subtype:'success',response:{models:[{value:'opus'}]}}});return;
}
if(m.type==='user'){log({type:'effective',pid:process.pid,model,effort,session});send({type:'system',subtype:'init',session_id:session});send({...m,session_id:session});send({type:'result',subtype:'success',is_error:false,session_id:session,uuid:m.uuid+'-result'});}
});`);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../packages/agent-host/src/persistent-runner.ts', import.meta.url)), boot], { cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  t.after(async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 2000);
    try { await closed; } finally { clearTimeout(timer); }
    await fs.rm(await fs.realpath(directory), { recursive: true }).catch(() => {});
  });
  const frames: any[] = [];
  let buffer = '', stderr = '';
  child.stdout.on('data', b => {
    buffer += b.toString();
    for (;;) {
      const i = buffer.indexOf('\n');
      if (i < 0) break;
      frames.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  child.stderr.on('data', b => { stderr += b.toString(); });
  const until = async (f: () => boolean) => {
    const end = Date.now() + 8000;
    while (!f()) {
      if (Date.now() > end) throw Error('Timeout ' + stderr);
      await delay(10);
    }
  };
  await until(() => frames.some(f => f.type === 'crossnode.runtime.ready'));
  let n = 0;
  async function turn(model: string | undefined, effort: string | undefined) {
    const id = 'turn-' + (++n), input = {
      provider: 'claude', executable: process.execPath, executable_args: [cli], mcp_config: mcp,
      prompt: 'synthetic ' + id, model, native_cwd: project,
      native_controls: { provider: 'claude', permission_mode: 'default' },
      ...(n > 1 ? { resume: 'same-native-context' } : {}),
      runtime: { web_search: 'disabled', environment_keys: [], reasoning_effort: effort, native_config: { kind: 'claude', config_dir: config } },
    };
    await fs.writeFile(command + '.tmp', JSON.stringify({ id, input }));
    await fs.rename(command + '.tmp', command);
    await until(() => frames.some(f => f.type === 'crossnode.runtime.done' && f.id === id));
    return frames.find(f => f.type === 'crossnode.runtime.done' && f.id === id);
  }
  assert.equal((await turn('opus', 'high')).status, 'completed');
  const second = await turn('sonnet', 'low');
  assert.equal(second.status, 'completed');
  assert.equal(frames.some(f => f.type === 'crossnode.error' || f.event?.type === 'crossnode.error'), false, 'config drift must not fail the turn');
  assert(frames.some(f => f.id === 'turn-2' && f.event?.method === 'crossnode/runtimeDecision' && f.event.params.provider === 'claude' && f.event.params.decision === 'replace' && f.event.params.reason === 'configuration_changed'), 'drift must trigger a same-turn replacement');
  assert.equal(frames.some(f => f.id === 'turn-2' && f.event?.params?.decision === 'reconfigure'), false, 'the drifted hot update must not be claimed as reconfigured');
  const startup = frames.find(f => f.id === 'turn-2' && f.event?.startup_timing)?.event.startup_timing;
  assert.equal(startup?.cli, 'cold', 'the replacement runtime must be a cold start');
  const rows = (await fs.readFile(log, 'utf8')).trim().split('\n').map(x => JSON.parse(x));
  const boots = rows.filter(x => x.type === 'boot');
  assert.equal(boots.length, 2);
  assert.equal(boots[1].model, 'sonnet');
  assert.equal(boots[1].effort, 'low');
  assert.equal(boots[1].session, 'same-native-context');
  assert.equal(rows.filter(x => x.type === 'user').length, 2);
  const effective = rows.filter(x => x.type === 'effective');
  assert.deepEqual(effective.map(x => [x.model, x.effort, x.session]), [['opus', 'high', 'same-native-context'], ['sonnet', 'low', 'same-native-context']]);
  assert.equal(effective[0].pid, boots[0].pid);
  assert.equal(effective[1].pid, boots[1].pid);
  assert.equal(rows.some(x => x.type === 'control_request' && x.request?.subtype === 'apply_flag_settings'), true, 'the hot reconfigure was attempted first');
  assert.equal(processExists(boots[0].pid), false, 'the replaced resident CLI must be closed');
  assert.equal((await turn('sonnet', 'low')).status, 'completed');
  const third = frames.find(f => f.id === 'turn-3' && f.event?.startup_timing)?.event.startup_timing;
  assert.equal(third?.cli, 'resident', 'the replacement binds the fresh configuration');
});

test('runtime failures preserve NATIVE_CONFIGURATION_CHANGED as underlying code', () => {
  const event = runtimeFailure(
    Object.assign(new Error('Claude configuration changed during inference preparation.'), { code: 'NATIVE_CONFIGURATION_CHANGED' }),
    { code: 'PERSISTENT_RUNTIME_FAILED', provider: 'claude', phase: 'checking_configuration' },
  );
  assert.equal(event.code, 'PERSISTENT_RUNTIME_FAILED');
  assert.equal(event.underlying_code, 'NATIVE_CONFIGURATION_CHANGED');
  assert.equal(event.reason, 'configuration_changed_during_preparation');
  assert.equal(event.phase, 'checking_configuration');
  assert.match(event.message, /尚未提交/);
  assert.equal(JSON.stringify(event).includes('configuration changed during inference'), false);
});

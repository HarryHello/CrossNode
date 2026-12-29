import { randomUUID } from 'node:crypto';
import type { CrossnodeClient, RpcData } from '../../../client/src/index.ts';
import {
  resolveAntigravityEffortSelection,
  resolveAntigravityModelSelection,
  claudeModesPatch,
  codexFastModePatch,
  type NativeControlCapabilities,
} from '../../../client/src/native-controls.ts';
import { extractSwarmSlots, isSwarmOpen } from '../../../client/src/swarm-slots.ts';

export type CommandReport = {
  title: string;
  text: string;
  sidecar?: string;
  swarmTask?: string;
};
export type Controls = NativeControlCapabilities;
type Client = Pick<CrossnodeClient, 'call'>;
type Ceiling = 'read_only' | 'workspace_full';

export function sessionCommands(caps?: Controls) {
  const list: {
    name: string;
    description: string;
    aliases?: string[];
    required?: boolean;
    noArgs?: boolean;
  }[] = [
    { name: 'context', aliases: ['usage'], description: '查看上下文用量', noArgs: true },
    { name: 'diff', description: '查看会话改动 [文件路径]' },
    { name: 'rename', description: '重命名会话 <新标题>', required: true },
    { name: 'btw', description: '旁路提问 [问题]，留空查看记录' },
    { name: 'side', description: '旁路提问面板，或 /side <问题> 快速提问' },
  ];
  const add = (name: string, description: string, required = false) =>
    list.push({ name, description, required });
  if (caps?.functions.plan.supported) add('plan', '切换规划模式 [任务或 off]');
  if (caps?.functions.goal.supported) add('goal', '持续目标 [任务或 pause/resume/clear]');
  if (caps?.functions.compact.supported)
    list.push({
      name: 'compact',
      description: '压缩上下文',
      noArgs: !caps.functions.compact.accepts_instructions,
    });
  if (caps?.codex_modes?.fast_mode.supported || caps?.claude_modes)
    add('fast', '快速模式 [on/off/default]');
  if (caps?.claude_modes) {
    if (caps.claude_modes.ultracode?.supported !== false)
      add('ultracode', '动态工作流 [on/off/default]');
    add('output-style', '输出风格 <风格或 default>', true);
    add('advisor', '顾问模型 <模型或 default>', true);
  }
  for (const item of caps?.slash_commands ?? []) {
    if (item.name === 'swarm' || list.some((c) => c.name === item.name)) continue;
    list.push({
      name: item.name,
      description: [item.description, item.argument_hint].filter(Boolean).join(' '),
      aliases: item.aliases,
      required: item.requires_argument,
      noArgs: !item.accepts_argument,
    });
  }
  return list;
}

export async function executeSessionCommand(
  client: Client,
  conversation_id: string,
  name: string,
  arg: string,
  caps: Controls | undefined,
  profiles: RpcData<'agent_profiles.list'>,
  ceiling?: Ceiling,
  upload?: (projectId: string) => Promise<{ attachments?: { artifact_id: string }[] }>,
): Promise<CommandReport | undefined> {
  if (!['model', 'effort', 'swarm'].includes(name)) {
    const entry = sessionCommands(caps).find((item) => item.name === name);
    if (!entry) throw Error('当前会话不支持 /' + name);
    if (entry.required && !arg) throw Error('/' + name + ' 需要参数');
    if (entry.noArgs && arg) throw Error('/' + name + ' 不接受参数');
  }
  const params = { conversation_id };
  const c = await client.call('conversations.get', params);
  if (caps && c.agent_profile?.provider && caps.provider !== c.agent_profile.provider)
    throw Error('会话成员已变化，请重新打开命令菜单');
  const base = { ...params, expected_revision: c.revision };
  const provider = c.agent_profile?.provider;
  const update = (settings: typeof c.settings) =>
    client.call('conversations.update', { ...base, settings });
  const send = (text: string, expected_revision = c.revision) =>
    client.call('conversations.send', {
      ...params,
      expected_revision,
      text,
      id: 'turn-' + randomUUID(),
      idempotency_key: randomUUID(),
    });
  if (name === 'context') {
    const { context } = await client.call('dashboard.get', { ...params, project_id: c.project_id });
    return {
      title: '上下文用量',
      text: context
        ? [
            '已用 ' +
              (context.used_tokens ?? '—') +
              ' / ' +
              (context.window_tokens ?? '—') +
              ' tokens',
            '占比 ' +
              (context.used_percent ??
                (context.window_tokens && context.used_tokens != null
                  ? ((100 * context.used_tokens) / context.window_tokens).toFixed(1)
                  : '—')) +
              '% · ' +
              context.quality,
            context.observed_at ?? '',
          ].join('\n')
        : '暂无用量数据',
    };
  }
  if (name === 'diff') {
    const { files } = await client.call('conversations.changes_summary', params);
    if (!arg)
      return {
        title: '会话改动 · /diff <文件路径> 查看内容',
        text:
          files
            .map(
              (f) =>
                f.path + '  +' + f.additions + ' -' + f.deletions + (f.restored ? ' 已撤销' : ''),
            )
            .join('\n') || '暂无改动',
      };
    const file = files.find((f) => f.path === arg);
    if (!file) throw Error('未找到该文件，请用 /diff 查看路径');
    const { changes } = await client.call('conversations.changes_detail', {
      ...params,
      file_id: file.id,
    });
    return { title: file.path, text: changes.map((v) => v.diff || '未记录差异').join('\n') };
  }
  if (name === 'rename') {
    await client.call('conversations.update', { ...base, title: arg });
    return;
  }
  if (name === 'btw' || name === 'side') {
    if (!arg) {
      const { items } = await client.call('conversations.side_questions.list', params);
      const latest = items.at(-1);
      if (latest)
        return {
          title: '最近一次旁路提问',
          text: latest.title,
          sidecar: latest.sidecar_conversation_id,
        };
      return {
        title: '旁路提问',
        text: items.map((q) => q.title + ' · ' + q.status).join('\n') || '使用 /btw <问题> 提问',
      };
    }
    const q = await client.call('conversations.side_questions.create', {
      ...params,
      id: 'sq-' + randomUUID(),
      quoted_text: '',
    });
    await client.call('conversations.side_questions.send', {
      ...params,
      side_question_id: q.id,
      id: 'turn-' + randomUUID(),
      idempotency_key: randomUUID(),
      text: arg,
    });
    return { title: '旁路提问', text: arg, sidecar: q.sidecar_conversation_id };
  }
  if (name === 'swarm') {
    const { swarms } = await client.call('swarm.list', { include_closed: false });
    const running = swarms.find(
      (s) => s.host_conversation_id === conversation_id && isSwarmOpen(s),
    );
    const { slots, mentioned } = extractSwarmSlots(arg, profiles);
    const common = { authorized_slots: slots, idempotency_key: randomUUID() };
    if (running) {
      await client.call('swarm.send', {
        ...common,
        ...(await upload?.(c.project_id)),
        swarm_id: running.id,
        text: arg,
      });
      return;
    }
    const auth = c.settings.authorization;
    const mode =
      auth.permission_mode ??
      (auth.modes.length && auth.modes.every((m) => m === 'read') ? 'read_only' : undefined);
    const permission =
      mode === 'read_only' ? 'read_only' : mode === 'full_access' ? 'workspace_full' : ceiling;
    if (!permission)
      return {
        title: '启动蜂群 · 1 只读 / 2 工作区读写执行',
        text: arg + '\n协作者 ' + mentioned.map((p) => p.name).join('、'),
        swarmTask: arg,
      };
    await client.call('swarm.start', {
      ...common,
      ...(await upload?.(c.project_id)),
      host_conversation_id: conversation_id,
      project_id: c.project_id,
      prompt: arg,
      permission_ceiling: permission,
    });
    return;
  }
  if (name === 'goal') {
    const goal = await client.call('conversations.goal.get', params);
    if (!arg)
      return {
        title: '持续目标',
        text: goal ? goal.status + ' · ' + goal.objective : '使用 /goal <任务> 设置目标',
      };
    if (['pause', 'resume', 'clear', 'stop'].includes(arg)) {
      if (!goal) throw Error('当前没有持续目标');
      await client.call('conversations.goal.update', {
        ...params,
        goal_id: goal.id,
        expected_revision: goal.revision,
        interrupt: true,
        action: arg === 'pause' ? 'pause' : arg === 'resume' ? 'resume' : 'stop',
      });
      return;
    }
    if (
      goal &&
      ['active', 'paused', 'blocked'].includes(goal.status) &&
      !(provider === 'dsh' && /^edit(?:\s|$)/.test(arg))
    )
      throw Error('已有持续目标，请用 /goal 查看或 /goal clear 停止');
    if (
      provider === 'dsh' &&
      caps?.functions.goal.implementation === 'native' &&
      /^edit(?:\s|$)/.test(arg)
    ) {
      await send('/goal ' + arg);
      return;
    }
    await client.call('conversations.goal.set', {
      ...base,
      id: 'goal-' + randomUUID(),
      objective: arg,
      max_rounds: null,
    });
    return;
  }
  if (c.active_session_id) throw Error('请等当前回合结束后再执行 /' + name);
  if (name === 'compact') {
    if (!c.last_session_id) throw Error('当前会话还没有可压缩的历史');
    await client.call('conversations.compact', {
      ...base,
      id: 'session-' + randomUUID(),
      idempotency_key: randomUUID(),
      ...(arg ? { instructions: arg } : {}),
    });
    return;
  }
  if (name === 'plan') {
    if (provider === 'dsh' && caps?.functions.plan.implementation === 'native') {
      await send('/plan' + (arg ? ' ' + arg : ''));
      return;
    }
    const off = c.settings.work_mode === 'plan' && (!arg || /^(off|exit)$/i.test(arg));
    const next =
      c.settings.work_mode === 'plan' && !off
        ? c
        : await client.call('conversations.update', {
            ...base,
            settings: { ...c.settings, work_mode: off ? 'default' : 'plan' },
            ...(provider === 'dsh' ? { dsh_control_selection: ['mode' as const] } : {}),
          });
    if (arg && !off) await send(arg, next.revision);
    return;
  }
  if (name === 'model' || name === 'effort') {
    if (provider === 'antigravity') {
      const found = profiles.find((p) => p.id === c.agent_profile_id);
      if (!found) throw Error('当前成员不存在');
      const { revision, created_at, updated_at, archived_at, ...profile } = found;
      const catalog = await client.call('agent_profiles.models', { profile, refresh: false });
      const selected =
        name === 'model'
          ? resolveAntigravityModelSelection(arg, catalog, c.runtime_options.reasoning_effort)
          : resolveAntigravityEffortSelection(arg, catalog, c.runtime_options.model);
      if (!selected.ok) throw Error('请用 /' + name + ' 查看支持的选项');
      const runtime_options = {
        ...c.runtime_options,
        reasoning_effort: selected.effort ?? undefined,
      };
      if ('model' in selected) {
        runtime_options.model = typeof selected.model === 'string' ? selected.model : undefined;
        runtime_options.model_provider = undefined;
      }
      await client.call('conversations.update', { ...base, runtime_options });
      return;
    }
    const value = /^(default|clear)$/i.test(arg) ? undefined : arg;
    const runtime_options = {
      ...c.runtime_options,
      ...(name === 'model'
        ? { model: value, reasoning_effort: undefined, model_provider: undefined }
        : { reasoning_effort: value }),
    };
    await client.call('conversations.update', { ...base, runtime_options });
    return;
  }
  if (name === 'fast' || name === 'ultracode' || name === 'output-style' || name === 'advisor') {
    const prev = c.settings.native_controls;
    const value = arg.toLowerCase();
    const reset = ['default', 'clear'].includes(value);
    const key = name === 'fast' ? 'fast_mode' : 'ultracode';
    let enabled = prev?.[key];
    if (provider === 'codex' && !arg && enabled === undefined) {
      const found = profiles.find((p) => p.id === c.agent_profile_id);
      if (found) {
        const { revision, created_at, updated_at, archived_at, ...profile } = found;
        const catalog = await client.call('agent_profiles.models', { profile, refresh: false });
        const model = c.runtime_options.model ?? found.model ?? catalog.current_model;
        enabled =
          catalog.current_fast_mode &&
          catalog.models.find((m) => m.id === model)?.supports_fast_mode;
      }
    }
    const toggle = !arg
      ? enabled
        ? provider === 'claude'
          ? null
          : false
        : true
      : reset
        ? null
        : ['on', 'true'].includes(value)
          ? true
          : ['off', 'false'].includes(value)
            ? false
            : undefined;
    if ((name === 'fast' || name === 'ultracode') && toggle === undefined)
      throw Error('用法 /' + name + ' [on|off|default]');
    const choices =
      name === 'advisor' ? caps?.claude_modes?.advisor_models : caps?.claude_modes?.output_styles;
    const choice = reset ? null : (choices?.find((v) => v.toLowerCase() === value) ?? arg);
    const controls =
      provider === 'codex'
        ? codexFastModePatch(prev, toggle!, c.settings.authorization.permission_mode)
        : claudeModesPatch(
            prev,
            name === 'advisor'
              ? { advisor_model: choice }
              : name === 'output-style'
                ? { output_style: choice }
                : { [key]: toggle },
          );
    await update({
      ...c.settings,
      native_controls: controls as typeof prev,
      expected_extensions_hash: undefined,
    });
    return;
  }
  if (!caps?.slash_commands?.some((v) => v.name === name))
    throw Error('当前 Agent 不支持 /' + name);
  await send('/' + name + (arg ? ' ' + arg : ''));
}

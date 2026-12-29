import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { onExit } from 'signal-exit';
import React from 'react';
import pkg from '../../../package.json' with { type: 'json' };
import { createTuiStore, loadActivity, resolveCwdProjects } from './core/store.ts';
import {
  ensureDaemonConnection,
  findDaemonConnection,
  type DaemonConnection,
} from './transport/connection.ts';
import type {
  DaemonStatus,
  OverlayKind,
  TuiAgentProfile,
  TuiAgentProvider,
  TuiBackgroundRun,
  TuiConversation,
  TuiCwdResolution,
  TuiProject,
} from './core/types.ts';

const VALID_PROVIDERS: ReadonlySet<TuiAgentProvider> = new Set([
  'claude',
  'codex',
  'antigravity',
  'minimax',
  'zcode',
  'grok',
  'pi',
  'dsh',
]);

export type CanonicalCliCommand =
  | 'new'
  | 'resume'
  | 'sessions'
  | 'projects'
  | 'agents'
  | 'model'
  | 'swarm'
  | 'nodes'
  | 'quota'
  | 'memory'
  | 'history'
  | 'status'
  | 'help';

const COMMAND_ALIASES: Record<string, CanonicalCliCommand> = {
  new: 'new',
  chat: 'new',
  resume: 'resume',
  sessions: 'sessions',
  session: 'sessions',
  ls: 'sessions',
  projects: 'projects',
  project: 'projects',
  proj: 'projects',
  agents: 'agents',
  agent: 'agents',
  members: 'agents',
  member: 'agents',
  profiles: 'agents',
  profile: 'agents',
  model: 'model',
  models: 'model',
  effort: 'model',
  swarm: 'swarm',
  swarms: 'swarm',
  team: 'swarm',
  nodes: 'nodes',
  node: 'nodes',
  ssh: 'nodes',
  quota: 'quota',
  usage: 'quota',
  dashboard: 'quota',
  memory: 'memory',
  mem: 'memory',
  history: 'history',
  search: 'history',
  status: 'status',
  ps: 'status',
  bg: 'status',
  background: 'status',
  tasks: 'status',
  help: 'help',
};

export function resolveCliCommand(raw: string | undefined): CanonicalCliCommand | null {
  if (!raw) return null;
  return COMMAND_ALIASES[raw.trim().toLowerCase()] ?? null;
}

export const CLI_HELP = `CrossNode · 全屏终端工作台与命令行工具

交互终端 (TUI)
  crossnode [--project <path|id>] [--conversation <id>]
  crossnode new [--project <path|id> | --no-folder] [--message <text>]
  crossnode resume [<conversation-id>]

命令与子命令 (均支持 --json，与 TUI 内 /命令 对称)
  new | chat        新建会话 [--agent <id|name>] [--model <m>] [--effort <e>] [--project <p> | --no-folder] [--message <text>] [--detach]
  sessions | ls     列出会话 [--project <path|id>] [--all]
  projects | proj   项目管理 [list | add [<dir>] [--name <n>] | remove <id|path> | scratch]
  agents | members  成员管理 [list | discover [--node <id>] | add --provider <p> --name <n> [--executable <bin>] [--model <m>] [--effort <e>] | probe <id|name> | remove <id|name>]
  model | effort    模型配置 [--conversation <id>] [--agent <id|name>] [--set <model>] [--effort <level>] [--refresh]
  swarm | team      蜂群管理 [list | status <swarm-id> | open [<swarm-id>]]
  nodes | ssh       节点管理 [list | connect <node-id> | disconnect <node-id>]
  quota | usage     配额用量 [--project <path|id>] [--refresh]
  memory | mem      记忆检索 [list | search <query>] [--project <path|id>]
  history | search  历史检索 <query>
  status | ps | bg  查看 Host 守护进程与后台任务（不自动拉起 Host）
  help | -h         显示本帮助
  --version | -v    显示版本号

退出 TUI 后后台任务继续在守护进程运行，再次运行 crossnode 即可接回。`;

function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/[\x00-\x08\x0a-\x1f\x7f]/g, ' ').trim();
}

export function formatStatus(host: DaemonStatus | null, runs: TuiBackgroundRun[], json = false) {
  if (json) return JSON.stringify({ running: !!host, host, runs }, null, 2);
  if (!host) return 'CrossNode Host 未运行';
  const summary = `CrossNode ${host.headless ? 'headless' : 'desktop'} · PID ${host.pid} · ${host.origin} · ${host.activeClients} 客户端 · ${host.hasActiveWork ? '运行中' : '空闲'}`;
  const rows = runs.map((r) =>
    [r.projectName, r.kind, r.title, r.status, r.id].map(clean).join('\t'),
  );
  return [
    summary,
    ...(host.runtimeMismatch ? [
      `Host 与 TUI ${clean(host.runtimeMismatch.reason)}（Host ${clean(host.version)} / TUI ${clean(host.runtimeMismatch.expectedVersion)}）`,
    ] : []),
    rows.length ? '项目\t类型\t名称\t状态\tID' : '没有活跃会话或 Swarm',
    ...rows,
  ].join('\n');
}

export function formatProjects(
  projects: TuiProject[],
  cwdResolution: TuiCwdResolution,
  json = false,
  cwd = process.cwd(),
): string {
  if (json) {
    return JSON.stringify(
      {
        cwd,
        resolution: cwdResolution.kind,
        reason: cwdResolution.reason,
        exactProjectId: cwdResolution.exactProject?.id ?? null,
        matchingProjectIds: cwdResolution.matchingProjects.map((p) => p.id),
        projects,
      },
      null,
      2,
    );
  }
  const header = `当前目录解析: ${cwdResolution.reason}`;
  if (projects.length === 0) {
    return `${header}\n暂无已注册项目。使用 crossnode projects add [<dir>] 注册当前目录。`;
  }
  const candidateIds = new Set(cwdResolution.matchingProjects.map((p) => p.id));
  const rows = projects.map((p) => {
    const tags: string[] = [];
    if (cwdResolution.exactProject?.id === p.id) tags.push('exact-cwd');
    else if (candidateIds.has(p.id)) tags.push('matches-cwd');
    if (p.noFolder) tags.push('no-folder');
    if ((p.activeWorktreeCount ?? 0) > 1) tags.push(`${p.activeWorktreeCount}w`);
    return [
      p.id,
      p.name,
      p.noFolder ? '(No folder)' : p.root,
      tags.join(',') || '-',
    ]
      .map(clean)
      .join('\t');
  });
  return [header, 'ID\t名称\t目录\t标记', ...rows].join('\n');
}

export function formatAgents(profiles: TuiAgentProfile[], json = false): string {
  if (json) return JSON.stringify({ agents: profiles }, null, 2);
  if (profiles.length === 0) {
    return '暂无已注册 Agent 成员。使用 crossnode agents discover 扫描本机 CLI，或 crossnode agents add 注册。';
  }
  const rows = profiles.map((p) =>
    [
      p.id,
      p.name,
      p.provider,
      p.nodeId ?? 'local',
      p.model ?? 'default',
      p.reasoningEffort ?? 'standard',
      p.enabled ? 'active' : 'archived',
    ]
      .map(clean)
      .join('\t'),
  );
  return ['ID\t名称\tProvider\t节点\t模型\t思考强度\t状态', ...rows].join('\n');
}

export function formatSessions(
  conversations: TuiConversation[],
  projectNames: Map<string, string>,
  json = false,
): string {
  if (json) return JSON.stringify({ sessions: conversations }, null, 2);
  if (conversations.length === 0) {
    return '暂无历史会话。使用 crossnode new 创建新会话。';
  }
  const rows = conversations.map((c) =>
    [
      c.id,
      projectNames.get(c.projectId) ?? c.projectId,
      c.title || '未命名会话',
      c.model ?? 'default',
      c.isRunning ? 'running' : c.status,
      c.updatedAt ?? '',
    ]
      .map(clean)
      .join('\t'),
  );
  return ['ID\t项目\t标题\t模型\t状态\t更新时间', ...rows].join('\n');
}

function toTuiProjects(
  rows: ReadonlyArray<{
    id: string;
    name: string;
    root: string;
    node_id: string;
    no_folder?: boolean;
    open?: boolean;
    active_worktree_count?: number;
    permission_mode?: string;
    updated_at?: string;
  }>,
): TuiProject[] {
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    root: p.root,
    nodeId: p.node_id,
    noFolder: Boolean(p.no_folder),
    open: Boolean(p.open),
    activeWorktreeCount: p.active_worktree_count ?? 0,
    permissionMode: p.permission_mode,
    updatedAt: p.updated_at,
  }));
}

function matchProject(projects: TuiProject[], selector: string): TuiProject | null {
  const trimmed = selector.trim();
  const byId = projects.find((p) => p.id === trimmed);
  if (byId) return byId;
  const resolvedPath = path.resolve(trimmed);
  const byRoot = projects.find((p) => !p.noFolder && path.resolve(p.root) === resolvedPath);
  if (byRoot) return byRoot;
  const lower = trimmed.toLowerCase();
  return projects.find((p) => p.name.toLowerCase() === lower) ?? null;
}

function matchAgent<T extends { id: string; name: string; provider: string; archived_at?: string | null }>(
  list: T[],
  selector: string,
): T {
  const trimmed = selector.trim();
  const byId = list.find((p) => p.id === trimmed);
  if (byId) return byId;
  const lower = trimmed.toLowerCase();
  const byName = list.filter((p) => p.name.toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw new Error(
      `存在多个同名成员「${trimmed}」，请指定准确 ID: ${byName.map((p) => p.id).join(', ')}`,
    );
  }
  const byProvider = list.filter((p) => !p.archived_at && p.provider.toLowerCase() === lower);
  if (byProvider.length === 1) return byProvider[0]!;
  if (byProvider.length > 1) {
    throw new Error(
      `provider「${trimmed}」对应多个成员，请指定名称或 ID: ${byProvider.map((p) => `${p.name}(${p.id})`).join(', ')}`,
    );
  }
  throw new Error(`找不到 Agent 成员「${trimmed}」。运行 crossnode agents list 查看已注册成员。`);
}

export interface CliLaunchOptions {
  project?: string;
  conversation?: string;
  initialOverlay?: OverlayKind;
  initialStagedPrompt?: string | null;
}

export interface CliRuntimeDeps {
  findDaemon?: () => Promise<DaemonConnection | null>;
  ensureDaemon?: () => Promise<DaemonConnection>;
  launchTui?: (opts: CliLaunchOptions) => Promise<void>;
  cwd?: string;
  isTTY?: boolean;
  log?: (line: string) => void;
}

async function defaultLaunchTui(opts: CliLaunchOptions): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('请在交互终端运行 crossnode，或使用子命令（如 crossnode status / crossnode projects）。');
  }
  const [{ render }, { App }] = await Promise.all([
    import('./ui-engine.js'),
    import('./ui/App.js'),
  ]);
  const store = createTuiStore({ project: opts.project, conversation: opts.conversation });
  const remove = onExit(() => {
    process.stdin.setRawMode?.(false);
    process.stdout.write(
      '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[?1049l',
    );
  });
  try {
    const instance = await render(
      React.createElement(App, {
        store,
        onExit: () => instance.unmount(),
        initialOverlay: opts.initialOverlay,
        initialStagedPrompt: opts.initialStagedPrompt,
      }),
      { exitOnCtrlC: false },
    );
    try {
      void store.start().catch((error) => store.actions.showToast(String(error), 'error'));
      await instance.waitUntilExit();
    } finally {
      instance.unmount();
    }
  } finally {
    await store.dispose();
    remove();
  }
  if (store.getExitSummary().hasActiveWork) {
    console.log('后台任务继续运行，再次运行 crossnode 即可接回。');
  }
}

async function withDaemon<T>(
  ensureDaemon: () => Promise<DaemonConnection>,
  fn: (connection: DaemonConnection) => Promise<T>,
): Promise<T> {
  const connection = await ensureDaemon();
  try {
    return await fn(connection);
  } finally {
    connection.close();
  }
}

export async function main(args = process.argv.slice(2), deps: CliRuntimeDeps = {}) {
  const findDaemon = deps.findDaemon ?? (() => findDaemonConnection());
  const ensureDaemon = deps.ensureDaemon ?? (() => ensureDaemonConnection());
  const launchTui = deps.launchTui ?? defaultLaunchTui;
  const cwd = deps.cwd ?? process.cwd();
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const log = deps.log ?? ((line: string) => console.log(line));

  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      project: { type: 'string', short: 'p' },
      conversation: { type: 'string', short: 'c' },
      agent: { type: 'string', short: 'a' },
      model: { type: 'string', short: 'm' },
      set: { type: 'string' },
      effort: { type: 'string', short: 'e' },
      message: { type: 'string' },
      name: { type: 'string', short: 'n' },
      provider: { type: 'string' },
      node: { type: 'string' },
      executable: { type: 'string' },
      'no-folder': { type: 'boolean' },
      detach: { type: 'boolean' },
      all: { type: 'boolean' },
      refresh: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });

  if (values.help) {
    log(CLI_HELP);
    return;
  }
  if (values.version) {
    log(pkg.version);
    return;
  }

  // No subcommand: open full-screen TUI
  if (positionals.length === 0) {
    if (values.json) throw new Error(CLI_HELP);
    await launchTui({ project: values.project, conversation: values.conversation });
    return;
  }

  const command = resolveCliCommand(positionals[0]);
  if (!command) {
    throw new Error(`未知子命令「${positionals[0]}」。运行 crossnode --help 查看可用命令。`);
  }
  const rest = positionals.slice(1);

  if (command === 'help') {
    log(CLI_HELP);
    return;
  }

  if (command === 'status') {
    const connection = await findDaemon();
    try {
      const runs = connection ? (await loadActivity(connection.client)).backgroundRuns : [];
      log(formatStatus(connection?.status ?? null, runs, Boolean(values.json)));
    } finally {
      connection?.close();
    }
    return;
  }

  if (command === 'resume') {
    const targetId = rest[0] ?? values.conversation;
    if (values.json) {
      await withDaemon(ensureDaemon, async ({ client }) => {
        const activity = await loadActivity(client);
        const names = new Map(activity.projects.map((p) => [p.id, p.name]));
        const list = targetId
          ? activity.conversations.filter((c) => c.id === targetId)
          : activity.conversations;
        log(formatSessions(list, names, true));
      });
      return;
    }
    if (targetId) {
      await launchTui({ project: values.project, conversation: targetId });
      return;
    }
    await launchTui({ project: values.project, initialOverlay: 'session_picker' });
    return;
  }

  if (command === 'sessions') {
    await withDaemon(ensureDaemon, async ({ client }) => {
      const activity = await loadActivity(client);
      const tuiProjects = toTuiProjects(activity.projects);
      const names = new Map(tuiProjects.map((p) => [p.id, p.name]));
      let filtered = activity.conversations;
      if (values.project) {
        const proj = matchProject(tuiProjects, values.project);
        if (!proj) throw new Error(`找不到项目「${values.project}」`);
        filtered = filtered.filter((c) => c.projectId === proj.id);
      } else if (!values.all) {
        const res = resolveCwdProjects(cwd, tuiProjects);
        if (res.kind === 'exact_single' && res.exactProject) {
          filtered = filtered.filter((c) => c.projectId === res.exactProject!.id);
        }
      }
      log(formatSessions(filtered, names, Boolean(values.json)));
    });
    return;
  }

  if (command === 'projects') {
    const action = (rest[0] ?? 'list').toLowerCase();
    await withDaemon(ensureDaemon, async ({ client }) => {
      if (action === 'list' || action === 'ls') {
        const activity = await loadActivity(client);
        const tuiProjects = toTuiProjects(activity.projects);
        const resolution = resolveCwdProjects(cwd, tuiProjects);
        log(formatProjects(tuiProjects, resolution, Boolean(values.json), cwd));
        return;
      }
      if (action === 'add' || action === 'register') {
        const targetDir = path.resolve(rest[1] ?? cwd);
        const name = (values.name?.trim() || path.basename(targetDir) || targetDir).slice(0, 100);
        const created = await client.call('projects.register', {
          id: 'project-' + randomUUID(),
          name,
          root: targetDir,
        });
        if (values.json) log(JSON.stringify({ ...created, name }, null, 2));
        else log(`已注册项目 ${name} (${created.id}) -> ${created.root}`);
        return;
      }
      if (action === 'scratch' || action === 'no-folder' || action === 'nofolder') {
        const scratch = await client.call('projects.ensure_scratch', {});
        if (values.json) log(JSON.stringify({ ...scratch, name: 'No folder' }, null, 2));
        else log(`无目录项目已就绪: No folder (${scratch.id})`);
        return;
      }
      if (action === 'remove' || action === 'rm' || action === 'delete') {
        const selector = rest[1] ?? values.project;
        if (!selector) throw new Error('用法: crossnode projects remove <project-id|path|name>');
        const activity = await loadActivity(client);
        const tuiProjects = toTuiProjects(activity.projects);
        const target = matchProject(tuiProjects, selector);
        if (!target) throw new Error(`找不到项目「${selector}」`);
        await client.call('projects.remove', { project_id: target.id });
        if (values.json) log(JSON.stringify({ removed: true, id: target.id, name: target.name }, null, 2));
        else log(`已移除项目 ${target.name} (${target.id})`);
        return;
      }
      throw new Error('用法: crossnode projects [list | add [<dir>] [--name <n>] | remove <id|path> | scratch]');
    });
    return;
  }

  if (command === 'agents') {
    const action = (rest[0] ?? 'list').toLowerCase();
    await withDaemon(ensureDaemon, async ({ client }) => {
      if (action === 'list' || action === 'ls') {
        const list = await client.call('agent_profiles.list', { include_archived: Boolean(values.all) });
        const mapped: TuiAgentProfile[] = list.map((p) => ({
          id: p.id,
          name: p.name,
          provider: p.provider,
          nodeId: p.node_id,
          executable: p.executable,
          model: p.model,
          reasoningEffort: p.reasoning_effort,
          revision: p.revision,
          enabled: !p.archived_at,
        }));
        log(formatAgents(mapped, Boolean(values.json)));
        return;
      }
      if (action === 'discover' || action === 'scan') {
        const report = await client.call('agent_profiles.discover', {
          node_id: values.node ?? 'local',
        });
        if (values.json) {
          log(JSON.stringify(report, null, 2));
          return;
        }
        if (report.candidates.length === 0) {
          log(`在节点 ${values.node ?? 'local'} 未发现可用 Agent CLI。`);
          return;
        }
        const rows = report.candidates.map((c) =>
          [
            c.provider,
            c.name,
            c.executable ?? '-',
            c.version ?? '-',
            c.adoptable ? '可导入' : c.requires_configuration.join(',') || '需配置',
          ]
            .map(clean)
            .join('\t'),
        );
        log(['Provider\t名称\t可执行文件\t版本\t状态', ...rows].join('\n'));
        return;
      }
      if (action === 'add' || action === 'register' || action === 'create') {
        const providerRaw = (values.provider ?? rest[1] ?? '').trim().toLowerCase();
        if (!VALID_PROVIDERS.has(providerRaw as TuiAgentProvider)) {
          throw new Error(
            `请指定有效 --provider (${Array.from(VALID_PROVIDERS).join(', ')})。示例: crossnode agents add --provider codex --name Codex`,
          );
        }
        const provider = providerRaw as TuiAgentProvider;
        if (provider === 'dsh') {
          throw new Error('DSH 成员需配置受控 home 与 provider，请运行 crossnode agents discover 或在桌面端配置。');
        }
        const name = (values.name ?? rest[2] ?? `${provider}-local`).trim();
        const created = await client.call('agent_profiles.create', {
          id: 'agent-' + randomUUID().slice(0, 8),
          name,
          node_id: values.node?.trim() || 'local',
          provider,
          ...(values.executable?.trim() ? { executable: values.executable.trim() } : {}),
          executable_args: [],
          ...(values.model?.trim() ? { model: values.model.trim() } : {}),
          ...(values.effort?.trim() ? { reasoning_effort: values.effort.trim() } : {}),
          web_search: 'disabled',
          environment_keys: [],
        });
        if (values.json) log(JSON.stringify(created, null, 2));
        else log(`已注册 Agent 成员 ${created.name} (${created.id}) · provider=${created.provider}`);
        return;
      }
      if (action === 'probe' || action === 'test') {
        const selector = rest[1] ?? values.agent;
        if (!selector) throw new Error('用法: crossnode agents probe <id|name>');
        const list = await client.call('agent_profiles.list', {});
        const target = matchAgent(list, selector);
        const report = await client.call('agent_profiles.probe', { id: target.id });
        if (values.json) log(JSON.stringify(report, null, 2));
        else {
          const rec = report as Record<string, unknown>;
          const ok = rec.ready === true || rec.ok === true || rec.available === true;
          log(`${target.name} (${target.id}): ${ok ? '可用' : '需检查'} ${clean(String(rec.message ?? rec.reason ?? ''))}`);
        }
        return;
      }
      if (action === 'remove' || action === 'rm' || action === 'delete') {
        const selector = rest[1] ?? values.agent;
        if (!selector) throw new Error('用法: crossnode agents remove <id|name>');
        const list = await client.call('agent_profiles.list', {});
        const target = matchAgent(list, selector);
        await client.call('agent_profiles.delete', {
          id: target.id,
          expected_revision: target.revision,
        });
        if (values.json) log(JSON.stringify({ removed: true, id: target.id, name: target.name }, null, 2));
        else log(`已删除 Agent 成员 ${target.name} (${target.id})`);
        return;
      }
      throw new Error('用法: crossnode agents [list | discover | add --provider <p> --name <n> | probe <id> | remove <id>]');
    });
    return;
  }

  if (command === 'new') {
    const initialMsg = values.message ?? (rest.length > 0 ? rest.join(' ') : undefined);
    // Interactive TTY without --agent and without --json: launch TUI straight into NewSessionModal!
    if (!values.agent && !values.json && !values.detach && isTTY) {
      await launchTui({
        project: values.project,
        initialOverlay: 'new_session',
        initialStagedPrompt: initialMsg ?? null,
      });
      return;
    }

    const createdConvId = await withDaemon(ensureDaemon, async ({ client }) => {
      const [activity, rawProfiles] = await Promise.all([
        loadActivity(client),
        client.call('agent_profiles.list', {}),
      ]);
      const activeProfiles = rawProfiles.filter((p) => !p.archived_at);
      if (activeProfiles.length === 0) {
        throw new Error('暂无已注册 Agent 成员。请先运行 crossnode agents discover 或 crossnode agents add 注册。');
      }
      const profile = values.agent
        ? matchAgent(activeProfiles, values.agent)
        : activeProfiles[0]!;

      const tuiProjects = toTuiProjects(activity.projects);
      let targetProjectId: string;
      if (values['no-folder']) {
        const scratch = await client.call('projects.ensure_scratch', {});
        targetProjectId = scratch.id;
      } else if (values.project) {
        const found = matchProject(tuiProjects, values.project);
        if (found) {
          targetProjectId = found.id;
        } else {
          const resolvedDir = path.resolve(values.project);
          const created = await client.call('projects.register', {
            id: 'project-' + randomUUID(),
            name: (path.basename(resolvedDir) || resolvedDir).slice(0, 100),
            root: resolvedDir,
          });
          targetProjectId = created.id;
        }
      } else {
        const res = resolveCwdProjects(cwd, tuiProjects);
        if (res.kind === 'exact_single' && res.exactProject) {
          targetProjectId = res.exactProject.id;
        } else if (res.kind === 'none') {
          const resolvedDir = path.resolve(cwd);
          const created = await client.call('projects.register', {
            id: 'project-' + randomUUID(),
            name: (path.basename(resolvedDir) || resolvedDir).slice(0, 100),
            root: resolvedDir,
          });
          targetProjectId = created.id;
        } else {
          const hints = res.matchingProjects.map((p) => `${p.name} (${p.id})`).join(', ');
          throw new Error(
            `${res.reason}。请通过 --project <id|path> 或 --no-folder 明确指定目标项目（候选: ${hints}），或在交互终端运行 crossnode new 选择。`,
          );
        }
      }

      const projRecord = tuiProjects.find((p) => p.id === targetProjectId);
      if (!projRecord?.open) {
        await client.call('projects.open', { project_id: targetProjectId });
      }

      const model = values.model?.trim() || profile.model || undefined;
      const reasoning_effort = values.effort?.trim() || profile.reasoning_effort || undefined;
      const created = await client.call('conversations.create', {
        project_id: targetProjectId,
        id: 'chat-' + randomUUID(),
        agent_profile_id: profile.id,
        expected_profile_revision: profile.revision,
        runtime_options: {
          ...(model ? { model } : {}),
          ...(reasoning_effort ? { reasoning_effort } : {}),
        },
      });

      if (initialMsg?.trim()) {
        await client.call('conversations.send', {
          conversation_id: created.id,
          id: 'turn-' + randomUUID(),
          expected_revision: created.revision,
          idempotency_key: randomUUID(),
          text: initialMsg.trim(),
        });
      }

      if (values.json || values.detach || !isTTY) {
        if (values.json) {
          log(
            JSON.stringify(
              {
                conversation: created,
                projectId: targetProjectId,
                agent: { id: profile.id, name: profile.name, provider: profile.provider },
                sentInitialMessage: Boolean(initialMsg?.trim()),
              },
              null,
              2,
            ),
          );
        } else {
          log(
            `已创建会话 ${created.id} · 主 Agent: ${profile.name} (${profile.provider}) · 模型: ${model ?? 'default'} (${reasoning_effort ?? 'standard'})`,
          );
        }
      }
      return created.id;
    });

    if (!values.json && !values.detach && isTTY) {
      await launchTui({ conversation: createdConvId });
    }
    return;
  }

  if (command === 'model') {
    await withDaemon(ensureDaemon, async ({ client }) => {
      const targetModel = values.set ?? values.model ?? rest[0];
      const targetEffort = values.effort;
      if (values.conversation && (targetModel || targetEffort)) {
        const info = await client.call('conversations.get', { conversation_id: values.conversation });
        await client.call('conversations.update', {
          conversation_id: info.id,
          expected_revision: info.revision,
          runtime_options: {
            ...info.runtime_options,
            ...(targetModel ? { model: targetModel } : {}),
            ...(targetEffort ? { reasoning_effort: targetEffort } : {}),
          },
        });
        if (values.json) {
          log(
            JSON.stringify(
              {
                updated: true,
                conversationId: info.id,
                model: targetModel ?? info.runtime_options?.model ?? null,
                reasoningEffort: targetEffort ?? info.runtime_options?.reasoning_effort ?? null,
              },
              null,
              2,
            ),
          );
        } else {
          log(
            `已更新会话 ${info.id} 模型配置: model=${targetModel ?? info.runtime_options?.model ?? 'default'}, effort=${targetEffort ?? info.runtime_options?.reasoning_effort ?? 'standard'}`,
          );
        }
        return;
      }

      const rawProfiles = await client.call('agent_profiles.list', {});
      let profile = rawProfiles.find((p) => !p.archived_at) ?? rawProfiles[0];
      if (values.agent) {
        profile = matchAgent(rawProfiles, values.agent);
      } else if (values.conversation) {
        const info = await client.call('conversations.get', { conversation_id: values.conversation });
        profile = rawProfiles.find((p) => p.id === info.agent_profile_id) ?? profile;
      }
      if (!profile) throw new Error('暂无已注册 Agent 成员，无法查询可用模型。');
      const { revision, created_at, updated_at, archived_at, ...profileSpec } = profile;
      const result = await client.call('agent_profiles.models', {
        profile: profileSpec,
        refresh: Boolean(values.refresh),
      });
      if (values.json) {
        log(JSON.stringify({ agent: { id: profile.id, name: profile.name }, models: result.models }, null, 2));
        return;
      }
      const rows = result.models.map((m) =>
        [m.id, m.name, m.reasoning_efforts.map((e) => e.id).join(',') || '-'].map(clean).join('\t'),
      );
      log(
        [
          `Agent: ${profile.name} (${profile.provider}) · 默认模型: ${profile.model ?? 'default'}`,
          '模型 ID\t名称\t思考强度',
          ...rows,
        ].join('\n'),
      );
    });
    return;
  }

  if (command === 'swarm') {
    const action = (rest[0] ?? 'list').toLowerCase();
    if (action === 'open') {
      await launchTui({ project: values.project, conversation: values.conversation });
      return;
    }
    await withDaemon(ensureDaemon, async ({ client }) => {
      if (action === 'list' || action === 'ls') {
        const activity = await loadActivity(client);
        if (values.json) {
          log(JSON.stringify({ swarms: activity.swarms }, null, 2));
          return;
        }
        if (activity.swarms.length === 0) {
          log('当前没有 Swarm 任务。');
          return;
        }
        const names = new Map(activity.projects.map((p) => [p.id, p.name]));
        const rows = activity.swarms.map((s) =>
          [s.id, names.get(s.projectId) ?? s.projectId, s.title, s.status, String(s.workingCount)]
            .map(clean)
            .join('\t'),
        );
        log(['ID\t项目\t标题\t状态\t运行成员数', ...rows].join('\n'));
        return;
      }
      if (action === 'status' || action === 'get' || action === 'show') {
        const swarmId = rest[1];
        if (!swarmId) throw new Error('用法: crossnode swarm status <swarm-id>');
        const snap = await client.call('swarm.snapshot', { swarm_id: swarmId });
        if (values.json) {
          log(JSON.stringify(snap, null, 2));
          return;
        }
        const members = snap.members.map((m) =>
          [m.name, m.role, m.provider, m.member_state, m.model ?? 'default'].map(clean).join('\t'),
        );
        log(
          [
            `Swarm ${snap.swarm.title || snap.swarm.id} (${snap.swarm.status}) · Epoch ${snap.swarm.epoch}`,
            '成员\t角色\tProvider\t状态\t模型',
            ...members,
          ].join('\n'),
        );
        return;
      }
      throw new Error('用法: crossnode swarm [list | status <swarm-id> | open]');
    });
    return;
  }

  if (command === 'nodes') {
    const action = (rest[0] ?? 'list').toLowerCase();
    await withDaemon(ensureDaemon, async ({ client }) => {
      if (action === 'list' || action === 'ls') {
        const rows = await client.call('nodes.list', {});
        if (values.json) {
          log(JSON.stringify({ nodes: rows }, null, 2));
          return;
        }
        if (rows.length === 0) {
          log('仅本机节点 local 可用（无已配置 SSH 远程节点）。');
          return;
        }
        const lines = rows.map((n) =>
          [n.id, n.name, n.host, n.lifecycle.state, n.remote_platform ?? '-'].map(clean).join('\t'),
        );
        log(['ID\t名称\t主机\t状态\t平台', ...lines].join('\n'));
        return;
      }
      if (action === 'connect') {
        const nodeId = rest[1] ?? values.node;
        if (!nodeId) throw new Error('用法: crossnode nodes connect <node-id>');
        await client.call('nodes.connect', { node_id: nodeId, use_saved_credentials: true });
        if (values.json) log(JSON.stringify({ connected: true, nodeId }, null, 2));
        else log(`已连接节点 ${nodeId}`);
        return;
      }
      if (action === 'disconnect') {
        const nodeId = rest[1] ?? values.node;
        if (!nodeId) throw new Error('用法: crossnode nodes disconnect <node-id>');
        await client.call('nodes.disconnect', { node_id: nodeId });
        if (values.json) log(JSON.stringify({ disconnected: true, nodeId }, null, 2));
        else log(`已断开节点 ${nodeId}`);
        return;
      }
      throw new Error('用法: crossnode nodes [list | connect <node-id> | disconnect <node-id>]');
    });
    return;
  }

  if (command === 'quota') {
    await withDaemon(ensureDaemon, async ({ client }) => {
      const [activity, rawProfiles] = await Promise.all([
        loadActivity(client),
        client.call('agent_profiles.list', {}),
      ]);
      const tuiProjects = toTuiProjects(activity.projects);
      const proj = values.project
        ? matchProject(tuiProjects, values.project)
        : resolveCwdProjects(cwd, tuiProjects).exactProject ?? tuiProjects[0] ?? null;
      if (!proj) {
        if (values.json) log(JSON.stringify({ quota: [] }, null, 2));
        else log('暂无项目可用于读取配额。请先注册项目或运行 crossnode projects scratch。');
        return;
      }
      const readings = await Promise.all(
        rawProfiles
          .filter((p) => !p.archived_at)
          .map(async (p) => {
            const data = await client.call('dashboard.profile_quota', {
              project_id: proj.id,
              agent_profile_id: p.id,
              refresh: Boolean(values.refresh),
            });
            return {
              id: p.id,
              name: p.name,
              provider: p.provider,
              status: data.quota.status,
              reason: data.quota.reason ?? null,
              windows: data.quota.windows,
            };
          }),
      );
      if (values.json) {
        log(JSON.stringify({ projectId: proj.id, quota: readings }, null, 2));
        return;
      }
      if (readings.length === 0) {
        log('暂无已注册 Agent 成员。');
        return;
      }
      const rows = readings.map((r) => {
        const detail =
          r.reason ??
          r.windows
            .map(
              (w) =>
                `${w.label ?? w.id}:${w.used_percent == null ? (w.remaining ?? '-') : `${w.used_percent}%`}`,
            )
            .join(', ');
        return [r.name, r.provider, r.status, detail || '-'].map(clean).join('\t');
      });
      log(['成员\tProvider\t状态\t配额详情', ...rows].join('\n'));
    });
    return;
  }

  if (command === 'memory' || command === 'history') {
    await withDaemon(ensureDaemon, async ({ client }) => {
      const action = command === 'history' ? 'search' : (rest[0] ?? 'list').toLowerCase();
      const query =
        command === 'history'
          ? rest.join(' ').trim()
          : action === 'search'
            ? rest.slice(1).join(' ').trim()
            : action === 'list' || action === 'ls'
              ? rest.slice(1).join(' ').trim()
              : rest.join(' ').trim();

      const activity = await loadActivity(client);
      const tuiProjects = toTuiProjects(activity.projects);
      const proj = values.project
        ? matchProject(tuiProjects, values.project)
        : resolveCwdProjects(cwd, tuiProjects).exactProject ?? undefined;

      if (command === 'history' || action === 'search') {
        if (!query) throw new Error('用法: crossnode history <关键词> 或 crossnode memory search <关键词>');
        const result = await client.call('history.search', { query });
        if (values.json) {
          log(JSON.stringify(result, null, 2));
          return;
        }
        if (result.hits.length === 0) {
          log(`未检索到包含「${query}」的历史记录。`);
          return;
        }
        const rows = result.hits.map((h) =>
          [h.source_kind, h.title, h.snippet.slice(0, 80), h.doc_id].map(clean).join('\t'),
        );
        log(['类型\t标题\t摘要\tDocID', ...rows].join('\n'));
        return;
      }

      const entries = await client.call('memory.list', {
        query: query || undefined,
        project_id: proj?.id,
      });
      if (values.json) {
        log(JSON.stringify({ memories: entries }, null, 2));
        return;
      }
      if (entries.length === 0) {
        log('暂无持久化记忆条目。');
        return;
      }
      const rows = entries.map((m) =>
        [m.scope_kind, m.slug, m.title, m.summary].map(clean).join('\t'),
      );
      log(['作用域\tSlug\t标题\t摘要', ...rows].join('\n'));
    });
    return;
  }
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });

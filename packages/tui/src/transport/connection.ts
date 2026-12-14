import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CrossnodeClient } from '../../../client/src/index.ts';
import { createNodeWsFactory } from '../../../client/src/node-ws.ts';
import { applicationDataDirectory } from '../../../platform/src/paths.ts';
import {
  readDaemonEndpoint,
  isPidAlive,
  type DaemonEndpointRecord,
} from '../../../workbench/daemon-endpoint.ts';
import type { ConnectionPhase, DaemonStatus } from '../core/types.ts';

export interface ConnectionOptions {
  stateDir?: string;
  configPath?: string;
  workbenchScript?: string;
  idleExitMs?: number;
  onPhase?: (phase: ConnectionPhase) => void;
  signal?: AbortSignal;
}

const root = path.resolve(
  import.meta.dirname,
  import.meta.url.endsWith('.ts') ? '../../../..' : '../..',
);

function installedRuntime() {
  return (
    process.env.CROSSNODE_PACKAGED === '1' ||
    !!process.env.CROSSNODE_INSTALLED_DATA ||
    existsSync(path.join(root, 'runtime-manifest.json'))
  );
}

async function stateDirectory() {
  const data = applicationDataDirectory();
  const installed = installedRuntime();
  // Mirror defaultWorkbenchBase without importing migration code and the Host into the TUI.
  const hash = createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .digest('hex');
  const base = installed
    ? (process.env.CROSSNODE_INSTALLED_DATA ?? path.join(data, 'installed', 'stable'))
    : path.join(data, 'workbenches', hash.slice(0, 24));
  const file = path.join(base, installed ? 'installed-config.json' : 'host.json');
  try {
    const config = JSON.parse(await readFile(file, 'utf8'));
    if (typeof config.state_dir === 'string') return config.state_dir;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return path.join(base, 'state');
}

async function probe(record: DaemonEndpointRecord, signal?: AbortSignal): Promise<DaemonStatus> {
  const timeout = AbortSignal.timeout(1500);
  const response = await fetch(record.endpoint + '/api/v1/tui/status', {
    headers: { Authorization: 'Bearer ' + record.token, 'X-Crossnode-Control': '1' },
    redirect: 'error',
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!response.ok) throw new Error('Host HTTP ' + response.status);
  const status = await response.json();
  if (status.pid !== record.pid || status.endpoint !== record.endpoint)
    throw new Error('Host 已切换');
  return {
    origin: record.endpoint,
    pid: record.pid,
    headless: status.mode === 'headless',
    activeClients: status.active_clients ?? status.active_ws_clients,
    hasActiveWork: status.active_work,
    version: status.version ?? null,
    idleExitMs: status.idle_exit_ms ?? null,
    idleDurationMs: status.idle_since ? Math.max(0, Date.now() - Date.parse(status.idle_since)) : 0,
  };
}

async function configuredState(options: ConnectionOptions) {
  if (!options.configPath) return options.stateDir ?? stateDirectory();
  const config = JSON.parse(await readFile(options.configPath, 'utf8'));
  if (
    typeof config.state_dir !== 'string' ||
    (options.stateDir && path.resolve(config.state_dir) !== path.resolve(options.stateDir))
  )
    throw new Error('Host 配置和发现目录不匹配，请检查 configPath 和 stateDir。');
  return config.state_dir;
}

async function discover(options: ConnectionOptions) {
  options.signal?.throwIfAborted();
  const record = await readDaemonEndpoint(await configuredState(options));
  if (!record || !isPidAlive(record.pid)) return null;
  const status = await probe(record, options.signal).catch(() => null);
  if (!status) return null;
  const endpoint = { origin: record.endpoint, tuiToken: record.token };
  const client = new CrossnodeClient(endpoint.origin + '/api/v1', {
    transport: 'ws',
    multiplex: true,
    bearerToken: endpoint.tuiToken,
    createWebSocket: createNodeWsFactory(endpoint.tuiToken),
  });
  return {
    client,
    endpoint,
    status,
    pollStatus: () => probe(record, options.signal),
    close: () => client.close(),
    reconnect: async (): Promise<DaemonConnection> => {
      client.close();
      return ensureDaemonConnection(options);
    },
  };
}

export interface DaemonConnection {
  client: CrossnodeClient;
  endpoint: { origin: string; tuiToken: string };
  status: DaemonStatus;
  pollStatus(): Promise<DaemonStatus>;
  reconnect(): Promise<DaemonConnection>;
  close(): void;
}

export function findDaemonConnection(options: ConnectionOptions = {}) {
  return discover(options);
}

export async function ensureDaemonConnection(
  options: ConnectionOptions = {},
): Promise<DaemonConnection> {
  options.onPhase?.('connecting');
  const existing = await discover(options);
  if (existing) return existing;
  options.signal?.throwIfAborted();
  options.onPhase?.('spawning_daemon');
  const installed = installedRuntime();
  const packagedTree = existsSync(path.join(root, 'runtime-manifest.json'));
  const candidates = ['scripts/workbench.ts', 'runtime/scripts/workbench.ts'];
  if (packagedTree) candidates.unshift('dist/native/workbench-host.mjs');
  const script =
    options.workbenchScript ??
    process.env.CROSSNODE_WORKBENCH_ENTRY ??
    candidates.map((file) => path.join(root, file)).find((file) => existsSync(file));
  if (!script || !existsSync(script))
    throw new Error('找不到 CrossNode Host，请设置 CROSSNODE_WORKBENCH_ENTRY。');
  const env = { ...process.env };
  if (installed) env.CROSSNODE_PACKAGED = '1';
  const args = [script, '--headless-daemon', '--idle-exit-ms', String(options.idleExitMs ?? 30000)];
  if (options.stateDir || options.configPath) {
    const configPath = options.configPath ?? path.resolve(options.stateDir!, '..', 'host.json');
    await configuredState({ ...options, configPath });
    args.push('--config', configPath);
  }
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  let failure: Error | undefined;
  child.once('error', (error) => {
    failure = error;
  });
  let exited: string | undefined;
  child.once('exit', (code, signal) => {
    exited = signal ?? String(code);
  });
  child.unref();
  const deadline = performance.now() + 15000;
  while (performance.now() < deadline) {
    await delay(150, undefined, { signal: options.signal });
    if (failure) throw failure;
    const ready = await discover(options);
    if (ready) return ready;
    if (exited)
      throw new Error(
        'CrossNode Host 启动后退出 (' + exited + ')，请检查 ' + script + ' 和 Host 配置。',
      );
  }
  throw new Error(
    '15 秒内未能连接 CrossNode Host，请检查 Host 启动日志和状态目录 ' +
      (await configuredState(options)),
  );
}

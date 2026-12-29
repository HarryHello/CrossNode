import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readFile, unlink, type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CrossnodeClient } from '../../../client/src/index.ts';
import { createNodeWsFactory } from '../../../client/src/node-ws.ts';
import { sanitizeSwarmMemberError } from '../../../swarm/src/member-error.ts';
import { applicationDataDirectory } from '../../../platform/src/paths.ts';
import {
  readDaemonEndpoint,
  runtimeIdentity,
  sameRuntime,
  type RuntimeIdentity,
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

function installedDataDirectory() {
  return (
    process.env.CROSSNODE_INSTALLED_DATA ||
    path.join(applicationDataDirectory({ requireWindowsLocalAppData: true }), 'installed', 'stable')
  );
}

// An inherited file stays writable after the launching TUI exits. A pipe can break
// while another client is still using the detached Host.
async function startupLog() {
  const file = path.join(os.tmpdir(), 'crossnode-host-' + randomUUID());
  const handle = await open(file, 'wx+', 0o600);
  try {
    await unlink(file);
    return handle;
  } catch (error) {
    await handle.close();
    // Windows may only allow removal after the last handle closes.
    await unlink(file).catch(() => undefined);
    throw error;
  }
}

async function startupDetail(log: FileHandle) {
  const { size } = await log.stat();
  const length = Math.min(size, 8192);
  const { buffer } = await log.read(Buffer.alloc(length), 0, length, size - length);
  const lines = buffer
    .toString()
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/^\s+at /.test(line));
  const message = lines.findLast((line) => /^\w*Error\b/.test(line)) ?? lines.at(-1);
  return sanitizeSwarmMemberError({ message })?.message;
}

async function stateDirectory() {
  const data = applicationDataDirectory();
  const installed = installedRuntime();
  // Mirror defaultWorkbenchBase without importing migration code and the Host into the TUI.
  const hash = createHash('sha256')
    .update(process.platform === 'win32' ? root.toLowerCase() : root)
    .digest('hex');
  const base = installed
    ? installedDataDirectory()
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

function expectedRuntime(options: ConnectionOptions) {
  const entry = options.workbenchScript ?? process.env.CROSSNODE_WORKBENCH_ENTRY;
  if (!entry) return runtimeIdentity(root);
  const dir = path.dirname(path.resolve(entry));
  const base = path.basename(dir) === 'scripts' ? path.dirname(dir)
    : path.basename(dir) === 'native' ? path.resolve(dir, '../..') : dir;
  // Standalone launchers need not belong to a Crossnode runtime.
  if (!existsSync(path.join(base, 'runtime-manifest.json')) && !existsSync(path.join(base, 'package.json')))
    return null;
  return runtimeIdentity(base);
}

async function probe(
  record: DaemonEndpointRecord,
  expected: RuntimeIdentity | null,
  signal?: AbortSignal,
): Promise<DaemonStatus> {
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
  const version = status.version ?? record.runtime_version ?? null;
  const buildId = status.build_id ?? record.build_id ?? null;
  const runtimeRoot = status.runtime_root ?? record.runtime_root ?? null;
  // Older hosts omit some fields. Only compare values they actually published.
  const runtimeMismatch = expected && !sameRuntime(expected, {
    version: version ?? expected.version,
    build_id: buildId ?? expected.build_id,
    runtime_root: runtimeRoot ?? expected.runtime_root,
  }) ? {
    expectedVersion: expected.version, actualVersion: version,
    expectedBuildId: expected.build_id, actualBuildId: buildId,
    expectedRuntimeRoot: expected.runtime_root, actualRuntimeRoot: runtimeRoot,
    reason: [
      version && version !== expected.version && '版本',
      buildId && buildId !== expected.build_id && '构建',
      runtimeRoot && runtimeRoot !== expected.runtime_root && '运行目录',
    ].filter(Boolean).join('、') + '不一致',
  } : null;
  return {
    origin: record.endpoint,
    pid: record.pid,
    headless: status.mode === 'headless' && record.mode === 'headless',
    activeClients: status.active_clients ?? status.active_ws_clients,
    hasActiveWork: status.active_work,
    version,
    buildId,
    runtimeRoot,
    canStopIdle: status.can_stop_idle === true,
    runtimeMismatch,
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
  const expected = expectedRuntime(options);
  const status = await probe(record, expected, options.signal).catch(() => null);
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
    pollStatus: () => probe(record, expected, options.signal),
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

async function stopIdleHost(connection: DaemonConnection, state: string, signal?: AbortSignal) {
  const { origin, tuiToken } = connection.endpoint;
  const timeout = AbortSignal.timeout(5000);
  const response = await fetch(origin + '/api/v1/tui/stop-idle', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tuiToken, 'X-Crossnode-Control': '1' },
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => null);
  signal?.throwIfAborted();
  // The Host rechecks activity atomically. A new client may have won the race.
  if (!response?.ok || !(await response.json().catch(() => null))?.stopping) return false;
  const lock = path.join(state, 'workbench-runtime', 'host.lock');
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    await delay(50, undefined, { signal });
    // Windows releases an exclusive handle but leaves the lock file on disk.
    try {
      const handle = await open(lock, 'r');
      await handle.close();
      if (process.platform === 'win32') return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return true;
      if (process.platform !== 'win32' || (code !== 'EBUSY' && code !== 'EACCES')) throw error;
    }
    const current = await readDaemonEndpoint(state);
    if (current && current.token !== tuiToken) return true;
  }
  throw new Error('旧 Host 尚未释放锁，请稍后重试。');
}

export async function ensureDaemonConnection(
  options: ConnectionOptions = {},
): Promise<DaemonConnection> {
  options.onPhase?.('connecting');
  const existing = await discover(options);
  if (existing) {
    const { status } = existing;
    if (!status.runtimeMismatch || !status.headless || status.activeClients !== 0 ||
        status.hasActiveWork !== false || !status.canStopIdle) return existing;
  }
  options.signal?.throwIfAborted();
  const installed = installedRuntime();
  const packagedTree = existsSync(path.join(root, 'runtime-manifest.json'));
  const candidates = ['scripts/workbench.ts', 'runtime/scripts/workbench.ts'];
  if (packagedTree) candidates.unshift('dist/native/workbench-host.mjs');
  const script =
    options.workbenchScript ??
    process.env.CROSSNODE_WORKBENCH_ENTRY ??
    candidates.map((file) => path.join(root, file)).find((file) => existsSync(file));
  if (!script || !existsSync(script)) {
    if (existing) return existing;
    throw new Error('找不到 CrossNode Host，请设置 CROSSNODE_WORKBENCH_ENTRY。');
  }
  const env = { ...process.env };
  if (installed) {
    env.CROSSNODE_PACKAGED = '1';
    env.CROSSNODE_INSTALLED_DATA = installedDataDirectory();
    for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_INSPECT_RESUME_ON_START', 'V8_FLAGS'])
      delete env[key];
  }
  const args = [
    path.resolve(script),
    '--headless-daemon',
    '--idle-exit-ms',
    String(options.idleExitMs ?? 30000),
  ];
  if (options.stateDir || options.configPath) {
    const configPath = options.configPath ?? path.resolve(options.stateDir!, '..', 'host.json');
    await configuredState({ ...options, configPath });
    args.push('--config', path.resolve(configPath));
  }
  // Resolve the replacement script and configuration before asking the old Host to exit.
  if (existing) {
    if (!(await stopIdleHost(existing, await configuredState(options), options.signal))) return existing;
    existing.close();
    const replacement = await discover(options);
    if (replacement) return replacement;
  }
  options.onPhase?.('spawning_daemon');
  const log = await startupLog().catch(() => undefined);
  try {
    const child = spawn(process.execPath, args, {
      cwd: packagedTree ? root : undefined,
      detached: true,
      stdio: ['ignore', 'ignore', log?.fd ?? 'ignore'],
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
      if (exited) {
        const detail = log && (await startupDetail(log).catch(() => undefined));
        throw new Error(
          'CrossNode Host 启动后退出 (' +
            exited +
            ')，请检查 ' +
            script +
            ' 和 Host 配置。' +
            (detail ? '\n' + detail : ''),
        );
      }
    }
    throw new Error(
      '15 秒内未能连接 CrossNode Host，请检查 Host 启动日志和状态目录 ' +
        (await configuredState(options)),
    );
  } finally {
    await log?.close();
  }
}

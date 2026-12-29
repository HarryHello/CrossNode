import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Host, readConfig } from '../packages/p0-host/src/host.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { CrossnodeError } from '../packages/contracts/src/index.ts';
import { runtimeIdentity, sameRuntime, type RuntimeIdentity, readDaemonEndpoint, isPidAlive, writeDaemonEndpoint, removeOwnedDaemonEndpoint } from '../packages/workbench/daemon-endpoint.ts';
import { WorkbenchServer } from '../packages/workbench/server.ts';
import { BetaActivationGate } from '../packages/workbench/beta-activation-gate.ts';
import { resolveDefaultWorkbenchConfig } from './workbench-storage.ts';
import { installedWorkbenchBase, resolveInstalledWorkbenchConfig } from './installed-workbench-storage.ts';
import { openLinuxOwnerWindow, sanitizeOwnerWindowError } from '../packages/coordinator/src/linux-owner-window.ts';
import { assertInstalledUpdateComplete } from './installed-update-state.ts';
import { assertUpdateSchemaCompatible } from '../packages/coordinator/src/update-coordinator.ts';
import { NativeBrowserRuntime } from '../packages/coordinator/src/native-browser-runtime.ts';
import { NativeDesktopTransport } from '../packages/coordinator/src/native-desktop-transport.ts';
import { NativeUpdateControl } from '../packages/coordinator/src/native-update-control.ts';
import { ApplicationConnectionLease } from '../packages/connection-service/src/application.ts';
import { type HostLock, acquireDesktopLock, acquireHostLock } from '../packages/p0-host/src/lock.ts';
import {
  closeProtectedArchive,
  getProtectedArchive,
  isProtectedRuntime,
} from '../packages/platform/src/protected-runtime.ts';

// On supported desktop platforms the shell owns this child and its pipes, never
// the pre-existing headless daemon. Attach when the daemon is idle or can be
// replaced after an explicit authenticated stop; never take over a busy Host.
async function attachDesktop(stateDir: string, runtime: RuntimeIdentity) {
  const record = await readDaemonEndpoint(stateDir);
  if (!record || record.mode !== 'headless' || !isPidAlive(record.pid)) return false;
  // Windows holds host.lock through an exclusive native handle, so reading it can
  // fail with EBUSY/EACCES. The authenticated status response is authoritative there.
  if (process.platform !== 'win32') {
    try {
      const lock = JSON.parse(await fs.readFile(path.join(stateDir, 'workbench-runtime', 'host.lock'), 'utf8'));
      if (lock.pid !== record.pid) return false;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'EBUSY' || code === 'EACCES') return false;
      throw error;
    }
  }
  const headers = { Authorization: 'Bearer ' + record.token, 'X-Crossnode-Control': '1' };
  const request = async (route: string, method: string) => {
    const result = await fetch(record.endpoint + '/api/v1/tui/' + route, {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) throw new Error('Desktop attach ' + route + ' failed: HTTP ' + result.status);
    return result.json();
  };
  const status = await request('status', 'GET');
  if (status.pid !== record.pid || status.mode !== record.mode || status.endpoint !== record.endpoint)
    return false;

  if (!sameRuntime(runtime, status) ||
      !sameRuntime(runtime, { ...record, version: record.runtime_version })) {
    const mismatch = '后台 Host PID ' + record.pid + ' 与桌面版版本或构建不一致（' +
      (status.version ?? '旧版') + ' / ' + runtime.version + '）。';
    const busy = new Error(mismatch + '仍有客户端或任务，或无法确认空闲。请结束任务并关闭旧客户端后重试。');
    if (status.active_clients !== 0 || status.active_work !== false) throw busy;
    if (status.can_stop_idle === true) {
      await request('stop-idle', 'POST').catch(() => { throw busy; });
    } else {
      // Legacy Hosts have no atomic stop-idle API. Never signal an arbitrary
      // PID taken from a stale endpoint, or a manually started workbench.
      // Windows never invokes /bin/ps and has no POSIX signal safe fallback.
      if (status.can_stop_idle !== undefined || process.platform === 'win32') throw busy;
      const owner = await promisify(execFile)('/bin/ps',
        ['-ww', '-p', String(record.pid), '-o', 'uid=,command='], { timeout: 2000 })
        .then(({ stdout }) => stdout.trim(), () => '');
      if (Number(owner.split(/\s+/)[0]) !== process.getuid?.() ||
          !/\/(?:workbench-host\.mjs|workbench\.ts) --headless-daemon(?:\s|$)/.test(owner)) throw busy;
      const latest = await request('status', 'GET');
      if (latest.pid !== record.pid || latest.mode !== 'headless' || latest.endpoint !== record.endpoint ||
          latest.active_clients !== 0 || latest.active_work !== false) throw busy;
      process.kill(record.pid, 'SIGTERM');
    }
    const deadline = performance.now() + 5000;
    const lockFile = path.join(stateDir, 'workbench-runtime', 'host.lock');
    const lockGone = async () => {
      if (process.platform === 'win32') {
        // Windows releases the exclusive OS handle but may leave host.lock on disk;
        // being able to open it again (or ENOENT) proves the old Host let go.
        try {
          const handle = await fs.open(lockFile, 'r');
          await handle.close();
          return true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') return true;
          if (code === 'EBUSY' || code === 'EACCES') return false;
          throw error;
        }
      }
      try { await fs.stat(lockFile); return false; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        throw error;
      }
    };
    while (performance.now() < deadline) {
      if (await lockGone()) return false;
      await delay(50);
    }
    throw new Error(mismatch + '旧 Host 尚未释放锁，请稍后重试。');
  }

  // Hold a client connection across WebView loads and observe daemon shutdown.
  const socket = new WebSocket(record.endpoint.replace('http:', 'ws:') + '/api/v1/ws', {
    headers, handshakeTimeout: 5000,
  });
  const detach = () => {
    process.stdin.pause();
    socket.terminate();
  };
  try {
    await once(socket, 'open');
    socket.on('error', detach);
    socket.once('close', () => process.stdin.pause());
    const { code, launch_url } = await request('launch-code', 'POST');
    if (socket.readyState !== WebSocket.OPEN || typeof code !== 'string' || !/^[\w-]+$/.test(code) ||
        launch_url !== record.endpoint + '/launch/' + code)
      throw new Error('Invalid desktop attachment response.');
    process.stdin.once('end', detach).once('error', detach);
    process.stdout.once('error', detach);
    process.stdin.setEncoding('utf8');
    let input = '';
    process.stdin.on('data', chunk => {
      input += chunk;
      const lines = input.split('\n');
      input = lines.pop()!;
      if (lines.some(line => line.trim() === 'shutdown')) detach();
    });
    console.log(JSON.stringify({ desktop_launch: launch_url }));
    return true;
  } catch (error) {
    detach();
    throw error;
  }
}

async function main() {
const startupEntry = performance.now();
const nodeBootMs = Math.round(process.uptime() * 1000);
const root = fileURLToPath(new URL('..', import.meta.url));
const runtime = runtimeIdentity(root);
const installed = process.env.CROSSNODE_PACKAGED === '1';
const browser = process.platform === 'linux' && process.argv.includes('--browser');
if (installed && process.platform === 'linux' && !process.env.CROSSNODE_INSTALLED_DATA)
  process.env.CROSSNODE_INSTALLED_DATA = installedWorkbenchBase();
await assertInstalledUpdateComplete();
// Installed components share a stable service identity, independent of source checkouts.
if (installed && process.env.CROSSNODE_INSTALLED_DATA)
  process.env.CROSSNODE_SERVICE_DIR = path.join(process.env.CROSSNODE_INSTALLED_DATA, 'service');
const configIndex = process.argv.indexOf('--config');
let configPath = process.argv[configIndex + 1];
if (configIndex < 0) {
  configPath = installed
    ? await resolveInstalledWorkbenchConfig({ dataRoot: process.env.CROSSNODE_INSTALLED_DATA, installRoot: root })
    : await resolveDefaultWorkbenchConfig(root);
}
const config = await readConfig(path.resolve(configPath));
await assertUpdateSchemaCompatible(config.state_dir);
const configReady = performance.now();
// The application stays exclusive even when its initial project is closed.
// Project Host locks still belong to the individual open/close lifecycle.
const applicationState = path.join(config.state_dir, 'workbench-runtime');
await fs.mkdir(applicationState, { recursive: true, mode: 0o700 });
const desktop = !browser && process.argv.includes('--desktop');
const daemon = !browser && !desktop && process.argv.includes('--headless-daemon');
const idleIndex = process.argv.indexOf('--idle-exit-ms');
const idleExitMs = idleIndex < 0 ? 30_000 : Number(process.argv[idleIndex + 1]);
if (daemon && (!Number.isFinite(idleExitMs) || idleExitMs < 0))
  throw new Error('--idle-exit-ms requires a non-negative duration.');
const mode = desktop ? 'desktop' : 'headless';
let applicationLock: HostLock;
try {
  applicationLock = await (desktop ? acquireDesktopLock(applicationState) : acquireHostLock(applicationState));
} catch (error) {
  if (!desktop || isProtectedRuntime() ||
      !['darwin', 'linux', 'win32'].includes(process.platform) ||
      !(error instanceof CrossnodeError) || error.code !== 'BUSY') throw error;
  if (await attachDesktop(config.state_dir, runtime)) return;
  applicationLock = await acquireDesktopLock(applicationState);
}
const appLockReady = performance.now();
let host: Host;
try { host = await Host.open(config); }
catch (error) { await applicationLock.close(); throw error; }
const hostOpenReady = performance.now();
const agentEndpoint = await host.listen();
const hostListenReady = performance.now();
// Owner-selected preview assets let the desktop shell display an independent
// frontend without copying it over the original project's source or build.
const previewAssets = process.env.CROSSNODE_WORKBENCH_ASSETS;
const protectedArchive =
  !previewAssets && isProtectedRuntime() ? await getProtectedArchive() : undefined;
let startedBackgroundWork = false;
let applicationLease: ApplicationConnectionLease | undefined;
let serverRef: WorkbenchServer | undefined;
const startPostActivationServices = () => {
  if (startedBackgroundWork || !serverRef) return;
  startedBackgroundWork = true;
  void serverRef.backend.nodes.startRecovery();
  if (desktop || browser) {
    applicationLease = new ApplicationConnectionLease(undefined, (signal) =>
      serverRef!.backend.connectionAuthentication.restore(undefined, signal),
    ).start();
  }
  void serverRef.backend.mobile?.restore();
};
const activationGate = protectedArchive
  ? BetaActivationGate.createFromProtectedRuntime({
      appVersion: protectedArchive.version,
      dataRoot: process.env.CROSSNODE_INSTALLED_DATA,
      stateDir: config.state_dir,
      onUnlocked: () => startPostActivationServices(),
    })
  : undefined;
const server = new WorkbenchServer(
  host,
  { mode, runtime, stopIdleDaemon: daemon ? () => { void stop(); } : undefined, ...(previewAssets
    ? { assetsRoot: path.resolve(previewAssets) }
    : protectedArchive
      ? { protectedArchive, ...(activationGate ? { activationGate } : {}) }
      : installed
        ? { assetsRoot: path.join(root, 'dist/workbench') }
        : {}) },
);
serverRef = server;
// Only the matching desktop shell speaks this private protocol. No public CDP port.
const nativeTransport = desktop && process.platform === 'win32' && process.env.CROSSNODE_NATIVE_BROWSER === 'webview2-v1'
  ? new NativeDesktopTransport({ send: (frame) => { process.stdout.write(JSON.stringify(frame) + '\n'); } })
  : undefined;
const nativeBrowsers = nativeTransport && new NativeBrowserRuntime(nativeTransport);
if (nativeBrowsers) {
  server.backend.browsers.setNativeRuntime(nativeBrowsers);
  nativeTransport.subscribe(({ event }) => {
    if (event === 'ready' && nativeBrowsers.ownerProfiles)
      void server.backend.taskBrowsers.cleanupRetiredProfiles().catch(() => {});
    if (event === 'disconnected') server.backend.browsers.setNativeRuntime(undefined);
  });
}
const backendReady = performance.now();
// Stable per-storage loopback port lets WebView2 keep HTTP disk cache and V8
// bytecode cache across launches, falling back transparently to port 0 if busy.
const preferredPort =
  configIndex < 0
    ? 49152 +
      (createHash('sha256')
        .update('crossnode-workbench-port:' + path.resolve(config.state_dir))
        .digest()
        .readUInt16BE(0) %
        10000)
    : undefined;
const launch = await server.listen(preferredPort ? { preferredPort } : {});
let idleTimer: ReturnType<typeof setInterval> | undefined;
const actualPort = Number(new URL(launch.endpoint).port);
const serverListenReady = performance.now();
// Saved server logins restore task transports even when no bridge is registered.
// Agent requests also join preparation if they arrive before this sweep finishes.
if (!activationGate || activationGate.isUnlocked()) {
  startPostActivationServices();
}
if (!host.closed) await fs.writeFile(
  path.join(host.config.state_dir, 'ready.json'),
  JSON.stringify({
    endpoint: agentEndpoint,
    node_id: host.config.node_id,
    protocol_version: '0.1',
  }),
  { mode: 0o600 },
);
else await fs.unlink(path.join(host.config.state_dir, 'ready.json')).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
});
const launchFile = path.join(host.config.state_dir, 'workbench-launch.json');
await fs.writeFile(launchFile, JSON.stringify(launch), { mode: 0o600 });
if (desktop)
  console.log(JSON.stringify({ desktop_launch: launch.launch_url }));
else
  console.log(
    JSON.stringify({
      status: 'ready',
      endpoint: launch.endpoint,
      launch_file: launchFile,
      workspace: host.files.root,
    }),
  );
console.error(
  JSON.stringify({
    lifecycle: 'startup',
    node_boot_ms: nodeBootMs,
    config_ms: Math.round(configReady - startupEntry),
    app_lock_ms: Math.round(appLockReady - configReady),
    host_open_ms: Math.round(hostOpenReady - appLockReady),
    host_listen_ms: Math.round(hostListenReady - hostOpenReady),
    backend_new_ms: Math.round(backendReady - hostListenReady),
    server_listen_ms: Math.round(serverListenReady - backendReady),
    launch_files_ms: Math.round(performance.now() - serverListenReady),
    total_ms: Math.round(process.uptime() * 1000),
    grants: host.config.grants.length,
    compile_cache: Boolean(process.env.NODE_COMPILE_CACHE),
    port: actualPort,
    preferred_port_hit: preferredPort !== undefined && actualPort === preferredPort,
  }),
);
let stopping: Promise<void> | undefined;
let ownerWindow: Awaited<ReturnType<typeof openLinuxOwnerWindow>> | undefined;
let shutdownStarted: number | undefined;
function shutdownStage(stage: string, phase: string) {
  if (shutdownStarted === undefined) return;
  console.error(JSON.stringify({
    lifecycle: 'shutdown', stage, phase,
    elapsed_ms: Math.round(performance.now() - shutdownStarted),
  }));
}
async function shutdownStep<T>(stage: string, operation: () => Promise<T>): Promise<T> {
  shutdownStage(stage, 'begin');
  try { return await operation(); }
  finally { shutdownStage(stage, 'end'); }
}
server.backend.onShutdownStage = shutdownStage;
function stop(): Promise<void> {
  return (stopping ??= (async () => {
    clearInterval(idleTimer);
    shutdownStarted = performance.now();
    // Leave this unref'ed after cleanup to cover leaked handles as well as
    // a stalled shutdown step. It never prolongs a normal exit.
    setTimeout(() => {
      console.error(JSON.stringify({ lifecycle: 'shutdown', stage: 'forced_exit',
        elapsed_ms: Math.round(performance.now() - shutdownStarted!),
        resources: process.getActiveResourcesInfo() }));
      process.exit(1);
    }, 10_000).unref();
    shutdownStage('request', 'begin');
    // Cancelling recovery precedes backend teardown; the Host remains available
    // until application-bound bridge workers and owned backend work have stopped.
    const results = await Promise.allSettled([
      shutdownStep('daemon.remove', () => removeOwnedDaemonEndpoint(config.state_dir, process.pid, server.getTuiToken())),
      shutdownStep('mobile.close', async () => server.backend.mobile?.close()),
      ...(ownerWindow ? [shutdownStep('owner.close', () => ownerWindow!.close())] : []),
    ]);
    results.push(...(await Promise.allSettled([
      shutdownStep('application.release', async () => applicationLease?.close()),
      shutdownStep('workbench.close', () => server.close()),
    ])));
    if (nativeBrowsers) results.push(...await Promise.allSettled([shutdownStep('browser.dispose', () => nativeBrowsers.dispose())]));
    nativeTransport?.dispose();
    results.push(...(await Promise.allSettled([shutdownStep('host.close', () => host.close())])));
    await closeProtectedArchive();
    await Promise.all(
      ['ready.json', 'workbench-launch.json'].map((name) =>
        fs.unlink(path.join(host.config.state_dir, name)).catch(() => {}),
      ),
    );
    results.push(...(await Promise.allSettled([shutdownStep('application.lock', () => applicationLock.close())])));
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length) {
      process.exitCode = 1;
      console.error(
        JSON.stringify({
          shutdown: 'incomplete',
          errors: failures.map((result) => String((result as PromiseRejectedResult).reason)),
        }),
      );
    }
    process.stdin.pause();
    if (process.connected) process.disconnect();
    shutdownStage('cleanup', 'end');
    const resourceSummary = () => process.getActiveResourcesInfo().reduce<Record<string, number>>((counts, kind) => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return counts;
    }, {});
    const checkExit = setTimeout(() => {
      console.error(JSON.stringify({lifecycle: 'shutdown', stage: 'still_running', resources: resourceSummary(), elapsed_ms: Math.round(performance.now() - shutdownStarted!)}));
    }, 500);
    checkExit.unref();
    process.once('exit', () => shutdownStage('process.exit', 'end'));
  })());
}
try {
  await writeDaemonEndpoint(config.state_dir, {
    version: 1, pid: process.pid, mode, endpoint: launch.endpoint,
    runtime_version: runtime.version, build_id: runtime.build_id, runtime_root: runtime.runtime_root,
    active_clients: server.activeClientCount(), active_work: server.hasActiveWork(),
    token: server.getTuiToken(), started_at: new Date().toISOString(),
  });
} catch (error) {
  await stop();
  throw error;
}
if (daemon) {
  server.idleDurationMs();
  idleTimer = setInterval(() => {
    if (server.idleDurationMs() > idleExitMs) void stop();
  }, 5000);
}
process.once('SIGINT', () => void stop());
void applicationLock.lost?.then(() => void stop());
process.once('SIGTERM', () => void stop());
if (browser) process.once('SIGHUP', () => void stop());
process.on('message', (m) => {
  if ((m as { type?: string })?.type === 'shutdown') void stop();
});
if (browser && !process.argv.includes('--no-open')) {
  try {
    ownerWindow = await openLinuxOwnerWindow(launch.launch_url, () => void stop());
    if (stopping) await ownerWindow.close();
  } catch (error) {
    const detail = sanitizeOwnerWindowError(error, launch.launch_url);
    console.error(
      `Cannot open the isolated Owner window${detail ? `: ${detail}` : '.'} ` +
        'Install Chromium, set CROSSNODE_BROWSER_EXECUTABLE, set CROSSNODE_LINUX_BROWSER_NO_SANDBOX=1 on hardened/container kernels, or use --browser --no-open.',
    );
    process.exitCode = 1;
    await stop();
  }
}
if (desktop) {
  // Native CDP replies share the private parent pipe with shutdown control.
  // Never interpret a protocol message, or a partial line, as a close request.
  let input = '';
  const updates = new NativeUpdateControl({ updates: server.backend.updates, installed,
    closing: () => !!stopping,
    send: frame => {
      try { if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(frame) + '\n'); }
      catch { void stop(); }
    },
  });
  const invalidInput = () => {
    console.error('Invalid desktop control frame; closing the owned Host.');
    process.exitCode = 1;
    void stop();
  };
  process.stdout.on('error', () => {
    void stop();
  });
  process.stdin.on('error', () => {
    void stop();
  });
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    input += chunk;
    if (Buffer.byteLength(input, 'utf8') > 16 * 1024 * 1024) { input = ''; invalidInput(); return; }
    let boundary: number;
    while ((boundary = input.indexOf('\n')) >= 0) {
      const line = input.slice(0, boundary).replace(/\r$/, '');
      input = input.slice(boundary + 1);
      if (line === 'shutdown') { void stop(); continue; }
      if (!line) continue;
      try {
        const frame: unknown = JSON.parse(line);
        if (frame && typeof frame === 'object' && (frame as { native_browser?: unknown }).native_browser === 1) {
          nativeTransport?.receive(frame);
          continue;
        }
        if (!updates.handle(frame)) invalidInput();
      } catch { invalidInput(); }
    }
  });
  process.stdin.resume();
  process.stdin.once('end', () => {
    nativeTransport?.dispose('Desktop parent pipe closed.');
    void stop();
  });
}
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

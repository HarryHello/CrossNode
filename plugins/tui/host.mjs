import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PATH_STATE_FILE = 'path-state.json';

export function detectWorkbenchEntry() {
  const fromEnv = process.env.CROSSNODE_WORKBENCH_ENTRY?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const script = process.argv[1];
  if (
    script &&
    /(?:^|[\\/])(?:workbench-host\.mjs|workbench\.ts)$/.test(script) &&
    existsSync(script)
  )
    return path.resolve(script);
  return null;
}

export function detectRuntimeLocator(cn) {
  const pluginDir = cn.dir;
  return {
    nodePath: process.execPath,
    packaged: process.env.CROSSNODE_PACKAGED === '1',
    installedData: process.env.CROSSNODE_INSTALLED_DATA || null,
    workbenchEntry: detectWorkbenchEntry(),
    pluginDir,
    pluginId: cn.id ?? 'tui',
    pluginVersion: cn.manifest?.version ?? null,
    crossnodePath: path.join(pluginDir, 'crossnode.mjs'),
    updatedAt: new Date().toISOString(),
  };
}

async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

export async function writeRuntimeLocator(cn) {
  const locator = detectRuntimeLocator(cn);
  await fs.mkdir(cn.dataDir, { recursive: true });
  await writeJsonAtomic(path.join(cn.dataDir, 'runtime-locator.json'), locator);
  // Keep a mirror beside crossnode.mjs so direct plugin-folder invocations work
  // even when PATH shims were not generated yet. Best effort only.
  try {
    await fs.writeFile(
      path.join(locator.pluginDir, '.runtime-locator.json'),
      JSON.stringify(locator, null, 2) + '\n',
    );
  } catch {
    /* Plugin folders may be mounted read-only; the PATH wrapper carries env vars instead. */
  }
  return locator;
}

/* ---------- PATH wrappers (self-contained, Windows/macOS/Linux) ---------- */

const quoteSh = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
const cmdQuote = (value) => '"' + String(value).replaceAll('%', '%%') + '"';
const cmdSet = (name, value) => `set "${name}=${String(value).replaceAll('%', '%%')}"`;

export function wrapperTarget(locator) {
  return {
    nodePath: locator.nodePath,
    cliPath: locator.crossnodePath,
    pluginDir: locator.pluginDir,
    packaged: locator.packaged ? '1' : '',
    installedData: locator.installedData ?? '',
    workbenchEntry: locator.workbenchEntry ?? '',
  };
}

export function wrapperText(win, target) {
  const meta = JSON.stringify(target);
  if (win) {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      'REM Managed by CrossNode TUI plugin',
      'REM Target ' + meta.replaceAll('%', '%%'),
      ...(target.packaged ? [cmdSet('CROSSNODE_PACKAGED', target.packaged)] : []),
      ...(target.installedData ? [cmdSet('CROSSNODE_INSTALLED_DATA', target.installedData)] : []),
      ...(target.workbenchEntry ? [cmdSet('CROSSNODE_WORKBENCH_ENTRY', target.workbenchEntry)] : []),
      cmdQuote(target.nodePath) + ' ' + cmdQuote(target.cliPath) + ' %*',
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    '# Managed by CrossNode TUI plugin',
    '# Target ' + meta,
    ...(target.packaged ? ['export CROSSNODE_PACKAGED=' + quoteSh(target.packaged)] : []),
    ...(target.installedData
      ? ['export CROSSNODE_INSTALLED_DATA=' + quoteSh(target.installedData)]
      : []),
    ...(target.workbenchEntry
      ? ['export CROSSNODE_WORKBENCH_ENTRY=' + quoteSh(target.workbenchEntry)]
      : []),
    'exec ' + quoteSh(target.nodePath) + ' ' + quoteSh(target.cliPath) + ' "$@"',
    '',
  ].join('\n');
}

function ownedTarget(win, text) {
  const meta = text.match(/^(?:REM|#) Target (.+)$/m)?.[1];
  if (!meta) return null;
  try {
    const target = JSON.parse(win ? meta.replaceAll('%%', '%') : meta);
    return wrapperText(win, target) === text ? target : null;
  } catch {
    return null;
  }
}

const BLOCK_START = '# >>> CrossNode PATH >>>';
const BLOCK_END = '# <<< CrossNode PATH <<<';
const POSIX_BLOCK = [
  BLOCK_START,
  'case ":${PATH}:" in',
  '  *:"$HOME/.local/bin":*) ;;',
  '  *) export PATH="$HOME/.local/bin:$PATH" ;;',
  'esac',
  BLOCK_END,
  '',
].join('\n');
const SEPARATED_BLOCK = '\n' + POSIX_BLOCK.replace(BLOCK_START, BLOCK_START + ' (added newline)');
const FISH_BLOCK = [
  BLOCK_START,
  'contains -- "$HOME/.local/bin" $PATH; or set -gx PATH "$HOME/.local/bin" $PATH',
  BLOCK_END,
  '',
].join('\n');

function platformPaths() {
  const platform = process.platform;
  const home = os.homedir();
  if (platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    const dir = path.win32.join(local, 'Crossnode', 'bin');
    return { win: true, platform, home, dir, shim: path.win32.join(dir, 'crossnode.cmd') };
  }
  const dir = path.join(home, '.local', 'bin');
  return { win: false, platform, home, dir, shim: path.join(dir, 'crossnode') };
}

async function profileFiles(home, env, win) {
  if (win) return { shell: 'powershell', files: [] };
  const shellName = path.basename(env.SHELL ?? '');
  if (shellName === 'zsh')
    return {
      shell: 'zsh',
      files: [path.join(env.ZDOTDIR || home, '.zshrc')],
    };
  if (shellName === 'fish')
    return {
      shell: 'fish',
      files: [
        path.join(
          env.XDG_CONFIG_HOME || path.join(home, '.config'),
          'fish/conf.d/crossnode.fish',
        ),
      ],
    };
  if (shellName === 'bash') {
    for (const name of ['.bash_profile', '.bash_login', '.profile']) {
      if (name === '.profile' || existsSync(path.join(home, name)))
        return { shell: 'bash', files: [path.join(home, '.bashrc'), path.join(home, name)] };
    }
  }
  return { shell: 'posix', files: [path.join(home, '.profile')] };
}

async function statFile(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function readConfigs(home, env, win) {
  const profiles = await profileFiles(home, env, win);
  const fish = profiles.shell === 'fish';
  const configs = await Promise.all(
    profiles.files.map(async (file) => {
      const entry = await statFile(file);
      if (entry && !entry.isFile())
        return { file, original: '', managed: false, conflict: true, block: '' };
      const original = entry ? await fs.readFile(file, 'utf8') : '';
      const standard = original.startsWith(POSIX_BLOCK) || original.includes('\n' + POSIX_BLOCK);
      const separated = original.includes(SEPARATED_BLOCK);
      const managed = fish ? original === FISH_BLOCK : standard || separated;
      const block = fish
        ? FISH_BLOCK
        : separated || (!managed && original && !original.endsWith('\n'))
          ? SEPARATED_BLOCK
          : POSIX_BLOCK;
      const conflict = fish
        ? !!entry && (!managed || !entry.isFile())
        : !managed && (original.includes(BLOCK_START) || original.includes(BLOCK_END));
      return { file, original, managed, conflict, block };
    }),
  );
  return { profiles, fish, configs };
}

const powershellPath = () =>
  path.win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );

async function powershell(script, data = '') {
  const { stdout } = await execFileAsync(
    powershellPath(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $user = [Microsoft.Win32.Registry]::CurrentUser
    $key = if ($env:CROSSNODE_PATH_DATA) { $user.CreateSubKey('Environment') } else { $user.OpenSubKey('Environment') }
    $raw = if ($key) { $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
    $kind = if ($null -eq $raw) { 'ExpandString' } else { $key.GetValueKind('Path').ToString() }
    ${script}
  `,
    ],
    { windowsHide: true, env: { ...process.env, CROSSNODE_PATH_DATA: data } },
  );
  return stdout;
}

async function readWindowsPath() {
  const raw = await powershell('@{value=[string]$raw;kind=$kind} | ConvertTo-Json -Compress');
  return JSON.parse(raw);
}

async function writeWindowsPath(next, previous) {
  await powershell(
    String.raw`
      $data = $env:CROSSNODE_PATH_DATA | ConvertFrom-Json
      if ([string]$raw -cne $data.previous.value -or $kind -ne $data.previous.kind) { throw 'PATH changed, retry' }
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class EnvironmentChange {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr w, string l, uint flags, uint timeout, out UIntPtr result);
}
'@
      $key.SetValue('Path', $data.next.value, [Microsoft.Win32.RegistryValueKind]$data.next.kind)
      $key.Close()
      $result = [UIntPtr]::Zero
      [void][EnvironmentChange]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
    `,
    JSON.stringify({ next, previous }),
  );
}

function sameWindowsEntry(item, dir) {
  return (
    path.win32.normalize(String(item).replace(/^"|"$/g, '')).replace(/\\$/, '').toLowerCase() ===
    path.win32.normalize(dir).replace(/\\$/, '').toLowerCase()
  );
}

async function readPathState(cn) {
  try {
    return JSON.parse(await fs.readFile(path.join(cn.dataDir, PATH_STATE_FILE), 'utf8'));
  } catch {
    return {};
  }
}

async function manualCommands(locator) {
  const psQuote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
  const cmdParts = [];
  const psParts = [];
  const posixParts = [];
  if (locator.packaged) {
    cmdParts.push(cmdSet('CROSSNODE_PACKAGED', '1'));
    psParts.push("$env:CROSSNODE_PACKAGED='1'");
    posixParts.push('CROSSNODE_PACKAGED=1');
  }
  if (locator.installedData) {
    cmdParts.push(cmdSet('CROSSNODE_INSTALLED_DATA', locator.installedData));
    psParts.push('$env:CROSSNODE_INSTALLED_DATA=' + psQuote(locator.installedData));
    posixParts.push('CROSSNODE_INSTALLED_DATA=' + quoteSh(locator.installedData));
  }
  if (locator.workbenchEntry) {
    cmdParts.push(cmdSet('CROSSNODE_WORKBENCH_ENTRY', locator.workbenchEntry));
    psParts.push('$env:CROSSNODE_WORKBENCH_ENTRY=' + psQuote(locator.workbenchEntry));
    posixParts.push('CROSSNODE_WORKBENCH_ENTRY=' + quoteSh(locator.workbenchEntry));
  }
  cmdParts.push(cmdQuote(locator.nodePath) + ' ' + cmdQuote(locator.crossnodePath));
  psParts.push('& ' + psQuote(locator.nodePath) + ' ' + psQuote(locator.crossnodePath));
  posixParts.push(quoteSh(locator.nodePath) + ' ' + quoteSh(locator.crossnodePath));
  return {
    windows_cmd: cmdParts.join(' && '),
    windows_powershell: psParts.join('; '),
    posix: posixParts.join(' '),
  };
}

async function inspect(cn, locator) {
  const { win, platform, home, dir, shim } = platformPaths();
  const env = process.env;
  const expected = wrapperTarget(locator);
  const info = await statFile(shim);
  const text = info?.isFile() ? await fs.readFile(shim, 'utf8') : '';
  const target = info ? ownedTarget(win, text) : null;
  const current =
    !!target &&
    target.nodePath === expected.nodePath &&
    target.cliPath === expected.cliPath &&
    target.packaged === expected.packaged &&
    target.installedData === expected.installedData &&
    target.workbenchEntry === expected.workbenchEntry &&
    (win || ((await fs.stat(shim)).mode & 0o111) !== 0);
  let raw = null;
  let profiles = { shell: win ? 'powershell' : 'posix', files: [] };
  let fish = false;
  let configs = [];
  let configured = false;
  let registryError = '';
  if (win) {
    try {
      raw = await readWindowsPath();
      const entries = raw.value ? raw.value.split(';') : [];
      configured = entries.some((item) => sameWindowsEntry(item, dir));
    } catch (error) {
      registryError = error instanceof Error ? error.message : String(error);
    }
  } else {
    ({ profiles, fish, configs } = await readConfigs(home, env, win));
    configured = configs.length > 0 && configs.every((config) => config.managed);
  }
  const processDirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const pathInProcess =
    processDirs.some((item) =>
      win
        ? sameWindowsEntry(item, dir)
        : path.normalize(item).replace(/\/$/, '') === path.normalize(dir).replace(/\/$/, ''),
    );
  const conflict =
    (!!info && !target) ||
    configs.some((config) => config.conflict) ||
    (win && !!registryError);
  const runtimeAvailable =
    existsSync(locator.crossnodePath) && existsSync(path.join(locator.pluginDir, 'crossnode-tui.mjs'));
  const state = await readPathState(cn);
  const status = {
    platform,
    command_name: 'crossnode',
    plugin: {
      id: locator.pluginId,
      version: locator.pluginVersion,
      dir: locator.pluginDir,
    },
    runtime: locator,
    runtime_available: runtimeAvailable,
    wrapper_dir: dir,
    wrapper_path: shim,
    wrapper_exists: !!info,
    wrapper_managed: !!target,
    wrapper_points_to_current: current,
    path_configured: configured,
    path_in_process_env: pathInProcess,
    added_path: !!state.addedPath,
    shell_kind: profiles.shell,
    profile_files: [...profiles.files],
    managed_profile_files: configs.filter((config) => config.managed).map((config) => config.file),
    conflict,
    manual_command: win
      ? `& '${locator.nodePath.replaceAll("'", "''")}' '${locator.crossnodePath.replaceAll("'", "''")}'`
      : quoteSh(locator.nodePath) + ' ' + quoteSh(locator.crossnodePath),
    manual_commands: await manualCommands(locator),
    runtime_locator_path: path.join(cn.dataDir, 'runtime-locator.json'),
    error_message: conflict
      ? win && registryError
        ? '读取用户 PATH 失败：' + registryError
        : '检测到不是由本插件管理的 crossnode 命令或 shell 配置，未修改。'
      : !runtimeAvailable
        ? '插件目录里缺少 crossnode.mjs 或 crossnode-tui.mjs。'
        : null,
  };
  return { status, expected, info, text, target, win, raw, profiles, fish, configs, state, dir, shim };
}

async function writeWrapper(shim, content, win) {
  await fs.mkdir(path.dirname(shim), { recursive: true });
  const temp = shim + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, content, { mode: 0o755 });
    if (!win) await fs.chmod(temp, 0o755);
    await fs.rename(temp, shim);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

export async function pathStatus(cn, locator) {
  return (await inspect(cn, locator)).status;
}

export async function installPath(cn, locator) {
  const snapshot = await inspect(cn, locator);
  const { status, expected, win, raw, fish, configs, state, dir, shim } = snapshot;
  if (status.conflict || !status.runtime_available) {
    return { action: 'install', changed: false, requires_new_shell: false, status };
  }
  let changed = false;
  const next = wrapperText(win, expected);
  if (next !== snapshot.text || !status.wrapper_points_to_current) {
    await writeWrapper(shim, next, win);
    changed = true;
  }
  if (win) {
    const entries = raw?.value ? raw.value.split(';') : [];
    const already = entries.some((item) => sameWindowsEntry(item, dir));
    if (!already && raw) {
      entries.push(dir);
      await writeWindowsPath({ ...raw, value: entries.join(';') }, raw);
      changed = true;
    }
    if (already !== state.addedPath) {
      await writeJsonAtomic(path.join(cn.dataDir, PATH_STATE_FILE), {
        addedPath: !!state.addedPath || !already,
      });
    }
  } else {
    for (const config of configs) {
      if (config.managed) continue;
      if (fish) {
        await fs.mkdir(path.dirname(config.file), { recursive: true });
        await fs.writeFile(config.file, config.block, { flag: 'wx', mode: 0o600 });
      } else {
        await fs.mkdir(path.dirname(config.file), { recursive: true });
        await fs.appendFile(config.file, config.block, { flag: 'a', mode: 0o600 });
      }
      changed = true;
    }
  }
  return {
    action: 'install',
    changed,
    requires_new_shell: changed,
    status: changed ? await pathStatus(cn, locator) : status,
  };
}

export async function removePath(cn, locator) {
  const snapshot = await inspect(cn, locator);
  const { status, win, raw, fish, configs, state, dir, shim } = snapshot;
  if (win && status.conflict) {
    return { action: 'remove', changed: false, requires_new_shell: false, status };
  }
  let changed = false;
  if (snapshot.target) {
    await fs.unlink(shim);
    changed = true;
  }
  if (win) {
    if (state.addedPath && raw) {
      const entries = (raw.value ? raw.value.split(';') : []).filter(
        (item) => !sameWindowsEntry(item, dir),
      );
      await writeWindowsPath({ ...raw, value: entries.join(';') }, raw);
      changed = true;
    }
    if (state.addedPath) {
      await fs.rm(path.join(cn.dataDir, PATH_STATE_FILE), { force: true }).catch(() => {});
    }
  } else {
    for (const config of configs) {
      if (!config.managed) continue;
      if (fish) {
        await fs.unlink(config.file);
      } else if (config.original.includes(SEPARATED_BLOCK)) {
        await fs.writeFile(config.file, config.original.replace(SEPARATED_BLOCK, ''));
      } else {
        await fs.writeFile(config.file, config.original.replace(POSIX_BLOCK, ''));
      }
      changed = true;
    }
  }
  return {
    action: 'remove',
    changed,
    requires_new_shell: changed,
    status: changed ? await pathStatus(cn, locator) : status,
  };
}

export default async function (cn) {
  const locator = await writeRuntimeLocator(cn);
  cn.handle('status', () => pathStatus(cn, locator));
  cn.handle('install_path', () => installPath(cn, locator));
  cn.handle('remove_path', () => removePath(cn, locator));
}

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { TerminalPathStatus, TerminalPathActionResult } from '../client/src/types.ts';

type PathValue = { value: string; kind: 'String' | 'ExpandString' };
interface Registry {
  read(): Promise<PathValue>;
  write(next: PathValue, previous: PathValue): Promise<void>;
}

const powershell = async (script: string, data = '') => {
  const exe = path.win32.join(
    process.env.SystemRoot!,
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  const { stdout } = await promisify(execFile)(
    exe,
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
};

const windowsRegistry: Registry = {
  async read() {
    return JSON.parse(
      await powershell('@{value=[string]$raw;kind=$kind} | ConvertTo-Json -Compress'),
    );
  },
  async write(next, previous) {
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
      $key.SetValue('Path', $data.next.value, [Microsoft.Win32.RegistryValueKind]$kind)
      $key.Close()
      $result = [UIntPtr]::Zero
      [void][EnvironmentChange]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
    `,
      JSON.stringify({ next, previous }),
    );
  },
};

type Options = {
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  node?: string;
  root?: string;
  registry?: Registry;
};

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const cmdQuote = (value: string) => '"' + value.replaceAll('%', '%%') + '"';
type Target = { node: string; cli: string; addedPath: boolean };

function wrapper(win: boolean, target: Target) {
  const { node, cli } = target;
  const meta = JSON.stringify(target);
  return win
    ? [
        '@echo off',
        'setlocal DisableDelayedExpansion',
        'REM Managed by CrossNode',
        'REM Target ' + meta.replaceAll('%', '%%'),
        cmdQuote(node) + ' ' + cmdQuote(cli) + ' %*',
        '',
      ].join('\r\n')
    : [
        '#!/bin/sh',
        '# Managed by CrossNode',
        '# Target ' + meta,
        'exec ' + quote(node) + ' ' + quote(cli) + ' "$@"',
        '',
      ].join('\n');
}

function owned(win: boolean, text: string): Target | null {
  const meta = text.match(/^(?:REM|#) Target (.+)$/m)?.[1];
  if (!meta) return null;
  try {
    const target = JSON.parse(win ? meta.replaceAll('%%', '%') : meta);
    return wrapper(win, target) === text ? target : null;
  } catch {
    return null;
  }
}

async function stat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function available(file: string, executable = false) {
  try {
    if (executable) await fs.access(file, fs.constants.X_OK);
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

async function writeAtomic(file: string, text: string, mode: number, replace: boolean) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID();
  try {
    await fs.writeFile(temp, text, { flag: 'wx', mode });
    await fs.chmod(temp, mode);
    if (replace) await fs.rename(temp, file);
    else await fs.link(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

const start = '# >>> CrossNode PATH >>>';
const end = '# <<< CrossNode PATH <<<';
const posixBlock = [
  start,
  'case ":${PATH}:" in',
  '  *:"$HOME/.local/bin":*) ;;',
  '  *) export PATH="$HOME/.local/bin:$PATH" ;;',
  'esac',
  end,
  '',
].join('\n');
// Record when the initial newline belongs to us so removal restores the original EOF.
const separatedBlock = '\n' + posixBlock.replace(start, start + ' (added newline)');
const fishBlock = [
  start,
  'contains -- "$HOME/.local/bin" $PATH; or set -gx PATH "$HOME/.local/bin" $PATH',
  end,
  '',
].join('\n');

async function profiles(home: string, env: NodeJS.ProcessEnv, win: boolean) {
  if (win) return { shell: 'powershell', files: [] } as const;
  const shell = path.basename(env.SHELL ?? '');
  const local = (name: string) => path.join(home, name);
  if (shell === 'zsh') return { shell, files: [path.join(env.ZDOTDIR || home, '.zshrc')] } as const;
  if (shell === 'fish')
    return {
      shell,
      files: [path.join(env.XDG_CONFIG_HOME || local('.config'), 'fish/conf.d/crossnode.fish')],
    } as const;
  if (shell === 'bash') {
    for (const name of ['.bash_profile', '.bash_login', '.profile']) {
      if (name === '.profile' || (await available(local(name))))
        return { shell, files: [local('.bashrc'), local(name)] } as const;
    }
  }
  return { shell: 'posix', files: [local('.profile')] } as const;
}

export class TerminalPathService {
  private readonly options: Options;
  private pending = Promise.resolve();

  constructor(options: Options = {}) {
    this.options = options;
  }

  async status(): Promise<TerminalPathStatus> {
    return (await this.inspect()).status;
  }

  mutate(action: TerminalPathActionResult['action']): Promise<TerminalPathActionResult> {
    const result = this.pending.then(() => this.apply(action));
    this.pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async inspect() {
    const {
      home = homedir(),
      platform = process.platform,
      env = process.env,
      node = process.execPath,
      registry = windowsRegistry,
    } = this.options;
    const win = platform === 'win32';
    const installed = await available(path.join(path.dirname(node), 'runtime-manifest.json'));
    const root =
      this.options.root ??
      (installed ? path.dirname(node) : path.resolve(import.meta.dirname, '../..'));
    const cli = path.join(root, 'bin/crossnode.mjs');
    const bundle = path.join(root, 'dist/tui/crossnode-tui.mjs');
    const runtime =
      (await available(node, !win)) && (await available(cli)) && (await available(bundle));
    const dir = win
      ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData/Local'), 'Crossnode/bin')
      : path.join(home, '.local/bin');
    const shim = path.join(dir, win ? 'crossnode.cmd' : 'crossnode');
    const info = await stat(shim);
    const text = info?.isFile() ? await fs.readFile(shim, 'utf8') : '';
    const target = owned(win, text);
    const current =
      target?.node === node && target.cli === cli && (win || (await available(shim, true)));
    const { shell, files } = await profiles(home, env, win);
    const fish = shell === 'fish';
    const configs = await Promise.all(
      files.map(async (file) => {
        const entry = await stat(file);
        if (entry && !(await available(file)))
          return { file, original: '', managed: false, conflict: true, block: '' };
        const original = entry
          ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
              await fs.readFile(file),
            )
          : '';
        const standard = original.startsWith(posixBlock) || original.includes('\n' + posixBlock);
        const separated = original.includes(separatedBlock);
        const managed = fish ? original === fishBlock : standard || separated;
        const block = fish
          ? fishBlock
          : separated || (!managed && original && !original.endsWith('\n'))
            ? separatedBlock
            : posixBlock;
        const conflict = fish
          ? !!entry && (!managed || !entry.isFile())
          : !managed && (original.includes(start) || original.includes(end));
        return { file, original, managed, conflict, block };
      }),
    );
    const raw = win ? await registry.read() : null;
    const entries = raw?.value ? raw.value.split(';') : [];
    const expand = (item: string) =>
      item.replace(
        /%([^%]+)%/g,
        (token, name: string) =>
          env[Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase()) ?? ''] ??
          token,
      );
    const same = (item: string) =>
      win
        ? path.win32.normalize(item.replace(/^"|"$/g, '')).replace(/\\$/, '').toLowerCase() ===
          path.win32.normalize(dir).toLowerCase()
        : path.normalize(item).replace(/\/$/, '') === dir;
    const matches = (item: string) => same(raw?.kind === 'ExpandString' ? expand(item) : item);
    const configured = win ? entries.some(matches) : configs.every((c) => c.managed);
    const dirs = (env.PATH ?? '').split(win ? ';' : ':').filter(Boolean);
    const extensions = win ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
    let hit: string | null = null;
    for (const folder of dirs) {
      for (const ext of extensions) {
        const file = path.join(folder, 'crossnode' + ext.toLowerCase());
        if (await available(file, !win)) {
          hit = file;
          break;
        }
      }
      if (hit) break;
    }
    const conflict = (!!info && !target) || configs.some((c) => c.conflict);
    const status: TerminalPathStatus = {
      platform: platform === 'darwin' || platform === 'linux' || win ? platform : 'other',
      state: conflict
        ? 'conflict'
        : !runtime
          ? 'runtime_unavailable'
          : !target
            ? 'not_installed'
            : !current
              ? 'outdated'
              : !configured
                ? 'needs_path_update'
                : 'installed',
      command_name: 'crossnode',
      runtime_available: runtime,
      runtime_mode: installed ? 'installed' : 'development',
      node_path: node,
      cli_entry_path: cli,
      tui_bundle_path: bundle,
      shim_dir: dir,
      shim_path: shim,
      shim_exists: !!info,
      shim_managed: !!target,
      shim_points_to_current: current,
      existing_target_node_path: target?.node ?? null,
      existing_target_cli_path: target?.cli ?? null,
      path_configured: configured,
      path_in_process_env: dirs.some(same),
      host_path_first_hit: hit,
      shadowed_by_other: !!hit && (win ? hit.toLowerCase() !== shim.toLowerCase() : hit !== shim),
      shell_kind: shell,
      profile_files: [...files],
      managed_profile_files: configs.filter((c) => c.managed).map((c) => c.file),
      manual_command: win
        ? "& '" + node.replaceAll("'", "''") + "' '" + cli.replaceAll("'", "''") + "'"
        : quote(node) + ' ' + quote(cli),
      verify_command: win ? 'Get-Command crossnode -All' : 'type -a crossnode',
      error_message: conflict
        ? 'Existing command or shell configuration has local changes.'
        : !runtime
          ? 'CrossNode CLI or TUI bundle is unavailable.'
          : null,
    };
    return { status, configs, fish, registry, raw, entries, target, text, win };
  }

  private async apply(
    action: TerminalPathActionResult['action'],
  ): Promise<TerminalPathActionResult> {
    const { status, configs, fish, registry, raw, entries, target, text, win } =
      await this.inspect();
    const install = action === 'install';
    if (status.state === 'conflict' || (install && !status.runtime_available)) {
      return { action, changed: false, requires_new_shell: false, status };
    }
    let changed = false;
    if (install) {
      const next = wrapper(win, {
        node: status.node_path,
        cli: status.cli_entry_path,
        addedPath: win && (!status.path_configured || !!target?.addedPath),
      });
      if (next !== text || !status.shim_points_to_current) {
        await writeAtomic(status.shim_path, next, 0o755, !!target);
        changed = true;
      }
    }
    const addedIndex = target?.addedPath ? entries.indexOf(status.shim_dir) : -1;
    if (raw && (install ? !status.path_configured : addedIndex >= 0)) {
      if (install) entries.push(status.shim_dir);
      else entries.splice(addedIndex, 1);
      await registry.write({ ...raw, value: entries.join(';') }, raw);
      changed = true;
    }
    for (const { file, original, managed, block } of configs) {
      if (install === managed) continue;
      if (fish && !install) await fs.unlink(file);
      else if (install) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.appendFile(file, block, { flag: fish ? 'wx' : 'a', mode: 0o600 });
      } else {
        const separator = block === separatedBlock && !original.endsWith(block) ? '\n' : '';
        await fs.writeFile(file, original.replace(block, separator));
      }
      changed = true;
    }
    if (!install && target) {
      await fs.unlink(status.shim_path);
      changed = true;
    }
    return {
      action,
      changed,
      requires_new_shell: changed,
      status: changed ? await this.status() : status,
    };
  }
}

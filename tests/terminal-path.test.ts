import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { TerminalPathService } from '../packages/workbench/terminal-path.ts';

async function fixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "cn path '%test%-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = path.join(home, 'runtime');
  const bundle = path.join(root, 'dist/tui/crossnode-tui.mjs');
  await fs.mkdir(path.dirname(bundle), { recursive: true });
  await fs.mkdir(path.join(root, 'bin'));
  await fs.writeFile(bundle, '');
  await fs.writeFile(
    path.join(root, 'bin/crossnode.mjs'),
    'console.log(JSON.stringify([process.cwd(), ...process.argv.slice(2)]))',
  );
  return { home, root, bundle };
}

for (const shell of ['zsh', 'bash', 'fish', 'sh']) {
  test(shell + ' installs and removes only the managed command and shell block', async (t) => {
    const { home, root } = await fixture(t);
    const env = { SHELL: '/bin/' + shell, ZDOTDIR: path.join(home, '.dot'), PATH: '' };
    await fs.writeFile(path.join(home, '.bash_login'), '# mine\n');
    const service = new TerminalPathService({ home, root, env, platform: 'linux' });
    const before = await service.status();
    assert.equal(before.state, 'not_installed');
    const names =
      shell === 'bash'
        ? ['.bashrc', '.bash_login']
        : shell === 'zsh'
          ? ['.dot/.zshrc']
          : shell === 'fish'
            ? ['.config/fish/conf.d/crossnode.fish']
            : ['.profile'];
    assert.deepEqual(
      before.profile_files,
      names.map((name) => path.join(home, name)),
    );
    const first = await service.mutate('install');
    assert.equal(first.status.state, 'installed');
    assert.equal(first.requires_new_shell, true);
    assert.equal((await service.mutate('install')).changed, false);
    const shim = before.shim_path;
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(shim)).mode & 0o777, 0o755);
      const args = ["it's me", '$PWD && echo hi'];
      const out = await promisify(execFile)(shim, args, { cwd: home });
      assert.deepEqual(JSON.parse(out.stdout), [await fs.realpath(home), ...args]);
      if (shell === 'bash') {
        const result = await promisify(execFile)(
          '/bin/bash',
          ['-c', '. ~/.bashrc; . ~/.bash_login; echo "$PATH"'],
          { env: { HOME: home, PATH: '/bin' } },
        );
        assert.equal(result.stdout.trim(), first.status.shim_dir + ':/bin');
      }
    }
    assert.equal((await service.mutate('remove')).status.state, 'not_installed');
    assert.equal((await service.mutate('remove')).changed, false);
    assert.equal(await fs.readFile(path.join(home, '.bash_login'), 'utf8'), '# mine\n');
    for (const file of before.profile_files) {
      if (shell === 'fish') await assert.rejects(fs.stat(file), { code: 'ENOENT' });
      else assert.doesNotMatch(await fs.readFile(file, 'utf8'), /CrossNode/);
    }
  });
}

test('foreign, edited and symlink commands are never overwritten or deleted', async (t) => {
  const { home, root } = await fixture(t);
  const service = new TerminalPathService({ home, root, env: {}, platform: 'darwin' });
  const { shim_path: shim } = (await service.mutate('install')).status;
  await fs.appendFile(shim, '# edit');
  for (const kind of ['edited', 'foreign', 'link']) {
    if (kind === 'foreign') await fs.writeFile(shim, '# personal file');
    if (kind === 'link') {
      if (process.platform === 'win32') continue;
      await fs.unlink(shim);
      await fs.symlink(path.join(root, 'bin/crossnode.mjs'), shim);
    }
    const before = await fs.readFile(shim, 'utf8');
    for (const action of ['install', 'remove'] as const) {
      const result = await service.mutate(action);
      assert.equal(result.status.state, 'conflict');
      assert.equal(result.changed, false);
      assert.equal(await fs.readFile(shim, 'utf8'), before);
    }
  }
});

test('detect missing bundle, migrate an old runtime and diagnose shadowing', async (t) => {
  const { home, root, bundle } = await fixture(t);
  const env = { PATH: '', SHELL: '/bin/zsh' };
  const service = new TerminalPathService({ home, root, platform: 'darwin', env });
  await fs.unlink(bundle);
  assert.equal((await service.mutate('install')).status.state, 'runtime_unavailable');
  await fs.writeFile(bundle, '');
  const { status } = await service.mutate('install');
  await fs.unlink(status.profile_files[0]);
  assert.equal((await service.status()).state, 'needs_path_update');
  const moved = root + ' 2';
  await fs.rename(root, moved);
  const next = new TerminalPathService({ home, root: moved, platform: 'darwin', env });
  assert.equal((await next.status()).state, 'outdated');
  const first = path.join(home, 'crossnode');
  await fs.writeFile(first, '#!/bin/sh', { mode: 0o755 });
  env.PATH = home + ':' + status.shim_dir;
  const result = await next.mutate('install');
  assert.equal(result.status.state, 'installed');
  assert.equal(result.status.existing_target_cli_path, path.join(moved, 'bin/crossnode.mjs'));
  // POSIX ':' PATH delimiter cannot split Windows drive-letter paths like C:\...
  if (process.platform !== 'win32') {
    assert.equal(result.status.path_in_process_env, true);
    assert.equal(result.status.host_path_first_hit, first);
    assert.equal(result.status.shadowed_by_other, true);
  }
});

for (const kind of ['ExpandString', 'String'] as const) {
  test('Windows preserves ' + kind + ' and removes only the added entry', async (t) => {
    const { home, root } = await fixture(t);
    const env = { LOCALAPPDATA: home, PATH: '' };
    const original = { kind, value: '%USERPROFILE%\\Tools;C:\\bin;;D:\\other' };
    let raw = original;
    const registry = {
      read: async () => raw,
      write: async (next: typeof original) => {
        raw = next;
      },
    };
    const service = new TerminalPathService({ home, root, platform: 'win32', env, registry });
    const { status } = await service.mutate('install');
    assert.equal(status.state, 'installed');
    const cmd = await fs.readFile(status.shim_path, 'utf8');
    assert.match(cmd, /@echo off\r\nsetlocal DisableDelayedExpansion\r\nREM Managed by CrossNode/);
    assert.match(cmd, /%%test%%.*crossnode\.mjs" %\*\r\n$/);
    assert.deepEqual(raw, { kind, value: original.value + ';' + status.shim_dir });
    assert.equal((await service.mutate('install')).changed, false);
    await service.mutate('remove');
    assert.deepEqual(raw, original);
    const existing =
      kind === 'ExpandString' ? '%localappdata%\\Crossnode\\bin' : status.shim_dir.toUpperCase();
    await service.mutate('install');
    raw = { kind, value: [raw.value, existing, status.shim_dir].join(';') };
    await service.mutate('remove');
    assert.deepEqual(raw, { kind, value: [original.value, existing, status.shim_dir].join(';') });

    raw = { kind, value: existing };
    await service.mutate('install');
    await service.mutate('remove');
    assert.deepEqual(raw, { kind, value: existing });
  });
}

test('installed runtime is resolved from node and respects local profile edits', async (t) => {
  const { home, root } = await fixture(t);
  const node = path.join(root, 'node');
  await fs.writeFile(node, '', { mode: 0o755 });
  await fs.writeFile(path.join(root, 'runtime-manifest.json'), '{}');
  const service = new TerminalPathService({
    node,
    home,
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
  });
  const profile = path.join(home, '.zshrc');
  await fs.writeFile(profile, '# personal');
  const { status } = await service.mutate('install');
  assert.equal(status.runtime_mode, 'installed');
  assert.equal(status.state, 'installed');
  assert.equal(status.cli_entry_path, path.join(root, 'bin/crossnode.mjs'));
  await service.mutate('remove');
  assert.equal(await fs.readFile(profile, 'utf8'), '# personal');
  await service.mutate('install');
  const edited = (await fs.readFile(profile, 'utf8')).replace('export PATH', 'export CUSTOM');
  await fs.writeFile(profile, edited);
  assert.equal((await service.mutate('remove')).status.state, 'conflict');
  assert.equal(await fs.readFile(profile, 'utf8'), edited);
});

test('removal keeps the newline before user settings appended after installation', async (t) => {
  const { home, root } = await fixture(t);
  const service = new TerminalPathService({
    home,
    root,
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
  });
  const profile = path.join(home, '.zshrc');
  await fs.writeFile(profile, '# comment');
  await service.mutate('install');
  await fs.appendFile(profile, 'export FOO=1\n');
  await service.mutate('remove');
  assert.equal(await fs.readFile(profile, 'utf8'), '# comment\nexport FOO=1\n');
});

test('an existing fish snippet is never replaced', async (t) => {
  const { home, root } = await fixture(t);
  const service = new TerminalPathService({
    home,
    root,
    platform: 'linux',
    env: { SHELL: '/bin/fish' },
  });
  const [file] = (await service.status()).profile_files;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '# custom');
  assert.equal((await service.mutate('install')).status.state, 'conflict');
  assert.equal((await service.mutate('remove')).changed, false);
  assert.equal(await fs.readFile(file, 'utf8'), '# custom');
});

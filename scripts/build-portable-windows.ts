import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { buildInstalledRuntime, sourceRoot, run } from './build-installed-runtime.ts';
import { validateReleaseVersions, validateRuntime } from './validate-release.ts';

function portableTauriConfig(version: string) {
  return {
    version,
    build: { frontendDist: path.join(sourceRoot, 'native/desktop/empty-dist') },
    plugins: { updater: { pubkey: '', requireSignedVersion: true } },
    bundle: {
      active: false,
      icon: ['icons/icon.ico'],
    },
  };
}

function portableReadme(version: string) {
  return [
    `CrossNode ${version} — 内置 TUI 测试版（Windows x64 免安装便携包）`,
    '',
    '一、免安装说明',
    '  本压缩包为便携测试版，无需安装到系统目录，解压到任意英文或中文目录即可直接运行。',
    '  本测试版基于最新上游主干 + 纯内置 TUI 方案构建，不包含其他本地功能改动。',
    '',
    '二、快速体验方式',
    '  1. 直接启动终端工作台（TUI，无需先开桌面版）：',
    '     在 Windows Terminal / PowerShell / CMD 中进入解压目录，执行：',
    '       .\\crossnode.cmd',
    '     也可以直接使用命令行子命令：',
    '       .\\crossnode.cmd --help',
    '       .\\crossnode.cmd status',
    '       .\\crossnode.cmd sessions',
    '',
    '  2. 启动桌面版并与 TUI 协同：',
    '     双击解压目录中的 Crossnode.exe 启动桌面工作台。',
    '     - 桌面版已打开时运行 .\\crossnode.cmd，TUI 会直接复用到同一个后台 Host（共享会话与蜂群状态）。',
    '     - 先运行 .\\crossnode.cmd 启动无头后台，再打开 Crossnode.exe，桌面版会自动接管或附着，无需中断任务。',
    '     - 在桌面版「系统设置 -> 终端」标签页中，可一键将 crossnode 加入用户 PATH，也可随时一键移除。',
    '',
    '三、注意事项',
    '  - 若本机已安装并正在运行正式版 CrossNode，建议先退出正式版再测试本便携包，避免单实例锁冲突。',
    '  - 便携版默认使用标准用户数据目录（%LOCALAPPDATA%\\CrossnodeWorkstation\\installed\\stable），测试完毕直接删除解压目录即可，不会残留安装注册表项。',
    '',
  ].join('\r\n');
}

function portableCmdLauncher() {
  return [
    '@echo off',
    'setlocal',
    'set "CROSSNODE_PACKAGED=1"',
    '"%~dp0runtime\\node.exe" "%~dp0runtime\\bin\\crossnode.mjs" %*',
    '',
  ].join('\r\n');
}

async function zipDirectory(sourceDir: string, zipPath: string) {
  const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `if (Test-Path -LiteralPath ${quote(zipPath)}) { Remove-Item -LiteralPath ${quote(zipPath)} -Force }`,
    `[System.IO.Compression.ZipFile]::CreateFromDirectory(${quote(sourceDir)}, ${quote(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $true, [System.Text.UTF8Encoding]::new($false))`,
  ].join('; ');
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript]);
}

export async function buildPortableWindows(options: { runtime?: string; output?: string } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Windows x64 portable build must run on win32 x64.');
  }
  const release = await validateReleaseVersions();
  const staging = path.join(sourceRoot, '.crossnode', 'portable-builds', randomUUID());
  await fs.mkdir(staging, { recursive: true });
  const runtime = options.runtime
    ? path.resolve(options.runtime)
    : await buildInstalledRuntime(path.join(staging, 'runtime'));
  const checked = await validateRuntime(runtime);
  if (checked.version !== release.version) {
    throw new Error('Staged runtime version does not match release.');
  }

  await run(process.execPath, ['scripts/build-icon.ts']);
  const configPath = path.join(staging, 'tauri.portable.json');
  await fs.writeFile(configPath, JSON.stringify(portableTauriConfig(release.version), null, 2));

  const target = path.join(sourceRoot, '.crossnode', 'portable-target');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CROSSNODE_PACKAGED: '1',
    CROSSNODE_NODE: process.execPath,
    CROSSNODE_UPDATE_PUBKEY: '',
    CROSSNODE_UPDATE_REPOSITORY: release.repository,
    CARGO_TARGET_DIR: target,
    CARGO_BUILD_JOBS: '2',
  };
  delete env.CROSSNODE_PROTECTED;
  delete env.CROSSNODE_PACK_KEY_FILE;
  delete env.CROSSNODE_BETA_EXPIRES_MS;

  await run(
    process.execPath,
    [
      path.join(sourceRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
      'build',
      '--ci',
      '--no-bundle',
      '--config',
      configPath,
      '--target',
      'x86_64-pc-windows-msvc',
      '--',
      '--locked',
    ],
    path.join(sourceRoot, 'native/desktop'),
    env,
  );

  const builtExe = path.join(target, 'x86_64-pc-windows-msvc/release/crossnode-desktop.exe');
  const portableName = `Crossnode-${release.version}-TUI-Builtin-windows-x64-portable`;
  const portableDir = path.join(staging, portableName);
  await fs.mkdir(portableDir, { recursive: true });
  await fs.copyFile(builtExe, path.join(portableDir, 'Crossnode.exe'));
  await fs.cp(runtime, path.join(portableDir, 'runtime'), { recursive: true });
  await fs.writeFile(path.join(portableDir, 'crossnode.cmd'), portableCmdLauncher(), 'utf8');
  await fs.writeFile(path.join(portableDir, 'README-测试说明.txt'), portableReadme(release.version), 'utf8');

  // Smoke-test the portable CLI using the bundled node.exe
  const bundledNode = path.join(portableDir, 'runtime', 'node.exe');
  const bundledCli = path.join(portableDir, 'runtime', 'bin', 'crossnode.mjs');
  const smokeEnv = { ...process.env, CROSSNODE_PACKAGED: '1' };
  await run(bundledNode, [bundledCli, '--version'], portableDir, smokeEnv);
  await run(bundledNode, [bundledCli, '--help'], portableDir, smokeEnv);
  await run(bundledNode, [bundledCli, 'status'], portableDir, smokeEnv);

  const output = path.resolve(options.output ?? path.join(sourceRoot, 'dist', 'portable-assets'));
  await fs.mkdir(output, { recursive: true });
  const zipName = `${portableName}.zip`;
  const zipPath = path.join(output, zipName);
  await zipDirectory(portableDir, zipPath);

  const zipBytes = await fs.readFile(zipPath);
  const tuiBundlePath = path.join(portableDir, 'runtime', 'dist', 'tui', 'crossnode-tui.mjs');
  const tuiBundleStat = await fs.stat(tuiBundlePath);

  const report = {
    variant: 'tui-builtin',
    version: release.version,
    platform: 'windows-x86_64',
    portable_zip: zipName,
    zip_bytes: zipBytes.length,
    zip_sha256: createHash('sha256').update(zipBytes).digest('hex'),
    tui_bundle_bytes: tuiBundleStat.size,
    runtime: checked,
  };
  await fs.writeFile(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  return output;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const arg = (name: string) => {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : process.argv[index + 1];
  };
  await buildPortableWindows({
    runtime: arg('--runtime'),
    output: arg('--out'),
  });
}

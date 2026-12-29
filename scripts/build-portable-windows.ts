import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildInstalledRuntime,
  copyTree,
  run,
  sourceRoot,
} from './build-installed-runtime.ts';
import { validateReleaseVersions, validateRuntime } from './validate-release.ts';

const execFileAsync = promisify(execFile);
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function portableTuiCmd() {
  return [
    '@echo off',
    'setlocal',
    'set "CROSSNODE_PACKAGED=1"',
    'set "CROSSNODE_WORKBENCH_ENTRY=%~dp0runtime\\dist\\native\\workbench-host.mjs"',
    '"%~dp0runtime\\node.exe" "%~dp0plugins\\tui\\crossnode.mjs" %*',
    '',
  ].join('\r\n');
}

export function portableReadme() {
  return [
    'CrossNode TUI 分层方案测试版（便携版）',
    '',
    '这是一个免安装的测试压缩包，解压后即可运行，不需要把任何文件安装到系统里。',
    '',
    '一、直接使用终端工作台',
    '1. 解压整个压缩包，保持目录结构完整。',
    '2. 打开命令提示符，进入解压后的目录。',
    '3. 运行 crossnode-tui.cmd，即可直接启动终端工作台（使用本目录里的 runtime 和 plugins\\tui）。',
    '',
    '二、启动桌面版',
    '1. 双击目录里的 Crossnode.exe。',
    '2. 桌面版使用本目录里的 runtime，不需要另外安装 Node.js。',
    '',
    '三、在桌面版里体验分层插件界面',
    '1. 打开桌面版后，进入「设置 → 插件 → 已安装」。',
    '2. 填入或选择本目录里的 plugins\\tui 文件夹路径，安装并启用。',
    '3. 顶栏会出现终端图标，左侧栏会新增「终端工作台」页面。',
    '',
    '注意事项',
    '- 仅用于测试，请保留完整目录，不要只复制单个可执行文件。',
    '- 如果本机已经运行了正式版 Crossnode，建议先退出正式版，避免状态目录和端口冲突。',
    '- 本包只包含上游最新版核心运行时与分层 TUI 插件，不包含其他本地修改。',
    '',
  ].join('\r\n');
}

async function directoryBytes(directory: string, relative = '') {
  let bytes = 0;
  let files = 0;
  for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      const nested = await directoryBytes(directory, rel);
      bytes += nested.bytes;
      files += nested.files;
    } else if (entry.isFile()) {
      bytes += (await fs.stat(path.join(directory, rel))).size;
      files++;
    }
  }
  return { bytes, files };
}

async function fileReport(file: string) {
  const bytes = await fs.readFile(file);
  return { file: path.basename(file), bytes: bytes.length, sha256: sha256(bytes) };
}

function powershellExe() {
  return path.win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
}

const psQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

async function zipDirectory(sourceDir: string, zipFile: string) {
  await fs.rm(zipFile, { force: true });
  await run(
    powershellExe(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory(${psQuote(sourceDir)}, ${psQuote(zipFile)})`,
    ],
    sourceRoot,
  );
}

export interface PortableWindowsOptions {
  output?: string;
  runtime?: string;
  useBuild?: string;
}

export async function buildPortableWindows(options: PortableWindowsOptions = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Windows x64 portable builds can only run on win32 x64.');
  if (process.env.CROSSNODE_PROTECTED === '1')
    throw new Error('The layered preview portable package uses the unprotected M0 runtime.');
  const release = await validateReleaseVersions();
  const outDir = path.resolve(
    options.output ?? path.join(sourceRoot, 'dist/portable-assets'),
  );
  await fs.mkdir(outDir, { recursive: true });
  const staging = path.join(sourceRoot, '.crossnode/portable-builds', randomUUID());
  await fs.mkdir(staging, { recursive: true });

  try {
    let runtime = options.runtime ? path.resolve(options.runtime) : '';
    if (runtime) {
      const manifest = JSON.parse(
        await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8'),
      );
      if (manifest.platform !== 'windows-x86_64')
        throw new Error('The supplied runtime is not a windows-x86_64 runtime.');
    } else {
      runtime = await buildInstalledRuntime(path.join(staging, 'runtime'), {
        useBuild: options.useBuild,
        protected: false,
      });
    }
    const checked = await validateRuntime(runtime);
    if (checked.protected)
      throw new Error('The layered preview portable package must use the unprotected M0 runtime.');
    if (checked.version !== release.version)
      throw new Error(
        `Runtime version ${checked.version} does not match release version ${release.version}.`,
      );
    const manifest = JSON.parse(
      await fs.readFile(path.join(runtime, 'runtime-manifest.json'), 'utf8'),
    );
    if (manifest.platform !== 'windows-x86_64')
      throw new Error('Runtime platform mismatch: expected windows-x86_64.');

    await run(process.execPath, [path.join(sourceRoot, 'scripts/build-icon.ts')], sourceRoot);
    const icon = path.join(sourceRoot, 'native/desktop/icons/icon.ico');
    if (!(await fs.stat(icon).then(() => true, () => false)))
      throw new Error('Windows icon was not generated.');
    const configPath = path.join(staging, 'tauri.portable.json');
    await fs.writeFile(
      configPath,
      JSON.stringify(
        {
          version: release.version,
          build: { frontendDist: path.join(sourceRoot, 'native/desktop/empty-dist') },
          plugins: { updater: { pubkey: '', requireSignedVersion: true } },
          bundle: { active: false, icon: [icon] },
        },
        null,
        2,
      ),
    );
    const cargoTarget = path.join(sourceRoot, '.crossnode/portable-target');
    const buildEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CROSSNODE_PACKAGED: '1',
      CROSSNODE_NODE: process.execPath,
      CROSSNODE_UPDATE_PUBKEY: '',
      CARGO_TARGET_DIR: cargoTarget,
    };
    for (const key of Object.keys(buildEnv)) {
      if (
        key.startsWith('TAURI_SIGNING_') ||
        [
          'CROSSNODE_PROTECTED',
          'CROSSNODE_PACK_KEY_FILE',
          'CROSSNODE_BETA_EXPIRES_MS',
          'CROSSNODE_BETA_WATERMARK',
          'CROSSNODE_BETA_LICENSE_PUBKEY',
          'CROSSNODE_BETA_ACTIVATION_URL',
        ].includes(key)
      )
        delete buildEnv[key];
    }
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
      buildEnv,
    );
    const executableCandidates = [
      path.join(cargoTarget, 'x86_64-pc-windows-msvc/release/crossnode-desktop.exe'),
      path.join(cargoTarget, 'x86_64-pc-windows-msvc/release/Crossnode.exe'),
      path.join(cargoTarget, 'release/crossnode-desktop.exe'),
      path.join(cargoTarget, 'release/Crossnode.exe'),
    ];
    let executable = '';
    for (const candidate of executableCandidates) {
      if (await fs.stat(candidate).then((stat) => stat.isFile(), () => false)) {
        executable = candidate;
        break;
      }
    }
    if (!executable) throw new Error('Tauri did not produce crossnode-desktop.exe.');

    const portableName = 'Crossnode-TUI-Layered-portable';
    const portableDir = path.join(outDir, portableName);
    await fs.rm(portableDir, { recursive: true, force: true });
    await fs.mkdir(portableDir, { recursive: true });
    await fs.copyFile(executable, path.join(portableDir, 'Crossnode.exe'));
    await copyTree(runtime, path.join(portableDir, 'runtime'));
    const pluginSource = path.join(sourceRoot, 'plugins/tui');
    const pluginAccept = (relative: string) => relative !== '.runtime-locator.json';
    await copyTree(pluginSource, path.join(portableDir, 'plugins/tui'), pluginAccept);
    await fs.writeFile(path.join(portableDir, 'crossnode-tui.cmd'), portableTuiCmd(), 'utf8');
    await fs.writeFile(
      path.join(portableDir, 'README-测试说明.txt'),
      portableReadme(),
      'utf8',
    );

    const smokeEnv: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' };
    for (const key of [
      'CROSSNODE_WORKBENCH_ENTRY',
      'CROSSNODE_PACKAGED',
      'CROSSNODE_INSTALLED_DATA',
      'CROSSNODE_SERVICE_DIR',
    ])
      delete smokeEnv[key];
    const nodeExe = path.join(portableDir, 'runtime/node.exe');
    const tuiEntry = path.join(portableDir, 'plugins/tui/crossnode.mjs');
    for (const args of [['--version'], ['--help'], ['status']]) {
      const result = await execFileAsync(nodeExe, [tuiEntry, ...args], {
        cwd: portableDir,
        env: smokeEnv,
        windowsHide: true,
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (args[0] === '--version' && result.stdout.trim() !== release.version)
        throw new Error(
          `Portable TUI version mismatch: ${JSON.stringify(result.stdout.trim())}`,
        );
      if (args[0] === '--help' && !result.stdout.includes('CrossNode'))
        throw new Error('Portable TUI help output is missing.');
    }

    const portableZip = path.join(outDir, 'Crossnode-TUI-Layered-windows-x64-portable.zip');
    await zipDirectory(portableDir, portableZip);
    const pluginStage = path.join(staging, 'plugin-only');
    await fs.mkdir(path.join(pluginStage, 'plugins'), { recursive: true });
    await copyTree(pluginSource, path.join(pluginStage, 'plugins/tui'), pluginAccept);
    const pluginZip = path.join(outDir, 'Crossnode-TUI-Plugin-only.zip');
    await zipDirectory(pluginStage, pluginZip);

    const runtimeFiles = await directoryBytes(runtime);
    const pluginFiles = await directoryBytes(pluginSource);
    const pluginManifest = JSON.parse(
      await fs.readFile(path.join(pluginSource, 'plugin.json'), 'utf8'),
    );
    const manifestBytes = await fs.readFile(path.join(runtime, 'runtime-manifest.json'));
    const report = {
      schema_version: 1,
      variant: 'layered-portable',
      version: release.version,
      platform: manifest.platform,
      generated_at: new Date().toISOString(),
      portable_zip: await fileReport(portableZip),
      plugin_only_zip: await fileReport(pluginZip),
      desktop_executable: await fileReport(path.join(portableDir, 'Crossnode.exe')),
      runtime: {
        platform: manifest.platform,
        version: manifest.version,
        node_version: manifest.node_version,
        files: runtimeFiles.files,
        bytes: runtimeFiles.bytes,
        manifest_sha256: sha256(manifestBytes),
      },
      plugin: {
        id: pluginManifest.id,
        version: pluginManifest.version,
        files: pluginFiles.files,
        bytes: pluginFiles.bytes,
      },
    };
    const reportPath = path.join(outDir, 'build-report.json');
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
    return { output: outDir, portableDir, portableZip, pluginZip, reportPath, report };
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const arg = (name: string) => {
    const index = process.argv.indexOf(name);
    return index < 0 ? undefined : process.argv[index + 1];
  };
  const result = await buildPortableWindows({
    output: arg('--out'),
    runtime: arg('--runtime'),
    useBuild: arg('--use-build'),
  });
  console.log(
    JSON.stringify({
      output: result.output,
      portable_zip: result.report.portable_zip,
      plugin_only_zip: result.report.plugin_only_zip,
      build_report: result.reportPath,
    }),
  );
}

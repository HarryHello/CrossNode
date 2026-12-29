#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const exists = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const setEnvIfMissing = (name, value) => {
  if (value && !process.env[name]) process.env[name] = String(value);
};

if (!process.env.CROSSNODE_WORKBENCH_ENTRY) {
  // 1. Portable layout: <root>/plugins/tui + <root>/runtime.
  const portableRuntime = path.resolve(here, '../../runtime');
  const portableManifest = path.join(portableRuntime, 'runtime-manifest.json');
  const portableEntry = path.join(portableRuntime, 'dist/native/workbench-host.mjs');
  if (exists(portableManifest) && exists(portableEntry)) {
    process.env.CROSSNODE_PACKAGED = '1';
    process.env.CROSSNODE_WORKBENCH_ENTRY = portableEntry;
  }
}

if (!process.env.CROSSNODE_WORKBENCH_ENTRY) {
  // 2. Locator written by host.mjs (mirror next to crossnode.mjs or explicit path).
  const locatorFiles = [
    path.join(here, '.runtime-locator.json'),
    process.env.CROSSNODE_TUI_LOCATOR || '',
  ].filter(Boolean);
  for (const file of locatorFiles) {
    const locator = readJson(file);
    if (!locator || typeof locator !== 'object') continue;
    if (locator.packaged) setEnvIfMissing('CROSSNODE_PACKAGED', '1');
    if (locator.installedData) setEnvIfMissing('CROSSNODE_INSTALLED_DATA', locator.installedData);
    if (typeof locator.workbenchEntry === 'string' && exists(locator.workbenchEntry)) {
      setEnvIfMissing('CROSSNODE_WORKBENCH_ENTRY', path.resolve(locator.workbenchEntry));
      break;
    }
  }
}

if (!process.env.CROSSNODE_WORKBENCH_ENTRY) {
  // 3. Existing desktop installation: connect to its running installed Host.
  const home = os.homedir();
  let base;
  if (process.platform === 'win32') {
    base = path.join(
      process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
      'CrossnodeWorkstation',
      'installed',
      'stable',
    );
  } else if (process.platform === 'darwin') {
    base = path.join(
      home,
      'Library',
      'Application Support',
      'CrossnodeWorkstation',
      'installed',
      'stable',
    );
  } else {
    const xdg = process.env.XDG_DATA_HOME;
    const dataHome = xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share');
    base = path.join(dataHome, 'CrossnodeWorkstation', 'installed', 'stable');
  }
  const pointer = readJson(path.join(base, 'installed-config.json'));
  const endpointFiles = [
    ...(typeof pointer?.state_dir === 'string'
      ? [path.join(pointer.state_dir, 'workbench-runtime', 'daemon-endpoint.json')]
      : []),
    path.join(base, 'state', 'workbench-runtime', 'daemon-endpoint.json'),
    path.join(base, 'workbench-runtime', 'daemon-endpoint.json'),
  ];
  const endpointFile = endpointFiles.find(exists);
  if (endpointFile) {
    process.env.CROSSNODE_PACKAGED = '1';
    setEnvIfMissing('CROSSNODE_INSTALLED_DATA', base);
    const endpoint = readJson(endpointFile);
    if (endpoint && typeof endpoint.runtime_root === 'string') {
      const entry = path.join(endpoint.runtime_root, 'dist/native/workbench-host.mjs');
      if (exists(entry)) setEnvIfMissing('CROSSNODE_WORKBENCH_ENTRY', entry);
    }
  }
}

const { main } = await import('./crossnode-tui.mjs');
await main();

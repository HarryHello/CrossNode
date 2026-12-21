import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export function runtimeIdentity(root: string) {
  const runtime_root = realpathSync(root);
  const manifest = path.join(runtime_root, 'runtime-manifest.json');
  const bytes = existsSync(manifest) ? readFileSync(manifest) : null;
  const pkg = path.join(runtime_root, 'package.json');
  const version: string = (bytes && JSON.parse(bytes.toString()).version) ??
    (existsSync(pkg) ? JSON.parse(readFileSync(pkg, 'utf8')).version : 'dev');
  const build_id = bytes ? createHash('sha256').update(bytes).digest('hex') : 'dev';
  return { version, build_id, runtime_root };
}
export type RuntimeIdentity = ReturnType<typeof runtimeIdentity>;

export function sameRuntime(expected: RuntimeIdentity, actual: Partial<RuntimeIdentity>) {
  return actual.version === expected.version && actual.build_id === expected.build_id &&
    actual.runtime_root === expected.runtime_root;
}

export const daemonEndpointSchema = z.object({
  // Keep the discovery protocol version readable by older clients.
  version: z.literal(1),
  runtime_version: z.string().optional(),
  build_id: z.string().optional(),
  runtime_root: z.string().optional(),
  // Publication snapshot only. Always query status before deciding to stop.
  active_clients: z.number().optional(),
  active_work: z.boolean().optional(),
  pid: z.number().int().positive(),
  mode: z.enum(['desktop', 'headless']),
  endpoint: z.string().url().refine((url) => {
    const parsed = URL.parse(url);
    if (!parsed) return false;
    return parsed.hostname === '127.0.0.1' && parsed.protocol === 'http:' && parsed.origin === url;
  }),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  started_at: z.string().datetime(),
});
export type DaemonEndpointRecord = z.infer<typeof daemonEndpointSchema>;

export function daemonEndpointPath(stateDir: string) {
  return path.join(stateDir, 'workbench-runtime', 'daemon-endpoint.json');
}

export async function writeDaemonEndpoint(stateDir: string, record: DaemonEndpointRecord) {
  const data = JSON.stringify(daemonEndpointSchema.parse(record));
  const file = daemonEndpointPath(stateDir);
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await fs.chmod(dir, 0o700);
  const temp = file + '.' + randomUUID();
  try {
    await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

export async function readDaemonEndpoint(stateDir: string): Promise<DaemonEndpointRecord | null> {
  try {
    const raw = await fs.readFile(daemonEndpointPath(stateDir), 'utf8');
    return daemonEndpointSchema.safeParse(JSON.parse(raw)).data ?? null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function isPidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// The application lock is held through both publication and removal.
export async function removeOwnedDaemonEndpoint(stateDir: string, pid: number, token: string) {
  const record = await readDaemonEndpoint(stateDir);
  if (record?.pid === pid && record.token === token)
    await fs.rm(daemonEndpointPath(stateDir), { force: true });
}

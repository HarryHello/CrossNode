import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const daemonEndpointSchema = z.object({
  version: z.literal(1),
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

import { stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fail } from '../../contracts/src/index.ts';

async function identity(file: string) {
  try {
    const s = await stat(file, { bigint: true });
    return [s.dev, s.ino, s.size, s.mtimeNs].join(':');
  } catch {
    // The bounded reader classifies unavailable and optional files.
    return null;
  }
}

/** Retry data reads only, never CLI operations. */
export async function stableConfigRead<T>(
  files: string[],
  read: (lastAttempt: boolean) => Promise<T>,
): Promise<T> {
  for (const wait of [0, 50, 100]) {
    if (wait) await delay(wait);
    const before = await Promise.all(files.map(identity));
    try {
      const value = await read(wait === 100);
      const after = await Promise.all(files.map(identity));
      if (before.every((id, i) => id === after[i])) return value;
    } catch (error) {
      if (wait === 100 || (error as NodeJS.ErrnoException).code !== 'NATIVE_CONFIG_INVALID') throw error;
    }
  }
  fail('NATIVE_CONFIG_UNAVAILABLE', 'Native configuration changed during the read. Retry after saving.');
}

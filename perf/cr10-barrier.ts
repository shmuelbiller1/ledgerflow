/** Optional local-only start barrier for the CR10 synthetic benchmark processes. Never use it in
 * application code. A fresh private directory must be supplied per run; it is not a cross-host or
 * production load-testing coordinator. */
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitForCr10Barrier(name: string, directory = process.env.CR10_BARRIER_DIR, timeoutMs = 60_000): Promise<void> {
  if (!directory) return;
  if (process.env.NODE_ENV !== 'test' || !['report', 'posting', 'import'].includes(name) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('Invalid local benchmark barrier');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // A fresh directory is mandatory for each run. Exclusive creation also catches duplicate participants.
  await writeFile(join(directory, name), '', { flag: 'wx', mode: 0o600 });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = new Set(await readdir(directory));
    if (['report', 'posting', 'import'].every(key => entries.has(key))) return;
    await delay(50);
  }
  throw new Error('Local benchmark barrier timed out');
}

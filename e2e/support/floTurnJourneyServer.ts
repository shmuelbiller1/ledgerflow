import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/** Isolate the real TSX server/DB from Playwright's browser-module transformer. */
export async function floTurnJourneyServer(workspaceId: string, uid = `journey-user-${randomUUID()}`) {
  if (!process.env.LF_TEST_DATABASE_URL) throw new Error('Set LF_TEST_DATABASE_URL to isolated test Postgres.');
  const child = fork(new URL('./floTurnJourneyApp.ts', import.meta.url), [], {
    execArgv: ['--import', 'tsx'], silent: true,
    env: { ...process.env, NODE_ENV: 'test', SYSTEM_SALT: 'test-ledgerflow-salt-32b-deterministic', FLO_TURN_WORKSPACE_ID: workspaceId, FLO_TURN_TEST_UID: uid },
  });
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let sequence = 0, diagnostics = '';
  child.stderr?.on('data', chunk => { diagnostics = (diagnostics + String(chunk)).slice(-8000); });
  child.stdout?.resume();
  const ready = await new Promise<{ base: string; sandboxId: string }>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`FLO-12 turn server did not start: ${diagnostics}`)); }, 20000);
    child.on('error', reject);
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`FLO-12 turn server exited (${code}): ${diagnostics}`)); for (const pending of waiting.values()) pending.reject(new Error(`FLO-12 turn server exited (${code}): ${diagnostics}`)); });
    child.on('message', (message: { ready?: string; sandboxId?: string; id?: number; value?: unknown; error?: string }) => {
      if (message.ready) { clearTimeout(timer); resolve({ base: message.ready, sandboxId: message.sandboxId! }); }
      else if (message.id !== undefined) { const pending = waiting.get(message.id); waiting.delete(message.id); if (message.error) pending?.reject(new Error(message.error)); else pending?.resolve(message.value); }
      // A startup failure sends { error } with no id: reject with the actual cause instead of letting
      // the exit handler report only stderr (which may be empty).
      else if (message.error) { clearTimeout(timer); reject(new Error(`FLO-12 turn server failed to start: ${message.error}`)); }
    });
  });
  const close = async () => {
    try {
      await new Promise<unknown>((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { waiting.delete(id); child.kill(); reject(new Error('FLO-12 turn server close timed out')); }, 15000);
        waiting.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
        child.send({ id, command: 'close' }, error => { if (error) waiting.get(id)?.reject(error); });
      });
    } finally { if (child.connected) child.disconnect(); }
  };
  return { ...ready, close };
}

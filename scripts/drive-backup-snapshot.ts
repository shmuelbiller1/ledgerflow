/** Exported PostgreSQL snapshot session used by the backup capture. */
import { spawn, type ChildProcess } from 'node:child_process';
import { commandError, MAX_ERROR_OUTPUT, psqlArgs, resolveExecutable, withSafeToolPath } from './drive-backup-utils';

export interface SnapshotSession {
  id: string;
  child: ChildProcess;
  close: () => Promise<void>;
}

export async function startSnapshot(env: NodeJS.ProcessEnv, toolDirectory?: string): Promise<SnapshotSession> {
  const child = spawn(resolveExecutable('psql', toolDirectory), psqlArgs(), { env: withSafeToolPath(env, toolDirectory), stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  let errors = '';
  let settled = false;
  const id = await new Promise<string>((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error('Could not export a PostgreSQL snapshot; psql timed out.'));
    }, 30_000);
    const finish = (error?: Error, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else if (value) resolvePromise(value);
    };
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const match = /LF_SNAPSHOT:([A-Za-z0-9_:-]+)/.exec(output);
      if (match) finish(undefined, match[1]);
    });
    child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString('utf8').slice(0, MAX_ERROR_OUTPUT); });
    child.on('error', error => finish(new Error(`Could not start psql: ${error.message}`)));
    child.on('close', code => {
      if (!settled) finish(commandError('psql snapshot', code, errors));
    });
    child.stdin.on('error', error => finish(new Error(`Could not open psql snapshot session: ${error.message}`)));
    child.stdin.write('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n');
    child.stdin.write("SELECT 'LF_SNAPSHOT:' || pg_export_snapshot();\n");
  });
  return {
    id,
    child,
    close: async () => {
      if (child.exitCode !== null || child.killed) return;
      await new Promise<void>(resolvePromise => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolvePromise(); }, 10_000);
        child.once('close', () => { clearTimeout(timer); resolvePromise(); });
        child.stdin.end('COMMIT;\n\\q\n');
      });
    },
  };
}

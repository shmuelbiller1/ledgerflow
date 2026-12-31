import { runCommand } from '../../../lib/runCommand';

/** Recovery codes for two-step login (L-85): GET the status, POST to make ten new ones (the old ones stop working). */
export async function recoveryCodesCall(method: 'GET' | 'POST') {
  const data = await runCommand<Record<string, unknown>>({ path: '/api/v1/account/recovery-codes', method: method as 'GET' | 'POST' });
  return data as { left?: number; total?: number; codes?: string[] };
}

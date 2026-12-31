import { runCommand } from '../../../lib/runCommand';
import { sessionStartEvent } from '../domain/authSessionAudit';

/** Records a real sign-in or a resumed tab session once per tab session. */
export async function recordAuthSessionStart(uid: string): Promise<void> {
  const event = sessionStartEvent(uid);
  if (!event) return;
  try {
    await runCommand({ path: '/api/v1/auth/audit', method: 'POST', body: { event } });
  } catch (err) {
    console.error('Failed to write session audit:', err);
    throw err;
  }
}

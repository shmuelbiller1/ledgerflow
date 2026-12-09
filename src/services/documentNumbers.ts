import { allocateGuestNumber } from '../lib/guestNumbering';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { runCommand } from '../lib/runCommand';

export type NumberedDocument = 'invoice' | 'bill' | 'estimate' | 'creditNote' | 'vendorCredit' | 'payment';

export interface NumberingScopeOption {
  entityId?: string;
  language?: 'en' | 'he';
}

/**
 * The next number of a document series (BA-07, A-131), optionally scoped to an entity and/or
 * document language ('en' | 'he'), allocated by the server in one database transaction so two
 * people never get the same one. Throws with the server's reason.
 */
export async function nextDocumentNumber(
  workspaceId: string,
  type: NumberedDocument,
  scope?: NumberingScopeOption,
): Promise<string> {
  const sampleSession = guestSession();
  if (sampleSession) return allocateGuestNumber(workspaceId, type, scope);
  if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error('The sample company is closed.');
  const entityId = typeof scope?.entityId === 'string' && scope.entityId.trim() ? scope.entityId.trim() : undefined;
  const language = scope?.language === 'en' || scope?.language === 'he' ? scope.language : undefined;
  const data = await runCommand<{ number?: unknown }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/next-number`,
    method: 'POST',
    body: {
      type,
      ...(entityId ? { entityId } : {}),
      ...(language ? { language } : {}),
    },
  });
  // a number that is not a string would be allocated and then shown as "[object Object]"
  if (typeof data?.number !== 'string') throw new Error('The next document number is not available right now');
  return data.number;
}

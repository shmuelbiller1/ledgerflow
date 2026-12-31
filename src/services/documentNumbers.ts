import { allocateGuestNumber, previewGuestNumber } from '../lib/guestNumbering';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { runCommand } from '../lib/runCommand';
import { tradeWords } from '../locales/areas/trade-words';
import { isLanguage, type Language } from '../locales/config';

export type NumberedDocument = 'invoice' | 'bill' | 'estimate' | 'creditNote' | 'vendorCredit' | 'payment';

export interface NumberingScopeOption {
  entityId?: string;
  language?: Language;
}

/**
 * The next number of a document series (BA-07, A-131), optionally scoped to an entity and/or
 * document language (`LANGUAGES`), allocated by the server in one database transaction so two
 * people never get the same one. Throws with the server's reason.
 */
export async function nextDocumentNumber(
  workspaceId: string,
  type: NumberedDocument,
  scope?: NumberingScopeOption,
): Promise<string> {
  const sampleSession = guestSession();
  if (sampleSession) return allocateGuestNumber(workspaceId, type, scope);
  if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(tradeWords.t('documentNumbers.sampleCompanyClosed'));
  const entityId = typeof scope?.entityId === 'string' && scope.entityId.trim() ? scope.entityId.trim() : undefined;
  const language = isLanguage(scope?.language) ? scope.language : undefined;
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
  if (typeof data?.number !== 'string') throw new Error(tradeWords.t('documentNumbers.nextDocumentNumberNotAvailable'));
  return data.number;
}

/**
 * The next number a new document would get now, without reserving it. Opening a form calls this,
 * so an abandoned form never consumes a number.
 */
export async function previewNextDocumentNumber(
  workspaceId: string,
  type: NumberedDocument,
  scope?: NumberingScopeOption,
): Promise<string> {
  const sampleSession = guestSession();
  if (sampleSession) return previewGuestNumber(workspaceId, type, scope);
  if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(tradeWords.t('documentNumbers.sampleCompanyClosed'));
  const entityId = typeof scope?.entityId === 'string' && scope.entityId.trim() ? scope.entityId.trim() : undefined;
  const language = isLanguage(scope?.language) ? scope.language : undefined;
  const params = new URLSearchParams({ type });
  if (entityId) params.set('entityId', entityId);
  if (language) params.set('language', language);
  const data = await runCommand<{ number?: unknown }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/next-number/preview?${params.toString()}`,
    method: 'GET',
  });
  if (typeof data?.number !== 'string') throw new Error(tradeWords.t('documentNumbers.nextDocumentNumberNotAvailable'));
  return data.number;
}

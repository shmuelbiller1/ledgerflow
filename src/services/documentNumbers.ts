import { allocateGuestNumber, readGuestSeries } from '../lib/guestNumbering';
import { previewNumber } from '../lib/documentNumbers';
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
 * The next free number of a series, read without reserving it. Used only for the form's
 * provisional number; the real number is taken by the server when the document is saved.
 */
export async function previewDocumentNumber(
  workspaceId: string,
  type: NumberedDocument,
  scope?: NumberingScopeOption,
): Promise<string> {
  const sampleSession = guestSession();
  if (sampleSession) {
    const series = readGuestSeries(workspaceId, type, scope);
    return previewNumber(series.prefix, Math.max(series.nextNumber, series.highestUsed + 1), series.padding);
  }
  if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(tradeWords.t('documentNumbers.sampleCompanyClosed'));
  const entityId = typeof scope?.entityId === 'string' && scope.entityId.trim() ? scope.entityId.trim() : undefined;
  const language = isLanguage(scope?.language) ? scope.language : undefined;
  const data = await runCommand<{ number?: unknown }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/next-number`,
    method: 'POST',
    body: {
      type,
      preview: true,
      ...(entityId ? { entityId } : {}),
      ...(language ? { language } : {}),
    },
  });
  if (typeof data?.number !== 'string') throw new Error(tradeWords.t('documentNumbers.nextDocumentNumberNotAvailable'));
  return data.number;
}

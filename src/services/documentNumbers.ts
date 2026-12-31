import { allocateGuestNumber } from '../lib/guestNumbering';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { runCommand } from '../lib/runCommand';
import { tradeWords } from '../locales/areas/trade-words';
import { isLanguage, type Language } from '../locales/config';

export type NumberedDocument = 'invoice' | 'bill' | 'estimate' | 'creditNote' | 'vendorCredit' | 'payment';

/** The number a new invoice form shows until it is saved; the real number is taken only on save or issue. */
export const PROVISIONAL_INVOICE_NUMBER = 'INV-…';

export function isProvisionalInvoiceNumber(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === PROVISIONAL_INVOICE_NUMBER;
}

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

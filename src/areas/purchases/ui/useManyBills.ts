import { useState } from 'react';
import { guestSession } from '../../../lib/db/guestDatabase';
import { isDefinitiveCommandRefusal } from '../../../lib/commandTransport';
import { confirmDuplicateOverride } from '../../accounting/ui/duplicateConfirmation';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { commandErrorMessage } from '../../../lib/runCommand';
import { identityScope } from '../../../lib/serverAction';
import { getWorkspaceCommandTransport } from '../../../services/commandTransportService';
import { nextDocumentNumber } from '../../../services/documentNumbers';
import { postingToday } from '../../../services/ledgerPost/postingCore';
import { currentIdentity, useAuthStore } from '../../../stores/useAuthStore';
import { billOfRow, newOperation, type BillRow, type BillRowBooks } from '../domain/manyBills';

/** Saves the rows one after another. A row that is refused, or whose answer never came, stays with its reason; the others are saved. */
export function useManyBills() {
  const [saving, setSaving] = useState(false);

  /** `keep` hears of every change to a row before and after it is sent, so that nothing sent is ever forgotten. */
  const save = async (rows: readonly BillRow[], books: BillRowBooks, keep: (row: BillRow, saved: boolean) => void): Promise<number> => {
    const { user, isGuest, currentWorkspaceId: workspaceId } = useAuthStore.getState();
    const sampleSession = guestSession();
    const uid = user?.uid ?? (isGuest ? 'guest' : '');
    if (!uid || !workspaceId) return 0;
    const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
    const run = (name: string, input: Record<string, unknown>, extra = {}) => getWorkspaceCommandTransport(workspaceId, sampleSession)
      .execute(name, input, { workspaceId, actorUid: uid, homeCurrency: books.home, sampleSession, ...extra });
    const vendors = new Set<string>();
    let saved = 0;
    setSaving(true);
    try {
      for (const row of rows) {
        if (!scope.isCurrent()) break; // another company or person: the rest is not theirs to save
        let current = row;
        try {
          if (!current.sent) {
            const number = current.number.trim() || await nextDocumentNumber(workspaceId, 'bill');
            const bill = { ...billOfRow(current, number, books), id: row.id, uid, workspaceId, createdAt: new Date().toISOString() };
            current = { ...current, number, problem: undefined, sent: { bill, postingDay: postingToday() } };
            keep(current, false);
          }
          try {
            await run('bill.create', { ...current.sent }, { localRecord: current.sent?.bill, operationId: current.operationId });
          } catch (error) {
            // F-8: a repeated bill is refused until the person confirms it is really new.
            if (!confirmDuplicateOverride(error)) throw error;
            await run('bill.create', { ...current.sent, confirmDuplicate: true }, { localRecord: current.sent?.bill, operationId: current.operationId });
          }
          saved += 1;
          vendors.add(current.vendorId);
          keep(current, true);
        } catch (error) {
          const refused = !current.sent || Boolean(sampleSession) || isDefinitiveCommandRefusal(error);
          keep({ ...current, problem: commandErrorMessage(error, uiLanguageNow()), ...(refused ? { sent: undefined, operationId: newOperation() } : {}) }, false);
        }
      }
      // the vendor's own total, as after any bill; the next bill puts it right when this does not get through
      await Promise.all([...vendors].map(id => run('vendor.balance', { id }).catch((error: unknown) => console.warn('Vendor balance not refreshed:', error))));
    } finally {
      setSaving(false);
    }
    return saved;
  };
  return { saving, save };
}

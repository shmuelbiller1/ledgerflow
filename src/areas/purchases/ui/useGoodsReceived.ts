import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { getWorkspaceCommandTransport } from '../../../services/commandTransportService';
import { guestSession } from '../../../lib/db/guestDatabase';
import { commandErrorMessage } from '../../../lib/runCommand';
import { isDefinitiveCommandRefusal } from '../../../lib/commandTransport';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { useAuthStore } from '../../../stores/useAuthStore';
import { purchases } from '../../../locales/areas/purchases';
import { useArea } from '../../../locales/useArea';
import type { GoodsReceipt, PurchaseOrder } from '../../../types';
import type { Delivery } from '../domain/goodsReceipts';

/** `unknown`: the line dropped, so it may be saved or not; the same delivery sent again is then the same one, never a second. */
export type Outcome = 'saved' | 'refused' | 'unknown';

/** Records what arrived on an order, and takes a delivery back; the server (or the sample books) works the order out. */
export function useGoodsReceived(reread: () => void) {
  const t = useArea(purchases);
  const [saving, setSaving] = useState(false);
  const unanswered = useRef<{ typed: string; input: Record<string, unknown>; operationId: string } | null>(null);

  const run = async (name: string, input: Record<string, unknown>, operationId?: string): Promise<Outcome> => {
    const { user, currentWorkspaceId } = useAuthStore.getState();
    if (!user || !currentWorkspaceId) return 'refused';
    setSaving(true);
    try {
      const sampleSession = guestSession();
      await getWorkspaceCommandTransport(currentWorkspaceId, sampleSession).execute(name, input, { workspaceId: currentWorkspaceId, actorUid: user.uid, sampleSession, operationId });
      return 'saved';
    } catch (error) {
      toast.error(commandErrorMessage(error, uiLanguageNow()));
      return guestSession() || isDefinitiveCommandRefusal(error) ? 'refused' : 'unknown';
    } finally {
      setSaving(false);
      reread(); // a refusal too: what a colleague recorded meanwhile is what the person has to look at
    }
  };

  const takeBack = async (receipt: Pick<GoodsReceipt, 'id' | 'poId' | 'receiptNumber'>): Promise<boolean> => {
    const done = await run('purchaseorder.undoreceipt', { id: receipt.poId, receiptId: receipt.id });
    if (done !== 'saved') return false;
    toast.success(t('purchaseOrdersView.deliveryTakenBack', { receiptNumber: receipt.receiptNumber }));
    return true;
  };

  const receive = async (po: PurchaseOrder, delivery: Delivery): Promise<Outcome> => {
    const typed = JSON.stringify([useAuthStore.getState().currentWorkspaceId, po.id, delivery]);
    const sent = unanswered.current?.typed === typed ? unanswered.current
      : { typed, input: { id: po.id, ...delivery, deliveriesSeen: (po.receipts ?? []).length }, operationId: crypto.randomUUID().replaceAll('-', '') };
    const outcome = await run('purchaseorder.receive', sent.input, sent.operationId);
    unanswered.current = outcome === 'unknown' ? sent : null;
    if (outcome === 'saved') toast.success(t('purchaseOrdersView.goodsReceived', { poNumber: po.poNumber }));
    return outcome;
  };

  return { saving, receive, takeBack };
}

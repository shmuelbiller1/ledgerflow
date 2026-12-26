import { useState } from 'react';
import { toast } from 'sonner';
import { getWorkspaceCommandTransport } from '../../../services/commandTransportService';
import { guestSession } from '../../../lib/db/guestDatabase';
import { commandErrorMessage } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { useAuthStore } from '../../../stores/useAuthStore';
import { purchases } from '../../../locales/areas/purchases';
import { useArea } from '../../../locales/useArea';
import type { GoodsReceipt, PurchaseOrder } from '../../../types';
import type { Delivery } from '../domain/goodsReceipts';

/** Records what arrived on an order, and takes a delivery back; the server (or the sample books) works the order out. */
export function useGoodsReceived(reread: () => void) {
  const t = useArea(purchases);
  const [saving, setSaving] = useState(false);

  const run = async (name: string, input: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    const { user, currentWorkspaceId } = useAuthStore.getState();
    if (!user || !currentWorkspaceId) return null;
    setSaving(true);
    try {
      const sampleSession = guestSession();
      return await getWorkspaceCommandTransport(currentWorkspaceId, sampleSession).execute(name, input, { workspaceId: currentWorkspaceId, actorUid: user.uid, sampleSession });
    } catch (error) {
      toast.error(commandErrorMessage(error, uiLanguageNow()));
      return null;
    } finally {
      setSaving(false);
      reread(); // a refusal too: what a colleague recorded meanwhile is what the person has to look at
    }
  };

  const takeBack = async (receipt: Pick<GoodsReceipt, 'id' | 'poId' | 'receiptNumber'>): Promise<boolean> => {
    const done = await run('purchaseorder.undoreceipt', { id: receipt.poId, receiptId: receipt.id });
    if (done) toast.success(t('purchaseOrdersView.deliveryTakenBack', { receiptNumber: receipt.receiptNumber }));
    return Boolean(done);
  };

  const receive = async (po: PurchaseOrder, delivery: Delivery): Promise<boolean> => {
    const done = await run('purchaseorder.receive', { id: po.id, ...delivery, deliveriesSeen: (po.receipts ?? []).length });
    if (done) toast.success(t('purchaseOrdersView.goodsReceived', { poNumber: po.poNumber }));
    return Boolean(done);
  };

  return { saving, receive, takeBack };
}

import React, { useState } from 'react';
import { toast } from 'sonner';
import { claimFreeInvoice, pendingFreeInvoice, readFreeInvoice } from '../../lib/freeInvoice';
import { translateScreenString, type SupportedUiLanguage } from '../../lib/i18n/screenTranslations';
import type { Invoice } from '../../types';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

interface Props {
  uid: string | undefined;
  workspaceId: string | undefined;
  language: SupportedUiLanguage;
  hidden: boolean;
  onClaimed: (draft: Partial<Invoice>) => void;
}

/** EU-I3: move an unclaimed guest draft into the signed-in person's workspace by an explicit click. */
export default function FreeInvoiceDraftBanner({ uid, workspaceId, language, hidden, onClaimed }: Props) {
  const t = useArea(salesWords);
  const [pending, setPending] = useState(() => (
    typeof window === 'undefined' || !uid || !workspaceId ? null : pendingFreeInvoice(window.localStorage)
  ));
  if (!pending || hidden || !uid || !workspaceId) return null;
  const text = (key: string, fallback: string) => translateScreenString('sales', key, language, fallback);
  const open = () => {
    if (!claimFreeInvoice(window.localStorage, uid, workspaceId)) {
      toast.error(t('freeInvoiceDraftBanner.freeInvoiceDraftCouldNot'));
      return;
    }
    const claimed = readFreeInvoice(window.localStorage, { sample: false, uid, workspaceId });
    if (!claimed) {
      toast.error(t('freeInvoiceDraftBanner.freeInvoiceDraftCouldNot2'));
      return;
    }
    setPending(null);
    onClaimed(claimed);
  };
  return (
    <section aria-label={t('freeInvoiceDraftBanner.freeInvoiceDraft')} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm">
      <p className="text-[var(--text)]">{text('freeDraft.notice', 'You have an invoice from the free invoice maker. Open it in these books without typing it again.')}</p>
      <button type="button" onClick={open} className="btn-primary min-h-11">{text('freeDraft.open', 'Open the free invoice in these books')}</button>
    </section>
  );
}

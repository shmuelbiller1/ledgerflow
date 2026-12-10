import React, { lazy, Suspense, useState } from 'react';
import { Mail } from 'lucide-react';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import { useUIStore } from '../../stores/useUIStore';

// Parse MIME and load staging controls only when requested, not on every bill/list import.
const ReceiptEmailInboxModal = lazy(() => import('./ReceiptEmailInboxModal'));

export function ReceiptEmailInboxLauncher() {
  const language = useUIStore(s => s.language);
  const purchasesText = (key: string, fallback: string) => translateScreenString('purchases', key, language, fallback);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={purchasesText('title.receiptInbox', 'Extract PDF and image attachments from forwarded receipt e-mails into draft bills')}
        className="px-3 py-2 text-slate-600 dark:text-slate-300 text-sm font-semibold hover:underline flex items-center gap-1.5"
      >
        <Mail className="w-4 h-4" aria-hidden="true" />
        {purchasesText('action.receiptInbox', 'Receipt inbox')}
      </button>
      {open && <Suspense fallback={<p role="status">Loading receipt inbox…</p>}><ReceiptEmailInboxModal isOpen={open} onClose={() => setOpen(false)} /></Suspense>}
    </>
  );
}

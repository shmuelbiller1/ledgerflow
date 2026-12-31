import { formatDate } from '../../../lib/utils';
import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useDialog } from '../../../hooks/useDialog';
import type { FixedAsset } from '../../../types';
import AssetBarcode from './AssetBarcode';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';

/**
 * Printable asset labels (X-07): each tagged asset's name, purchase date and tag with Code 128 and a QR code of the tag (read
 * back by a phone camera into the register's search). Print from here; only the labels print.
 */
export default function AssetLabels({ assets, company, onClose }: { assets: Array<FixedAsset & { assetTag?: string }>; company: string; onClose: () => void }) {
  const t = useArea(assetsWords);
  const { dialogProps, titleId } = useDialog(onClose, true);
  // Print-hidden controls lose focus in Chromium. Bring the keyboard back into this dialog,
  // including when the user prints with the browser's shortcut rather than our button.
  useEffect(() => {
    const returnToDialog = () => dialogProps.ref.current?.focus();
    const printMedia = window.matchMedia?.('print');
    const onPrintMediaChange = (event: MediaQueryListEvent) => { if (!event.matches) returnToDialog(); };
    window.addEventListener('afterprint', returnToDialog);
    printMedia?.addEventListener('change', onPrintMediaChange);
    return () => {
      window.removeEventListener('afterprint', returnToDialog);
      printMedia?.removeEventListener('change', onPrintMediaChange);
    };
  }, [dialogProps.ref]);
  const tagged = assets.filter(a => a.assetTag);
  const [codes, setCodes] = useState<Record<string, string>>({});
  // the tags to draw, as one key (the effect reads them back from it)
  const tagKey = JSON.stringify(tagged.map(a => [a.id, a.assetTag]));
  useEffect(() => {
    let live = true;
    const wanted = JSON.parse(tagKey) as Array<[string, string]>;
    Promise.all(wanted.map(async ([id, tag]) => [id, await QRCode.toDataURL(tag, { margin: 1, width: 160 })] as const))
      .then(pairs => { if (live) setCodes(Object.fromEntries(pairs)); })
      .catch(() => { if (live) setCodes({}); });
    return () => { live = false; };
  }, [tagKey]);

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 print:static print:bg-white print:p-0">
      <div data-print-root className="w-full max-w-3xl max-h-[90vh] rounded-xl bg-[var(--surface)] p-4 flex flex-col print:max-h-none print:overflow-visible print:shadow-none print:block">
        <div className="flex items-center justify-between gap-2 mb-3 print:hidden">
          <h2 id={titleId} className="text-sm font-bold text-[var(--text)]">{t('assetLabels.assetLabels', { count: tagged.length })}</h2>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn-tonal min-h-11 px-3 py-1.5 text-sm font-normal">{t('assetLabels.close')}</button>
            <button type="button" onClick={() => window.print()} disabled={tagged.length === 0} className="btn-primary min-h-11 px-3 py-1.5 text-sm font-semibold">{t('assetLabels.print')}</button>
          </div>
        </div>
        <div role="region" tabIndex={0} aria-label={t('assetLabels.assetLabels', { count: tagged.length })} className="min-h-0 overflow-y-auto print:overflow-visible">{/* NOSONAR: S6845 — focusable scrollable labels body */}
          {tagged.length === 0 && <p className="text-sm text-[var(--muted)]">{t('assetLabels.noAssetHasTagYet')}</p>}
          <ul className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-2">
            {tagged.map(a => (
              <li key={a.id} className="flex flex-col gap-2 rounded border border-[var(--line)] p-2 break-inside-avoid">
                <div className="flex items-center gap-2">
                {codes[a.id] ? <img src={codes[a.id]} alt={t('assetLabels.qrCode', { assetTag: String(a.assetTag) })} className="w-16 h-16" /> : <span className="w-16 h-16" aria-hidden="true" />}
                <span className="min-w-0 text-xs">
                  <span className="block font-mono font-bold text-[var(--text)] [overflow-wrap:anywhere]">{a.assetTag}</span>
                  <bdi className="block truncate text-[var(--text)]">{a.name}</bdi>
                  <bdi className="block truncate text-[var(--muted)]">{company}</bdi>
                  <span className="block text-[var(--muted)]">{t('assetLabels.bought', { purchaseDate: formatDate(a.purchaseDate) })}</span>
                </span>
                </div>
                <AssetBarcode tag={a.assetTag || ''} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

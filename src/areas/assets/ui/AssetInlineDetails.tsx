import React from 'react';
import type { FixedAsset } from '../../../types';
import { RecordInlineField } from '../../../components/ui/RecordInlineField';
import { assetRemindersDue, reminderText } from '../reads/assetReminders';
import { getLocalDateISO } from '../../../lib/utils';
import { MaintenanceLog } from './MaintenanceLog';
import { assetTagAdapter } from './assetTagAdapter';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

const TEXT_FIELDS = () => ([['name', assetsWords.t('assetInlineDetails.name')], ['assetTag', assetsWords.t('assetInlineDetails.tag')], ['location', assetsWords.t('assetInlineDetails.location')], ['category', assetsWords.t('assetInlineDetails.category')]] as const);
/** X-08, X-06: the warranty, insurance and next service dates, reminded 30 days before (src/lib/assetReminders.ts). */
const DATE_FIELDS = () => ([['warrantyExpires', assetsWords.t('assetInlineDetails.warrantyEnds'), assetsWords.t('assetInlineDetails.addWarrantyEnd')], ['insuranceRenews', assetsWords.t('assetInlineDetails.insuranceRenews'), assetsWords.t('assetInlineDetails.addInsuranceRenewal')], ['nextServiceDue', assetsWords.t('assetInlineDetails.nextService'), assetsWords.t('assetInlineDetails.addNextService')]] as const);

export function AssetInlineDetails({ asset, currency = openBooksCurrency() }: { asset: FixedAsset & { location?: string; category?: string }; currency?: string }) {
  const t = useArea(assetsWords);
  const due = assetRemindersDue(asset, getLocalDateISO());
  return (
    <div className="flex flex-col gap-1">
      {TEXT_FIELDS().map(([field, label]) => <RecordInlineField key={field} collection="assets" record={asset} field={field} adapter={field === 'assetTag' ? assetTagAdapter : undefined} label={t('assetInlineDetails.of', { label, name: asset.name })} placeholder={t('assetInlineDetails.add', { field })} />)}
      {DATE_FIELDS().map(([field, label, placeholder]) => (
        <div key={field} className="flex items-center gap-1 text-xs font-normal text-[var(--muted)]">
          <span aria-hidden="true">{label}:</span>
          <RecordInlineField collection="assets" record={asset} field={field} kind="date" label={t('assetInlineDetails.for', { label, name: asset.name })} placeholder={placeholder} />
        </div>
      ))}
      {due.map(r => <p key={r.kind} className="text-xs font-semibold text-[var(--warn)]">{reminderText(asset.name, r)}</p>)}
      <MaintenanceLog asset={asset} currency={currency} />
    </div>
  );
}

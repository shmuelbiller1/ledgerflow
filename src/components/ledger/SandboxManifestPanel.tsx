import { localeOf } from '../../locales/config';
import React, { useEffect, useState } from 'react';
import type { ReviewManifestView } from '../../lib/reviewManifestContract';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { useAssistantText } from '../intelligence/assistantText';
import { stateWord } from '../../lib/stateWord';

const button = 'btn-tonal text-xs min-h-9 px-2.5';
const primary = 'btn-primary text-sm';

export default function SandboxManifestPanel({
  manifest, manifests, busy, canFreeze, onSelect, onFreeze, onApprove,
}: {
  manifest: ReviewManifestView | null;
  manifests: ReviewManifestView[];
  busy: boolean;
  canFreeze: boolean;
  onSelect: (id: string) => void;
  onFreeze: () => void;
  onApprove: (groupId: string, confirmRechecked?: string[]) => void;
}) {
  const t = useAssistantText();
  const language = useUiLanguage();
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    if (busy) return;
    const timer = setTimeout(() => setPending(null), 0);
    return () => clearTimeout(timer);
  }, [busy]);
  const when = (iso: string) => new Date(iso).toLocaleString(localeOf(language));
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-label={t('Frozen approval')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-[var(--text)]">{t('Frozen approval')}</h3>
        <button type="button" className={button} disabled={busy || !canFreeze} aria-label={t('Freeze ready steps')} onClick={() => { if (busy) return; setPending('freeze'); onFreeze(); }}>{busy && pending === 'freeze' ? t('Loading…') : t('Freeze ready steps')}</button>
      </div>
      {manifests.length > 1 && (
        <select aria-label={t('Frozen list')} className="input-field px-2 py-1.5 text-sm" value={manifest?.id || ''} onChange={e => onSelect(e.target.value)}>
          {manifests.map(row => <option key={row.id} value={row.id}>{when(row.createdAt)} · {row.items.length} {t('items')}</option>)}
        </select>
      )}
      {!manifest ? <p className="text-xs text-[var(--muted)]">{t('Freeze the ready steps to approve them in groups and keep a receipt.')}</p> : (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted)]">{t('Frozen {count} steps · expires {when}', { count: manifest.items.length, when: when(manifest.expiresAt) })}</p>
          <ul className="space-y-2">
            {manifest.groups.map(group => {
              const state = manifest.groupStates[group.groupId] || 'pending';
              const receipt = manifest.receipts.find(row => row.groupId === group.groupId);
              const needsConfirm = Boolean(receipt?.status === 'paused' && /recheck/i.test(`${receipt.reason || ''} ${receipt.note || ''}`));
              return (
                <li key={group.groupId} className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-[var(--text)]">{group.groupId} · {group.stepIds.length} {t('steps')} · {t(state === 'pending' ? 'Pending' : state === 'accepted' ? 'Accepted' : state === 'paused' ? 'Paused' : 'Uncertain')}</p>
                    {state !== 'accepted' && (
                      <div className="flex flex-wrap gap-2">
                        {needsConfirm && <button type="button" className={primary} disabled={busy} aria-label={t('Confirm rechecked steps and approve')} onClick={() => { if (busy) return; setPending(`approve:${group.groupId}`); onApprove(group.groupId, group.stepIds); }}>{busy && pending === `approve:${group.groupId}` ? t('Loading…') : t('Confirm rechecked steps and approve')}</button>}
                        {!needsConfirm && <button type="button" className={button} disabled={busy} aria-label={t('Approve group')} onClick={() => { if (busy) return; setPending(`approve:${group.groupId}`); onApprove(group.groupId); }}>{busy && pending === `approve:${group.groupId}` ? t('Loading…') : t('Approve group')}</button>}
                      </div>
                    )}
                  </div>
                  {group.blockedBy.length > 0 && <p className="text-xs text-[var(--muted)]">{t('Waits for {groups}', { groups: group.blockedBy.join(', ') })}</p>}
                  {receipt && (
                    <div className="text-xs text-[var(--muted)] space-y-1">
                      <p>{t('Receipt')}: {stateWord(receipt.status)}{receipt.reason ? ` · ${receipt.reason}` : ''} · {t('{count} accepted', { count: receipt.acceptedSteps.length })} · {t('Delivery')}: {receipt.delivery}</p>
                      <p>{receipt.note}</p>
                      {receipt.changedSinceFreeze.length > 0 && (
                        <div>{t('Changed since freeze')}:<ul className="list-disc ps-5">{receipt.changedSinceFreeze.map(change => <li key={change.itemId}>{change.kind} · {change.command}{change.liveVersion ? '' : ` · ${t('removed')}`}</li>)}</ul></div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

import React, { useState } from 'react';
import { runNamedCommand } from '../../lib/commandByName';
import { screenLocale } from '../../lib/monthTitle';
import { useAssistantText } from './assistantText';

export interface MemoryOffer { settings: { enabled: boolean; compressAfterDays: number; budgetTokens: number }; maxTokens: number; retentionDays: number; saved?: true }

/** The server's offer, or nothing when it is not whole: a half-known price is not something to agree to. */
export function safeMemoryOffer(value: unknown): MemoryOffer | undefined {
  const offer = value as Partial<MemoryOffer> | null | undefined;
  return offer?.settings?.enabled === true && Number.isFinite(offer.maxTokens) && Number.isFinite(offer.retentionDays)
    ? { settings: offer.settings, maxTokens: offer.maxTokens!, retentionDays: offer.retentionDays! } : undefined;
}

/** Asked once, on the first question of a new chat: should Flo remember this person's conversations? Off until they say yes. */
export function FloMemoryOffer({ offer, workspaceId, onSaved, onClose }: { offer: MemoryOffer; workspaceId: string; onSaved: () => void; onClose: () => void }) {
  const t = useAssistantText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (offer.saved) return <p role="status" className="rounded-lg border border-[var(--pos)]/30 p-3 text-sm text-[var(--text)]">{t('Flo remembers your conversations from now on. You can turn this off or delete them in Flo settings.')}</p>;
  const accept = async () => {
    setBusy(true); setError('');
    try { await runNamedCommand('assistant.setmemory', offer.settings, { workspaceId }); onSaved(); }
    catch { setError(t('The memory setting could not be saved.')); setBusy(false); }
  };
  return <div role="group" aria-label={t('Should Flo remember your conversations?')} className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]">
    <p className="font-semibold">{t('Should Flo remember your conversations?')}</p>
    <p className="text-[var(--muted)]">{t('Then you can say “continue what we did yesterday”. Only you see them, only in these books, for {days} days. Each question may use more AI credits: up to about {tokens} extra tokens.',
      { days: offer.retentionDays, tokens: offer.maxTokens.toLocaleString(screenLocale()) })}</p>
    {error && <p role="alert" className="text-[var(--neg)]">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => void accept()} disabled={busy} className="min-h-11 rounded-lg bg-[var(--brass)] px-4 font-semibold text-[var(--on-brass)] disabled:opacity-50">{t('Yes, remember')}</button>
      <button type="button" onClick={onClose} disabled={busy} className="min-h-11 rounded-lg border border-[var(--line)] px-4 font-semibold disabled:opacity-50">{t('No, thanks')}</button>
    </div>
  </div>;
}

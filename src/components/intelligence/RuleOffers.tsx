import React, { useState } from 'react';
import { toast } from 'sonner';
import type { RuleOffer } from '../../lib/sandboxReviewContract';
import { useKeptState } from '../../hooks/useKeptState';
import { runNamedCommand } from '../../lib/commandByName';
import { commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { useAuthStore } from '../../stores/useAuthStore';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useArea } from '../../locales/useArea';

/**
 * After the same correction twice (docs/PLAN.md §22): one press makes it a rule for these books. A rule is what Flo and the
 * connected apps are told first next time; it records nothing and allows nothing.
 */
export default function RuleOffers({ offers }: { offers: readonly RuleOffer[] | undefined }) {
  return <>{offers?.map(offer => <Offer key={JSON.stringify([offer.command, offer.subject, offer.field, offer.value])} offer={offer} />)}</>;
}

function Offer({ offer }: { offer: RuleOffer }) {
  const t = useArea(intelligenceWords);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const { command, subject, field, value, subjectName, valueName } = offer;
  const [answered, setAnswered] = useKeptState(`make-rule:${JSON.stringify([command, subject, field, value])}`, '');
  const [saving, setSaving] = useState(false);
  if (!canWrite || answered === 'no' || !workspaceId) return null;
  if (answered === 'yes') return <p role="status" className="text-sm text-[var(--text)]">{t('ruleOffer.saved', { name: subjectName, choice: valueName })}</p>;
  const make = async () => {
    setSaving(true);
    try { await runNamedCommand('assistant.makerule', { command, subject, field, value }, { workspaceId }); setAnswered('yes'); }
    catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
    finally { setSaving(false); }
  };
  return <section aria-label={t('ruleOffer.title')} className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-sm text-[var(--text)]">
    <p className="font-semibold">{t('ruleOffer.question', { name: subjectName, choice: valueName })}</p>
    <p className="text-[var(--muted)]">{t('ruleOffer.why')}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-primary min-h-11" disabled={saving} aria-busy={saving} onClick={() => void make()}>{saving ? t('ruleOffer.saving') : t('ruleOffer.make')}</button>
      <button type="button" className="min-h-11 px-3 font-semibold underline" disabled={saving} aria-busy={saving} onClick={() => setAnswered('no')}>{saving ? t('ruleOffer.saving') : t('ruleOffer.notNow')}</button>
    </div>
  </section>;
}

import { guestSession, SAMPLE_WORKSPACE_ID } from '../../../lib/db/guestDatabase';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { readGuestStages, saveGuestStages } from '../../../lib/guestSettings';
import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { MAX_STAGES, stagesProblem, type StageKind, type StageSets } from '../../../lib/stages';
import { resetStages } from '../../collaboration/stageStore';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { settingsRulesWords } from '../../../locales/areas/settings-rules';
import { useArea } from '../../../locales/useArea';

const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';
const LABEL: Record<StageKind, string> = { get invoice() { return settingsRulesWords.t('customFieldsSettings.invoices'); }, get bill() { return settingsRulesWords.t('customFieldsSettings.bills'); } };
const EXAMPLE: Record<StageKind, string> = { get invoice() { return settingsRulesWords.t('stagesSettings.checkedSentClientFollowedUp'); }, get bill() { return settingsRulesWords.t('stagesSettings.receivedCheckedReadyPay'); } };

/**
 * Settings → Stages (BG-06): the workspace's own stages for invoices and bills, one per line, in
 * order. Each invoice or bill then shows its stage on its row. Owners and accountants keep them.
 */
export default function StagesSettings() {
  const words = useArea(settingsRulesWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const [text, setText] = useState<Record<StageKind, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const workspaceId = workspace?.id || '';

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    (async () => {
      if (guestSession()) return readGuestStages(workspaceId, 'bill').sets;
      if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(settingsRulesWords.t('stagesSettings.sampleCompanyClosed'));
      // an unread is an empty set of stages, not a broken screen: the person can retype them
      const answer = await runCommand<{ sets?: StageSets }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/stages?kind=bill` }).catch(() => null);
      return answer?.sets || {};
    })().then(sets => { if (live) setText({ invoice: (sets.invoice || []).join('\n'), bill: (sets.bill || []).join('\n') }); }).catch(() => { if (live) setText({ invoice: '', bill: '' }); });
    return () => { live = false; };
  }, [workspaceId]);

  if (!workspace) return null;
  const sets: StageSets | null = text && { invoice: text.invoice.split('\n').map(s => s.trim()).filter(Boolean), bill: text.bill.split('\n').map(s => s.trim()).filter(Boolean) };
  const problem = sets ? stagesProblem(sets) : null;
  const save = async () => {
    setBusy(true);
    try {
      const sampleSession = guestSession();
      if (sampleSession) {
        if (!sets) throw new Error(words('stagesSettings.enterStagesFirst'));
        saveGuestStages(workspaceId, sets);
      } else {
        if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(words('stagesSettings.sampleCompanyClosed'));
        await runCommand({
          path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/stages/sets`,
          method: 'PUT',
          body: { sets },
        });
      }
      if (guestSession() !== sampleSession || useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
      resetStages();
      toast.success(words('stagesSettings.stagesSaved'));
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); } finally { setBusy(false); }
  };

  return (
    <section aria-labelledby="stages-title" className="space-y-4">
      <div>
        <h2 id="stages-title" className="text-lg font-bold text-[var(--text)]">{words('stagesSettings.stages')}</h2>
        <p className="text-sm text-[var(--muted)]">{words('stagesSettings.yourOwnStepsInvoicesBills')}</p>
        {!canChange && <p className="text-sm text-[var(--muted)]">{words('stagesSettings.ownersAccountantsKeepStages')}</p>}
      </div>
      {!text && <p role="status" className="text-sm text-[var(--muted)]">{words('groupsSettings.loading')}</p>}
      {text && (
        <fieldset disabled={!canChange || busy} className="grid gap-4 md:grid-cols-2">
          {(['invoice', 'bill'] as StageKind[]).map(kind => (
            <label key={kind} className="flex flex-col gap-1 text-sm text-[var(--muted)]">{words('stagesSettings.oneStageLineOrderUp', { label: LABEL[kind], maxStages: MAX_STAGES })}
              <textarea rows={5} value={text[kind]} placeholder={EXAMPLE[kind].split(', ').join('\n')} onChange={e => setText(t => t && { ...t, [kind]: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
            </label>
          ))}
        </fieldset>
      )}
      {problem && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{problem}</p>}
      {canChange && text && <button type="button" disabled={Boolean(problem) || busy} onClick={() => void save()} className="rounded-lg bg-[var(--brass)] px-3 py-1.5 text-sm font-semibold text-[var(--on-brass)] disabled:opacity-50">{words('stagesSettings.saveStages')}</button>}
    </section>
  );
}

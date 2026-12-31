import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { runNamedCommand } from '../../../lib/commandByName';
import AsyncButton from '../../ui/AsyncButton';
import RememberedChoices from './RememberedChoices';
import FloRecordingSetting from './FloRecordingSetting';
import { attempt, failed, ok, runOnce, type ActionResult } from '../../../lib/serverAction';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { useCurrentRole } from '../../../hooks/useCurrentRole';

/** Model and provider configuration belongs to the server; this screen must not imply otherwise. */
export default function AISettings() {
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const hasWorld = (workspace?.dimensions || []).some(axis => axis.id === 'world' && axis.isWorld === true);
  const worldNodes = hasWorld ? nodes.filter(node => node.dimensionId === 'world' && node.status !== 'archived').map(node => ({ id: node.id, name: node.description })) : [];
  return <AISettingsContent key={workspace?.id || 'none'} workspaceId={workspace?.id} initialThreshold={workspace?.matchingThreshold ?? 0.85}
    initialAiOff={(workspace as { aiAnswers?: string } | undefined)?.aiAnswers === 'off'}
    initialWorldScope={(workspace as { assistantWorldScope?: string | null } | undefined)?.assistantWorldScope || ''} worldNodes={worldNodes} />;
}

function AISettingsContent({ workspaceId, initialThreshold, initialAiOff, initialWorldScope, worldNodes }: { workspaceId?: string; initialThreshold: number; initialAiOff: boolean; initialWorldScope: string; worldNodes: Array<{ id: string; name: string }> }) {
  const t = useArea(settingsAccessWords);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const canClear = canChange || role === 'bookkeeper';
  const [threshold, setThreshold] = useState(initialThreshold);
  const [worldScope, setWorldScope] = useState(initialWorldScope);
  const [savingWorldScope, setSavingWorldScope] = useState(false);
  // what this panel saved, tied to the value it was saved over: when the workspace's value changes
  // (another owner, or the snapshot catching up) the saved workspace value is shown instead
  const [savedHere, setSavedHere] = useState<{ over: boolean; off: boolean } | null>(null);
  const aiOff = savedHere && savedHere.over === initialAiOff ? savedHere.off : initialAiOff;
  const [savingAi, setSavingAi] = useState(false);
  // one write at a time (runOnce), and the radios are disabled while it runs, so a later choice
  // never races an earlier one still in flight
  const saveAi = async (off: boolean): Promise<ActionResult> => {
    if (!workspaceId) { toast.error(t('aISettings.selectWorkspaceFirst')); return failed(t('aISettings.selectWorkspaceFirst')); }
    setSavingAi(true);
    const result = await attempt(() => runOnce(`ai-answers:${workspaceId}`, () => saveWorkspaceSettings(workspaceId, { aiAnswers: off ? 'off' : 'on' })));
    setSavingAi(false);
    if (!result.ok) { toast.error(result.error || t('aISettings.couldNotSaveAiSetting')); return failed(result.error); }
    setSavedHere({ over: initialAiOff, off });
    toast.success(off ? t('aISettings.aiAnswersTurnedOff') : t('aISettings.aiAnswersTurned'));
    return ok(undefined);
  };
  const saveWorldScope = async () => {
    if (!workspaceId) { toast.error(t('aISettings.selectWorkspaceFirst')); return; }
    setSavingWorldScope(true);
    const result = await attempt(() => runOnce(`assistant-world-scope:${workspaceId}`, () =>
      saveWorkspaceSettings(workspaceId, { assistantWorldScope: worldScope || null })));
    setSavingWorldScope(false);
    if (!result.ok) { toast.error(result.error || t('aISettings.couldNotSaveAssistantWorld')); return; }
    toast.success(worldScope ? t('aISettings.assistantReadsLimitedWorld') : t('aISettings.assistantWorldBoundaryRemoved'));
  };
  const navigate = useUIStore(s => s.setActiveTab);
  const save = async () => {
    if (!workspaceId) { toast.error(t('aISettings.selectWorkspaceFirst')); return; }
    try {
      await saveWorkspaceSettings(workspaceId, { matchingThreshold: threshold });
      useLedgerStore.getState().setMatchingThreshold(threshold);
      toast.success(t('aISettings.matchingThresholdSaved'));
    } catch (err) { toast.error(err instanceof Error ? err.message : t('aISettings.couldNotSaveMatchingThreshold')); }
  };
  const reset = async () => {
    if (!workspaceId) { toast.error(t('aISettings.selectWorkspaceFirst')); return; }
    try {
      await runNamedCommand('autorule.reset', {}, { workspaceId });
      useLedgerStore.getState().setAnalyticalPatternCache({});
      toast.success(t('aISettings.learnedMatchingPatternsCleared'));
    } catch (err) { toast.error(err instanceof Error ? err.message : t('aISettings.couldNotClearMatchingPatterns')); }
  };
  return <div className="space-y-6">
    <section className="ledger-card space-y-4 p-6" aria-labelledby="ai-settings-title">
      <h2 id="ai-settings-title" className="text-xl font-bold">{t('aISettings.aiAssistant')}</h2>
      <p className="text-sm text-[var(--muted)]">{t('aISettings.assistantsAiProviderModelsConfigured')}</p>
      <p className="text-sm text-[var(--muted)]">{t('aISettings.youDoNotNeedEnter')}</p>
      {!canChange && <p className="text-sm text-[var(--muted)]">{t('aISettings.ownersAccountantsChangeAiSettings')}</p>}
      <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <label htmlFor="assistant-world-scope" className="block text-sm font-semibold">{t('aISettings.assistantWorldReadBoundary')}</label>
        <p className="text-xs text-[var(--muted)]">{t('aISettings.whenSetRecordLookupsRequire')}</p>
        <select id="assistant-world-scope" value={worldScope} onChange={event => setWorldScope(event.target.value)} disabled={!workspaceId || savingWorldScope || !canChange} className="input-field min-h-10 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-3 text-sm">
          <option value="">{t('aISettings.noWorldBoundary')}</option>
          {worldNodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
        </select>
        {canChange && <AsyncButton role="button" variant="secondary" onClick={saveWorldScope} disabled={!workspaceId || savingWorldScope} loadingText={t('aISettings.saving')} className="text-sm font-semibold">{t('aISettings.saveAssistantBoundary')}</AsyncButton>}
        {worldNodes.length === 0 && <p className="text-xs text-[var(--muted)]">{t('aISettings.createWorldAxisLeastOne')}</p>}
      </div>
      <fieldset className="space-y-2" disabled={savingAi || !canChange} aria-busy={savingAi}>
        <legend className="text-sm font-semibold">{t('aISettings.aiAnswers')}</legend>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="ai-answers" checked={!aiOff} onChange={() => void saveAi(false)} className="mt-1" />
          <span>{fillNodes(t('aISettings.questionsYourBooksCannotAnswer'), { on: <b>{t('aISettings.on')}</b> })}</span></label>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="ai-answers" checked={aiOff} onChange={() => void saveAi(true)} className="mt-1" />
          <span>{fillNodes(t('aISettings.onlyAnswersCalculatedFromYour'), { off: <b>{t('aISettings.off')}</b> })}</span></label>
      </fieldset>
      <FloRecordingSetting />
      <button type="button" onClick={() => navigate('copilot')} className="btn-primary font-semibold">{t('aISettings.openAiAssistant')}</button>
    </section>
    <RememberedChoices />
    <section className="ledger-card space-y-4 p-6" aria-labelledby="matching-title">
      <h2 id="matching-title" className="text-xl font-bold">{t('aISettings.matchingPreferences')}</h2>
      <label htmlFor="matching-threshold" className="block text-sm font-semibold">{t('aISettings.matchingConfidence', { threshold: Math.round(threshold * 100) })}</label>
      <input id="matching-threshold" type="range" min="0.50" max="0.99" step="0.01" value={threshold} onChange={e => setThreshold(Number(e.target.value))} disabled={!canChange} className="w-full" />
      <p className="text-sm text-[var(--muted)]">{t('aISettings.higherThresholdRequiresCloserMatch')}</p>
      {canChange && <AsyncButton role="button" variant="secondary" onClick={save} disabled={!workspaceId} loadingText={t('aISettings.saving')} className="text-sm font-semibold">{t('aISettings.saveMatchingThreshold')}</AsyncButton>}
    </section>
    <section className="ledger-card space-y-3 p-6" aria-labelledby="patterns-title">
      <h2 id="patterns-title" className="text-xl font-bold">{t('aISettings.learnedMatchingPatterns')}</h2>
      <p className="text-sm text-[var(--muted)]">{t('aISettings.clearLearnedPatternsWorkspaceYour')}</p>
      {canClear
        ? <AsyncButton role="button" variant="secondary" onClick={reset} disabled={!workspaceId} loadingText={t('aISettings.clearing')} className="text-sm font-semibold">{t('aISettings.clearLearnedPatterns')}</AsyncButton>
        : <p className="text-sm text-[var(--muted)]">{t('aISettings.ownersAccountantsBookkeepersClearPatterns')}</p>}
    </section>
  </div>;
}

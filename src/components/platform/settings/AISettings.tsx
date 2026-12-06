import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { runNamedCommand } from '../../../lib/commandByName';
import AsyncButton from '../../ui/AsyncButton';
import RememberedChoices from './RememberedChoices';
import { attempt, failed, ok, runOnce, type ActionResult } from '../../../lib/serverAction';

/** Model and provider configuration belongs to the server; this screen must not imply otherwise. */
export default function AISettings() {
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  return <AISettingsContent key={workspace?.id || 'none'} workspaceId={workspace?.id} initialThreshold={workspace?.matchingThreshold ?? 0.85}
    initialAiOff={(workspace as { aiAnswers?: string } | undefined)?.aiAnswers === 'off'} />;
}

function AISettingsContent({ workspaceId, initialThreshold, initialAiOff }: { workspaceId?: string; initialThreshold: number; initialAiOff: boolean }) {
  const [threshold, setThreshold] = useState(initialThreshold);
  // what this panel saved, tied to the value it was saved over: when the workspace's value changes
  // (another owner, or the snapshot catching up) the saved workspace value is shown instead
  const [savedHere, setSavedHere] = useState<{ over: boolean; off: boolean } | null>(null);
  const aiOff = savedHere && savedHere.over === initialAiOff ? savedHere.off : initialAiOff;
  const [savingAi, setSavingAi] = useState(false);
  // one write at a time (runOnce), and the radios are disabled while it runs, so a later choice
  // never races an earlier one still in flight
  const saveAi = async (off: boolean): Promise<ActionResult> => {
    if (!workspaceId) { toast.error('Select a workspace first.'); return failed('Select a workspace first.'); }
    setSavingAi(true);
    const result = await attempt(() => runOnce(`ai-answers:${workspaceId}`, () => saveWorkspaceSettings(workspaceId, { aiAnswers: off ? 'off' : 'on' })));
    setSavingAi(false);
    if (!result.ok) { toast.error(result.error || 'Could not save the AI setting.'); return failed(result.error); }
    setSavedHere({ over: initialAiOff, off });
    toast.success(off ? 'AI answers turned off.' : 'AI answers turned on.');
    return ok(undefined);
  };
  const navigate = useUIStore(s => s.setActiveTab);
  const save = async () => {
    if (!workspaceId) { toast.error('Select a workspace first.'); return; }
    try {
      await saveWorkspaceSettings(workspaceId, { matchingThreshold: threshold });
      useLedgerStore.getState().setMatchingThreshold(threshold);
      toast.success('Matching threshold saved.');
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not save the matching threshold.'); }
  };
  const reset = async () => {
    if (!workspaceId) { toast.error('Select a workspace first.'); return; }
    try {
      await runNamedCommand('autorule.reset', {}, { workspaceId });
      useLedgerStore.getState().setAnalyticalPatternCache({});
      toast.success('Learned matching patterns cleared.');
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not clear matching patterns.'); }
  };
  return <div className="space-y-6">
    <section className="ledger-card space-y-4 p-6" aria-labelledby="ai-settings-title">
      <h2 id="ai-settings-title" className="text-xl font-bold">AI assistant</h2>
      <p className="text-sm text-[var(--muted)]">The assistant’s AI provider and models are configured by the service, not by a setting on this page. Some questions are answered directly from your books without an AI model. Other AI features may use different services.</p>
      <p className="text-sm text-[var(--muted)]">You do not need to enter an API key here. The assistant can suggest drafts, but changes only reach your books after you review and accept them.</p>
      <fieldset className="space-y-2" disabled={savingAi} aria-busy={savingAi}>
        <legend className="text-sm font-semibold">AI answers</legend>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="ai-answers" checked={!aiOff} onChange={() => void saveAi(false)} className="mt-1" />
          <span><b>On</b>: questions your books cannot answer directly are answered by AI and use AI credits.</span></label>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="ai-answers" checked={aiOff} onChange={() => void saveAi(true)} className="mt-1" />
          <span><b>Off</b>: only answers calculated from your books. No AI is used and no AI credits are spent.</span></label>
      </fieldset>
      <button type="button" onClick={() => navigate('copilot')} className="min-h-11 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white">Open AI assistant</button>
    </section>
    <RememberedChoices />
    <section className="ledger-card space-y-4 p-6" aria-labelledby="matching-title">
      <h2 id="matching-title" className="text-xl font-bold">Matching preferences</h2>
      <label htmlFor="matching-threshold" className="block text-sm font-semibold">Matching confidence: {Math.round(threshold * 100)}%</label>
      <input id="matching-threshold" type="range" min="0.50" max="0.99" step="0.01" value={threshold} onChange={e => setThreshold(Number(e.target.value))} className="w-full" />
      <p className="text-sm text-[var(--muted)]">A higher threshold requires a closer match before a pattern is applied.</p>
      <AsyncButton variant="secondary" onClick={save} disabled={!workspaceId} loadingText="Saving…" className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">Save matching threshold</AsyncButton>
    </section>
    <section className="ledger-card space-y-3 p-6" aria-labelledby="patterns-title">
      <h2 id="patterns-title" className="text-xl font-bold">Learned matching patterns</h2>
      <p className="text-sm text-[var(--muted)]">Clear learned patterns for this workspace. Your structured rules are kept.</p>
      <AsyncButton variant="secondary" onClick={reset} disabled={!workspaceId} loadingText="Clearing…" className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">Clear learned patterns</AsyncButton>
    </section>
  </div>;
}

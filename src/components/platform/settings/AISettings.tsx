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
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const hasWorld = (workspace?.dimensions || []).some(axis => axis.id === 'world' && axis.isWorld === true);
  const worldNodes = hasWorld ? nodes.filter(node => node.dimensionId === 'world' && node.status !== 'archived').map(node => ({ id: node.id, name: node.description })) : [];
  return <AISettingsContent key={workspace?.id || 'none'} workspaceId={workspace?.id} initialThreshold={workspace?.matchingThreshold ?? 0.85}
    initialAiOff={(workspace as { aiAnswers?: string } | undefined)?.aiAnswers === 'off'}
    initialWorldScope={(workspace as { assistantWorldScope?: string | null } | undefined)?.assistantWorldScope || ''} worldNodes={worldNodes} />;
}

function AISettingsContent({ workspaceId, initialThreshold, initialAiOff, initialWorldScope, worldNodes }: { workspaceId?: string; initialThreshold: number; initialAiOff: boolean; initialWorldScope: string; worldNodes: Array<{ id: string; name: string }> }) {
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
    if (!workspaceId) { toast.error('Select a workspace first.'); return failed('Select a workspace first.'); }
    setSavingAi(true);
    const result = await attempt(() => runOnce(`ai-answers:${workspaceId}`, () => saveWorkspaceSettings(workspaceId, { aiAnswers: off ? 'off' : 'on' })));
    setSavingAi(false);
    if (!result.ok) { toast.error(result.error || 'Could not save the AI setting.'); return failed(result.error); }
    setSavedHere({ over: initialAiOff, off });
    toast.success(off ? 'AI answers turned off.' : 'AI answers turned on.');
    return ok(undefined);
  };
  const saveWorldScope = async () => {
    if (!workspaceId) { toast.error('Select a workspace first.'); return; }
    setSavingWorldScope(true);
    const result = await attempt(() => runOnce(`assistant-world-scope:${workspaceId}`, () =>
      saveWorkspaceSettings(workspaceId, { assistantWorldScope: worldScope || null })));
    setSavingWorldScope(false);
    if (!result.ok) { toast.error(result.error || 'Could not save the assistant world boundary.'); return; }
    toast.success(worldScope ? 'Assistant reads are limited to this world.' : 'Assistant world boundary removed.');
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
      <div className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <label htmlFor="assistant-world-scope" className="block text-sm font-semibold">Assistant world read boundary</label>
        <p className="text-xs text-[var(--muted)]">When set, record lookups require an exact world tag. Broad report and book-question tools are disabled because they cannot guarantee a world-only result; chat history and turn-result replay are also withheld. This does not change what workspace members can read elsewhere.</p>
        <select id="assistant-world-scope" value={worldScope} onChange={event => setWorldScope(event.target.value)} disabled={!workspaceId || savingWorldScope} className="input-field min-h-10 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-3 text-sm">
          <option value="">No world boundary</option>
          {worldNodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
        </select>
        <AsyncButton variant="secondary" onClick={saveWorldScope} disabled={!workspaceId || savingWorldScope} loadingText="Saving…" className="min-h-10 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50">Save assistant boundary</AsyncButton>
        {worldNodes.length === 0 && <p className="text-xs text-[var(--muted)]">Create a world axis and at least one world value to configure this boundary.</p>}
      </div>
      <fieldset className="space-y-2" disabled={savingAi} aria-busy={savingAi}>
        <legend className="text-sm font-semibold">AI answers</legend>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="ai-answers" checked={!aiOff} onChange={() => void saveAi(false)} className="mt-1" />
          <span><b>On</b>: questions your books cannot answer directly are answered by AI and use AI credits.</span></label>
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="ai-answers" checked={aiOff} onChange={() => void saveAi(true)} className="mt-1" />
          <span><b>Off</b>: only answers calculated from your books. No AI is used and no AI credits are spent.</span></label>
      </fieldset>
      <button type="button" onClick={() => navigate('copilot')} className="min-h-11 rounded-lg bg-[var(--brass)] px-4 text-sm font-semibold text-[var(--on-brass)]">Open AI assistant</button>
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

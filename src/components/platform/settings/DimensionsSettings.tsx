import { RowTable } from '../../ui/RowTable';
import { runCommand, commandErrorMessage, ServerCommandError } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { displayDimensionName } from '../../../lib/dimensionUtils';
import { mergeDimensionDrafts } from '../../../lib/dimensionDrafts';
import { normalizeSearchText } from '../../../lib/textNormalization';
import {
  addDimensionAxisInline,
  matchDimensionNode,
  registerDimensionNodeInline,
  setDimensionNodeAliasesInline,
  setDimensionNodeStatusInline } from '../../../lib/dimensionNodeActions';
import { slashConversionPlan, treeOrder } from '../../../lib/labelTree';
import { LabelCurrencySelect, LabelParentSelect, SlashConversionOffer } from './LabelTreeControls';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { currencyDefaultText } from '../../../locales/areas/currency-default';
import { useArea } from '../../../locales/useArea';
import { attempt, identityScope } from '../../../lib/serverAction';
import { RecordInlineField } from '../../ui/RecordInlineField';
import { WorkspaceDimensionName } from './WorkspaceDimensionName';
import { RequiredLabelRules } from './RequiredLabelRules';
import { LabelRoles } from './LabelRoles';
import { LabelImportExport } from './LabelImportExport';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import React, { useState, useEffect, useRef } from 'react';
import { Plus, Archive, Check, Database, Layers, RefreshCw, ShieldCheck, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { saveWorkspaceAxes } from '../../../lib/workspaceSettingsSave';
import { saveDimensionNodes } from '../../../lib/recordWrites';
import { db } from '../../../firebase';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { 
  DimensionDefinition, 
  DimensionNode 
} from '../../../types';
import { 
  DEFAULT_WORKSPACE_DIMENSIONS, 
  suggestNextDimensionNodeId, 
  migrateWorkspaceDimensionNodes,
  backfillDimensionNodesFromTransactions
} from '../../../lib/dimensionUtils';
import AsyncButton from '../../ui/AsyncButton';
import { Labelled } from '../../ui/Labelled';

function EditableNodeAliases({
  initialValue,
  onCommit
}: {
  initialValue: string;
  onCommit: (newVal: string) => void;
}) {
  const [val, setVal] = useState(initialValue);
  const [prevInitial, setPrevInitial] = useState(initialValue);

  if (initialValue !== prevInitial) {
    setPrevInitial(initialValue);
    setVal(initialValue);
  }

  return (
    <input aria-label="Value aliases"
      type="text"
      value={val}
      onChange={e => setVal(e.target.value)}
      onBlur={() => {
        if (val !== initialValue) {
          onCommit(val);
        }
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        }
      }}
      placeholder="e.g. Alias 1, Alias 2"
      className="input-field w-full bg-[var(--surface)] border border-[var(--line)] focus:border-[var(--focus)] rounded-lg px-2.5 py-1 text-xs text-[var(--muted)] outline-none"
    />
  );
}

/** Settings view for managing workspace dimension axes, label nodes, aliases, and required-account rules. */
function DimensionsSettingsContent() {
  const role = useCurrentRole();
  const canWrite = hasRoleAtLeast(role, 'bookkeeper');
  const canAdmin = hasRoleAtLeast(role, 'accountant');
  const home = useBookCurrency();
  const currencyText = useArea(currencyDefaultText);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const transactions = useLedgerStore(s => s.transactions);
  const setTransactions = useLedgerStore(s => s.setTransactions);
  const storeDimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const storeSetDimensionNodes = useLedgerStore(s => s.setDimensionNodes);

  const [dimensions, setDimensions] = useState<DimensionDefinition[]>(() => {
    return currentWorkspace?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS;
  });

  const [dimensionNodes, setDimensionNodes] = useState<DimensionNode[]>(storeDimensionNodes);

  const previousSource = useRef(storeDimensionNodes);
  useEffect(() => {
    const previous = previousSource.current;
    previousSource.current = storeDimensionNodes;
    setDimensionNodes(draft => mergeDimensionDrafts(storeDimensionNodes, draft, previous));
  }, [storeDimensionNodes]);

  const [isSaving, setIsSaving] = useState(false);
  const [isMigrating, setIsMigrating] = useState(false);

  // Form state for adding new axis
  const [newAxisId, setNewAxisId] = useState('');
  const [newAxisName, setNewAxisName] = useState('');
  const [showAddAxis, setShowAddAxis] = useState(false);
  const [isAddingAxis, setIsAddingAxis] = useState(false);
  const addingAxisRef = useRef(false);

  // Form state for adding node per axis
  const [newNodeInputs, setNewNodeInputs] = useState<Record<string, { description: string; aliases: string }>>({});
  const [addingNodeAxis, setAddingNodeAxis] = useState<string | null>(null);
  const addingNodeRef = useRef<Set<string>>(new Set());

  const handleNodeInputChange = (dimId: string, field: 'description' | 'aliases', value: string) => {
    setNewNodeInputs(prev => ({ ...prev, [dimId]: { ...(prev[dimId] || { description: '', aliases: '' }), [field]: value } }));
  };

  /** Returns true when an Enter keystroke is part of an active IME composition session. */
  const isImeEnter = (e: React.KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

  /** Registers a new label node immediately, or merges newly entered aliases when the label already exists. */
  const handleAddNode = async (dimId: string): Promise<boolean> => {
    if (!canWrite || addingNodeRef.current.has(dimId)) return false;
    const input = newNodeInputs[dimId];
    const trimmedDesc = input?.description.trim() || '';
    if (!trimmedDesc) {
      toast.error('Please enter a description for the new value');
      return false;
    }

    const aliasesArray = input.aliases ? input.aliases.split(',').map(a => a.trim()).filter(Boolean) : [];
    const aliasKey = (value: string) => normalizeSearchText(value).trim();
    const computeFreshAliases = (node: DimensionNode) => {
      const existingKeys = new Set([node.description, ...(node.aliases || [])].map(aliasKey));
      const fresh: string[] = [];
      for (const candidate of aliasesArray) {
        const key = aliasKey(candidate);
        if (key && !existingKeys.has(key)) { existingKeys.add(key); fresh.push(candidate); }
      }
      return fresh;
    };

    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    addingNodeRef.current.add(dimId);
    setAddingNodeAxis(dimId);
    try {
      const priorMatch = matchDimensionNode(useLedgerStore.getState().dimensionNodes || [], dimId, trimmedDesc);
      if (priorMatch && priorMatch.status !== 'archived') {
        const freshAliases = computeFreshAliases(priorMatch);
        if (freshAliases.length > 0) {
          const aliasRes = await attempt(() => setDimensionNodeAliasesInline(dimId, priorMatch.id, [...(priorMatch.aliases || []), ...freshAliases]));
          if (!scope.isCurrent()) return false;
          if (!aliasRes.ok) { toast.error(aliasRes.error); return false; }
          setDimensionNodes(useLedgerStore.getState().dimensionNodes);
          setNewNodeInputs(prev => ({ ...prev, [dimId]: { description: '', aliases: '' } }));
          toast.success(`Added aliases to existing label ${priorMatch.id} ("${priorMatch.description}")`);
          return true;
        }
        toast.info(`Label "${priorMatch.description}" (${priorMatch.id}) already exists.`);
        return true;
      }

      const res = await attempt(() => registerDimensionNodeInline(dimId, trimmedDesc, aliasesArray));
      if (!scope.isCurrent()) return false;
      if (!res.ok) { toast.error(res.error); return false; }

      const missingRemoteAliases = computeFreshAliases(res.value);
      if (missingRemoteAliases.length > 0) {
        const aliasRes = await attempt(() => setDimensionNodeAliasesInline(dimId, res.value.id, [...(res.value.aliases || []), ...missingRemoteAliases]));
        if (!scope.isCurrent()) return false;
        if (!aliasRes.ok) { toast.error(aliasRes.error); return false; }
      }
      setDimensionNodes(useLedgerStore.getState().dimensionNodes);
      setNewNodeInputs(prev => ({ ...prev, [dimId]: { description: '', aliases: '' } }));
      toast.success(
        priorMatch?.status === 'archived'
          ? `Restored archived label ${res.value.id} ("${res.value.description}")`
          : `Saved value ${res.value.id} ("${res.value.description}")`,
      );
      return true;
    } finally {
      addingNodeRef.current.delete(dimId);
      if (scope.isCurrent()) setAddingNodeAxis(curr => (curr === dimId ? null : curr));
    }
  };

  /** Persists updated comma-separated aliases for an existing DimensionNode immediately. */
  const handleUpdateNodeAliases = async (nodeId: string, dimId: string, aliasesStr: string): Promise<boolean> => {
    if (!canWrite) return false;
    const aliasesArray = aliasesStr.split(',').map(a => a.trim()).filter(Boolean);
    const scope = identityScope(
      () => useAuthStore.getState().user?.uid,
      () => useAuthStore.getState().currentWorkspaceId,
    );
    const res = await attempt(() => setDimensionNodeAliasesInline(dimId, nodeId, aliasesArray));
    if (!scope.isCurrent()) return false;
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    setDimensionNodes(prev => prev.map(n => {
      if (n.id === nodeId && n.dimensionId === dimId) {
        return { ...n, aliases: aliasesArray };
      }
      return n;
    }));
    return true;
  };

  /** Toggles a DimensionNode between active and archived immediately in the database and store. */
  const handleToggleArchiveNode = async (nodeId: string, dimId: string): Promise<boolean> => {
    if (!canWrite) return false;
    const target = dimensionNodes.find(n => n.id === nodeId && n.dimensionId === dimId);
    const nextStatus = target?.status === 'archived' ? 'active' : 'archived';
    const scope = identityScope(
      () => useAuthStore.getState().user?.uid,
      () => useAuthStore.getState().currentWorkspaceId,
    );
    const res = await attempt(() => setDimensionNodeStatusInline(dimId, nodeId, nextStatus));
    if (!scope.isCurrent()) return false;
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    setDimensionNodes(prev => prev.map(n => {
      if (n.id === nodeId && n.dimensionId === dimId) {
        return { ...n, status: nextStatus };
      }
      return n;
    }));
    toast.success(nextStatus === 'archived' ? `Archived label ${nodeId}` : `Restored label ${nodeId}`);
    return true;
  };

  const handleUpdateAxisName = (axisId: string, newName: string) => {
    setDimensions(prev => prev.map(d => {
      if (d.id === axisId) {
        return { ...d, name: newName };
      }
      return d;
    }));
  };

  /** Creates and persists a new workspace dimension axis immediately for owners and accountants. */
  const handleAddAxis = async (): Promise<boolean> => {
    if (!canAdmin || addingAxisRef.current) return false;
    const submittedName = newAxisName.trim();
    const submittedKey = newAxisId.trim() || undefined;
    if (!submittedName) {
      toast.error('Display name is required');
      return false;
    }
    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    addingAxisRef.current = true;
    setIsAddingAxis(true);
    try {
      const res = await attempt(() => addDimensionAxisInline(submittedName, submittedKey));
      if (!scope.isCurrent()) return false;
      if (!res.ok) {
        toast.error(res.error);
        return false;
      }
      const updatedDims = useAuthStore.getState().getCurrentWorkspace()?.dimensions;
      setDimensions(updatedDims || [...dimensions, res.value]);
      setNewAxisId('');
      setNewAxisName('');
      setShowAddAxis(false);
      toast.success(`Saved label "${res.value.name}" (${res.value.id})`);
      return true;
    } finally {
      addingAxisRef.current = false;
      if (scope.isCurrent()) setIsAddingAxis(false);
    }
  };

  const handleSaveChanges = async () => {
    if (!currentWorkspaceId) return;
    setIsSaving(true);
    try {
      if (db) {
        await saveWorkspaceAxes(currentWorkspaceId, dimensions);

        // one command for the values: the batch was atomic inside this tab and nothing more — no workspace check
        // on each row, no audit line, and `updatedAt` from the browser's clock
        await saveDimensionNodes(currentWorkspaceId, dimensionNodes);
      }

      // Update store slice
      storeSetDimensionNodes(dimensionNodes);

      // Update local workspace store
      const allWorkspaces = useAuthStore.getState().workspaces;
      const updated = allWorkspaces.map(w => {
        if (w.id === currentWorkspaceId) {
          return { ...w, dimensions };
        }
        return w;
      });
      setWorkspaces(updated);

      toast.success('Labels and values saved successfully');
    } catch (err) {
      console.error('Failed to save dimension settings:', err);
      toast.error(`Save failed: ${(err as Error).message || err}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleRunMigration = async () => {
    if (!currentWorkspaceId) return;
    setIsMigrating(true);
    try {
      const { updatedTransactions, updatedNodes, migrationCount } = migrateWorkspaceDimensionNodes(
        transactions,
        dimensionNodes,
        dimensions
      );

      if (migrationCount === 0 && updatedNodes.length === dimensionNodes.length) {
        toast.info('All transaction dimension values are already stored as stable node IDs.');
        setIsMigrating(false);
        return;
      }

      // Persist full workspace dimension migration atomically on the server before updating local caches
      if (db) {
        let migrationMissing = false;
        try {
          await runCommand({ path: '/api/v1/transactions/migrate-dimensions', method: 'POST', body: { workspaceId: currentWorkspaceId, dimensions } });
        } catch (err) {
          // 404 is the older server without the bulk migration: fall back to writing in batches
          if (err instanceof ServerCommandError && err.status === 404) migrationMissing = true;
          else throw err;
        }
        if (migrationMissing) {
          const chunkSize = 450;
          const changedTransactions = updatedTransactions.filter((tx, idx) => {
            if (!tx.id) return false;
            const prev = transactions[idx];
            return Boolean(prev && tx !== prev && JSON.stringify(tx.lines) !== JSON.stringify(prev.lines));
          });
          const chunks: Array<Array<{ id: string; data: { lines: typeof updatedTransactions[number]['lines'] } }>> = [];
          for (let i = 0; i < changedTransactions.length; i += chunkSize) {
            const updates = changedTransactions.slice(i, i + chunkSize).map(tx => ({ id: tx.id, data: { lines: tx.lines } }));
            if (updates.length > 0) chunks.push(updates);
          }
          await Promise.all(chunks.map(async updates => {
            await runCommand({ path: '/api/v1/transactions/batch', method: 'POST', body: { workspaceId: currentWorkspaceId, updates } });
          }));
        }
      }

      setDimensionNodes(updatedNodes);
      setTransactions(updatedTransactions);

      // Update store slice
      storeSetDimensionNodes(updatedNodes);

      // Update local workspace store
      const allWorkspaces = useAuthStore.getState().workspaces;
      const updated = allWorkspaces.map(w => {
        if (w.id === currentWorkspaceId) {
          return { ...w, dimensions };
        }
        return w;
      });
      setWorkspaces(updated);

      toast.success(`Migration complete! Converted ${migrationCount} free-text labels to stable node IDs.`);
    } catch (err) {
      console.error('Migration failed:', err);
      toast.error(`Migration failed: ${commandErrorMessage(err, uiLanguageNow())}`);
    } finally {
      setIsMigrating(false);
    }
  };

  const handleRunBackfillOnly = async () => {
    if (!currentWorkspaceId) return;
    setIsMigrating(true);
    try {
      const { allNodes, createdCount } = backfillDimensionNodesFromTransactions(
        transactions,
        dimensionNodes,
        dimensions
      );

      if (createdCount === 0) {
        toast.info('All historical free-text paths are already backed by registered nodes.');
        setIsMigrating(false);
        return;
      }

      setDimensionNodes(allNodes);

      if (db) await saveDimensionNodes(currentWorkspaceId, allNodes);

      // Update store slice
      storeSetDimensionNodes(allNodes);

      const allWorkspaces = useAuthStore.getState().workspaces;
      const updated = allWorkspaces.map(w => {
        if (w.id === currentWorkspaceId) {
          return { ...w, dimensions };
        }
        return w;
      });
      setWorkspaces(updated);

      toast.success(`One-time backfill complete: minted ${createdCount} new nodes from transaction paths.`);
    } catch (err) {
      console.error('Backfill failed:', err);
      toast.error(`Backfill failed: ${(err as Error).message || err}`);
    } finally {
      setIsMigrating(false);
    }
  };

  return (
    <div className="space-y-10">
      {/* Overview Banner */}
      <div className="p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-[var(--brass)]/10 text-[var(--brass-text)] rounded-2xl">
            <Layers aria-hidden="true" size={22} />
          </div>
          <div>
            <h2 className="text-xl font-bold text-[var(--text)] tracking-tight">Labels</h2>
            <p className="text-xs text-[var(--muted)]">Labels group line amounts in reports; tags help you find records.</p>
            <p className="text-xs text-[var(--muted)] font-medium">
              Create labels such as Property or Project, then add values to group amounts in your reports.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
          <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-xs space-y-1">
            <div className="flex items-center gap-2 text-[var(--muted)] font-bold uppercase tracking-wider text-xs">
              <Lock aria-hidden="true" size={12} className="text-[var(--brass-text)]" /> Stable label ID
            </div>
            <p className="text-[var(--muted)] font-medium leading-relaxed">
              Label keys (e.g., <code className="text-[var(--brass-text)] font-bold">category</code>, <code className="text-[var(--brass-text)] font-bold">project</code>) cannot be renamed to prevent orphaned querying history.
            </p>
          </div>

          <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-xs space-y-1">
            <div className="flex items-center gap-2 text-[var(--muted)] font-bold uppercase tracking-wider text-xs">
              <ShieldCheck aria-hidden="true" size={12} className="text-[var(--pos)]" /> Stable value Identity
            </div>
            <p className="text-[var(--muted)] font-medium leading-relaxed">
              Transactions store short stable codes (e.g. <code className="text-[var(--pos)] dark:text-[var(--pos)] font-bold">P1</code>). Changing the description instantly updates all past transactions.
            </p>
          </div>

          <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-xs space-y-1">
            <div className="flex items-center gap-2 text-[var(--muted)] font-bold uppercase tracking-wider text-xs">
              <Archive aria-hidden="true" size={12} className="text-[var(--warn)]" /> Append-Only Archiving
            </div>
            <p className="text-[var(--muted)] font-medium leading-relaxed">
              Values are archived rather than deleted, keeping existing transaction lines valid while hiding old categories from new entries.
            </p>
          </div>
        </div>
      </div>

      {/* Migration Card */}
      {canWrite && (
      <div className="p-6 bg-gradient-to-r from-[var(--brass)]/20 border-[var(--brass-line)]/10 to-transparent border border-[var(--brass)]/20 rounded-[28px] flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="space-y-1 max-w-xl">
          <div className="inline-flex items-center gap-2 px-2.5 py-0.5 bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-full text-xs font-bold uppercase tracking-widest">
            <Database aria-hidden="true" size={12} /> Auto-Migration Engine
          </div>
          <h3 className="text-base font-bold text-[var(--text)]">Migrate Free-Text Labels to Values</h3>
          <p className="text-xs text-[var(--muted)] font-medium">
            Scans all existing transaction lines, automatically mints node records for free-text dimension labels, and rewrites lines to store stable node IDs.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
          <AsyncButton
            type="button"
            loading={isMigrating}
            onClick={handleRunBackfillOnly}
            className="px-4 py-3 bg-[var(--surface)] border border-[var(--brass)]/40 hover:bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] font-bold text-xs rounded-xl shadow-sm transition-all flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Database aria-hidden="true" size={14} />
            One-Time Value backfill
          </AsyncButton>

          <AsyncButton
            type="button"
            loading={isMigrating}
            onClick={handleRunMigration}
            className="px-6 py-3 bg-[var(--brass)] hover:bg-[var(--brass)] text-[var(--on-brass)] font-bold text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <RefreshCw aria-hidden="true" size={14} className={isMigrating ? "animate-spin" : ""} />
            Run Full Migration Sweep
          </AsyncButton>
        </div>
      </div>
      )}

      {/* Dimension Axes & Nodes */}
      <div className="space-y-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[var(--text)]">Configured labels ({dimensions.length})</h2>
          {canAdmin && (
            <button
              type="button"
              onClick={() => setShowAddAxis(!showAddAxis)}
              className="px-4 py-2 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)]/50 text-[var(--text)] text-xs font-bold rounded-xl transition-all flex items-center gap-2"
            >
              <Plus aria-hidden="true" size={14} /> Add label
            </button>
          )}
        </div>

        {canAdmin && showAddAxis && (
          <div className="p-6 bg-[var(--surface)] border border-[var(--brass)]/30 rounded-2xl space-y-4 animate-fadeIn">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--brass-text)]">Add label</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <Labelled labelClassName="text-xs font-bold text-[var(--muted)] uppercase" label="Label key / ID (Optional — auto-generated if blank)">
                  <input
                    type="text"
                    disabled={isAddingAxis}
                    value={newAxisId}
                    onChange={e => setNewAxisId(e.target.value)}
                    placeholder="e.g. cost_center or vehicle"
                    className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs text-[var(--text)] outline-none focus:border-[var(--focus)] font-mono disabled:opacity-50"
                  />
                </Labelled>
              </div>
              <div className="space-y-1">
                <Labelled labelClassName="text-xs font-bold text-[var(--muted)] uppercase" label="Display Name">
                  <input
                    type="text"
                    disabled={isAddingAxis}
                    value={newAxisName}
                    onChange={e => setNewAxisName(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !isImeEnter(e)) {
                        e.preventDefault();
                        void handleAddAxis();
                      }
                    }}
                    placeholder="e.g. Cost Center or Property"
                    className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs text-[var(--text)] outline-none focus:border-[var(--focus)] disabled:opacity-50"
                  />
                </Labelled>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isAddingAxis}
                onClick={() => setShowAddAxis(false)}
                className="px-4 py-2 text-xs font-bold text-[var(--muted)] hover:text-[var(--faint)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isAddingAxis}
                onClick={() => { void handleAddAxis(); }}
                className="px-5 py-2 btn-tonal hover:bg-[var(--brass)] font-bold text-xs rounded-xl disabled:opacity-50"
              >
                Create label
              </button>
            </div>
          </div>
        )}

        {dimensions.map(dim => {
          const axisNodes = dimensionNodes.filter(n => n.dimensionId === dim.id);
          const axisTree = treeOrder(dimensionNodes, dim.id);
          const slashPlan = slashConversionPlan(dimensionNodes, dim.id);
          const nextSuggestedId = suggestNextDimensionNodeId(dim.id, dimensionNodes);
          const nodeInput = newNodeInputs[dim.id] || { description: '', aliases: '' };

          return (
            <div key={dim.id} className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-3xl space-y-6 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[var(--line)]">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <WorkspaceDimensionName axis={dim} onSaved={value => handleUpdateAxisName(dim.id, value)} />
                    <span className="px-2 py-0.5 bg-[var(--surface)] text-[var(--brass-text)] font-mono text-xs rounded-lg font-bold">
                      {dim.id}
                    </span>
                    {dim.systemDefault && (
                      <span className="px-2 py-0.5 bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] text-xs font-bold uppercase rounded-full">
                        System Default
                      </span>
                    )}
                    {dim.isWorld && (
                      <span className="px-2 py-0.5 bg-[var(--brass)]/10 text-[var(--brass-text)] text-xs font-bold uppercase rounded-full">
                        Company
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--muted)]">
                    Label key ID: <span className="font-mono text-[var(--muted)]">{dim.id}</span> (Immutable) — {axisNodes.length} registered value{axisNodes.length === 1 ? '' : 's'}
                  </p>
                </div>
              </div>

              {/* Node List Table */}
              {canWrite && <SlashConversionOffer dimensionId={dim.id} plan={slashPlan} onChanged={() => setDimensionNodes(useLedgerStore.getState().dimensionNodes)} />}
              {axisNodes.length > 0 ? (
                <div className="overflow-x-auto" role="region" aria-label={`Label values table for ${dim.id}`} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
                  <RowTable
caption={"Labels"}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)] text-xs font-bold text-[var(--muted)] uppercase tracking-wider"}
bodyClassName={"divide-y divide-[var(--line)]"}
rows={axisTree}
rowKey={({ node }) => node.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={({ node }) => node.status === 'archived' ? 'opacity-50 bg-[var(--surface)]/30' : ''}
columns={[
{ header: "Value ID", headClassName: "py-2 px-3 w-24", className: "py-2.5 px-3 font-mono font-bold text-[var(--brass-text)] text-xs", cell: ({ node }) => (node.id) },
{ header: "Display Description", headClassName: "py-2 px-3", className: "py-2.5 px-3", cell: ({ node, depth }) => (<div style={{ paddingInlineStart: `${depth * 1.25}rem` }}>
                              <RecordInlineField collection="dimensionNodes" record={node} documentId={`${currentWorkspaceId}_${dim.id}_${node.id}`} field="description" label={`Label ${dim.id} ${node.id}`} canEdit={canWrite} />
                            </div>) },
{ header: "Parent", headClassName: "py-2 px-3", className: "py-2.5 px-3", cell: ({ node }) => (<LabelParentSelect dimensionId={dim.id} node={node} nodes={dimensionNodes} canWrite={canWrite} onChanged={() => setDimensionNodes(useLedgerStore.getState().dimensionNodes)} />) },
{ header: currencyText('labelColumn'), headClassName: "py-2 px-3", className: "py-2.5 px-3", cell: ({ node }) => (<LabelCurrencySelect dimensionId={dim.id} node={node} home={home} canWrite={canWrite} onChanged={() => setDimensionNodes(useLedgerStore.getState().dimensionNodes)} />) },
{ header: "Aliases (CSV)", headClassName: "py-2 px-3", className: "py-2.5 px-3", cell: ({ node }) => (canWrite ? <EditableNodeAliases initialValue={(node.aliases || []).join(', ')} onCommit={newVal => { void handleUpdateNodeAliases(node.id, dim.id, newVal); }} /> : <span>{(node.aliases || []).join(', ')}</span>) },
{ header: "Status", headClassName: "py-2 px-3 w-28", className: "py-2.5 px-3", cell: ({ node }) => (node.status === 'archived' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-[var(--warn)]/10 text-[var(--warn)] text-xs font-bold rounded-full">
                                <Archive aria-hidden="true" size={10} /> Archived
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-[var(--pos)]/10 text-[var(--pos)] text-xs font-bold rounded-full">
                                <Check aria-hidden="true" size={10} /> Active
                              </span>
                            )) },
{ header: "Actions", headClassName: "py-2 px-3 w-28 text-right", className: "py-2.5 px-3 text-right", cell: ({ node }) => (canWrite ? (
                              <button
                                type="button"
                                onClick={() => { void handleToggleArchiveNode(node.id, dim.id); }}
                                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition-all ${
                                  node.status === 'archived'
                                    ? 'bg-[var(--pos)]/10 text-[var(--pos)] hover:bg-[var(--pos)]/20'
                                    : 'bg-[var(--warn)]/10 text-[var(--warn)] hover:bg-[var(--warn)]/20'
                                }`}
                              >
                                {node.status === 'archived' ? 'Unarchive' : 'Archive'}
                                <span className="sr-only"> {displayDimensionName(dim)} {node.description}</span>
                              </button>
                            ) : (
                              <span className="text-[var(--muted)]">—</span>
                            )) }
]}
/>
                </div>
              ) : (
                <div className="py-6 text-center border border-dashed border-[var(--line)] rounded-2xl text-xs text-[var(--muted)]">
                  No registered values for <span className="font-bold text-[var(--muted)]">{displayDimensionName(dim)}</span> yet.{canWrite ? ' Add one below.' : ''}
                </div>
              )}

              {/* Add New Node Row */}
              {canWrite && (
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-[var(--brass-text)] flex items-center justify-between">
                  <span>Add a value</span>
                  <span className="font-mono text-[var(--muted)]">Next ID: <strong className="text-[var(--brass-text)]">{nextSuggestedId}</strong></span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                  <div className="sm:col-span-2 font-mono text-xs font-bold text-[var(--brass-text)] px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-center">
                    {nextSuggestedId}
                  </div>
                  <div className="sm:col-span-5">
                    <input aria-label={`Display Description for new ${displayDimensionName(dim)} value`}
                      type="text"
                      dir="auto"
                      disabled={addingNodeAxis === dim.id}
                      value={nodeInput.description}
                      onChange={e => handleNodeInputChange(dim.id, 'description', e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !isImeEnter(e)) {
                          e.preventDefault();
                          void handleAddNode(dim.id);
                        }
                      }}
                      placeholder="Display Description (e.g. Food & Beverage)"
                      className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs text-[var(--text)] outline-none focus:border-[var(--focus)] disabled:opacity-50"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <input aria-label={`Aliases for new ${displayDimensionName(dim)} value`}
                      type="text"
                      dir="auto"
                      disabled={addingNodeAxis === dim.id}
                      value={nodeInput.aliases}
                      onChange={e => handleNodeInputChange(dim.id, 'aliases', e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !isImeEnter(e)) {
                          e.preventDefault();
                          void handleAddNode(dim.id);
                        }
                      }}
                      placeholder="Aliases (comma-separated)"
                      className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-xs text-[var(--text)] outline-none focus:border-[var(--focus)] disabled:opacity-50"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="button"
                      disabled={addingNodeAxis === dim.id}
                      onClick={() => { void handleAddNode(dim.id); }}
                      className="w-full px-3 py-2 btn-tonal hover:bg-[var(--brass)] text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
                    >
                      <Plus aria-hidden="true" size={14} /> Add value<span className="sr-only"> to {displayDimensionName(dim)}</span>
                    </button>
                  </div>
                </div>
              </div>
              )}
            </div>
          );
        })}
      </div>

      <RequiredLabelRules dimensions={dimensions}
        onSaved={saved => setDimensions(prev => prev.map(d => ({ ...d, requiredOn: saved.find(x => x.id === d.id)?.requiredOn })))} />
      <LabelRoles dimensions={dimensions} onSaved={saved => setDimensions(prev => prev.map(d => {
        const next = saved.find(x => x.id === d.id);
        return next ? { ...d, role: next.role, ...(next.enforceOnPost !== undefined ? { enforceOnPost: next.enforceOnPost } : {}) } : d;
      }))} />
      {/* labels in and out: the import saves label types itself, so the list here follows it, keeping edits not yet saved */}
      <LabelImportExport onAxesChanged={next => setDimensions(prev => next.map(axis => prev.find(d => d.id === axis.id) ?? axis))} />

      {/* Save Button Bar — saving the label axes is workspace.dimensionaxes, which only owners and accountants may run */}
      {canAdmin && (
      <div className="flex justify-end pt-6 border-t border-[var(--line)]">
        <AsyncButton
          type="button"
          loading={isSaving}
          onClick={handleSaveChanges}
          className="px-8 py-3 bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] font-black text-xs uppercase tracking-wider rounded-xl shadow-lg transition-all flex items-center gap-2"
        >
          <Check aria-hidden="true" size={16} /> Save labels
        </AsyncButton>
      </div>
      )}
    </div>
  );
}

export default function DimensionsSettings() {
  const uid = useAuthStore(state => state.user?.uid), workspace = useAuthStore(state => state.currentWorkspaceId);
  return <DimensionsSettingsContent key={`${uid}:${workspace}`} />;
}

import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { db } from '../firebase';
import { collection, doc, getDoc, getDocs, query, where } from '../lib/db/firestore';
import { localDelete, localSet, localUpdate, localUpdateMany } from '../lib/db/localStore';
import { dryRunRules, hasEffectiveRuleCondition, ruleGroupName } from '../lib/rulesEngine';
import { describeError } from '../lib/errorRemedies';
import { uiLanguageNow } from '../lib/i18n/uiLanguageNow';
import { useCurrentRole } from './useCurrentRole';
import { useAuthStore } from '../stores/useAuthStore';
import { runNamedCommand } from '../lib/commandByName';
import { useLedgerStore } from '../stores/useLedgerStore';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { useEntityOperations } from './useEntityOperations';
import type { AutoRule, Transaction } from '../types';
// aliased: this hook already destructures a `runCommand` (the named-command runner) from `useEntityOperations`
import { commandErrorMessage, runCommand as sendRequest, writeWasAccepted, ServerCommandError } from '../lib/runCommand';
import { actionsWords } from '../locales/areas/actions';
import { serverAnswer } from '../locales/serverAnswer';
import { workspaceRole } from '../areas/platform/domain/workspaceMembership';

/**
 * Saving automation rules (Settings → Rules, "Create rule" in the transaction list). Rules used to
 * change only the copy in the open page: lost on reload and never seen by the rule engine after
 * it. Every change is now written to the database (autoRules, live), and "apply to existing"
 * saves ordinary changes through /transactions/batch and account/type changes through the
 * authoritative /transactions/recategorize service.
 */

/** Fields of a transaction a rule may change (rulesEngine applyRuleAction), sent when they differ. */
const RULE_FIELDS = ['lines', 'description', 'status', 'tags', 'notes', 'classId', 'locationId', 'projectId', 'dimensions', 'category'] as const;
const RULE_EDITABLE_FIELDS = ['name', 'groupName', 'groupIsActive', 'condition', 'action', 'confidence', 'isHardened', 'priority', 'isActive', 'stopProcessingOnMatch'] as const satisfies readonly (keyof AutoRule)[];

function commandRuleData(rule: AutoRule): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const key of RULE_EDITABLE_FIELDS) if (rule[key] !== undefined) data[key] = rule[key];
  return data;
}

export function changedRuleFields(before: Transaction, after: Transaction): Partial<Transaction> {
  const out: Record<string, unknown> = {};
  for (const key of RULE_FIELDS) {
    const a = (before as unknown as Record<string, unknown>)[key];
    const b = (after as unknown as Record<string, unknown>)[key];
    if (JSON.stringify(a) !== JSON.stringify(b) && b !== undefined) out[key] = b;
  }
  return out as Partial<Transaction>;
}

/** A rule as stored: no undefined values (the database keeps JSON). */
function stored(rule: AutoRule): AutoRule {
  return JSON.parse(JSON.stringify(rule)) as AutoRule;
}

const fail = (err: unknown) => {
  const described = describeError(err, 'update', uiLanguageNow());
  toast.error(described.title, { description: described.remedy });
};
const isLocalSampleWorkspace = (workspaceId: string | null | undefined) => Boolean(guestSession()) || workspaceId === SAMPLE_WORKSPACE_ID;

export function useAutoRules() {
  const user = useAuthStore(s => s.user);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const { runCommand } = useEntityOperations();

  const role = useCurrentRole();
  const canManageRules = role !== 'viewer';
  const pending = useRef(false);
  const [isUpdatingGroup, setIsUpdatingGroup] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const applying = useRef(false);
  const currentContext = useCallback(() => {
    const auth = useAuthStore.getState();
    const workspace = auth.getCurrentWorkspace();
    const currentRole = workspace && auth.user ? workspaceRole(workspace, auth.user.uid) : undefined;
    return !!user && !!workspaceId && auth.user?.uid === user.uid && auth.currentWorkspaceId === workspaceId && (currentRole === 'owner' || currentRole === 'accountant' || currentRole === 'bookkeeper');
  }, [user, workspaceId]);

  // Read all pages, not just the capped browser cache, before changing a whole group.
  const workspaceRules = useCallback(async () => {
    const snapshot = await getDocs(query(collection(db, 'autoRules'), where('workspaceId', '==', workspaceId)));
    return snapshot.docs.map(row => ({ ...row.data(), id: row.id }) as AutoRule).filter(rule => rule.workspaceId === workspaceId);
  }, [workspaceId]);

  const updateGroup = useCallback(async (groupName: string, change: { groupName?: string; groupIsActive?: boolean }) => {
    if (!canManageRules || !currentContext()) throw new Error(actionsWords.t('useAutoRules.yourRoleCannotEditRules'));
    if (pending.current) throw new Error(actionsWords.t('useAutoRules.groupChangeStillBeingSaved'));
    const name = change.groupName?.trim();
    if (change.groupName !== undefined && (!name || name.length > 120)) throw new Error(actionsWords.t('useAutoRules.enterGroupName1120'));
    pending.current = true;
    setIsUpdatingGroup(true);
    try {
      const allRules = await workspaceRules();
      if (!currentContext()) throw new Error(actionsWords.t('useAutoRules.workspaceChangedRetryCurrentWorkspace'));
      const members = allRules.filter(rule => ruleGroupName(rule) === groupName);
      if (!members.length) throw new Error(actionsWords.t('useAutoRules.groupNoLongerContainsRules'));
      if (name && name !== groupName && allRules.some(rule => ruleGroupName(rule) === name)) throw new Error(actionsWords.t('useAutoRules.groupAlreadyExistsChooseAnother'));
      const patch = name ? { groupName: name } : { groupIsActive: change.groupIsActive };
      if (isLocalSampleWorkspace(workspaceId)) {
        await localUpdateMany('autoRules', members.map(rule => ({ id: rule.id, data: patch })));
      } else {
        await runCommand('autorule.group', {
          groupName,
          ...(name ? { newName: name } : { groupIsActive: change.groupIsActive }),
        });
      }
      if (!currentContext()) return;
      const ids = new Set(members.map(rule => rule.id));
      const cached = useLedgerStore.getState().autoRules as AutoRule[];
      useLedgerStore.getState().setAutoRules(cached.map(rule => ids.has(rule.id) ? { ...rule, ...patch } : rule));
    } finally {
      pending.current = false;
      setIsUpdatingGroup(false);
    }
  }, [canManageRules, currentContext, workspaceRules, runCommand, workspaceId]);

  const setRulePriority = useCallback(async (ruleId: string, priority: number) => {
    if (!currentContext()) throw new Error(actionsWords.t('useAutoRules.yourRoleCannotEditRules'));
    if (!(useLedgerStore.getState().autoRules as AutoRule[]).some(rule => rule.id === ruleId && rule.workspaceId === workspaceId)) throw new Error(actionsWords.t('useAutoRules.ruleNotCurrentWorkspace'));
    if (!Number.isSafeInteger(priority)) throw new Error(actionsWords.t('useAutoRules.enterWholeNumberPriority'));
    if (isLocalSampleWorkspace(workspaceId)) await localUpdate('autoRules', ruleId, { priority });
    else await runCommand('autorule.update', { id: ruleId, data: { priority } });
    if (!currentContext()) return;
    const rules = useLedgerStore.getState().autoRules as AutoRule[];
    useLedgerStore.getState().setAutoRules(rules.map(rule => rule.id === ruleId ? { ...rule, priority } : rule));
  }, [currentContext, workspaceId, runCommand]);

  /**
   * I-22: a rule's name, or the text it matches, changed in place from the rules list. The match text is sent as the
   * rule's whole condition (the update replaces it), so the rule's other conditions are kept. Throws to refuse.
   */
  const setRuleText = useCallback(async (ruleId: string, field: 'name' | 'descriptionContains', value: string) => {
    if (!currentContext()) throw new Error(actionsWords.t('useAutoRules.yourRoleCannotEditRules'));
    const rule = (useLedgerStore.getState().autoRules as AutoRule[]).find(r => r.id === ruleId && r.workspaceId === workspaceId);
    if (!rule) throw new Error(actionsWords.t('useAutoRules.ruleNotCurrentWorkspace'));
    const text = value.trim();
    let patch: Partial<AutoRule>;
    if (field === 'name') {
      if (!text) throw new Error(actionsWords.t('useAutoRules.giveRuleName'));
      patch = { name: text };
    } else {
      const condition = { ...rule.condition };
      if (text) condition.descriptionContains = text;
      else delete condition.descriptionContains;
      // a rule with no condition left would match every transaction
      if (!hasEffectiveRuleCondition(condition)) throw new Error(actionsWords.t('useAutoRules.ruleNeedsSomethingMatchKeep'));
      patch = { condition };
    }
    if (isLocalSampleWorkspace(workspaceId)) await localUpdate('autoRules', ruleId, patch as never);
    else await runCommand('autorule.update', { id: ruleId, data: patch });
    if (!currentContext()) return;
    const rules = useLedgerStore.getState().autoRules as AutoRule[];
    useLedgerStore.getState().setAutoRules(rules.map(r => r.id === ruleId ? { ...r, ...patch } : r));
  }, [currentContext, workspaceId, runCommand]);

  /** Create or replace a rule (keeps its creator and workspace when editing). */
  const saveRule = useCallback(async (rule: AutoRule): Promise<boolean> => {
    if (!user || !workspaceId || !currentContext() || pending.current) return false;
    const cachedExisting = (useLedgerStore.getState().autoRules || []).find(r => r.id === rule.id) as AutoRule | undefined;
    if (cachedExisting && cachedExisting.workspaceId !== workspaceId) return false;
    pending.current = true;
    setIsUpdatingGroup(true);
    try {
      const allRules = await workspaceRules();
      const existing = cachedExisting || allRules.find(candidate => candidate.id === rule.id);
      if (existing && existing.workspaceId !== workspaceId) return false;
      const full = stored({ ...rule, workspaceId, uid: existing?.uid || user.uid, createdAt: existing?.createdAt || rule.createdAt || new Date().toISOString() });
      const members = allRules.filter(candidate => ruleGroupName(candidate) === ruleGroupName(full));
      if (!currentContext()) return false;
      full.groupIsActive = !members.some(candidate => candidate.groupIsActive === false);
      let saved = full;
      if (isLocalSampleWorkspace(workspaceId)) {
        await localSet('autoRules', full.id, full as never);
      } else {
        const data = commandRuleData(full);
        const result = existing
          ? await runCommand('autorule.update', { id: full.id, data })
          : await runCommand('autorule.create', { rule: { id: full.id, ...data } });
        if (result.rule && typeof result.rule === 'object') saved = result.rule as AutoRule;
      }
      if (!currentContext()) return true;
      const rules = (useLedgerStore.getState().autoRules || []) as AutoRule[];
      const hasCached = rules.some(candidate => candidate.id === full.id);
      useLedgerStore.getState().setAutoRules(hasCached ? rules.map(candidate => candidate.id === full.id ? saved : candidate) : [...rules, saved]);
      return true;
    } catch (err) {
      fail(err);
      return false;
    } finally {
      pending.current = false;
      setIsUpdatingGroup(false);
    }
  }, [user, workspaceId, currentContext, workspaceRules, runCommand]);

  const setRuleActive = useCallback(async (ruleId: string, isActive: boolean) => {
    if (!currentContext() || !(useLedgerStore.getState().autoRules as AutoRule[]).some(rule => rule.id === ruleId && rule.workspaceId === workspaceId)) return;
    try {
      if (isLocalSampleWorkspace(workspaceId)) await localUpdate('autoRules', ruleId, { isActive });
      else await runCommand('autorule.update', { id: ruleId, data: { isActive } });
      if (!currentContext()) return;
      const rules = (useLedgerStore.getState().autoRules || []) as AutoRule[];
      useLedgerStore.getState().setAutoRules(rules.map(r => (r.id === ruleId ? { ...r, isActive } : r)));
    } catch (err) {
      fail(err);
    }
  }, [currentContext, workspaceId, runCommand]);

  const deleteRule = useCallback(async (ruleId: string) => {
    if (!currentContext() || !(useLedgerStore.getState().autoRules as AutoRule[]).some(rule => rule.id === ruleId && rule.workspaceId === workspaceId)) return;
    try {
      if (isLocalSampleWorkspace(workspaceId)) await localDelete('autoRules', ruleId);
      else await runCommand('autorule.delete', { id: ruleId });
      if (!currentContext()) return;
      const rules = (useLedgerStore.getState().autoRules || []) as AutoRule[];
      useLedgerStore.getState().setAutoRules(rules.filter(r => r.id !== ruleId));
    } catch (err) {
      fail(err);
    }
  }, [currentContext, workspaceId, runCommand]);

  /**
   * Run the rules over existing transactions and save what they change, as the dry run shows it.
   * Returns how many transactions were changed (0 when nothing matched or saving failed).
   */
  const applyToExisting = useCallback(async (rules: AutoRule[], transactions: Transaction[]): Promise<number> => {
    if (!user || !workspaceId || !currentContext()) return 0;
    if (applying.current) return 0;
    applying.current = true;
    setApplyError(null);
    try {
      const workspace = useAuthStore.getState().getCurrentWorkspace();
      const dry = dryRunRules(rules, transactions, { workspaceId, accounts: useLedgerStore.getState().accounts, currency: workspace?.currency, nodes: useLedgerStore.getState().dimensionNodes });
      if (dry.errors.length) throw new Error(dry.errors[0].message);
      const byId = new Map(transactions.map(t => [t.id, t]));
      const lastMatches = new Map(dry.matches.map(match => [match.transactionId, match]));
      const financial = dry.matches.filter(match => match.recategorization);
      const ordinary = dry.matches.filter(match => !match.recategorization);
      if (financial.length && ordinary.length) throw new Error(actionsWords.t('useAutoRules.applyAccountTypeRulesSeparately'));
      const changes = [...lastMatches.values()].flatMap(match => match.recategorization ? [match.recategorization] : []);
      if (changes.length > 500) throw new Error(actionsWords.t('useAutoRules.accountTypeActionsSupportMost'));
      if (financial.some(match => match.recategorization!.bankAccountId !== lastMatches.get(match.transactionId)?.recategorization?.bankAccountId)) {
        throw new Error(actionsWords.t('useAutoRules.rulesSameEntryMustPreserve'));
      }
      const updates = [...lastMatches.values()]
        .map(m => ({ id: m.transactionId, data: changedRuleFields(byId.get(m.transactionId) || m.txModified, m.txModified) }))
        .filter(u => Object.keys(u.data).length > 0);
      if (!changes.length && !updates.length) return 0;
      if (!currentContext()) return 0;
      // The entry id is part of the sentence this person needs ("(entry tx_123)"), so a refusal is caught and
      // re-worded rather than shown as-is — and a committed write whose answer was cut off is not a failure.
      let body: { changed?: number; message?: string; error?: string; entryId?: string } = {};
      try {
        body = await sendRequest<{ changed?: number; message?: string; error?: string; entryId?: string }>({
          path: changes.length ? '/api/v1/transactions/recategorize' : '/api/v1/transactions/batch',
          method: 'POST',
          body: changes.length ? { workspaceId, changes } : { workspaceId, updates },
        }) ?? {};
      } catch (error) {
        if (!writeWasAccepted(error)) {
          const refusal = (error instanceof ServerCommandError ? error.body : null) as typeof body | null;
          if (refusal) body = refusal;
          throw new Error(`${serverAnswer(body.message) || serverAnswer(body.error) || commandErrorMessage(error, uiLanguageNow())}${body.entryId ? ` (entry ${body.entryId})` : ''}`, { cause: error });
        }
      }
      if (!currentContext()) return 0;
      if (changes.length && body.changed !== changes.length) throw new Error(actionsWords.t('useAutoRules.serverDidNotConfirmEvery'));
      if (changes.length) {
        // Re-read the accepted records; a preview is not authoritative saved state.
        try {
          const snapshots = await Promise.all(changes.map(change => getDoc(doc(db, 'transactions', change.id))));
          if (!currentContext()) return changes.length;
          const saved = new Map(snapshots.filter(snapshot => snapshot.exists()).map(snapshot => [snapshot.id, { ...snapshot.data(), id: snapshot.id } as Transaction]));
          const cached = useLedgerStore.getState().transactions;
          useLedgerStore.getState().setTransactions(cached.map(tx => saved.get(tx.id)?.workspaceId === workspaceId ? saved.get(tx.id)! : tx));
        } catch {
          toast.info(actionsWords.t('useAutoRules.accountChangesWereSavedReload'));
        }
      }
      const hitUpdates = Object.entries(dry.summary.rulesTriggered).flatMap(([ruleId, hits]) =>
        rules.some(rule => rule.id === ruleId) && hits > 0 ? [{ id: ruleId, hits }] : [],
      );
      if (hitUpdates.length) {
        if (isLocalSampleWorkspace(workspaceId)) {
          const now = new Date().toISOString();
          await Promise.all(hitUpdates.map(({ id, hits }) => {
            const rule = rules.find(candidate => candidate.id === id);
            return rule ? localUpdate('autoRules', id, { hitCount: (rule.hitCount || 0) + hits, lastTriggeredAt: now }).catch(() => undefined) : undefined;
          }));
        } else {
          try {
            const result = await runCommand('autorule.recordhits', { rules: hitUpdates });
            if (currentContext() && Array.isArray(result.updated)) {
              const changed = new Map((result.updated as Array<{ id: string; hitCount: number; lastTriggeredAt: string }>).map(item => [item.id, item]));
              const cached = useLedgerStore.getState().autoRules as AutoRule[];
              useLedgerStore.getState().setAutoRules(cached.map(rule => changed.has(rule.id) ? { ...rule, ...changed.get(rule.id)! } : rule));
            }
          } catch { /* Match counters are best-effort; transaction writes have already succeeded. */ }
        }
      }
      return changes.length || updates.length;
    } catch (err) {
      if (currentContext()) setApplyError(err instanceof Error ? err.message : actionsWords.t('useAutoRules.changesWereNotSaved'));
      fail(err);
      return 0;
    } finally { applying.current = false; }
  }, [user, workspaceId, currentContext, runCommand]);

  return { saveRule, setRuleActive, deleteRule, applyToExisting, updateGroup, setRulePriority, setRuleText, isUpdatingGroup, applyError };
}

/** Create a confirmed rule through the authoritative command and add the saved rule to the open list. Throws when the command fails. */
export async function createAutoRule(workspaceId: string, ruleData: Record<string, unknown>): Promise<AutoRule> {
  const { rule: saved } = await runNamedCommand<{ rule: AutoRule }>('autorule.create', { rule: ruleData }, { workspaceId });
  if (!saved) throw new Error('The rule was not saved.');
  if (useAuthStore.getState().currentWorkspaceId === workspaceId) {
    const store = useLedgerStore.getState();
    const rules = (store.autoRules || []) as AutoRule[];
    store.setAutoRules(rules.some(rule => rule.id === saved.id) ? rules.map(rule => rule.id === saved.id ? saved : rule) : [...rules, saved]);
  }
  return saved;
}

/** An owner's yes (or no) to one rule recording its bank lines by itself; the server holds it, the list here follows. */
export async function setRuleRecordsAlone(workspaceId: string, ruleId: string, on: boolean): Promise<void> {
  const { rule: saved } = await runNamedCommand<{ rule: AutoRule }>('autorule.recordalone', { id: ruleId, on }, { workspaceId });
  const { autoRules, setAutoRules } = useLedgerStore.getState();
  setAutoRules((autoRules as AutoRule[]).map(rule => (rule.id === ruleId && rule.workspaceId === workspaceId ? { ...rule, recordAlone: saved.recordAlone } : rule)));
}

/**
 * Saves a setup plan the person accepted, through the ordinary commands (each checks the role and writes its own audit line):
 * accounts first, because labels and rules name them by id, then labels, their values, rules and the business settings.
 *
 * It can be run again after a failure: accounts and values that are already there are found, and a rule keeps its operation id.
 */
import type { DimensionDefinition, DimensionNode } from '../types';
import { db } from '../firebase';
import { useAuthStore } from '../stores/useAuthStore';
import { runNamedCommand } from './commandByName';
import { collection, getDocs, limit, query, where } from './db/firestore';
import { readSavedLabels } from './labelImportApply';
import { saveDimensionNodes } from './recordWrites';
import { ACCOUNT_KINDS, plainWords, usableSetupPlan, type SetupPlan } from './setupPlan';
import { fnv64 } from '../areas/stock/domain/stockInvariants';
import { saveWorkspaceAxes, saveWorkspaceSettings } from './workspaceSettingsSave';

export interface SavedAccount { id: string; name: string; code?: string; type: string; isSystem?: boolean }
export interface AppliedSetup { accounts: number; labels: number; values: number; rules: number; notSaved: number }

const side = (type: string) => (type === 'income' ? 'revenue' : type === 'cost_of_goods' ? 'expense' : type);
const same = (a: Pick<SavedAccount, 'name' | 'type'>, b: Pick<SavedAccount, 'name' | 'type'>) => plainWords(a.name) === plainWords(b.name) && side(a.type) === side(b.type);

/** The accounts to send. A number that an account which stays already has is not used again: the new account would be left out. */
export function accountsToSend(plan: SetupPlan, staying: readonly SavedAccount[], booksCurrency: string): Array<Record<string, unknown>> {
  const taken = new Set([...staying.map(a => a.code), ...plan.accounts.map(a => a.code)]);
  return plan.accounts.filter(a => !staying.some(b => same(a, b))).map(a => {
    let code = a.code;
    if (staying.some(b => b.code === code)) for (let n = 1; taken.has(code); n++) code = /^\d+$/.test(a.code) ? String(Number(a.code) + n) : `${a.code}-${n}`;
    taken.add(code);
    return { name: a.name, code, type: a.type, ...(a.kind ? ACCOUNT_KINDS[a.kind].fields : {}), ...(a.currency && a.currency !== booksCurrency ? { currency: a.currency } : {}) };
  });
}

/** The label definitions with the plan's labels. In books with entries a label that exists stays as it is. */
export function axesWithPlan(saved: readonly DimensionDefinition[], plan: SetupPlan, accountId: ReadonlyMap<string, string>, hasEntries: boolean, today: string): DimensionDefinition[] {
  const planned = plan.labels.map((label): DimensionDefinition => {
    const accountIds = (label.requiredOn ?? []).flatMap(code => accountId.get(code) ?? []);
    return {
      ...saved.find(d => d.id === label.id), id: label.id, name: label.name, role: label.role,
      ...(label.id === 'world' ? { isWorld: true } : {}), ...(label.onlyWhereUsed ? { onlyWhereUsed: true } : {}),
      ...(accountIds.length ? { requiredOn: { accountIds, since: hasEntries ? today : '' } } : {}),
    };
  });
  const byId = new Map(planned.map(d => [d.id, d]));
  return [...saved.map(d => (!hasEntries && byId.get(d.id)) || d), ...planned.filter(d => !saved.some(s => s.id === d.id))];
}

/** Values to save, parents first, and the code each plan value has in the books (an equal name that is there is used, not doubled). */
export function valuesToSave(plan: SetupPlan, saved: readonly DimensionNode[]): { nodes: DimensionNode[]; codeOf: Map<string, string> } {
  const codeOf = new Map<string, string>(), nodes: DimensionNode[] = [];
  for (const label of plan.labels) {
    const there = saved.filter(n => n.dimensionId === label.id);
    const depth = (value: (typeof label.values)[number]): number => (value.parent ? 1 + depth(label.values.find(v => v.code === value.parent)!) : 0);
    for (const value of [...label.values].sort((a, b) => depth(a) - depth(b))) {
      const key = `${label.id}/${value.code}`;
      const known = there.find(n => plainWords(n.description) === plainWords(value.name)) ?? there.find(n => n.id === value.code);
      codeOf.set(key, known?.id ?? value.code);
      if (known) continue;
      const parentId = value.parent ? codeOf.get(`${label.id}/${value.parent}`) : undefined;
      nodes.push({ id: value.code, dimensionId: label.id, description: value.name, status: 'active', ...(value.aliases?.length ? { aliases: value.aliases } : {}), ...(parentId ? { parentId } : {}) });
    }
  }
  return { nodes, codeOf };
}

async function readAccounts(workspaceId: string): Promise<SavedAccount[]> {
  const snap = await getDocs(query(collection(db, 'chartAccounts'), where('workspaceId', '==', workspaceId)));
  return snap.docs.map(d => ({ ...(d.data() as SavedAccount), id: d.id }));
}

export async function applySetupPlan(workspaceId: string, proposed: SetupPlan, booksCurrency: string): Promise<AppliedSetup> {
  const { plan, left } = usableSetupPlan(proposed);
  let notSaved = left;
  const hasEntries = !(await getDocs(query(collection(db, 'transactions'), where('workspaceId', '==', workspaceId), limit(1)))).empty;
  const currency = (!hasEntries && plan.business.currency) || booksCurrency;

  let accounts = await readAccounts(workspaceId);
  // all there already (a second try): sending them again would give every account a new id
  if (plan.accounts.some(a => !accounts.some(b => same(a, b)))) {
    await runNamedCommand('workspace.applytemplate', { accounts: accountsToSend(plan, accounts.filter(a => hasEntries || a.isSystem === true), currency) }, { workspaceId });
    accounts = await readAccounts(workspaceId);
  }
  const accountId = new Map(plan.accounts.flatMap(a => { const found = accounts.find(b => same(a, b)); return found ? [[a.code, found.id] as const] : []; }));
  notSaved += plan.accounts.length - accountId.size;

  const labels = await readSavedLabels(workspaceId);
  if (!labels) throw new Error('These books have too many label values to add a plan');
  const dimensions = axesWithPlan(labels.axes, plan, accountId, hasEntries, new Date().toISOString().slice(0, 10));
  const { nodes, codeOf } = valuesToSave(plan, labels.nodes);
  if (plan.labels.length) await saveWorkspaceAxes(workspaceId, dimensions, labels.axes);
  await saveDimensionNodes(workspaceId, nodes);

  // the first rule that fits a bank line wins, so the longer, more exact text goes first; a person's own rule (100) comes after
  const rules = [...plan.rules].sort((a, b) => b.contains.length - a.contains.length);
  let saved = 0;
  for (const [i, r] of rules.entries()) {
    const targetAccountId = accountId.get(r.account);
    if (!targetAccountId) { notSaved++; continue; }
    const targetDimensions = Object.fromEntries(Object.entries(r.labels ?? {}).map(([id, value]) => [id, codeOf.get(`${id}/${value}`) ?? value]));
    const rule = { name: r.contains.slice(0, 200), priority: Math.min(99, i + 1), isActive: true, condition: { descriptionContains: r.contains }, action: { type: 'categorize', targetAccountId, ...(Object.keys(targetDimensions).length ? { targetDimensions } : {}) } };
    await runNamedCommand('autorule.create', { rule }, { workspaceId, operationId: `setup-${fnv64(JSON.stringify([workspaceId, rule]))}` });
    saved++;
  }

  const { name, fiscalYearStartMonth } = plan.business;
  const fields = { ...(name ? { name } : {}), ...(currency !== booksCurrency ? { currency } : {}), ...(!hasEntries && fiscalYearStartMonth ? { fiscalYearStartMonth, fiscalYearStartDay: 1 } : {}) };
  if (Object.keys(fields).length) await saveWorkspaceSettings(workspaceId, fields);
  const store = useAuthStore.getState();
  store.setWorkspaces(store.workspaces.map(w => (w.id === workspaceId ? { ...w, ...fields, dimensions, businessType: 'ai_custom' } : w)));
  return { accounts: accountId.size, labels: plan.labels.length, values: codeOf.size, rules: saved, notSaved };
}

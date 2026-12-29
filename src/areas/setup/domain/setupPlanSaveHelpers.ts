/**
 * Pure conversions from a setup plan to what the ordinary commands save: accounts to send, label axes and values,
 * including the optional details kept once under a value (the same in the browser and on the server).
 */
import type { DimensionDefinition, DimensionNode, DimensionNodeDetails } from "../../../types";
import { ACCOUNT_KINDS, plainWords, type SetupPlan, type SetupValue } from "../../../lib/setupPlan";

export interface SavedAccount {
  id: string;
  name: string;
  code?: string;
  type: string;
  category?: string;
  isSystem?: boolean;
}
export interface AppliedSetup {
  accounts: number;
  labels: number;
  values: number;
  rules: number;
  notSaved: number;
}
const side = (type: string) => (type === "income" ? "revenue" : type === "cost_of_goods" ? "expense" : type);
const same = (a: Pick<SavedAccount, "name" | "type">, b: Pick<SavedAccount, "name" | "type">) => plainWords(a.name) === plainWords(b.name) && side(a.type) === side(b.type);

/** The accounts to send. A number that an account which stays already has is not used again. */
export function accountsToSend(plan: SetupPlan, staying: readonly SavedAccount[], booksCurrency: string): Array<Record<string, unknown>> {
  const taken = new Set([...staying.map((a) => a.code), ...plan.accounts.map((a) => a.code)]);
  return plan.accounts
    .filter((a) => !staying.some((b) => same(a, b)))
    .map((a) => {
      let code = a.code;
      if (staying.some((b) => b.code === code)) for (let n = 1; taken.has(code); n++) code = /^\d+$/.test(a.code) ? String(Number(a.code) + n) : `${a.code}-${n}`;
      taken.add(code);
      return {
        name: a.name,
        code,
        type: a.type,
        ...(a.kind ? ACCOUNT_KINDS[a.kind].fields : {}),
        ...(a.currency && a.currency !== booksCurrency ? { currency: a.currency } : {}),
      };
    });
}

/** The label definitions with the plan's labels. In books with entries a label that exists stays as it is. */
export function axesWithPlan(saved: readonly DimensionDefinition[], plan: SetupPlan, accountId: ReadonlyMap<string, string>, hasEntries: boolean, today: string): DimensionDefinition[] {
  const planned = plan.labels.map((label): DimensionDefinition => {
    const accountIds = (label.requiredOn ?? []).flatMap((code) => accountId.get(code) ?? []);
    return {
      ...saved.find((d) => d.id === label.id),
      id: label.id,
      name: label.name,
      role: label.role,
      ...(label.id === "world" ? { isWorld: true } : {}),
      ...(label.onlyWhereUsed ? { onlyWhereUsed: true } : {}),
      ...(accountIds.length ? { requiredOn: { accountIds, since: hasEntries ? today : "" } } : {}),
    };
  });
  return [...saved.map((d) => (!hasEntries && planned.find((p) => p.id === d.id)) || d), ...planned.filter((d) => !saved.some((s) => s.id === d.id))];
}

/** The optional details kept once on a label value (node), not duplicated on other records. */
export function nodeDetailsOf(value: SetupValue): DimensionNodeDetails | undefined {
  const details: DimensionNodeDetails = {
    ...(value.personInCharge ? { personInCharge: value.personInCharge } : {}),
    ...(value.startDate ? { startDate: value.startDate } : {}),
    ...(value.endDate ? { endDate: value.endDate } : {}),
    ...(value.customer ? { customer: value.customer } : {}),
    ...(value.owners?.length
      ? {
          owners: value.owners.map((o) => ({
            name: o.name,
            percent: o.percent,
          })),
        }
      : {}),
  };
  const paper = Object.fromEntries(Object.entries(value.paper ?? {}).filter(([, v]) => typeof v === "string" && v.trim()));
  if (Object.keys(paper).length) details.paper = paper as NonNullable<DimensionNodeDetails["paper"]>;
  return Object.keys(details).length ? details : undefined;
}

/** Values to save, parents first, and the code each plan value has in the books (an equal name there is reused). */
export function valuesToSave(
  plan: SetupPlan,
  saved: readonly DimensionNode[],
): {
  nodes: DimensionNode[];
  codeOf: Map<string, string>;
  valueByKey: Map<string, SetupValue>;
  reused: Set<string>;
} {
  const codeOf = new Map<string, string>(),
    nodes: DimensionNode[] = [],
    valueByKey = new Map<string, SetupValue>(),
    reused = new Set<string>();
  for (const label of plan.labels) {
    const there = saved.filter((n) => n.dimensionId === label.id);
    const depth = (value: SetupValue): number => (value.parent ? 1 + depth(label.values.find((v) => v.code === value.parent)!) : 0);
    for (const value of [...label.values].sort((a, b) => depth(a) - depth(b))) {
      const key = `${label.id}/${value.code}`;
      valueByKey.set(key, value);
      const known = there.find((n) => plainWords(n.description) === plainWords(value.name)) ?? there.find((n) => n.id === value.code);
      codeOf.set(key, known?.id ?? value.code);
      if (known) {
        reused.add(key);
        continue;
      }
      const parentId = value.parent ? codeOf.get(`${label.id}/${value.parent}`) : undefined;
      const details = nodeDetailsOf(value);
      nodes.push({
        id: value.code,
        dimensionId: label.id,
        description: value.name,
        status: "active",
        ...(value.aliases?.length ? { aliases: value.aliases } : {}),
        ...(parentId ? { parentId } : {}),
        ...(value.currency ? { defaultCurrency: value.currency } : {}),
        ...(details ? { details } : {}),
      });
    }
  }
  return { nodes, codeOf, valueByKey, reused };
}

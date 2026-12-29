import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Firestore } from "../../../server/db/firestore";
import { commandRegistry } from "../../../server/commands/defaultRegistry";
import { runRegisteredCommand } from "../../../server/utils/commandExecutor";
import { CommandRefusal } from "../../../server/utils/commandExecutor";
import { syntheticReq } from "../../../server/services/agentRunWorkerSupport";
import { roleInWorkspace } from "../../../server/middleware/requireLedgerWriter";
import { plainWords, setupPlanProblems, usableSetupPlan, setupPlanTry, setupReportByLabel, type OldAccount, type SetupPlan } from "../../../lib/setupPlan";
import { SETUP_INSTRUCTIONS } from "../domain/setupInstructions";
import { accountsToSend, axesWithPlan, nodeDetailsOf, valuesToSave, type SavedAccount } from "../domain/setupPlanSaveHelpers";
import { DEFAULT_WORKSPACE_DIMENSIONS } from "../../../lib/dimensionUtils";
import { entityProfilesRevision, type EntityProfile, type EntityProfiles } from "../../../lib/entityProfiles";
import { previewLabelRepairs, type LabelRepair, type LabelRepairPreview } from "./setupLabelRepairs";
import { invoiceSettingsForPlan, saveSetupInvoiceNumbering } from "./setupInvoiceSettings";
import type { DimensionDefinition, DimensionNode } from "../../../types";
import { getLocalDateISO } from "../../../lib/calendarDate";
import { bookCurrencyFrom } from "../../../lib/bookCurrency";
import { OPENING_BALANCE_TYPE } from "../../../lib/openingBalances";
const SAVE_COLLECTION = "setupPlanSaves";
const LOCK_MS = 120_000;
export interface SetupSaveResult {
  accounts: number;
  labels: number;
  values: number;
  rules: number;
  notSaved: number;
  leftOut: string[];
  openingBalances: number;
  profiles: number;
  modules: number;
  repairs: number;
  repairsNotDone?: number;
  alreadySaved: boolean;
  steps: string[];
  preview?: ReturnType<typeof setupPlanPreviewShape>;
}
export type SetupPlanPreview = ReturnType<typeof setupPlanPreviewShape> & { repairPreview?: LabelRepairPreview };
export interface PendingSetupPlan {
  id: string;
  plan: SetupPlan;
  problems: string[];
  preview: SetupPlanPreview;
  createdAt: string;
  createdBy: string;
  clientName?: string;
  approvedAt?: string;
  result?: SetupSaveResult;
  sampleLines?: string[];
  oldAccounts?: OldAccount[];
}
interface SaveDoc {
  workspaceId?: string;
  planHash?: string;
  status?: "in_progress" | "partial" | "done";
  lockedBy?: string | null;
  lockedAt?: string | null;
  steps?: Record<string, true>;
  result?: SetupSaveResult;
  updatedAt?: string;
  lastError?: string;
  pending?: PendingSetupPlan[];
}
const hashOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
const side = (type: string) => (type === "income" ? "revenue" : type === "cost_of_goods" ? "expense" : type);
const sameAccount = (a: Pick<SavedAccount, "name" | "type">, b: Pick<SavedAccount, "name" | "type">) => plainWords(a.name) === plainWords(b.name) && side(a.type) === side(b.type);
async function callCommand<T = unknown>(db: Firestore, uid: string, workspaceId: string, name: string, input: Record<string, unknown>, opId?: string): Promise<T> {
  const definition = commandRegistry.get(name);
  if (!definition) throw new CommandRefusal(`Unknown command ${name}`, 500, "UNKNOWN_COMMAND");
  // The same plan and input keep one operation id across a lost answer; a changed input gets a new one.
  const operationId = `${opId ?? `setup-${hashOf([workspaceId, name, randomUUID()])}`}-${hashOf(input).slice(0, 12)}`;
  const outcome = await runRegisteredCommand(syntheticReq(uid, operationId, input), { definition, workspaceId, input }, { getDb: () => db });
  if (!outcome.ok) throw new CommandRefusal(outcome.message, outcome.status, outcome.code ?? "COMMAND_REFUSED", outcome.details);
  return outcome.data as T;
}

const readWorkspace = async (db: Firestore, workspaceId: string) => ((await db.collection("workspaces").doc(workspaceId).get()).data() as Record<string, unknown>) ?? {};
const saveRef = (db: Firestore, workspaceId: string) => db.collection(SAVE_COLLECTION).doc(workspaceId);
async function patchSave(db: Firestore, workspaceId: string, patch: Partial<SaveDoc>): Promise<void> {
  const ref = saveRef(db, workspaceId);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as SaveDoc | undefined;
    tx.set(
      ref,
      {
        ...(cur ?? {}),
        workspaceId,
        ...patch,
        updatedAt: new Date().toISOString(),
      },
      { merge: false },
    );
  });
}
const accountMap = (plan: SetupPlan, accounts: readonly SavedAccount[]) =>
  new Map(
    plan.accounts.flatMap((a) => {
      const found = accounts.find((b) => sameAccount(a, b));
      return found ? [[a.code, found.id] as const] : [];
    }),
  );
async function hasEntries(db: Firestore, workspaceId: string): Promise<boolean> {
  return !(await db.collection("transactions").where("workspaceId", "==", workspaceId).limit(1).get()).empty;
}
async function hasOpeningEntry(db: Firestore, workspaceId: string): Promise<boolean> {
  const snap = await db.collection("transactions").where("workspaceId", "==", workspaceId).where("metadata.type", "==", OPENING_BALANCE_TYPE).limit(1).get();
  return !snap.empty;
}
async function freshState(db: Firestore, workspaceId: string) {
  const workspace = await readWorkspace(db, workspaceId);
  const [accounts, labels, entries] = await Promise.all([readAccounts(db, workspaceId), readLabels(db, workspaceId, workspace), hasEntries(db, workspaceId)]);
  return { workspace, accounts, labels, entries };
}

async function readAccounts(db: Firestore, workspaceId: string): Promise<SavedAccount[]> {
  const snap = await db.collection("chartAccounts").where("workspaceId", "==", workspaceId).get();
  return snap.docs.map((d) => ({ ...(d.data() as SavedAccount), id: d.id }));
}

async function readLabels(db: Firestore, workspaceId: string, workspace: Record<string, unknown>): Promise<{ axes: DimensionDefinition[]; nodes: DimensionNode[] }> {
  const snap = await db.collection("dimensionNodes").where("workspaceId", "==", workspaceId).get();
  const nodes = snap.docs.map((d) => d.data() as unknown as DimensionNode);
  const axes = Array.isArray(workspace.dimensions) && workspace.dimensions.length ? (workspace.dimensions as DimensionDefinition[]) : DEFAULT_WORKSPACE_DIMENSIONS;
  return { axes, nodes };
}

function valueCodeMap(plan: SetupPlan, nodes: readonly DimensionNode[]): Map<string, string> {
  const codeOf = new Map<string, string>();
  for (const label of plan.labels) {
    const there = nodes.filter((n) => n.dimensionId === label.id);
    for (const value of label.values) {
      const known = there.find((n) => plainWords(n.description) === plainWords(value.name)) ?? there.find((n) => n.id === value.code);
      codeOf.set(`${label.id}/${value.code}`, known?.id ?? value.code);
    }
  }
  return codeOf;
}

function withOpeningEquity(plan: SetupPlan, accounts: readonly SavedAccount[]): SetupPlan {
  if (!(plan.openingBalances?.lines ?? []).some((l) => l.amountCents !== 0)) return plan;
  const isOpening = (a: { type: string; name: string }) => a.type === "equity" && a.name.toLowerCase().includes("opening balance");
  if (plan.accounts.some(isOpening) || accounts.some(isOpening)) return plan;
  const used = new Set(plan.accounts.map((a) => a.code));
  let code = 3999;
  while (used.has(String(code))) code--;
  return {
    ...plan,
    accounts: [...plan.accounts, { code: String(code), name: "Opening Balance Equity", type: "equity" }],
  };
}

function entityAddress(address: SetupPlan["business"]["address"]): EntityProfile["address"] | null {
  const parts = Object.entries(address ?? {}).filter(([, v]) => typeof v === "string" && v.trim()) as Array<[string, string]>;
  if (!parts.length) return undefined as never;
  const clean = Object.fromEntries(parts.map(([k, v]) => [k, v.trim()]));
  return clean.line1 ? (clean as unknown as EntityProfile["address"]) : null;
}

const entityTaxKind = (kind: string): "vat" | "company" | "tax" | "other" => (kind === "vat" ? "vat" : kind === "company" ? "company" : "tax");
const registrationKind = (kind: string): "vat" | "sales_tax" | "employer" | "income_tax" | "withholding" | null => ((["vat", "sales_tax", "employer", "income_tax", "withholding"] as const).includes(kind as never) ? (kind as never) : null);

function profileForPlan(plan: SetupPlan, valueCodeOf: (label: string, code: string) => string, leftOut: string[]): EntityProfiles {
  const profiles: EntityProfiles = {},
    labels: Record<string, EntityProfile> = {},
    b = plan.business,
    books: EntityProfile = {};
  if (b.legalName) books.legalName = b.legalName;
  if (b.address) {
    const address = entityAddress(b.address);
    if (address === null) leftOut.push("Business address needs a street line.");
    else if (address) books.address = address;
  }
  const taxIds = (plan.taxSettings ?? [])
    .filter((t) => t.number)
    .map((t) => ({
      country: t.country,
      kind: entityTaxKind(t.kind),
      value: t.number!,
    }));
  if (taxIds.length) books.taxIds = taxIds;
  if (Object.keys(books).length) profiles.books = books;
  for (const label of plan.labels)
    for (const value of label.values) {
      const profile: EntityProfile = {};
      if (value.legalName) profile.legalName = value.legalName;
      if (value.address) {
        const address = entityAddress(value.address);
        if (address === null) leftOut.push(`The address of ${label.name} ${value.name} needs a street line.`);
        else if (address) profile.address = address;
      }
      if (value.taxIds?.length)
        profile.taxIds = value.taxIds.map((t) => ({
          country: t.country,
          kind: entityTaxKind(t.kind),
          value: t.value,
        }));
      if (value.belongsTo) profile.parentEntityKey = `${value.belongsTo.label}:${valueCodeOf(value.belongsTo.label, value.belongsTo.value)}`;
      if (Object.keys(profile).length) labels[`${label.id}:${valueCodeOf(label.id, value.code)}`] = profile;
    }
  if (Object.keys(labels).length) profiles.labels = labels;
  return profiles;
}

function mergeProfiles(before: EntityProfiles, fromPlan: EntityProfiles, leaveLabelsAlone: boolean, leftOut: string[]): { profiles: EntityProfiles; changed: boolean } {
  const profiles: EntityProfiles = {
    books: { ...(before.books ?? {}) },
    labels: { ...(before.labels ?? {}) },
  };
  let changed = false;
  for (const [key, value] of Object.entries(fromPlan.books ?? {})) {
    if (key === "logoDataUrl" || value === undefined) continue; // the logo stays with the person
    (profiles.books as Record<string, unknown>)[key] = value;
    changed = true;
  }
  if (!Object.keys(profiles.books ?? {}).length) delete profiles.books;
  for (const [key, profile] of Object.entries(fromPlan.labels ?? {})) {
    if (leaveLabelsAlone && before.labels?.[key]) {
      leftOut.push(`The profile of ${key} was left as it is: entries use it.`);
      continue;
    }
    const merged = { ...(before.labels?.[key] ?? {}), ...profile };
    delete (merged as Record<string, unknown>).logoDataUrl;
    if (before.labels?.[key]?.logoDataUrl) merged.logoDataUrl = before.labels[key].logoDataUrl;
    profiles.labels![key] = merged;
    changed = true;
  }
  if (!Object.keys(profiles.labels ?? {}).length) delete profiles.labels;
  return { profiles, changed };
}

function taxProfileForPlan(plan: SetupPlan): Record<string, unknown> | null {
  const b = plan.business,
    books: Record<string, unknown> = {};
  if (b.legalName || b.name) books.name = b.legalName || b.name;
  if (b.country) books.place = { country: b.country };
  if (b.accountingBasis) books.basis = b.accountingBasis;
  const registrations = (plan.taxSettings ?? []).flatMap((t) => {
    const kind = registrationKind(t.kind);
    return kind && t.number ? [{ kind, number: t.number, place: { country: t.country } }] : [];
  });
  if (registrations.length) books.registrations = registrations;
  return Object.keys(books).length ? books : null;
}

export function setupPlanPreviewShape(plan: SetupPlan, sampleLines: readonly string[] = [], oldAccounts: readonly OldAccount[] = []) {
  const problems = setupPlanProblems(plan, oldAccounts);
  const { plan: usable, left } = usableSetupPlan(plan);
  return {
    problems,
    left,
    ready: problems.length === 0,
    tryLines: setupPlanTry(plan, sampleLines),
    report: setupReportByLabel(plan),
    instructions: SETUP_INSTRUCTIONS,
    questions: plan.questions.slice(0, 5),
    stillToSetUp: plan.stillToSetUp ?? [],
    labelRepairs: plan.labelRepairs?.length ? { previewOnly: true, repairs: plan.labelRepairs } : undefined,
    usable,
  };
}

/** What is set up already, and what is still missing: what a connected AI reads first and the review page shows. */
export async function readSetupState(db: Firestore, workspaceId: string): Promise<Record<string, unknown>> {
  const workspace = (await db.collection("workspaces").doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw new CommandRefusal("Workspace not found", 404, "NOT_FOUND");
  const [entries, accountsSnap, labels] = await Promise.all([
    db.collection("transactions").where("workspaceId", "==", workspaceId).limit(1).get(),
    db.collection("chartAccounts").where("workspaceId", "==", workspaceId).get(),
    readLabels(db, workspaceId, workspace),
  ]);
  const accounts = accountsSnap.docs.map((d) => ({
    ...(d.data() as SavedAccount & { kind?: string }),
    id: d.id,
  }));
  const saveDoc = (await db.collection(SAVE_COLLECTION).doc(workspaceId).get()).data() as SaveDoc | undefined;
  const pending = (saveDoc?.pending ?? [])
    .filter((p) => !p.approvedAt)
    .map((p) => ({
      id: p.id,
      createdAt: p.createdAt,
      createdBy: p.createdBy,
      ...(p.clientName ? { clientName: p.clientName } : {}),
      problems: p.problems,
    }));
  const missing: string[] = [];
  if (!accounts.some((a) => ["receivable", "Receivables"].includes(String(a.category ?? "")) && side(a.type) === "asset")) missing.push("No account for invoices (receivable).");
  if (!accounts.some((a) => ["payable", "Payables"].includes(String(a.category ?? "")) && side(a.type) === "liability")) missing.push("No account for bills (payable).");
  if (!accounts.length) missing.push("No chart of accounts yet.");
  if (!(labels.axes ?? []).some((a) => a.id !== "category")) missing.push("No labels chosen yet.");
  if (!workspace.setupCompletedAt) missing.push("Setup is not complete yet.");
  return {
    name: workspace.name ?? "",
    currency: workspace.currency ?? null,
    timezone: workspace.timezone ?? null,
    setupCompleted: Boolean(workspace.setupCompletedAt),
    hasEntries: !entries.empty,
    accounts: accounts.length,
    labels: labels.axes.filter((a) => a.id !== "category").map((a) => a.id),
    values: labels.nodes.length,
    missing,
    pending,
    instructions: SETUP_INSTRUCTIONS,
    saved: saveDoc?.status === "done" ? saveDoc.result : undefined,
  };
}

/** Turn a plan into a pending proposal from a connected AI; the owner or accountant still has to say yes. */
export async function preparePendingSetupPlan(
  db: Firestore,
  input: {
    workspaceId: string;
    uid: string;
    clientName?: string;
    plan: SetupPlan;
    sampleLines?: string[];
    oldAccounts?: OldAccount[];
  },
): Promise<{
  id: string;
  problems: string[];
  preview: SetupPlanPreview;
  pending: true;
  reviewUrl: string;
}> {
  const repairPreview = input.plan.labelRepairs?.length
    ? await previewLabelRepairs(db, { workspaceId: input.workspaceId, uid: input.uid, repairs: input.plan.labelRepairs as LabelRepair[] })
    : undefined;
  const preview: SetupPlanPreview = { ...setupPlanPreviewShape(input.plan, input.sampleLines ?? [], input.oldAccounts ?? []), ...(repairPreview ? { repairPreview } : {}) };
  const createdAt = new Date().toISOString();
  // the same plan replaces its one waiting proposal, so two tries or two sends never leave two setups
  const id = `setup-${hashOf([input.workspaceId, input.plan, input.oldAccounts ?? []]).slice(0, 12)}`;
  const pending: PendingSetupPlan = {
    id,
    plan: input.plan,
    problems: preview.problems,
    preview,
    createdAt,
    createdBy: input.uid,
    ...(input.clientName ? { clientName: input.clientName } : {}),
    ...(input.sampleLines?.length ? { sampleLines: [...input.sampleLines] } : {}),
    ...(input.oldAccounts?.length ? { oldAccounts: input.oldAccounts } : {}),
  };
  const ref = saveRef(db, input.workspaceId);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as SaveDoc | undefined;
    tx.set(
      ref,
      {
        ...(cur ?? {}),
        workspaceId: input.workspaceId,
        pending: [...(cur?.pending ?? []).filter((p) => p.id !== id), pending].slice(-5),
        updatedAt: new Date().toISOString(),
      },
      { merge: false },
    );
  });
  return {
    id,
    problems: preview.problems,
    preview,
    pending: true,
    reviewUrl: "/?setupReview=" + encodeURIComponent(id) + "&workspaceId=" + encodeURIComponent(input.workspaceId),
  };
}

/** The owner or accountant approves a connected AI's pending plan; that yes calls the same one save. */
export async function approvePendingSetupPlan(db: Firestore, actor: { uid: string; email?: string }, workspaceId: string, pendingId: string): Promise<SetupSaveResult> {
  const doc = (await saveRef(db, workspaceId).get()).data() as SaveDoc | undefined;
  const pending = doc?.pending?.find((p) => p.id === pendingId && !p.approvedAt);
  if (!pending) throw new CommandRefusal("No setup plan is waiting", 404, "NOT_FOUND");
  const result = await saveSetupPlan(db, {
    workspaceId,
    actor,
    plan: pending.plan,
    ...(pending.sampleLines?.length ? { sampleLines: pending.sampleLines } : {}),
    ...(pending.oldAccounts?.length ? { oldAccounts: pending.oldAccounts } : {}),
  });
  const ref = saveRef(db, workspaceId);
  await db.runTransaction(async (tx) => {
    const nowDoc = (await tx.get(ref)).data() as SaveDoc | undefined;
    tx.set(
      ref,
      {
        ...(nowDoc ?? {}),
        workspaceId,
        pending: (nowDoc?.pending ?? []).map((p) => (p.id === pendingId ? { ...p, approvedAt: new Date().toISOString(), result } : p)),
        updatedAt: new Date().toISOString(),
      },
      { merge: false },
    );
  });
  return result;
}

interface AcquireResult {
  proceed?: boolean;
  busy?: boolean;
  cached?: SetupSaveResult;
  steps?: Record<string, true>;
}

export async function saveSetupPlan(
  db: Firestore,
  input: {
    workspaceId: string;
    actor: { uid: string; email?: string };
    plan: SetupPlan;
    oldAccounts?: OldAccount[];
    sampleLines?: string[];
  },
): Promise<SetupSaveResult> {
  const workspace = (await db.collection("workspaces").doc(input.workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw new CommandRefusal("Workspace not found", 404, "NOT_FOUND");
  const role = roleInWorkspace(workspace, input.actor.uid);
  if (role !== "owner" && role !== "accountant") throw new CommandRefusal("Only an owner or accountant can set up books", 403, "ROLE_REQUIRED");
  const problems = setupPlanProblems(input.plan, input.oldAccounts ?? []);
  if (problems.length) throw new CommandRefusal("The plan has problems.", 400, "SETUP_PLAN_PROBLEMS", { problems });
  const plannedCurrency = String(input.plan.business.currency || "").toUpperCase();
  const booksCurrency = bookCurrencyFrom(workspace);
  if (
    input.plan.openingBalances?.lines.length &&
    plannedCurrency &&
    booksCurrency &&
    plannedCurrency !== booksCurrency &&
    (await hasEntries(db, input.workspaceId)) &&
    !(await hasOpeningEntry(db, input.workspaceId))
  ) {
    throw new CommandRefusal("The plan has problems.", 400, "SETUP_PLAN_PROBLEMS", {
      problems: [`The opening balances are in ${plannedCurrency}, but the books are in ${booksCurrency}. The books have entries and cannot change currency. Convert the opening balances to ${booksCurrency}, or remove them.`],
    });
  }
  const { plan: basePlan, left } = usableSetupPlan(input.plan);
  const plan = basePlan;
  const hash = hashOf(plan);
  const lockOwner = `uid:${input.actor.uid}`;
  const ref = db.collection(SAVE_COLLECTION).doc(input.workspaceId);
  const acquire = (): Promise<AcquireResult> =>
    db.runTransaction(async (tx) => {
      const cur = (await tx.get(ref)).data() as SaveDoc | undefined;
      if (cur?.status === "done" && cur.planHash === hash && cur.result) return { cached: cur.result };
      const at = new Date().toISOString();
      const fresh = cur?.lockedAt && Date.now() - Date.parse(cur.lockedAt) < LOCK_MS;
      if (fresh && cur?.lockedBy) return { busy: true };
      const steps = cur?.planHash === hash ? (cur.steps ?? {}) : {};
      tx.set(
        ref,
        {
          ...(cur ?? {}),
          workspaceId: input.workspaceId,
          planHash: hash,
          status: "in_progress",
          lockedBy: lockOwner,
          lockedAt: at,
          steps,
          result: undefined,
          updatedAt: at,
        },
        { merge: false },
      );
      return { proceed: true, steps };
    });

  let acquired = await acquire();
  if (acquired.cached) return { ...acquired.cached, alreadySaved: true };
  if (acquired.busy) {
    for (let i = 0; i < 80 && acquired.busy; i++) {
      await delay(100);
      const doc = (await ref.get()).data() as SaveDoc | undefined;
      if (doc?.status === "done" && doc.planHash === hash && doc.result) return { ...doc.result, alreadySaved: true };
      acquired = await acquire();
      if (acquired.cached) return { ...acquired.cached, alreadySaved: true };
    }
    if (acquired.busy) throw new CommandRefusal("Another setup is saving now.", 409, "SETUP_IN_PROGRESS");
  }
  const steps: Record<string, true> = { ...(acquired.steps ?? {}) };
  const markStep = async (step: string) => {
    steps[step] = true;
    await patchSave(db, input.workspaceId, { steps: { ...steps } });
  };
  const leftOut: string[] = [];
  let openingBalancesSaved = 0,
    profilesSaved = 0,
    modulesSaved = 0,
    rulesSaved = 0,
    valuesSaved = 0;
  let accountId = new Map<string, string>();
  let valueCodes = new Map<string, string>();
  let effectivePlan = plan;

  try {
    if (!steps.accounts) {
      const accounts = await readAccounts(db, input.workspaceId),
        entries = await hasEntries(db, input.workspaceId);
      effectivePlan = withOpeningEquity(plan, accounts);
      const booksCurrency = String(workspace.currency || "").toUpperCase();
      const plannedCurrency = (!entries && effectivePlan.business.currency) || booksCurrency;
      const staying = accounts.filter((a) => entries || a.isSystem === true);
      const missing = accountsToSend(effectivePlan, entries ? staying : accounts, plannedCurrency);
      // On empty books a template carries the whole plan, so kept accounts get the planned fields and lose any planned field the template leaves out.
      const send = entries ? missing : accountsToSend(effectivePlan, staying, plannedCurrency);
      if (send.length) {
        await callCommand(db, input.actor.uid, input.workspaceId, "workspace.applytemplate", { accounts: send }, `setup-accounts-${hash}`);
      }
      accountId = accountMap(effectivePlan, await readAccounts(db, input.workspaceId));
      if (effectivePlan.accounts.some((a) => !accountId.has(a.code))) leftOut.push("Some accounts were in use and stayed.");
      await markStep("accounts");
    }

    if (!steps.labels) {
      const fresh = await freshState(db, input.workspaceId);
      accountId = accountMap(effectivePlan, fresh.accounts);
      const { axes: savedAxes, nodes: savedNodes } = fresh.labels;
      const dimensions = axesWithPlan(savedAxes, plan, accountId, fresh.entries, getLocalDateISO(new Date(), typeof workspace.timezone === "string" ? workspace.timezone : undefined));
      if (plan.labels.length && JSON.stringify(dimensions) !== JSON.stringify(savedAxes)) {
        await callCommand(db, input.actor.uid, input.workspaceId, "workspace.dimensionaxes", { dimensions, opened: savedAxes }, `setup-axes-${hash}`);
      }
      const { nodes, codeOf, valueByKey, reused } = valuesToSave(plan, savedNodes);
      valueCodes = codeOf;
      valuesSaved = codeOf.size;
      if (nodes.length) {
        for (let i = 0; i < nodes.length; i += 450) {
          await callCommand(db, input.actor.uid, input.workspaceId, "workspace.dimensionnodes", { nodes: nodes.slice(i, i + 450) }, `setup-nodes-${hash}-${i}`);
        }
      }
      if (!fresh.entries) {
        for (const key of reused) {
          const value = valueByKey.get(key);
          if (!value) continue;
          const [labelId, valueCode] = key.split("/");
          const node = savedNodes.find((n) => n.dimensionId === labelId && (n.id === valueCode || plainWords(n.description) === plainWords(value.name)));
          if (!node) continue;
          const patch: Record<string, unknown> = {};
          if (value.aliases?.length) patch.aliases = value.aliases;
          if (value.currency) patch.defaultCurrency = value.currency;
          if (value.parent) patch.parentId = codeOf.get(`${labelId}/${value.parent}`) ?? value.parent;
          const details = nodeDetailsOf(value);
          if (details)
            patch.details = {
              ...((node.details ?? {}) as Record<string, unknown>),
              ...details,
            };
          const changed = Object.entries(patch).some(([k, v]) => JSON.stringify((node as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v));
          if (changed) await callCommand(db, input.actor.uid, input.workspaceId, "workspace.dimensionnode", { dimensionId: labelId, nodeId: node.id, fields: patch }, `setup-node-${hash}-${hashOf([labelId, node.id]).slice(0, 12)}`);
        }
      }
      await markStep("labels");
    }

    if (!steps.rules) {
      const fresh = await freshState(db, input.workspaceId);
      valueCodes = valueCodeMap(plan, fresh.labels.nodes);
      accountId = accountMap(effectivePlan, fresh.accounts);
      const rules = [...plan.rules].sort((a, b) => b.contains.length - a.contains.length);
      for (const [i, r] of rules.entries()) {
        const targetAccountId = accountId.get(r.account);
        if (!targetAccountId) {
          leftOut.push(`The rule for"${r.contains}"was left out:its account is not in the books.`);
          continue;
        }
        const targetDimensions = Object.fromEntries(Object.entries(r.labels ?? {}).map(([id, value]) => [id, valueCodes.get(`${id}/${value}`) ?? value]));
        const rule = {
          name: r.contains.slice(0, 200),
          priority: Math.min(99, i + 1),
          isActive: true,
          condition: { descriptionContains: r.contains },
          action: {
            type: "categorize",
            targetAccountId,
            ...(Object.keys(targetDimensions).length ? { targetDimensions } : {}),
          },
        };
        await callCommand(db, input.actor.uid, input.workspaceId, "autorule.create", { rule }, `setup-rule-${hash}-${hashOf([input.workspaceId, rule])}`);
        rulesSaved++;
      }
      await markStep("rules");
    }

    if (!steps.company) {
      const state = await freshState(db, input.workspaceId),
        fresh = state.workspace;
      valueCodes = valueCodeMap(plan, state.labels.nodes);
      accountId = accountMap(effectivePlan, state.accounts);
      const hasEntriesNow = state.entries,
        b = plan.business;
      const settings: Record<string, unknown> = {};
      if (b.name) settings.name = b.name;
      if (b.currency && !hasEntriesNow) settings.currency = b.currency;
      else if (b.currency && b.currency !== String(fresh.currency || "").toUpperCase()) leftOut.push("Home currency stays as it is: books have entries.");
      if (b.fiscalYearStartMonth) {
        settings.fiscalYearStartMonth = b.fiscalYearStartMonth;
        settings.fiscalYearStartDay = 1;
      }
      if (b.timezone) settings.timezone = b.timezone;
      if (b.businessType) settings.businessType = b.businessType;
      if (b.businessTypes?.length) settings.businessTypes = b.businessTypes;
      const termDays = b.paymentTermDays?.length ? b.paymentTermDays : b.invoiceSettings?.paymentTermDays;
      if (termDays?.length) settings.paymentTermDays = termDays;
      const { settings: invoiceSettings, invoicePrefix } = invoiceSettingsForPlan(b.invoiceSettings);
      Object.assign(settings, invoiceSettings);
      if (Object.keys(settings).length) await callCommand(db, input.actor.uid, input.workspaceId, "workspace.settings", settings, `setup-settings-${hash}`);
      if (invoicePrefix) await saveSetupInvoiceNumbering({ db, workspaceId: input.workspaceId, prefix: invoicePrefix, hash, workspace: fresh, command: (name, commandInput, opId) => callCommand(db, input.actor.uid, input.workspaceId, name, commandInput, opId) });
      if (plan.modules?.length) {
        const nowModules = {
          ...((fresh.modules as Record<string, boolean> | undefined) ?? {}),
          ...Object.fromEntries(plan.modules.map((id) => [id, true])),
        };
        await callCommand(db, input.actor.uid, input.workspaceId, "workspace.modules", { modules: nowModules }, `setup-modules-${hash}`);
        modulesSaved = plan.modules.length;
      }
      // Entity profiles: legal names, addresses and tax numbers. Keep logos and all profiles not named here.
      const beforeProfiles = (fresh.entityProfiles ?? {}) as EntityProfiles;
      const fromPlan = profileForPlan(plan, (label, code) => valueCodes.get(`${label}/${code}`) ?? code, leftOut);
      const mergedProfiles = mergeProfiles(beforeProfiles, fromPlan, hasEntriesNow, leftOut);
      if (mergedProfiles.changed) {
        await callCommand(
          db,
          input.actor.uid,
          input.workspaceId,
          "savedlist.entityprofiles",
          {
            profiles: mergedProfiles.profiles,
            revision: entityProfilesRevision(beforeProfiles),
          },
          `setup-profiles-${hash}`,
        );
        profilesSaved = Object.keys(fromPlan.books ?? {}).length + Object.keys(fromPlan.labels ?? {}).length;
      }
      const taxBooks = taxProfileForPlan(plan);
      if (taxBooks) {
        const beforeTax = (fresh.taxProfiles ?? {}) as Record<string, unknown>;
        const beforeBooks = (beforeTax.books ?? {}) as Record<string, unknown>;
        const books = { ...beforeBooks, ...taxBooks };
        const beforePlace = beforeBooks.place as Record<string, unknown> | undefined;
        const nextPlace = (taxBooks as { place?: Record<string, unknown> }).place;
        if (beforePlace && nextPlace && typeof beforePlace.country === "string" && beforePlace.country === nextPlace.country) {
          books.place = { ...beforePlace, ...nextPlace };
        }
        if (Array.isArray(beforeBooks.registrations) && Array.isArray((taxBooks as { registrations?: unknown[] }).registrations)) {
          const seen = new Set(
            (
              beforeBooks.registrations as Array<{
                kind?: string;
                number?: string;
                place?: { country?: string };
              }>
            ).map((r) => `${r.kind}|${r.number}|${r.place?.country ?? ""}`),
          );
          books.registrations = [
            ...(beforeBooks.registrations as unknown[]),
            ...(
              taxBooks as {
                registrations: Array<{
                  kind?: string;
                  number?: string;
                  place?: { country?: string };
                }>;
              }
            ).registrations.filter((r) => {
              const key = `${r.kind}|${r.number}|${r.place?.country ?? ""}`;
              return !seen.has(key);
            }),
          ];
        }
        await callCommand(db, input.actor.uid, input.workspaceId, "savedlist.taxprofiles", { profiles: { ...beforeTax, books } }, `setup-tax-${hash}`);
      }
      // A tax rate is saved only when the plan says where it was found; the person's yes is the confirmation.
      for (const tax of plan.taxSettings ?? []) {
        if (tax.ratePercent == null || !tax.foundIn?.trim()) continue;
        const rateId = `setup-tax-${hashOf([input.workspaceId, tax.country, tax.kind, tax.ratePercent]).slice(0, 16)}`;
        const exists = (await db.collection("taxRates").doc(rateId).get()).exists;
        const name = `${tax.country}${tax.kind.replace("_", " ")}${tax.ratePercent}%`.slice(0, 120);
        await callCommand(
          db,
          input.actor.uid,
          input.workspaceId,
          "record.save",
          {
            collection: "taxRates",
            id: rateId,
            ...(exists ? {} : { create: true }),
            data: {
              name,
              // TaxManager saves parts as percentages and the legacy rate as the fraction they add up to.
              rate: Math.round(tax.ratePercent * 1000) / 100000,
              components: [{ name, rate: tax.ratePercent }],
              type: "Sales",
              appliesTo: "both",
              jurisdiction: tax.country,
              foundIn: tax.foundIn.trim(),
            },
          },
          `setup-taxrate-${hash}-${rateId}`,
        );
      }
      const shared = (plan.sharedCosts ?? []).filter((c) => c.how && c.how !== "not_answered" && c.shares?.length);
      if (shared.length) {
        const beforeRules = Array.isArray(fresh.allocationRules) ? (fresh.allocationRules as Array<Record<string, unknown>>) : [];
        const newRules = shared.map((cost) => ({
          name: `Shared:${cost.match}`.slice(0, 120),
          match: cost.match,
          shares: (cost.shares ?? []).map((s) => ({
            percent: s.percent,
            ...(s.account && accountId.get(s.account) ? { accountId: accountId.get(s.account) } : {}),
            ...(s.labels && Object.keys(s.labels).length
              ? {
                  labels: Object.fromEntries(Object.entries(s.labels).map(([id, value]) => [id, valueCodes.get(`${id}/${value}`) ?? value])),
                }
              : {}),
          })),
        }));
        const byName = new Map(beforeRules.map((rule) => [String(rule.name), rule]));
        for (const rule of newRules) {
          const existing = byName.get(rule.name);
          byName.set(rule.name, existing && typeof existing.id === "string" ? { ...rule, id: existing.id } : rule);
        }
        const mergedRules = [...byName.values()];
        if (JSON.stringify(mergedRules) !== JSON.stringify(beforeRules))
          await callCommand(db, input.actor.uid, input.workspaceId, "savedlist.allocationrules", { rules: mergedRules, opened: beforeRules }, `setup-shared-${hash}`);
      }
      if (plan.repeatingCosts?.length) leftOut.push(`${plan.repeatingCosts.length} repeating cost(s) still need setup.`);
      await markStep("company");
    }

    if (!steps.opening) {
      const opening = plan.openingBalances;
      if (opening?.lines.length) {
        accountId = accountMap(effectivePlan, await readAccounts(db, input.workspaceId));
        const balances = opening.lines
          .map((line) => ({
            accountId: accountId.get(line.account),
            amountCents: line.amountCents,
          }))
          .filter((b): b is { accountId: string; amountCents: number } => Boolean(b.accountId));
        if (balances.length !== opening.lines.length) leftOut.push("Some opening balances had no account and were left out.");
        try {
          await callCommand(db, input.actor.uid, input.workspaceId, "workspace.openingbalances", { date: opening.date, balances }, `setup-opening-${hash}`);
          openingBalancesSaved = balances.length;
        } catch (error) {
          if (error instanceof CommandRefusal && error.message.toLowerCase().includes("already recorded")) leftOut.push("Opening balances already recorded.");
          else throw error;
        }
      }
      await markStep("opening");
    }

    if (plan.labelRepairs?.length) {
      leftOut.push(`Label repairs are not done yet (${plan.labelRepairs.length}).`);
    }

    if (!steps.complete) {
      await callCommand(db, input.actor.uid, input.workspaceId, "workspace.setupcomplete", {}, `setup-complete-${hash}`);
      await markStep("complete");
    }

    const result: SetupSaveResult = {
      accounts: accountId.size,
      labels: plan.labels.length,
      values: valuesSaved || valueCodes.size,
      rules: rulesSaved,
      notSaved: left + leftOut.length,
      leftOut,
      openingBalances: openingBalancesSaved,
      profiles: profilesSaved,
      modules: modulesSaved,
      repairs: 0,
      ...(plan.labelRepairs?.length ? { repairsNotDone: plan.labelRepairs.length } : {}),
      alreadySaved: false,
      steps: Object.keys(steps),
    };
    await patchSave(db, input.workspaceId, {
      planHash: hash,
      status: "done",
      lockedBy: null,
      lockedAt: null,
      steps,
      result,
      lastError: undefined,
    });
    return result;
  } catch (error) {
    await patchSave(db, input.workspaceId, {
      planHash: hash,
      status: "partial",
      lockedBy: null,
      lockedAt: null,
      steps,
      lastError: error instanceof Error ? error.message : "error",
    });
    throw error;
  }
}

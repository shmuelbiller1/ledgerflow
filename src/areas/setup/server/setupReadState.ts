import type { Firestore } from "../../../server/db/firestore";
import { CommandRefusal } from "../../../server/utils/commandExecutor";
import { DEFAULT_WORKSPACE_DIMENSIONS } from "../../../lib/dimensionUtils";
import type { ChartAccount, DimensionDefinition, DimensionNode } from "../../../types";
import { resolveAccountRole } from "../../../lib/accountUtils";
import { SETUP_INSTRUCTIONS } from "../domain/setupInstructions";
import type { SavedAccount } from "../domain/setupPlanSaveHelpers";
import type { PendingSetupPlan, SetupSaveResult } from "./setupPlanSave";
import type { SetupPlan } from "../../../lib/setupPlan";
import { businessKinds } from "../../../lib/businessKinds";
import type { EntityProfiles } from "../../../lib/entityProfiles";
import type { TaxProfiles } from "../../../areas/tax/domain/tax/profile";

const heldText = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const heldRecords = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const iso2 = (value: unknown): string | undefined => {
  const text = heldText(value)?.toUpperCase();
  return text && /^[A-Z]{2}$/.test(text) ? text : undefined;
};

/**
 * What the books already hold of the company and its settings, in the setup plan's `business` shape. The connected AI
 * starts from it and asks the person only for what is missing (src/design/test-month-gaps.md step 3); a part the books
 * do not hold is left out, never guessed.
 */
export function companyHeld(workspace: Record<string, unknown>): Partial<SetupPlan["business"]> {
  const held: Partial<SetupPlan["business"]> = {};
  const name = heldText(workspace.name);
  if (name) held.name = name;
  const currency = heldText(workspace.currency);
  if (currency) held.currency = currency.toUpperCase();
  const timezone = heldText(workspace.timezone);
  if (timezone) held.timezone = timezone;
  const businessType = heldText(workspace.businessType);
  if (businessType) held.businessType = businessType;
  const storedTypes = Array.isArray(workspace.businessTypes) ? workspace.businessTypes.filter((kind): kind is string => typeof kind === "string" && kind.trim().length > 0) : [];
  if (storedTypes.length) held.businessTypes = businessKinds({ businessType, businessTypes: storedTypes });
  const month = workspace.fiscalYearStartMonth;
  if (typeof month === "number" && Number.isInteger(month) && month >= 1 && month <= 12) held.fiscalYearStartMonth = month;
  const daysIn = (value: unknown) => (Array.isArray(value)
    ? value.filter((day): day is number => typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 365)
    : []);
  const paymentTermDays = daysIn(workspace.paymentTermDays);
  if (paymentTermDays.length) held.paymentTermDays = paymentTermDays;
  const invoice = heldRecords(workspace.invoiceSettings);
  const invoiceSettings: NonNullable<SetupPlan["business"]["invoiceSettings"]> = {};
  const settingDays = daysIn(invoice.paymentTermDays);
  if (settingDays.length) invoiceSettings.paymentTermDays = settingDays;
  const invoicePrefix = heldText(invoice.invoicePrefix) ?? heldText(workspace.invoicePrefix);
  if (invoicePrefix) invoiceSettings.invoicePrefix = invoicePrefix;
  const defaultNotes = heldText(invoice.defaultNotes) ?? heldText(workspace.defaultNotes);
  if (defaultNotes) invoiceSettings.defaultNotes = defaultNotes;
  if (Object.keys(invoiceSettings).length) held.invoiceSettings = invoiceSettings;
  const entityBooks = (heldRecords(workspace.entityProfiles) as EntityProfiles).books ?? {};
  const legalName = heldText(entityBooks.legalName);
  if (legalName) held.legalName = legalName;
  const address = heldRecords(entityBooks.address);
  const parts = Object.fromEntries((["line1", "line2", "city", "region", "postalCode", "country"] as const)
    .map((key) => [key, heldText(address[key])] as const).filter(([, value]) => Boolean(value)));
  if (Object.keys(parts).length) held.address = parts as NonNullable<SetupPlan["business"]["address"]>;
  const taxBooks = (heldRecords(workspace.taxProfiles) as TaxProfiles).books ?? {};
  const country = iso2(taxBooks.place?.country) ?? iso2(address.country);
  if (country) held.country = country;
  if (taxBooks.basis === "cash" || taxBooks.basis === "accrual") held.accountingBasis = taxBooks.basis;
  return held;
}

const TAX_REGISTRATION_KINDS = new Set(["vat", "sales_tax", "employer", "income_tax", "withholding"]);

/** The tax registrations the books hold, in the setup plan's `taxSettings` shape. */
export function taxSettingsHeld(workspace: Record<string, unknown>): NonNullable<SetupPlan["taxSettings"]> {
  const taxBooks = (heldRecords(workspace.taxProfiles) as TaxProfiles).books ?? {};
  const out: NonNullable<SetupPlan["taxSettings"]> = [];
  for (const registration of taxBooks.registrations ?? []) {
    const country = iso2(registration?.place?.country);
    const number = heldText(registration?.number);
    const kind = registration?.kind;
    if (!country || !number || !kind || !TAX_REGISTRATION_KINDS.has(kind)) continue;
    out.push({ country, kind, number } as NonNullable<SetupPlan["taxSettings"]>[number]);
  }
  return out;
}

const SAVE_COLLECTION = "setupPlanSaves";

export async function readLabels(db: Firestore, workspaceId: string, workspace: Record<string, unknown>): Promise<{ axes: DimensionDefinition[]; nodes: DimensionNode[] }> {
  const snap = await db.collection("dimensionNodes").where("workspaceId", "==", workspaceId).get();
  const nodes = snap.docs.map((d) => d.data() as unknown as DimensionNode);
  const axes = Array.isArray(workspace.dimensions) && workspace.dimensions.length ? (workspace.dimensions as DimensionDefinition[]) : DEFAULT_WORKSPACE_DIMENSIONS;
  return { axes, nodes };
}

interface SaveDoc {
  status?: string;
  result?: SetupSaveResult;
  pending?: PendingSetupPlan[];
}

/** What is set up already, and what is still missing: what a connected AI reads first and the review page shows. */
export async function readSetupState(db: Firestore, workspaceId: string, options: { grantId?: string; clientName?: string } = {}): Promise<Record<string, unknown>> {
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
    .map((p) => {
      const sameOwner = p.grantId
        ? Boolean(options.grantId) && p.grantId === options.grantId
        : Boolean(options.clientName && p.clientName === options.clientName);
      return {
        id: p.id,
        createdAt: p.createdAt,
        createdBy: p.createdBy,
        ...(p.clientName ? { clientName: p.clientName } : {}),
        problems: p.problems,
        questions: p.plan.questions,
        ...(sameOwner && p.answers?.length ? { answers: p.answers, ...(p.answersAt ? { answersAt: p.answersAt } : {}) } : {}),
        ...(p.revisedAt ? { revisedAt: p.revisedAt } : {}),
      };
    });
  const missing: string[] = [];
  // use the same role lookup that posting uses, so a book whose account says Accounts Receivable/Payable in any spelling is found
  if (!accounts.some((a) => resolveAccountRole(a as unknown as ChartAccount) === "ar")) missing.push("No account for invoices (receivable).");
  if (!accounts.some((a) => resolveAccountRole(a as unknown as ChartAccount) === "ap")) missing.push("No account for bills (payable).");
  if (!accounts.length) missing.push("No chart of accounts yet.");
  if (!(labels.axes ?? []).some((a) => a.id !== "category")) missing.push("No labels chosen yet.");
  if (!workspace.setupCompletedAt) missing.push("Setup is not complete yet.");
  const business = companyHeld(workspace);
  const taxSettings = taxSettingsHeld(workspace);
  return {
    name: workspace.name ?? "",
    currency: workspace.currency ?? null,
    timezone: workspace.timezone ?? null,
    business,
    ...(taxSettings.length ? { taxSettings } : {}),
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

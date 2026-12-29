import type { Firestore } from "../../../server/db/firestore";
import { getLocalDateISO } from "../../../lib/calendarDate";
import type { SetupPlan } from "../../../lib/setupPlan";
import { numberingDocId, resolveSeries } from "../../../server/services/numberingService";

type PlanInvoiceSettings = SetupPlan["business"]["invoiceSettings"];
const PLAN_INVOICE_SETTINGS_MARKER = "\u0000setup-invoice-settings:";

/**
 * The invoice settings the plan names, in the same shape as the other workspace settings.
 * A field the plan leaves out or leaves blank keeps the value the business already saved.
 */
export function invoiceSettingsForPlan(invoiceSettings: PlanInvoiceSettings): {
  settings: Record<string, unknown>;
  invoicePrefix?: string;
} {
  const invoicePrefix = invoiceSettings?.invoicePrefix?.trim();
  const defaultNotes = invoiceSettings?.defaultNotes?.trim();
  if (!invoicePrefix && !defaultNotes) return { settings: {} };
  const settings: Record<string, unknown> = {};
  const nested: Record<string, string> = {};
  if (invoicePrefix) {
    settings.invoicePrefix = invoicePrefix;
    nested.invoicePrefix = invoicePrefix;
  }
  if (defaultNotes) {
    settings.defaultNotes = defaultNotes;
    nested.defaultNotes = defaultNotes;
  }
  settings.invoiceSettings = nested;
  return { settings: {}, invoicePrefix: `${PLAN_INVOICE_SETTINGS_MARKER}${JSON.stringify({ settings, ...(invoicePrefix ? { prefix: invoicePrefix } : {}) })}` };
}

/** Save the plan's invoice settings on the workspace row, keeping a field the plan left out. */
export async function saveSetupInvoiceSettings(args: {
  db: Firestore;
  workspaceId: string;
  settings: Record<string, unknown>;
}): Promise<void> {
  if (!Object.keys(args.settings).length) return;
  await args.db.runTransaction(async (tx) => {
    const ref = args.db.collection("workspaces").doc(args.workspaceId);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new Error("This workspace is no longer open.");
    const before = snapshot.data() as Record<string, unknown>;
    const incoming = (args.settings.invoiceSettings ?? {}) as Record<string, unknown>;
    tx.update(ref, {
      ...args.settings,
      invoiceSettings: { ...((before.invoiceSettings ?? {}) as Record<string, unknown>), ...incoming },
      updatedAt: new Date().toISOString(),
    });
  });
}

/** Save the invoice prefix in the same numbering series that Settings -> Document numbering uses. */
export async function saveSetupInvoiceNumbering(args: {
  db: Firestore;
  workspaceId: string;
  prefix: string;
  hash: string;
  workspace: Record<string, unknown>;
  command: (name: string, input: Record<string, unknown>, opId: string) => Promise<unknown>;
}): Promise<void> {
  let prefix = args.prefix;
  if (prefix.startsWith(PLAN_INVOICE_SETTINGS_MARKER)) {
    const payload = JSON.parse(prefix.slice(PLAN_INVOICE_SETTINGS_MARKER.length)) as { settings: Record<string, unknown>; prefix?: string };
    await saveSetupInvoiceSettings({ db: args.db, workspaceId: args.workspaceId, settings: payload.settings });
    if (!payload.prefix) return;
    prefix = payload.prefix;
  }
  const stored = (await args.db.collection("numberingSeries").doc(numberingDocId(args.workspaceId, "invoice")).get()).data();
  const today = getLocalDateISO(new Date(), typeof args.workspace.timezone === "string" ? args.workspace.timezone : undefined);
  const series = resolveSeries("invoice", stored, args.workspace, today);
  await args.command(
    "numbering.update",
    { type: "invoice", prefix, nextNumber: series.nextNumber, padding: series.padding },
    `setup-invoice-numbering-${args.hash}`,
  );
}

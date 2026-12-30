import type { Firestore } from "../../../server/db/firestore";
import { getLocalDateISO } from "../../../lib/calendarDate";
import type { SetupPlan } from "../../../lib/setupPlan";
import { NUMBER_PREFIX_PATTERN } from "../../../server/commands/numbering";
import { numberingDocId, resolveSeries } from "../../../server/services/numberingService";

type PlanInvoiceSettings = SetupPlan["business"]["invoiceSettings"];

/**
 * The invoice settings the plan names, in the same shape as the other workspace settings.
 * A field the plan leaves out or leaves blank keeps the value the business already saved.
 */
export function invoiceSettingsForPlan(invoiceSettings: PlanInvoiceSettings): {
  settings: Record<string, unknown>;
  invoicePrefix?: string;
  prefixLeftOut?: boolean;
} {
  // a prefix numbering would refuse must not stop the save halfway
  const asked = invoiceSettings?.invoicePrefix?.trim();
  const invoicePrefix = asked && NUMBER_PREFIX_PATTERN.test(asked) ? asked : undefined;
  const prefixLeftOut = asked && !invoicePrefix ? { prefixLeftOut: true } : {};
  const defaultNotes = invoiceSettings?.defaultNotes?.trim();
  if (!invoicePrefix && !defaultNotes) return { settings: {}, ...prefixLeftOut };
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
  return { settings, ...(invoicePrefix ? { invoicePrefix } : {}), ...prefixLeftOut };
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
  const stored = (await args.db.collection("numberingSeries").doc(numberingDocId(args.workspaceId, "invoice")).get()).data();
  const today = getLocalDateISO(new Date(), typeof args.workspace.timezone === "string" ? args.workspace.timezone : undefined);
  const series = resolveSeries("invoice", stored, args.workspace, today);
  await args.command(
    "numbering.update",
    { type: "invoice", prefix: args.prefix, nextNumber: series.nextNumber, padding: series.padding },
    `setup-invoice-numbering-${args.hash}`,
  );
}

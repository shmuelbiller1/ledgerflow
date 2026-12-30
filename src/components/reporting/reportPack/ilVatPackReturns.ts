import { ilVatRegistrations } from '../../../lib/israelMonthJourney';
import { countedMixedBills, israelVatReturn, type IlVatDocument, type IlVatReturn } from '../../../areas/tax/domain/tax/ilVatReturn';
import { withEquipment } from '../../../areas/tax/domain/tax/ilVatEquipment';
import type { Bill, ChartAccount, CreditNote, Invoice, VendorCredit, Workspace } from '../../../types';

/** Only this workspace's rows; a row with no workspace id is a fixture or a shared record. */
const inWorkspace = <T extends { workspaceId?: string }>(rows: readonly T[] | undefined, workspaceId?: string | null): T[] =>
  (rows || []).filter(row => !workspaceId || !row.workspaceId || row.workspaceId === workspaceId);

/**
 * C-64: the Israel VAT return figures for every Israeli registration in force at the period end,
 * computed with the same function and the same document prep (`withEquipment`, workspace scoping)
 * as the VAT report screen, so the pack prints exactly the figures that screen shows.
 * Pure over its inputs; the pack dialog passes the workspace's loaded collections.
 */
export function ilVatPackReturns(input: {
  workspace: Workspace | undefined;
  workspaceId: string | null;
  invoices: readonly Invoice[];
  bills: readonly Bill[];
  creditNotes: readonly CreditNote[];
  vendorCredits: readonly VendorCredit[];
  accounts: readonly ChartAccount[];
  startDate: string;
  endDate: string;
}): Array<IlVatReturn & { mixedBills: number }> {
  const { workspace, workspaceId, startDate, endDate } = input;
  const registrations = ilVatRegistrations(workspace?.taxProfiles, endDate);
  if (!registrations.length || !startDate || !endDate || startDate > endDate) return [];
  const order = [workspace?.dimensions?.find(d => d.isWorld)?.id || 'world'];
  const invoices = inWorkspace(input.invoices, workspaceId);
  const creditNotes = inWorkspace(input.creditNotes, workspaceId);
  const bills = inWorkspace(input.bills, workspaceId);
  const vendorCredits = inWorkspace(input.vendorCredits, workspaceId);
  const accounts = input.accounts as ChartAccount[];
  // The equipment split reads the chart of accounts, so bills carry their fixed-asset flag
  // exactly as the VAT screen marks them.
  const equipped = withEquipment(bills as Bill[], vendorCredits as VendorCredit[], accounts);
  return registrations.map(({ registration }) => ({ ...israelVatReturn({
    registration,
    profiles: workspace?.taxProfiles,
    order,
    invoices: invoices as unknown as IlVatDocument[],
    creditNotes: creditNotes as unknown as IlVatDocument[],
    bills: equipped.bills as unknown as IlVatDocument[],
    vendorCredits: equipped.vendorCredits as unknown as IlVatDocument[],
    startDate,
    endDate,
    // the books' own currency (none saved: the return's own rule), never an assumed USD
    baseCurrency: workspace?.currency,
  }),
  // Codex P2 on #1160: a mixed bill's input VAT is all under "other"; the printed return says so, as the screen does
  mixedBills: countedMixedBills(equipped.mixed, { profiles: workspace?.taxProfiles, order, registration, startDate, endDate }),
  }));
}

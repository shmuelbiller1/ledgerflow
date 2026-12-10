import type { Firestore } from '../db/firestore';
import type { PdfDocument } from './pdfService';
import type { Bill, CreditNote, Customer, Invoice, Payment, Vendor, VendorCredit } from '../../types';
import { computeStatement } from '../reports/computeReports';
import { formatTzDate } from '../../lib/calendarDate';
import { resolveStatementEntity, resolveStatementScope, statementRows, type StatementScope } from '../../lib/statementScope';
import {
  UNLABELLED_ENTITY, creditSourceDocumentId, scopeStatementDocuments, statementEntityChoices, statementEntityDimension,
} from '../../lib/statementByEntity';

export interface LoadedStatement {
  contactType: 'customer' | 'vendor';
  contact: Customer | Vendor;
  endingBalanceCents: number;
  /** the period the statement covers (AUD-01: the same for the screen, the JSON and the PDF) */
  scope: StatementScope;
  /** computeStatement's result: the opening balance, each entry with its running balance, the ending balance */
  statement: ReturnType<typeof computeStatement>;
  pdf: PdfDocument;
  /** C-78: present only when the statement is for one entity — what it is and what was left out of it */
  entity?: StatementEntitySummary;
}

/**
 * C-78: a by-entity statement's entity and the posted money it does not include (statementByEntity.ts): the same
 * figures the screen's note states, so the JSON says what the screen says.
 */
export interface StatementEntitySummary {
  /** the label value asked for, or `UNLABELLED_ENTITY` */
  label: string;
  /** the entity's legal name from its C-99 profile, else the label's description, else the label; absent for the unlabelled documents */
  name?: string;
  dimensionId: string;
  paymentsWithoutScope: number;
  /** the money left out, in the book's currency (each payment converted at its own rate, as computeStatement does) */
  paymentsWithoutScopeCents: number;
  allocatedElsewhereCents: number;
  unappliedCents: number;
  mixedLabelDocuments: number;
  /**
   * The whole account's balance for the same period (every entity, every payment). An entity's balance is not what
   * the customer owes: they may have paid money not yet applied to any document, or owe nothing overall. The PDF prints
   * this next to the entity's balance, and the e-mail run never asks for more than it (AI #1 audit of #1293, B1).
   */
  accountBalanceCents: number;
}

export interface StatementPeriod { startDate?: unknown; endDate?: unknown; /** C-78: one entity label; left out = the whole account */ entity?: unknown }

/** A period that is not real dates, or that starts after it ends (AUD-01: refused, never widened to all history). */
export class StatementScopeError extends Error {}

/**
 * C-78: an entity that is not one of this contact's (no invoice, bill or credit of theirs carries it). Refused as a
 * scope error (400) rather than printed as an empty statement under that entity's name; e-mailed statements skip the
 * customer instead.
 */
export class StatementEntityError extends StatementScopeError {}

/** C-78: the legal name the entity's profile (C-99, `workspaces.entityProfiles`) gives the label, if any. */
function entityLegalName(workspace: Record<string, unknown>, dimensionId: string, label: string): string | undefined {
  const profiles = workspace.entityProfiles as { labels?: Record<string, { legalName?: unknown }> } | undefined;
  const legalName = profiles?.labels?.[`${dimensionId}:${label}`]?.legalName;
  return typeof legalName === 'string' && legalName.trim() ? legalName.trim().slice(0, 200) : undefined;
}

/**
 * The label value's description ("123 Ocean Ave" for the code "P1"), so an entity with no profile is printed by what
 * it means rather than its short code (AI #1 audit of #1293, nit 3).
 */
async function entityDescription(db: Firestore, workspaceId: string, dimensionId: string, label: string): Promise<string | undefined> {
  const nodes = await db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', dimensionId).get();
  const node = nodes.docs.map(d => ({ id: d.id, ...d.data() }) as { id?: unknown; description?: unknown }).find(n => n.id === label);
  return typeof node?.description === 'string' && node.description.trim() ? node.description.trim().slice(0, 200) : undefined;
}

/**
 * A date from a query string, as given, or undefined when none was given (ISS-141: the PDF follows the screen's
 * period). Anything else — a repeated parameter Express hands over as a list — is passed on to be refused, never
 * read as "no date".
 */
export function statementDate(value: unknown): unknown {
  return value === undefined || value === '' ? undefined : value;
}

/**
 * A customer's or vendor's statement for a period (AUD-01, src/lib/statementScope.ts): the period resolved with
 * today in the workspace's time zone, the contact's documents, payments and credits, the opening balance as the
 * first row. With `period.entity` (C-78) only that entity's documents, as on the screen; an entity none of the
 * contact's documents carries is refused. Used by the JSON report, the statement PDF and emailed statements (BE-07). Null when the contact isn't
 * in this workspace (another workspace's contact answers like a missing one), or isn't of the type asked for.
 */
export async function loadStatement(db: Firestore, workspaceId: string, contactId: string, period: StatementPeriod = {}, type?: 'customer' | 'vendor'): Promise<LoadedStatement | null> {
  const [customerSnap, vendorSnap, workspaceSnap] = await Promise.all([
    db.collection('customers').doc(contactId).get(), db.collection('vendors').doc(contactId).get(), db.collection('workspaces').doc(workspaceId).get(),
  ]);
  const workspace = workspaceSnap.data() || {};
  const resolved = resolveStatementScope(period, formatTzDate(new Date(), typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC'));
  if ('error' in resolved) throw new StatementScopeError(resolved.error);
  const asked = resolveStatementEntity(period.entity);
  if ('error' in asked) throw new StatementScopeError(asked.error);
  const scope: StatementScope = asked.entity ? { ...resolved.scope, entity: asked.entity } : resolved.scope;
  const customer = customerSnap.data();
  const vendor = vendorSnap.data();
  const contactType = customer?.workspaceId === workspaceId && type !== 'vendor' ? 'customer' : vendor?.workspaceId === workspaceId && type !== 'customer' ? 'vendor' : null;
  if (!contactType) return null;
  const contact = { ...(contactType === 'customer' ? customer : vendor), id: contactId } as Customer | Vendor;
  const rows = async <T>(collection: string, field: string) =>
    (await db.collection(collection).where('workspaceId', '==', workspaceId).where(field, '==', contactId).get()).docs.map(d => ({ id: d.id, ...d.data() }) as T);

  const invoices = contactType === 'customer' ? await rows<Invoice>('invoices', 'customerId') : [];
  const bills = contactType === 'vendor' ? await rows<Bill>('bills', 'vendorId') : [];
  // the statement only reads this contact's payments: no need to load the whole workspace's
  const payments = await rows<Payment>('payments', 'contactId');
  const credits: Array<CreditNote | VendorCredit> = contactType === 'customer' ? await rows<CreditNote>('creditNotes', 'customerId') : await rows<VendorCredit>('vendorCredits', 'vendorId');
  // C-78: one entity's documents, picked by the same function and the same rules the screen uses (A-72), so the
  // JSON, the PDF and the e-mail show the screen's total. No amount is worked out here: a payment counts for the
  // part it was allocated to this entity's documents (a copy; the stored payment is untouched).
  const dimensionId = statementEntityDimension(workspace);
  const homeCurrency = typeof workspace.currency === 'string' ? workspace.currency : 'USD';
  let documents = { invoices, bills, payments, credits };
  let entity: StatementEntitySummary | undefined;
  if (scope.entity) {
    if (!statementEntityChoices([...invoices, ...bills, ...credits], dimensionId).includes(scope.entity)) {
      throw new StatementEntityError("That entity is not on this contact's documents");
    }
    const scoped = scopeStatementDocuments(documents, scope.entity, dimensionId, { creditSourceId: creditSourceDocumentId, homeCurrency });
    documents = { invoices: scoped.invoices, bills: scoped.bills, payments: scoped.payments, credits: scoped.credits };
    const unlabelled = scope.entity === UNLABELLED_ENTITY;
    // the same computeStatement over every document: what the account as a whole owes for this period
    const whole = computeStatement(contact, invoices, bills, payments, scope.startDate, scope.endDate, contactType, credits, homeCurrency);
    const name = unlabelled ? undefined
      : entityLegalName(workspace, dimensionId, scope.entity) || await entityDescription(db, workspaceId, dimensionId, scope.entity) || scope.entity;
    entity = {
      label: scope.entity,
      ...(name ? { name } : {}),
      dimensionId,
      paymentsWithoutScope: scoped.paymentsWithoutScope,
      paymentsWithoutScopeCents: scoped.paymentsWithoutScopeCents,
      allocatedElsewhereCents: scoped.allocatedElsewhereCents,
      unappliedCents: scoped.unappliedCents,
      mixedLabelDocuments: scoped.mixedLabelDocuments,
      accountBalanceCents: whole.endingBalanceCents,
    };
  }
  const stmt = computeStatement(contact, documents.invoices, documents.bills, documents.payments, scope.startDate, scope.endDate, contactType, documents.credits, homeCurrency);
  return {
    contactType,
    contact,
    endingBalanceCents: stmt.endingBalanceCents,
    scope,
    statement: stmt,
    ...(entity ? { entity } : {}),
    pdf: {
      number: `STMT-${contactId.substring(0, 6).toUpperCase()}`,
      // C-78: the entity's label picks its branding (AUP-01 labelBranding) and its name is printed with the period
      // B1 (AI #1 audit of #1293): the PDF also prints what this entity's statement leaves out and the whole account's
      // balance, so the reader never takes the entity's balance for what they owe
      ...(entity ? {
        entity: {
          name: entity.name,
          allocatedElsewhereCents: entity.allocatedElsewhereCents,
          unappliedCents: entity.unappliedCents,
          mixedLabelDocuments: entity.mixedLabelDocuments,
          accountBalanceCents: entity.accountBalanceCents,
        },
        ...(entity.name ? { dimensions: { [dimensionId]: entity.label } } : {}),
      } : {}),
      // the statement is as of the end of its period
      date: scope.endDate,
      period: { startDate: scope.startDate, endDate: scope.endDate },
      customerName: stmt.contactName,
      amountCents: stmt.endingBalanceCents,
      // J-16: the row's date, kind and reference travel apart too, so a Hebrew statement prints the kind in Hebrew
      transactions: statementRows(stmt).map(row => ({
        description: `${row.date} ${row.type}${row.reference ? ` ${row.reference}` : ''}`,
        entry: { date: row.date, type: row.type, reference: row.reference },
        amountCents: row.amountCents, balanceCents: row.runningBalanceCents,
      })),
    },
  };
}

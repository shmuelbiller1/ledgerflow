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
  scope: StatementScope;
  statement: ReturnType<typeof computeStatement>;
  pdf: PdfDocument;
  entity?: StatementEntitySummary;
}

export interface StatementEntitySummary {
  label: string;
  name?: string;
  dimensionId: string;
  paymentsWithoutScope: number;
  paymentsWithoutScopeCents: number;
  allocatedElsewhereCents: number;
  unappliedCents: number;
  mixedLabelDocuments: number;
  accountBalanceCents: number;
}

export interface StatementPeriod { startDate?: unknown; endDate?: unknown; entity?: unknown }

export class StatementScopeError extends Error {}

export class StatementEntityError extends StatementScopeError {}

async function entityDescription(db: Firestore, workspaceId: string, dimensionId: string, label: string): Promise<string | undefined> {
  const nodes = await db.collection('dimensionNodes').where('workspaceId', '==', workspaceId).where('dimensionId', '==', dimensionId).get();
  const node = nodes.docs.map(d => ({ id: d.id, ...d.data() }) as { id?: unknown; description?: unknown }).find(n => n.id === label);
  return typeof node?.description === 'string' && node.description.trim() ? node.description.trim().slice(0, 200) : undefined;
}

function entityLegalName(workspace: Record<string, unknown>, dimensionId: string, label: string): string | undefined {
  const profiles = workspace.entityProfiles as { labels?: Record<string, { legalName?: unknown }> } | undefined;
  const legalName = profiles?.labels?.[`${dimensionId}:${label}`]?.legalName;
  return typeof legalName === 'string' && legalName.trim() ? legalName.trim().slice(0, 200) : undefined;
}

export function statementDate(value: unknown): unknown {
  return value === undefined || value === '' ? undefined : value;
}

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
  const payments = await rows<Payment>('payments', 'contactId');
  const credits: Array<CreditNote | VendorCredit> = contactType === 'customer' ? await rows<CreditNote>('creditNotes', 'customerId') : await rows<VendorCredit>('vendorCredits', 'vendorId');
  const dimensionId = statementEntityDimension(workspace);
  const bookCurrency = typeof workspace.currency === 'string' ? workspace.currency : 'USD';
  let documents = { invoices, bills, payments, credits };
  let entity: StatementEntitySummary | undefined;
  if (scope.entity) {
    if (!statementEntityChoices([...invoices, ...bills, ...credits], dimensionId).includes(scope.entity)) {
      throw new StatementEntityError("That entity is not on this contact's documents");
    }
    const scoped = scopeStatementDocuments(documents, scope.entity, dimensionId, { creditSourceId: creditSourceDocumentId, homeCurrency: bookCurrency, startDate: scope.startDate, endDate: scope.endDate, direction: contactType === 'customer' ? 'received' : 'made' });
    documents = { invoices: scoped.invoices, bills: scoped.bills, payments: scoped.payments, credits: scoped.credits };
    const unlabelled = scope.entity === UNLABELLED_ENTITY;
    entity = {
      label: scope.entity,
      ...(unlabelled ? {} : { name: entityLegalName(workspace, dimensionId, scope.entity) || await entityDescription(db, workspaceId, dimensionId, scope.entity) || scope.entity }),
      dimensionId,
      paymentsWithoutScope: scoped.paymentsWithoutScope,
      paymentsWithoutScopeCents: scoped.paymentsWithoutScopeCents,
      allocatedElsewhereCents: scoped.allocatedElsewhereCents,
      unappliedCents: scoped.unappliedCents,
      mixedLabelDocuments: scoped.mixedLabelDocuments,
      accountBalanceCents: computeStatement(contact, invoices, bills, payments, scope.startDate, scope.endDate, contactType, credits, bookCurrency).endingBalanceCents,
    };
  }
  const stmt = computeStatement(contact, documents.invoices, documents.bills, documents.payments, scope.startDate, scope.endDate, contactType, documents.credits, bookCurrency);
  return {
    contactType,
    contact,
    endingBalanceCents: stmt.endingBalanceCents,
    scope,
    statement: stmt,
    ...(entity ? { entity } : {}),
    pdf: {
      number: `STMT-${contactId.substring(0, 6).toUpperCase()}`,
      ...(entity ? {
        entity: {
          name: entity.name, ...(entity.accountBalanceCents !== stmt.endingBalanceCents ? { accountBalanceCents: entity.accountBalanceCents } : {}),
          allocatedElsewhereCents: entity.allocatedElsewhereCents, unappliedCents: entity.unappliedCents, mixedLabelDocuments: entity.mixedLabelDocuments,
        },
        ...(entity.name ? { dimensions: { [dimensionId]: entity.label } } : {}),
      } : {}),
      date: scope.endDate,
      period: { startDate: scope.startDate, endDate: scope.endDate },
      customerName: stmt.contactName,
      amountCents: stmt.endingBalanceCents,
      transactions: statementRows(stmt).map(row => ({
        description: `${row.date} ${row.type}${row.reference ? ` ${row.reference}` : ''}`,
        entry: { date: row.date, type: row.type, reference: row.reference },
        amountCents: row.amountCents, balanceCents: row.runningBalanceCents,
      })),
    },
  };
}

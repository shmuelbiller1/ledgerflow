/**
 * OPEN-1209 (BK-02): the QuickBooks Online sync adapter for LedgerFlow's integration engine.
 *
 * The engine (`src/server/integrations/syncEngine.ts`) gives the preview (`dryRun: true`, writes
 * nothing) and the saved import (`runIntegrationConnectionSync`) from one adapter:
 *
 * - `pullPage` reads one page of one QuickBooks entity at a time, in the fixed order Account, Customer,
 *   Vendor, Item, Invoice, Bill, Payment, BillPayment. The saved cursor is `{v:1, stage, offset}`; after
 *   the last stage the cursor is the start again, so every later sync is a fresh read of the whole
 *   company and the external links (`externalEntityLinks`, one per QuickBooks record) turn every
 *   already imported record into `skipped_unchanged`. Importing twice therefore creates nothing twice.
 * - Each record becomes an `ExternalSyncItem` that names an existing LedgerFlow command
 *   (`chartaccount.create`, `customer.create`, `vendor.create`, `inventoryitem.save`, `invoice.create`,
 *   `bill.create`, `payment.receive`). The engine runs that command and claims the link in the same
 *   transaction; a record the adapter refuses, or a command that refuses, lands in the quarantine list
 *   (`syncExceptions`) and is never silently dropped.
 * - A changed list record (account, customer, vendor, item) maps to the matching update command
 *   through `onExistingLink`. A changed invoice, bill or payment has no update mapping here (posted
 *   documents are not edited by an import), so the engine quarantines it.
 *
 * Money rules: the QuickBooks company's home currency must be the books' currency; otherwise every
 * money record (items and documents) is refused with `CURRENCY_MISMATCH` and nothing is converted.
 * Tax is not mapped: an invoice or bill that carries QuickBooks tax is refused (`UNMAPPED_TAX_RATE`).
 * See `docs/QUICKBOOKS_ONLINE_IMPORT.md` and the open questions in `docs/FOR_YOU.md`.
 */
import { BRAND_NAME } from '../../../config/brand';
import type { Firestore } from '../../../server/db/firestore';
import type { IntegrationCredentialMaterial, PublicIntegrationConnection } from '../../../server/integrations/connectionVault';
import { findExternalEntityLink, type ExternalLinkEntityType } from '../../../server/integrations/externalLinks';
import type { ExternalSyncItem, IntegrationSyncAdapter } from '../../../server/integrations/syncEngine';
import type { ExternalEntityLinkRecord } from '../../../server/integrations/externalLinks';
import {
  QuickBooksRequestError,
  getQuickBooksClient,
  type QuickBooksClientLike,
  type QuickBooksQueryEntity,
} from './quickBooksClient';
import {
  mapQuickBooksAccount,
  mapQuickBooksBill,
  mapQuickBooksCustomer,
  mapQuickBooksInvoice,
  mapQuickBooksItem,
  mapQuickBooksPayment,
  mapQuickBooksVendor,
  type QuickBooksRefusal,
} from '../domain/quickBooksEntities';

export type QuickBooksStage = 'Account' | 'Customer' | 'Vendor' | 'Item' | 'Invoice' | 'Bill' | 'Payment' | 'BillPayment';

/** The import order: lists first, then documents, then the payments that settle them. */
export const QUICKBOOKS_STAGES: readonly QuickBooksStage[] = ['Account', 'Customer', 'Vendor', 'Item', 'Invoice', 'Bill', 'Payment', 'BillPayment'];

export interface QuickBooksSyncCursor {
  v: 1;
  stage: QuickBooksStage;
  offset: number;
}

const FIRST_CURSOR: QuickBooksSyncCursor = { v: 1, stage: 'Account', offset: 0 };

export function parseQuickBooksSyncCursor(raw: string | null): QuickBooksSyncCursor {
  if (!raw) return { ...FIRST_CURSOR };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new QuickBooksRequestError('The saved QuickBooks sync position could not be read. Disconnect and connect QuickBooks again to start over.', 400, 'INVALID_CURSOR');
  }
  const cursor = parsed as { v?: unknown; stage?: unknown; offset?: unknown };
  if (cursor?.v !== 1 || !QUICKBOOKS_STAGES.includes(cursor.stage as QuickBooksStage) || !Number.isInteger(cursor.offset) || (cursor.offset as number) < 0) {
    throw new QuickBooksRequestError('The saved QuickBooks sync position could not be read. Disconnect and connect QuickBooks again to start over.', 400, 'INVALID_CURSOR');
  }
  return { v: 1, stage: cursor.stage as QuickBooksStage, offset: cursor.offset as number };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');

function refusalItem(base: { entityType: string; externalId: string; externalVersion: string | null; commandName: string; entity: string }, refusal: QuickBooksRefusal): ExternalSyncItem {
  return {
    entityType: base.entityType as ExternalLinkEntityType,
    externalId: base.externalId,
    externalVersion: base.externalVersion,
    commandName: base.commandName,
    input: {},
    refusal: { reasonCode: refusal.reasonCode, message: refusal.message, ...(refusal.detail ? { detail: refusal.detail } : {}) },
    diagnosticPayload: { kind: 'quickbooks_record', entity: base.entity, externalId: base.externalId, refusal: refusal.reasonCode },
  };
}

interface LinkContext {
  db: Firestore;
  connection: PublicIntegrationConnection;
}

function linkOf(ctx: LinkContext, entityType: ExternalLinkEntityType, externalId: string): Promise<ExternalEntityLinkRecord | null> {
  return findExternalEntityLink(ctx.db, {
    workspaceId: ctx.connection.workspaceId,
    provider: 'quickbooks',
    connectionId: ctx.connection.id,
    entityType,
    externalId,
  });
}

/** What the mapping needs to know about one page of records. */
interface PageContext extends LinkContext {
  homeCurrency: string;
  bookCurrency: string;
  /** Preview only: records of this preview pass that will be linked once imported (nothing is written in a preview). */
  preview?: { links: Set<string>; accounts: Map<string, { type: string; subtype: string }> };
}

/** An existing link, or in a preview the place a record imported earlier in the same pass will hold. */
async function linkedInternalId(ctx: PageContext, entityType: ExternalLinkEntityType, externalId: string): Promise<{ internalId: string; virtual: boolean } | null> {
  const real = await linkOf(ctx, entityType, externalId);
  if (real) return { internalId: real.internalId, virtual: false };
  if (ctx.preview?.links.has(`${entityType}:${externalId}`)) return { internalId: `preview:${externalId}`, virtual: true };
  return null;
}

async function chartAccountRow(ctx: PageContext, externalId: string): Promise<{ id: string; type: string; subtype: string; archived: boolean } | null> {
  const link = await linkedInternalId(ctx, 'chartAccount', externalId);
  if (!link) return null;
  if (link.virtual) {
    const previewed = ctx.preview?.accounts.get(externalId);
    if (!previewed) return null;
    return { id: link.internalId, ...previewed, archived: false };
  }
  const doc = (await ctx.db.collection('chartAccounts').doc(link.internalId).get()).data() as Obj | undefined;
  if (!doc || doc.workspaceId !== ctx.connection.workspaceId) return null;
  return {
    id: link.internalId,
    type: str(doc.type).toLowerCase(),
    subtype: str(doc.subtype).toLowerCase().replace(/ /g, '_'),
    archived: doc.isArchived === true || doc.isActive === false || doc.archived === true,
  };
}

const NOT_PURCHASABLE_KINDS = new Set(['bank', 'savings', 'cash', 'undeposited_funds', 'receivable', 'inventory', 'checking']);

/** A bill line posts to an expense account (including cost of goods) or a non-cash asset account. */
function billAccountUsable(account: { type: string; subtype: string; archived: boolean }): boolean {
  if (account.archived) return false;
  if (account.type === 'expense') return account.subtype === '' || account.subtype === 'cost_of_goods' || account.subtype === 'operating_expense';
  if (account.type === 'asset') return !NOT_PURCHASABLE_KINDS.has(account.subtype);
  return false;
}

function currencyRefusalForMoney(page: PageContext, label: string): QuickBooksRefusal | null {
  if (!page.homeCurrency) {
    return {
      reasonCode: 'CURRENCY_MISMATCH',
      detail: 'The QuickBooks company currency is unknown.',
      message: 'QuickBooks did not say which currency this company keeps its books in. Reconnect QuickBooks before importing money records.',
    };
  }
  if (!page.bookCurrency || page.bookCurrency !== page.homeCurrency) {
    const books = page.bookCurrency || 'no set currency';
    return {
      reasonCode: 'CURRENCY_MISMATCH',
      detail: `The QuickBooks company is in ${page.homeCurrency}; these books are in ${books}.`,
      message: `${label} is in ${page.homeCurrency}, but these books are in ${books}. Amounts are never converted on import; record it by hand or set the same currency in both.`,
    };
  }
  return null;
}

async function buildAccountItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null): Promise<ExternalSyncItem> {
  const externalId = `Account:${id}`;
  const base = { entityType: 'chartAccount', externalId, externalVersion, commandName: 'chartaccount.create', entity: 'Account' };
  const mapped = mapQuickBooksAccount(raw, page.homeCurrency);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const value = mapped.value;
  return {
    entityType: 'chartAccount',
    externalId,
    externalVersion,
    commandName: 'chartaccount.create',
    input: { ...value },
    onExistingLink: (existing: ExternalEntityLinkRecord) => ({
      commandName: 'chartaccount.update',
      input: {
        id: existing.internalId,
        name: value.name,
        code: value.code,
        ...(value.category ? { category: value.category } : {}),
        ...(value.subtype ? { subtype: value.subtype } : {}),
        ...(value.description ? { description: value.description } : {}),
      },
    }),
    diagnosticPayload: { kind: 'quickbooks_account', externalId, name: value.name },
  };
}

async function buildCustomerItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null): Promise<ExternalSyncItem> {
  const externalId = `Customer:${id}`;
  const base = { entityType: 'customer', externalId, externalVersion, commandName: 'customer.create', entity: 'Customer' };
  const mapped = mapQuickBooksCustomer(raw, page.homeCurrency);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const value = mapped.value;
  return {
    entityType: 'customer',
    externalId,
    externalVersion,
    commandName: 'customer.create',
    input: { customer: { ...value } },
    onExistingLink: (existing: ExternalEntityLinkRecord) => ({
      commandName: 'customer.update',
      input: { id: existing.internalId, data: { ...value } },
    }),
    diagnosticPayload: { kind: 'quickbooks_customer', externalId, name: value.name },
  };
}

async function buildVendorItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null): Promise<ExternalSyncItem> {
  const externalId = `Vendor:${id}`;
  const base = { entityType: 'vendor', externalId, externalVersion, commandName: 'vendor.create', entity: 'Vendor' };
  const mapped = mapQuickBooksVendor(raw, page.homeCurrency);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const value = mapped.value;
  return {
    entityType: 'vendor',
    externalId,
    externalVersion,
    commandName: 'vendor.create',
    input: { vendor: { ...value } },
    onExistingLink: (existing: ExternalEntityLinkRecord) => ({
      commandName: 'vendor.update',
      input: { id: existing.internalId, data: { ...value } },
    }),
    diagnosticPayload: { kind: 'quickbooks_vendor', externalId, name: value.name },
  };
}

async function buildItemItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null): Promise<ExternalSyncItem> {
  const externalId = `Item:${id}`;
  const base = { entityType: 'inventoryItem', externalId, externalVersion, commandName: 'inventoryitem.save', entity: 'Item' };
  const currencyRefusal = currencyRefusalForMoney(page, 'This QuickBooks item');
  if (currencyRefusal) return refusalItem(base, currencyRefusal);
  const mapped = mapQuickBooksItem(raw, page.homeCurrency);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const value = mapped.value;
  const fields = {
    name: value.name,
    sku: value.sku,
    ...(value.description ? { description: value.description } : {}),
    unitPriceCents: value.unitPriceCents,
    unitCostCents: value.unitCostCents,
    reorderPoint: value.reorderPoint,
    itemType: value.itemType,
  };
  return {
    entityType: 'inventoryItem',
    externalId,
    externalVersion,
    commandName: 'inventoryitem.save',
    input: { ...fields },
    onExistingLink: (existing: ExternalEntityLinkRecord) => ({
      commandName: 'inventoryitem.save',
      input: { id: existing.internalId, ...fields },
    }),
    diagnosticPayload: { kind: 'quickbooks_item', externalId, name: value.name },
  };
}

async function buildInvoiceItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null): Promise<ExternalSyncItem> {
  const externalId = `Invoice:${id}`;
  const base = { entityType: 'invoice', externalId, externalVersion, commandName: 'invoice.create', entity: 'Invoice' };
  const currencyRefusal = currencyRefusalForMoney(page, 'This QuickBooks invoice');
  if (currencyRefusal) return refusalItem(base, currencyRefusal);
  const mapped = mapQuickBooksInvoice(raw, page.homeCurrency);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const draft = mapped.value;
  const customer = await linkedInternalId(page, 'customer', `Customer:${draft.customerExternalId}`);
  if (!customer) {
    return refusalItem(base, {
      reasonCode: 'MISSING_COUNTERPARTY',
      detail: `QuickBooks customer ${draft.customerExternalId} is not in ${BRAND_NAME} yet.`,
      message: `Invoice ${draft.number} is for ${draft.customerName || `QuickBooks customer ${draft.customerExternalId}`}, who is not in ${BRAND_NAME} yet. Import the customer first (or fix the customer it was refused for), then sync again.`,
    });
  }
  const invoice = {
    customerId: customer.internalId,
    customerName: draft.customerName,
    number: draft.number,
    date: draft.date,
    ...(draft.dueDate ? { dueDate: draft.dueDate } : {}),
    currency: draft.currency,
    status: 'sent',
    amountCents: draft.amountCents,
    items: draft.items.map((line, index) => ({
      id: `line-${index + 1}`,
      ...(line.description ? { description: line.description } : {}),
      quantity: line.quantity,
      ...(line.rateCents !== undefined ? { unitPriceCents: line.rateCents } : {}),
      amountCents: line.amountCents,
    })),
  };
  return {
    entityType: 'invoice',
    externalId,
    externalVersion,
    commandName: 'invoice.create',
    input: { invoice },
    diagnosticPayload: { kind: 'quickbooks_invoice', externalId, number: draft.number, amountCents: draft.amountCents, currency: draft.currency },
  };
}

async function buildBillItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null): Promise<ExternalSyncItem> {
  const externalId = `Bill:${id}`;
  const base = { entityType: 'bill', externalId, externalVersion, commandName: 'bill.create', entity: 'Bill' };
  const currencyRefusal = currencyRefusalForMoney(page, 'This QuickBooks bill');
  if (currencyRefusal) return refusalItem(base, currencyRefusal);
  const mapped = mapQuickBooksBill(raw, page.homeCurrency);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const draft = mapped.value;
  const vendor = await linkedInternalId(page, 'vendor', `Vendor:${draft.vendorExternalId}`);
  if (!vendor) {
    return refusalItem(base, {
      reasonCode: 'MISSING_COUNTERPARTY',
      detail: `QuickBooks vendor ${draft.vendorExternalId} is not in ${BRAND_NAME} yet.`,
      message: `Bill ${draft.number} is from ${draft.vendorName || `QuickBooks vendor ${draft.vendorExternalId}`}, who is not in ${BRAND_NAME} yet. Import the vendor first (or fix the vendor it was refused for), then sync again.`,
    });
  }
  const splits: Array<{ accountId: string; amountCents: number; description?: string }> = [];
  for (const split of draft.splits) {
    const account = await chartAccountRow(page, `Account:${split.accountExternalId}`);
    if (!account) {
      return refusalItem(base, {
        reasonCode: 'UNMAPPED_ACCOUNT',
        detail: `QuickBooks account ${split.accountExternalId} is not in ${BRAND_NAME}'s chart yet.`,
        message: `Bill ${draft.number} posts to QuickBooks account ${split.accountExternalId}, which is not in ${BRAND_NAME}'s chart yet. Import the account (or fix the account it was refused for), then sync again.`,
      });
    }
    if (!billAccountUsable(account)) {
      return refusalItem(base, {
        reasonCode: 'UNMAPPED_ACCOUNT',
        detail: `QuickBooks account ${split.accountExternalId} cannot take a bill line.`,
        message: `Bill ${draft.number} posts to ${split.accountExternalId}, which is not an expense or asset account in ${BRAND_NAME}. Choose where it books in the chart, then record the bill by hand.`,
      });
    }
    splits.push({ accountId: account.id, amountCents: split.amountCents, ...(split.description ? { description: split.description } : {}) });
  }
  const bill = {
    vendorId: vendor.internalId,
    vendorName: draft.vendorName,
    number: draft.number,
    date: draft.date,
    dueDate: draft.dueDate,
    currency: draft.currency,
    status: 'approved',
    amountCents: draft.amountCents,
    splits,
  };
  return {
    entityType: 'bill',
    externalId,
    externalVersion,
    commandName: 'bill.create',
    input: { bill },
    diagnosticPayload: { kind: 'quickbooks_bill', externalId, number: draft.number, amountCents: draft.amountCents, currency: draft.currency },
  };
}

async function buildPaymentItem(page: PageContext, raw: Obj, id: string, externalVersion: string | null, side: 'customer' | 'vendor'): Promise<ExternalSyncItem> {
  const entity: QuickBooksStage = side === 'customer' ? 'Payment' : 'BillPayment';
  const externalId = `${entity}:${id}`;
  const base = { entityType: 'payment', externalId, externalVersion, commandName: 'payment.receive', entity };
  const label = side === 'customer' ? 'This QuickBooks payment' : 'This QuickBooks bill payment';
  const currencyRefusal = currencyRefusalForMoney(page, label);
  if (currencyRefusal) return refusalItem(base, currencyRefusal);
  const mapped = mapQuickBooksPayment(raw, page.homeCurrency, side);
  if (mapped.refusal) return refusalItem(base, mapped.refusal);
  const draft = mapped.value;
  const party = await linkedInternalId(page, side === 'customer' ? 'customer' : 'vendor', `${side === 'customer' ? 'Customer' : 'Vendor'}:${draft.partyExternalId}`);
  if (!party) {
    return refusalItem(base, {
      reasonCode: 'MISSING_COUNTERPARTY',
      detail: `QuickBooks ${side} ${draft.partyExternalId} is not in ${BRAND_NAME} yet.`,
      message: `Payment ${id} is for QuickBooks ${side} ${draft.partyExternalId}, who is not in ${BRAND_NAME} yet. Import the ${side} first, then sync again.`,
    });
  }
  const cashAccount = await chartAccountRow(page, `Account:${draft.cashAccountExternalId}`);
  if (!cashAccount || cashAccount.archived) {
    return refusalItem(base, {
      reasonCode: 'UNMAPPED_ACCOUNT',
      detail: `QuickBooks account ${draft.cashAccountExternalId} is not an open account in ${BRAND_NAME}'s chart.`,
      message: `Payment ${id} moved money through QuickBooks account ${draft.cashAccountExternalId}, which is not an open account in ${BRAND_NAME}'s chart yet. Import the account (or fix the account it was refused for), then sync again.`,
    });
  }
  const documentType = side === 'customer' ? 'invoice' : 'bill';
  const allocations: Array<{ documentId: string; documentType: 'invoice' | 'bill'; amountCents: number }> = [];
  for (const allocation of draft.allocations) {
    const prefix = side === 'customer' ? 'Invoice' : 'Bill';
    const document = await linkedInternalId(page, documentType, `${prefix}:${allocation.documentExternalId}`);
    if (!document) {
      return refusalItem(base, {
        reasonCode: 'VALIDATION_REFUSED',
        detail: `QuickBooks ${documentType} ${allocation.documentExternalId} is not in ${BRAND_NAME} yet.`,
        message: `Payment ${id} applies to QuickBooks ${documentType} ${allocation.documentExternalId}, which is not in ${BRAND_NAME} yet (import it, or fix what refused it), then sync again.`,
      });
    }
    allocations.push({ documentId: document.internalId, documentType, amountCents: allocation.amountCents });
  }
  const input: Record<string, unknown> = {
    amountCents: draft.amountCents,
    paymentDate: draft.date,
    cashAccountId: cashAccount.id,
    ...(side === 'customer' ? { customerId: party.internalId } : { vendorId: party.internalId }),
    allocations,
    ...(draft.method ? { paymentMethod: draft.method } : {}),
    ...(draft.referenceNumber ? { referenceNumber: draft.referenceNumber } : {}),
    ...(draft.memo ? { memo: draft.memo } : {}),
  };
  return {
    entityType: 'payment',
    externalId,
    externalVersion,
    commandName: 'payment.receive',
    input,
    diagnosticPayload: { kind: side === 'customer' ? 'quickbooks_payment' : 'quickbooks_bill_payment', externalId, amountCents: draft.amountCents, currency: draft.currency },
  };
}

async function buildItem(page: PageContext, stage: QuickBooksStage, raw: Obj, index: number): Promise<ExternalSyncItem> {
  const id = str(raw.Id) || `row${index + 1}`;
  const externalVersion = str(obj(raw.MetaData).LastUpdatedTime) || str(raw.SyncToken) || null;
  switch (stage) {
    case 'Account': return buildAccountItem(page, raw, id, externalVersion);
    case 'Customer': return buildCustomerItem(page, raw, id, externalVersion);
    case 'Vendor': return buildVendorItem(page, raw, id, externalVersion);
    case 'Item': return buildItemItem(page, raw, id, externalVersion);
    case 'Invoice': return buildInvoiceItem(page, raw, id, externalVersion);
    case 'Bill': return buildBillItem(page, raw, id, externalVersion);
    case 'Payment': return buildPaymentItem(page, raw, id, externalVersion, 'customer');
    case 'BillPayment': return buildPaymentItem(page, raw, id, externalVersion, 'vendor');
  }
}

export interface QuickBooksAdapterDeps {
  /** test hook: a fake client; when absent the shared Intuit client is used */
  client?: QuickBooksClientLike;
}

interface QuickBooksPreviewState {
  links: Set<string>;
  accounts: Map<string, { type: string; subtype: string }>;
}

/** Preview memory belongs to one preview call (the engine passes its context); nothing lives in module state. */
function previewStateFor(context: Map<string, unknown> | undefined, key: string): QuickBooksPreviewState {
  const existing = context?.get(key) as QuickBooksPreviewState | undefined;
  if (existing) return existing;
  const created: QuickBooksPreviewState = { links: new Set<string>(), accounts: new Map<string, { type: string; subtype: string }>() };
  context?.set(key, created);
  return created;
}

export function createQuickBooksSyncAdapter(deps: QuickBooksAdapterDeps = {}): IntegrationSyncAdapter {
  const client = (): QuickBooksClientLike => deps.client ?? getQuickBooksClient();
  return {
    async pullPage({ db, connection, credentials, cursor, pageSize, bookCurrency, dryRun, previewContext }) {
      const position = parseQuickBooksSyncCursor(cursor);
      const realmId = str(credentials.extra?.realmId);
      const accessToken = credentials.accessToken || '';
      if (!realmId || !accessToken) {
        throw new QuickBooksRequestError('The QuickBooks connection has no company or token; reconnect QuickBooks.', 401, 'reauth_required');
      }
      const homeCurrency = str(connection.metadata?.homeCurrency).toUpperCase();
      const previewState = dryRun
        ? previewStateFor(previewContext, `${connection.workspaceId}:${connection.id}`)
        : undefined;
      const page: PageContext = {
        db,
        connection,
        homeCurrency,
        bookCurrency: (bookCurrency || '').toUpperCase(),
        ...(previewState ? { preview: previewState } : {}),
      };
      const limit = Math.max(1, Math.min(1000, Math.floor(pageSize)));
      let stageIndex = QUICKBOOKS_STAGES.indexOf(position.stage);
      let offset = position.offset;
      const records: ExternalSyncItem[] = [];
      // The engine keeps the last non-null cursor it saw, so the end of a full pass is the start position
      // of the next pass: every later sync reads the whole company again and skips every linked record.
      const START_CURSOR = JSON.stringify({ v: 1, stage: 'Account', offset: 0 } satisfies QuickBooksSyncCursor);
      let nextCursor = START_CURSOR;
      let hasMore = false;
      // Take one stage's records per call, so the engine imports Customer before Invoice and Invoice before Payment.
      // A preview (dryRun) may gather a whole pass in one call: its preview links stand in for records not yet saved.
      const collect = async (stage: QuickBooksStage, rows: Obj[], startOffset: number) => {
        for (let i = 0; i < rows.length; i++) {
          const item = await buildItem(page, stage, rows[i], startOffset + i);
          records.push(item);
          if (previewState && !item.refusal) {
            previewState.links.add(`${item.entityType}:${item.externalId}`);
            if (stage === 'Account') {
              const input = item.input as { type?: unknown; subtype?: unknown };
              previewState.accounts.set(item.externalId, { type: str(input.type), subtype: str(input.subtype) });
            }
          }
        }
      };
      for (; stageIndex < QUICKBOOKS_STAGES.length; stageIndex++) {
        const stage = QUICKBOOKS_STAGES[stageIndex];
        const { rows } = await client().query({ realmId, accessToken, entity: stage as QuickBooksQueryEntity, offset, limit });
        if (rows.length > 0) await collect(stage, rows, offset);
        if (dryRun) {
          // preview: keep going through the other entities of this pass
          if (rows.length >= limit) {
            nextCursor = JSON.stringify({ v: 1, stage, offset: offset + rows.length } satisfies QuickBooksSyncCursor);
            hasMore = true;
            break;
          }
          offset = 0;
          continue;
        }
        if (rows.length === 0) {
          offset = 0;
          continue;
        }
        if (rows.length >= limit) {
          nextCursor = JSON.stringify({ v: 1, stage, offset: offset + rows.length } satisfies QuickBooksSyncCursor);
          hasMore = true;
        } else if (stageIndex + 1 < QUICKBOOKS_STAGES.length) {
          nextCursor = JSON.stringify({ v: 1, stage: QUICKBOOKS_STAGES[stageIndex + 1], offset: 0 } satisfies QuickBooksSyncCursor);
          hasMore = true;
        }
        break;
      }
      return { records, nextCursor, hasMore };
    },
    async refreshCredentials({ credentials }) {
      const refreshToken = credentials.refreshToken;
      if (!refreshToken) return null;
      try {
        const tokens = await client().refresh(refreshToken);
        const extra = { ...(credentials.extra ?? {}) };
        const expiresIn = typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) ? tokens.expires_in : undefined;
        return {
          accessToken: tokens.access_token,
          // Intuit rotates the refresh token: keep the new one, else keep the old one
          refreshToken: tokens.refresh_token || refreshToken,
          ...(expiresIn !== undefined ? { expiresAt: new Date(Date.now() + Math.max(0, expiresIn) * 1000).toISOString() } : {}),
          ...(tokens.token_type ? { tokenType: tokens.token_type } : credentials.tokenType ? { tokenType: credentials.tokenType } : {}),
          extra,
        } satisfies IntegrationCredentialMaterial;
      } catch (err) {
        // Only invalid_grant (or a revoked/401 grant) needs the person to sign in again. A timeout,
        // 5xx or network error is temporary: rethrow so the sync run fails and can be retried later.
        const code = String((err as { code?: unknown })?.code ?? '');
        const status = (err as { status?: unknown })?.status;
        if (code === 'invalid_grant' || code === 'reauth_required' || status === 401) return null;
        throw err;
      }
    },
  };
}

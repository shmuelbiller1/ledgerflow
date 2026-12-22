import crypto from 'crypto';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { buildTaxReturn } from '../../lib/taxReturnDocs';
import type { TaxableDocument } from '../../lib/taxReturnDocs';
import { writeServerAuditLog } from './auditLogService';
import { workspaceRole } from '../../lib/periodLock';
import { belongsTo } from '../../lib/tax/ilVatReturn';
import { placeState, registrationKey, type TaxProfiles } from '../../lib/tax/profile';
import { usSalesTaxReturn, usSalesTaxReturnBoxes, type UsSalesDocument } from '../../lib/tax/usSalesTaxReturn';
import { prepareUsSalesTaxReturn } from '../../lib/tax/returnsByRegistration';

function bookCurrencyOf(workspace: DocumentData | undefined): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new TaxReturnError(409, BOOK_CURRENCY_MISSING);
  return code;
}

export class TaxReturnError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

async function load(db: Firestore, table: string, workspaceId: string): Promise<TaxableDocument[]> {
  const snap = await db.collection(table).where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => ({ ...(d.data() as DocumentData), id: d.id }) as TaxableDocument);
}

export async function computeWorkspaceTaxReturn(db: Firestore, workspaceId: string, startDate: string, endDate: string, scope?: { registration: string; profiles: TaxProfiles; order: string[] }, baseCurrency?: string) {
  if (!YMD.test(startDate) || !YMD.test(endDate) || startDate > endDate) throw new TaxReturnError(400, 'Choose a valid period');
  const resolvedBase = baseCurrency || bookCurrencyOf((await db.collection('workspaces').doc(workspaceId).get()).data());
  const [invoices, bills, creditNotes, vendorCredits] = (await Promise.all(
    ['invoices', 'bills', 'creditNotes', 'vendorCredits'].map(t => load(db, t, workspaceId))))
    .map(docs => scope ? docs.filter(d => belongsTo(d, scope.profiles, scope.order, scope.registration)) : docs);
  return buildTaxReturn({ invoices, bills, creditNotes, vendorCredits, startDate, endDate, baseCurrency: resolvedBase });
}

function vatRegistrationsIn(profiles: TaxProfiles | undefined, startDate: string, endDate: string): Set<string> {
  const all = [profiles?.books, ...Object.values(profiles?.labels || {})].flatMap(p => p?.registrations || []);
  return new Set(all
    .filter(r => r.kind === 'vat' && (!r.validFrom || r.validFrom <= endDate) && (!r.validTo || startDate <= r.validTo))
    .map(r => registrationKey(r)));
}

function salesTaxRegistrationsIn(profiles: TaxProfiles | undefined, startDate: string, endDate: string): Set<string> {
  const allProfiles = [profiles?.books, ...Object.values(profiles?.labels || {})].filter(Boolean);
  const keys = new Set<string>();
  for (const p of allProfiles) {
    if (p?.place?.country && p.place.country !== 'US') continue;
    for (const r of p?.registrations || []) {
      if (r.kind !== 'sales_tax' || r.place?.country !== 'US' || !placeState(r.place)) continue;
      if ((r.validFrom && r.validFrom > endDate) || (r.validTo && startDate > r.validTo)) continue;
      keys.add(registrationKey(r));
    }
  }
  return keys;
}

export function taxReturnId(workspaceId: string, startDate: string, endDate: string, registration?: string) {
  const scope = registration ? `_reg-${crypto.createHash('sha256').update(registration, 'utf8').digest('hex').slice(0, 24)}` : '';
  return `${workspaceId}_tax_${startDate}_${endDate}${scope}`;
}

export interface TaxReturnFilingInput {
  workspaceId: string;
  uid: string;
  startDate: string;
  endDate: string;
  reference?: string;
  registration?: string;
}

export interface PreparedTaxReturnFiling {
  input: TaxReturnFilingInput;
  workspace: DocumentData;
  isSalesTaxReg: boolean;
  stateReturn?: ReturnType<typeof usSalesTaxReturn>;
  computed: Awaited<ReturnType<typeof computeWorkspaceTaxReturn>>;
}

export async function prepareTaxReturnFiling(db: Firestore, input: TaxReturnFilingInput): Promise<PreparedTaxReturnFiling> {
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!workspace) throw new TaxReturnError(404, 'Workspace not found');
  if (!['owner', 'accountant'].includes(workspaceRole(workspace, input.uid))) throw new TaxReturnError(403, 'Only owners and accountants file tax returns');
  const profiles = workspace.taxProfiles as TaxProfiles | undefined;
  if (!YMD.test(input.startDate) || !YMD.test(input.endDate) || input.startDate > input.endDate) throw new TaxReturnError(400, 'Choose a valid period');
  const isSalesTaxReg = Boolean(input.registration?.startsWith('sales_tax:'));
  if (input.registration) {
    if (isSalesTaxReg) {
      if (!salesTaxRegistrationsIn(profiles, input.startDate, input.endDate).has(input.registration)) {
        throw new TaxReturnError(400, `${input.registration} is not one of this workspace's US sales-tax permits in force from ${input.startDate} to ${input.endDate}`);
      }
    } else if (!vatRegistrationsIn(profiles, input.startDate, input.endDate).has(input.registration)) {
      throw new TaxReturnError(400, `${input.registration} is not one of this workspace's VAT registrations in force from ${input.startDate} to ${input.endDate}`);
    }
  }
  const worldId = (workspace.dimensions as Array<{ id: string; isWorld?: boolean }> | undefined)?.find(d => d.isWorld)?.id || 'world';
  let stateReturn: ReturnType<typeof usSalesTaxReturn> | undefined;
  let computed: Awaited<ReturnType<typeof computeWorkspaceTaxReturn>>;
  if (isSalesTaxReg && input.registration) {
    const [invoices, creditNotes, customersSnap] = await Promise.all([
      load(db, 'invoices', input.workspaceId),
      load(db, 'creditNotes', input.workspaceId),
      db.collection('customers').where('workspaceId', '==', input.workspaceId).get(),
    ]);
    const customers = customersSnap.docs.map(d => ({ ...(d.data() as DocumentData), id: d.id }));
    const bookCurrency = typeof workspace.currency === 'string' ? workspace.currency.trim().toUpperCase() : '';
    if (!bookCurrency) throw new TaxReturnError(409, "Set the books' currency before filing a sales-tax return");
    const prepared = prepareUsSalesTaxReturn(input.registration, {
      profiles,
      order: [worldId],
      usInvoices: invoices as unknown as UsSalesDocument[],
      usCreditNotes: creditNotes as unknown as UsSalesDocument[],
      customers,
      startDate: input.startDate,
      endDate: input.endDate,
    }, bookCurrency);
    if (prepared.unconvertedCount > 0) {
      throw new TaxReturnError(409, `${prepared.unconvertedCount} ${prepared.unconvertedCount === 1 ? 'sale' : 'sales'} in this return cannot be put in US dollars (books in ${bookCurrency}, no rate to USD). Fix ${prepared.unconvertedCount === 1 ? 'it' : 'them'} first: the return is filed in dollars.`);
    }
    stateReturn = prepared.usSales;
    computed = {
      startDate: input.startDate,
      endDate: input.endDate,
      boxes: usSalesTaxReturnBoxes(stateReturn),
      sales: {
        standard: { netCents: stateReturn.taxableSalesCents, taxCents: stateReturn.taxCollectedCents },
        zero_rated: { netCents: 0, taxCents: 0 },
        exempt: { netCents: stateReturn.exemptSalesCents, taxCents: 0 },
        reverse_charge: { netCents: 0, taxCents: 0 },
        out_of_scope: { netCents: 0, taxCents: 0 },
      },
      purchases: {
        standard: { netCents: 0, taxCents: 0 },
        zero_rated: { netCents: 0, taxCents: 0 },
        exempt: { netCents: 0, taxCents: 0 },
        reverse_charge: { netCents: 0, taxCents: 0 },
        out_of_scope: { netCents: 0, taxCents: 0 },
      },
      documentCount: stateReturn.documentCount,
    };
  } else {
    computed = await computeWorkspaceTaxReturn(
      db,
      input.workspaceId,
      input.startDate,
      input.endDate,
      input.registration ? { registration: input.registration, profiles: profiles || {}, order: [worldId] } : undefined,
      bookCurrencyOf(workspace),
    );
  }
  return { input, workspace, isSalesTaxReg, stateReturn, computed };
}

export async function commitPreparedTaxReturnFiling(db: Firestore, prepared: PreparedTaxReturnFiling, outerTx?: DbTransaction) {
  const { input, workspace, isSalesTaxReg, stateReturn, computed } = prepared;
  const ref = db.collection('taxReturns').doc(taxReturnId(input.workspaceId, input.startDate, input.endDate, input.registration));
  const run = <R>(work: (t: DbTransaction) => Promise<R>) => outerTx ? work(outerTx) : db.runTransaction(work);
  return run(async t => {
    if ((await t.get(ref)).exists) throw new TaxReturnError(409, 'A return for this period was already filed');
    const overlaps = (await t.get(db.collection('taxReturns').where('workspaceId', '==', input.workspaceId))).docs
      .map(d => d.data()).filter(r => r.startDate <= input.endDate && input.startDate <= r.endDate);
    if (input.registration) {
      if (overlaps.some(r => !r.registration)) {
        throw new TaxReturnError(409, 'A return for the whole workspace was already filed for an overlapping period');
      }
      if (overlaps.some(r => r.registration === input.registration)) {
        throw new TaxReturnError(409, 'A return for this registration was already filed for an overlapping period');
      }
    } else if (overlaps.length > 0) {
      throw new TaxReturnError(409, 'Returns for single registrations were already filed for an overlapping period; file each registration\'s return apart');
    }
    const kind: 'sales_tax' | 'vat' | undefined = input.registration ? (isSalesTaxReg ? 'sales_tax' : 'vat') : undefined;
    const filed = {
      workspaceId: input.workspaceId,
      startDate: input.startDate,
      endDate: input.endDate,
      currency: isSalesTaxReg ? 'USD' : bookCurrencyOf(workspace),
      boxes: computed.boxes,
      sales: computed.sales,
      purchases: computed.purchases,
      documentCount: computed.documentCount,
      reference: (input.reference || '').slice(0, 100),
      ...(input.registration ? { registration: input.registration } : {}),
      ...(kind ? { kind, source: kind, figuresFrom: isSalesTaxReg ? 'usSalesTaxReturn' : 'buildTaxReturn' } : {}),
      ...(stateReturn ? { jurisdiction: stateReturn.state, stateReturn } : {}),
      filedAt: new Date().toISOString(),
      filedBy: input.uid,
    };
    t.create(ref, filed);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, action: 'TAX_RETURN_FILED', entityType: 'taxReturn', entityId: ref.id,
      details: { description: `Tax return ${input.startDate} to ${input.endDate}${input.registration ? ` for ${input.registration.replace(/^(?:vat|sales_tax):/, '')}` : ''} filed`, boxes: computed.boxes.map(b => [b.key, b.cents]) },
    }, { db, tx: t });
    return { id: ref.id, ...filed };
  });
}

export async function fileTaxReturn(db: Firestore, input: TaxReturnFilingInput, outerTx?: DbTransaction) {
  const prepared = await prepareTaxReturnFiling(db, input);
  return commitPreparedTaxReturnFiling(db, prepared, outerTx);
}

export type FiledTaxReturn = Awaited<ReturnType<typeof fileTaxReturn>>;

export async function listTaxReturns(db: Firestore, workspaceId: string): Promise<FiledTaxReturn[]> {
  const snap = await db.collection('taxReturns').where('workspaceId', '==', workspaceId).get();
  return snap.docs
    .map(d => ({ ...(d.data() as Omit<FiledTaxReturn, 'id'>), id: d.id }))
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
}

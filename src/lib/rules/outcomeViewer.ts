/**
 * C-57: Pure rule-outcome evaluator per workspace entry (entity-period profiles, sales invoices,
 * and purchase bills). Composes facts from `factSources(taxProfiles)` plus document, party, and
 * item metadata, then runs `evaluateRules(allTaxRules(), ...)` so every entry exposes its
 * applied, displaced, blocked, and undecided rules alongside official authority sources.
 */
import { calculateDocumentTax, type DocumentTaxInput } from '../documentMath';
import { ilVatAreaFacts } from '../tax/ilVat';
import { documentEntityLabels } from '../tax/ilVatReturn';
import { placeState, type TaxPlace, type TaxProfiles } from '../tax/profile';
import { lineTaxCategory } from '../tax/usInvoiceTax';
import {
  SET_ATTRIBUTES,
  composeFacts,
  isVerified,
  type ComposedFacts,
  type Fact,
  type FactAttribute,
  type FactSources,
} from './facts';
import { factSources } from './fromTaxProfiles';
import { allTaxRules, type TaxEffect } from './packs';
import { evaluateRules, type Rule, type RuleOutcome, type RuleScope } from './rules';

export type OutcomeEntryKind = 'entity' | 'invoice' | 'bill';
export type DecisionBucket = 'applied' | 'displaced' | 'blocked' | 'undecided';

export interface OutcomeRuleItem {
  key: string;
  bucket: DecisionBucket;
  rule: Rule<TaxEffect>;
  reason: string;
  effectSummary: string;
}

export interface OutcomeViewerEntry {
  id: string;
  kind: OutcomeEntryKind;
  recordId?: string;
  label: string;
  date: string;
  composed: ComposedFacts;
  appliedCount: number;
  displacedCount: number;
  blockedCount: number;
  undecidedCount: number;
  items: OutcomeRuleItem[];
}

export interface OutcomeInvoiceLineInput {
  itemId?: string;
  description?: string;
  productTaxCategory?: string;
  taxCategory?: string;
  supplyKind?: string;
  dimensions?: Record<string, string>;
}

export interface OutcomeInvoiceInput {
  id: string;
  number?: string;
  invoiceNumber?: string;
  customerName?: string;
  customerId?: string;
  status?: string;
  date?: string;
  issueDate?: string;
  dimensions?: Record<string, string>;
  items?: OutcomeInvoiceLineInput[];
  shippingAddress?: {
    country?: string;
    state?: string;
    region?: string;
    county?: string;
    city?: string;
    district?: string;
  } | null;
  metadata?: { taxPlace?: TaxPlace | null; channel?: string; supplyKind?: string } & Record<string, unknown>;
}

export interface OutcomeBillLineInput {
  itemId?: string;
  description?: string;
  productTaxCategory?: string;
  taxCategory?: string;
  supplyKind?: string;
  paymentType?: string;
  dimensions?: Record<string, string>;
}

export interface OutcomeBillInput extends DocumentTaxInput {
  id: string;
  number?: string;
  billNumber?: string;
  vendorName?: string;
  vendorId?: string;
  status?: string;
  date?: string;
  issueDate?: string;
  dimensions?: Record<string, string>;
  splits?: OutcomeBillLineInput[];
  items?: OutcomeBillLineInput[];
  selfAssessedTaxCents?: number;
  metadata?: {
    paymentType?: string;
    payeeResidence?: string;
    supplyKind?: string;
    taxCollectedBySeller?: string;
  } & Record<string, unknown>;
}

export interface OutcomePartyInput {
  id: string;
  taxId?: string;
  vatNumber?: string;
  country?: string;
  metadata?: Record<string, unknown>;
}

export interface OutcomeItemInput {
  id: string;
  name?: string;
  sku?: string;
  itemType?: string;
  type?: string;
  productTaxCategory?: string;
  taxCategory?: string;
}

export function summarizeTaxEffect(effect: TaxEffect): string {
  switch (effect.kind) {
    case 'rate':
      return `${effect.name} (${(effect.rate * 100).toFixed(2).replace(/\.?0+$/, '')}%)`;
    case 'filing':
      return `${effect.form} (${effect.frequency})`;
    case 'nexus':
      return `Nexus threshold (${effect.test})`;
    case 'registration-threshold':
      return `${effect.scheme} (${effect.currency})`;
    case 'marketplace':
      return `Marketplace facilitator (${effect.stateName})`;
    case 'withholding-default':
      return `Withholding ${effect.ratePercent}% (${effect.paymentType})`;
    case 'reverse-charge':
      return `Reverse charge (${effect.supply}, ${effect.supplierCountry})`;
    case 'flat-rate-scheme':
      return `Flat rate ${effect.percent}% (${effect.categoryName})`;
    case 'use-tax':
      return `Use tax (${(effect.rate * 100).toFixed(2).replace(/\.?0+$/, '')}%)`;
    case 'scheme-threshold':
      return `${effect.scheme} (${effect.currency})`;
    case 'import-vat':
      return `Import VAT (${effect.supply}, ${effect.collectedBy})`;
    case 'sales-tax-holiday':
      return `Sales tax holiday (${effect.holiday})`;
  }
}

const PLACE_SUB_ATTRIBUTES: ReadonlySet<FactAttribute> = new Set(['state', 'county', 'city', 'district']);

function clearInheritedPlaceFacts(base: ComposedFacts): ComposedFacts {
  const facts: ComposedFacts['facts'] = { ...base.facts };
  for (const attr of PLACE_SUB_ATTRIBUTES) {
    delete facts[attr];
  }
  const conflicts = base.conflicts.filter(c => !PLACE_SUB_ATTRIBUTES.has(c.attribute));
  return { facts, conflicts };
}

function isFiniteRecordedNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function resolveBillTaxCollectedBySeller(bill: OutcomeBillInput): string | undefined {
  if (bill.metadata?.taxCollectedBySeller) {
    return String(bill.metadata.taxCollectedBySeller);
  }
  const computedTax = calculateDocumentTax(bill);
  if (computedTax > 0) return 'yes';
  const hasExplicitTaxData =
    isFiniteRecordedNumber(bill.taxAmountCents)
    || isFiniteRecordedNumber(bill.taxCents)
    || isFiniteRecordedNumber(bill.salesTaxCents)
    || isFiniteRecordedNumber(bill.taxRate);
  return hasExplicitTaxData ? 'no' : undefined;
}

function mergeDocumentFacts(base: ComposedFacts, extra: Array<Fact & { fromLabel: string }>): ComposedFacts {
  if (extra.length === 0) return base;
  const facts: ComposedFacts['facts'] = { ...base.facts };
  for (const item of extra) {
    if (!item.value) continue;
    const verified = isVerified(item);
    const prev = facts[item.attribute];
    if (SET_ATTRIBUTES.has(item.attribute)) {
      const values = prev ? [...prev.values] : [];
      const from = prev ? [...prev.from] : [];
      if (!values.includes(item.value)) {
        values.push(item.value);
        from.push(item.fromLabel);
      }
      facts[item.attribute] = {
        attribute: item.attribute,
        values,
        from,
        verified: prev ? prev.verified && verified : verified,
      };
    } else {
      facts[item.attribute] = {
        attribute: item.attribute,
        values: [item.value],
        from: [item.fromLabel],
        verified,
      };
    }
  }
  return { facts, conflicts: base.conflicts };
}

function collectOutcomeItems(outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }>): OutcomeRuleItem[] {
  const byKey = new Map<string, OutcomeRuleItem>();
  const upsert = (item: OutcomeRuleItem) => {
    const existing = byKey.get(item.key);
    if (!existing) {
      byKey.set(item.key, item);
      return;
    }
    if (item.reason && !existing.reason.includes(item.reason)) {
      existing.reason = existing.reason ? `${existing.reason}; ${item.reason}` : item.reason;
    }
  };

  for (const { outcome } of outcomes) {
    for (const a of outcome.applied) {
      upsert({
        key: `applied:${a.rule.id}`,
        bucket: 'applied',
        rule: a.rule,
        reason: a.because.join('; '),
        effectSummary: summarizeTaxEffect(a.rule.effect),
      });
    }
    for (const d of outcome.displaced) {
      upsert({
        key: `displaced:${d.rule.id}`,
        bucket: 'displaced',
        rule: d.rule,
        reason: d.by,
        effectSummary: summarizeTaxEffect(d.rule.effect),
      });
    }
    for (const b of outcome.blocked) {
      upsert({
        key: `blocked:${b.rule.id}`,
        bucket: 'blocked',
        rule: b.rule,
        reason: b.unverified.join(', '),
        effectSummary: summarizeTaxEffect(b.rule.effect),
      });
    }
    for (const u of outcome.undecided) {
      const detail = u.conflicting.length > 0
        ? u.conflicting.join(', ')
        : (u.cycle || []).join(' -> ');
      upsert({
        key: `undecided:${u.rule.id}`,
        bucket: 'undecided',
        rule: u.rule,
        reason: detail,
        effectSummary: summarizeTaxEffect(u.rule.effect),
      });
    }
  }
  return [...byKey.values()];
}

function finalizeEntry(
  id: string,
  kind: OutcomeEntryKind,
  label: string,
  date: string,
  composed: ComposedFacts,
  outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }>,
  recordId?: string,
): OutcomeViewerEntry {
  const items = collectOutcomeItems(outcomes);
  return {
    id,
    kind,
    ...(recordId ? { recordId } : {}),
    label,
    date,
    composed,
    appliedCount: items.filter(i => i.bucket === 'applied').length,
    displacedCount: items.filter(i => i.bucket === 'displaced').length,
    blockedCount: items.filter(i => i.bucket === 'blocked').length,
    undecidedCount: items.filter(i => i.bucket === 'undecided').length,
    items,
  };
}

function readBuyerVatNumber(customer: OutcomePartyInput | undefined): string {
  if (!customer) return '';
  const meta = customer.metadata as { vatNumber?: string; taxId?: string } | undefined;
  return String(customer.taxId || customer.vatNumber || meta?.vatNumber || meta?.taxId || '').trim();
}

export function evaluateWorkspaceRuleOutcomes(input: {
  profiles?: TaxProfiles | null;
  extraFacts?: FactSources | null;
  dimensionOrder?: string[];
  invoices?: OutcomeInvoiceInput[];
  bills?: OutcomeBillInput[];
  customers?: OutcomePartyInput[];
  vendors?: OutcomePartyInput[];
  items?: OutcomeItemInput[];
  startDate: string;
  endDate: string;
  rules?: Array<Rule<TaxEffect>>;
}): OutcomeViewerEntry[] {
  const rules = input.rules ?? allTaxRules();
  const sources = factSources(input.profiles, input.extraFacts);
  const labelDims = Object.keys(sources.labels || {}).map(k => k.split(':')[0]).filter(Boolean);
  const order = [...new Set([...(input.dimensionOrder || ['world']), ...labelDims])];

  const customerMap = new Map((input.customers || []).map(c => [c.id, c]));
  const vendorMap = new Map((input.vendors || []).map(v => [v.id, v]));
  const catalogItems = (input.items || []).map(it => ({
    id: it.id,
    name: it.name || '',
    sku: it.sku,
    itemType: it.itemType || it.type,
    productTaxCategory: it.productTaxCategory || it.taxCategory,
  }));
  const itemById = new Map(catalogItems.map(it => [it.id, it]));

  const resolveLineCat = (line: { itemId?: string; description?: string; productTaxCategory?: string; taxCategory?: string }): string | undefined => {
    const direct = line.productTaxCategory || line.taxCategory;
    if (direct) return direct;
    const fromHelper = lineTaxCategory(line, catalogItems, true);
    if (fromHelper) return fromHelper;
    if (line.itemId) return itemById.get(line.itemId)?.productTaxCategory;
    return undefined;
  };

  const entries: OutcomeViewerEntry[] = [];

  // 1. Entity-period evaluation for books and configured label profiles
  if ((sources.books || []).length > 0) {
    const composed = composeFacts(sources, undefined, order, input.endDate);
    entries.push(finalizeEntry(
      'entity:books',
      'entity',
      input.profiles?.books?.name || 'Books',
      input.endDate,
      composed,
      [{ scope: 'entity-period', outcome: evaluateRules(rules, composed, { date: input.endDate, scope: 'entity-period' }) }],
    ));
  }
  for (const key of Object.keys(sources.labels || {}).sort((a, b) => a.localeCompare(b))) {
    const sep = key.indexOf(':');
    if (sep <= 0) continue;
    const dim = key.slice(0, sep);
    const node = key.slice(sep + 1);
    const composed = composeFacts(sources, { [dim]: node }, order, input.endDate);
    const name = input.profiles?.labels?.[key]?.name || key;
    entries.push(finalizeEntry(
      `entity:${key}`,
      'entity',
      name,
      input.endDate,
      composed,
      [{ scope: 'entity-period', outcome: evaluateRules(rules, composed, { date: input.endDate, scope: 'entity-period' }) }],
    ));
  }

  // 2. Sales invoices in period
  for (const inv of input.invoices || []) {
    const date = String(inv.date || inv.issueDate || '').slice(0, 10);
    if (!date || date < input.startDate || date > input.endDate) continue;
    const dims = documentEntityLabels(inv);
    const base = composeFacts(sources, dims, order, date);
    const sellerCountry = String(base.facts.country?.values[0] || '').trim().toUpperCase();
    const customer = inv.customerId ? customerMap.get(inv.customerId) : undefined;
    const custPlace = (customer?.metadata as { taxPlace?: TaxPlace | null } | undefined)?.taxPlace;
    const place = inv.metadata?.taxPlace || inv.shippingAddress || custPlace;
    const docExtra: Array<Fact & { fromLabel: string }> = [];
    let effectiveBase = base;

    if (place) {
      const destCountry = String(place.country || '').trim().toUpperCase();
      const st = placeState(place);
      const destCounty = String(place.county || '').trim();
      const destCity = String(place.city || '').trim();
      const destDistrict = String((place as { district?: string }).district || '').trim();
      const hasExplicitPlace = Boolean(destCountry || st || destCounty || destCity || destDistrict);
      const sameCountryOrUnset = !sellerCountry || !destCountry || destCountry === sellerCountry;
      if (hasExplicitPlace && sameCountryOrUnset) {
        // Replace the destination's sub-national geographical facts as a unit so inherited seller
        // special areas (e.g. district: 'eilat') do not leak onto ordinary destinations.
        effectiveBase = clearInheritedPlaceFacts(base);
        const effectiveCountry = destCountry || sellerCountry;
        if (destCountry) docExtra.push({ attribute: 'country', value: destCountry, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
        if (st) docExtra.push({ attribute: 'state', value: st, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
        if (destCounty) docExtra.push({ attribute: 'county', value: destCounty, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
        if (destCity) docExtra.push({ attribute: 'city', value: destCity, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
        if (effectiveCountry === 'IL') {
          for (const areaFact of ilVatAreaFacts({ ...place, country: 'IL' })) {
            docExtra.push({ ...areaFact, fromLabel: 'invoice.place' });
          }
        } else if (destDistrict) {
          docExtra.push({ attribute: 'district', value: destDistrict, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
        }
      }
    }

    const buyerCountry = String(
      (inv.metadata?.taxPlace?.country || inv.shippingAddress?.country || custPlace?.country || customer?.country || ''),
    ).trim().toUpperCase();
    if (buyerCountry) {
      docExtra.push({ attribute: 'buyerCountry', value: buyerCountry, fromLabel: 'customer', evidence: { kind: 'declared' } });
    }

    const buyerVat = readBuyerVatNumber(customer);
    const vatVerified = customer?.metadata as { vatVerifiedBy?: string; vatVerifiedAt?: string } | undefined;
    if (buyerVat) {
      docExtra.push({
        attribute: 'buyerVatStatus',
        value: 'valid',
        fromLabel: 'customer.taxId',
        evidence: vatVerified?.vatVerifiedBy && vatVerified?.vatVerifiedAt
          ? { kind: 'authority', ref: buyerVat, verifiedBy: vatVerified.vatVerifiedBy, verifiedAt: vatVerified.vatVerifiedAt }
          : { kind: 'declared', ref: buyerVat },
      });
    }
    if (inv.metadata?.channel) {
      docExtra.push({ attribute: 'channel', value: String(inv.metadata.channel), fromLabel: 'invoice', evidence: { kind: 'declared' } });
    }
    if (inv.metadata?.supplyKind) {
      docExtra.push({ attribute: 'supplyKind', value: String(inv.metadata.supplyKind), fromLabel: 'invoice', evidence: { kind: 'declared' } });
    }

    const docComposed = mergeDocumentFacts(effectiveBase, docExtra);
    const lines = inv.items && inv.items.length > 0 ? inv.items : null;
    const outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }> = [];
    const displayLineFacts: Array<Fact & { fromLabel: string }> = [];

    if (lines) {
      for (const line of lines) {
        const lineExtra: Array<Fact & { fromLabel: string }> = [];
        const cat = resolveLineCat(line);
        if (cat) {
          lineExtra.push({ attribute: 'productCategory', value: cat, fromLabel: 'item', evidence: { kind: 'declared' } });
          displayLineFacts.push({ attribute: 'productCategory', value: cat, fromLabel: 'item', evidence: { kind: 'declared' } });
        }
        if (line.supplyKind) {
          lineExtra.push({ attribute: 'supplyKind', value: String(line.supplyKind), fromLabel: 'line', evidence: { kind: 'declared' } });
        }
        const lineComposed = mergeDocumentFacts(docComposed, lineExtra);
        outcomes.push({ scope: 'line', outcome: evaluateRules(rules, lineComposed, { date, scope: 'line' }) });
      }
    } else {
      outcomes.push({ scope: 'line', outcome: evaluateRules(rules, docComposed, { date, scope: 'line' }) });
    }
    outcomes.push({ scope: 'document', outcome: evaluateRules(rules, docComposed, { date, scope: 'document' }) });

    const displayComposed = mergeDocumentFacts(docComposed, displayLineFacts);
    const docNum = inv.number || inv.invoiceNumber || inv.id;
    const label = `${docNum}${inv.customerName ? ` · ${inv.customerName}` : ''}`;
    entries.push(finalizeEntry(`invoice:${inv.id}`, 'invoice', label, date, displayComposed, outcomes, inv.id));
  }

  // 3. Purchase bills in period
  for (const bill of input.bills || []) {
    const date = String(bill.date || bill.issueDate || '').slice(0, 10);
    if (!date || date < input.startDate || date > input.endDate) continue;
    const dims = documentEntityLabels(bill);
    const base = composeFacts(sources, dims, order, date);
    const vendor = bill.vendorId ? vendorMap.get(bill.vendorId) : undefined;
    const vendorMeta = vendor?.metadata as { payeeResidence?: string; paymentType?: string } | undefined;
    const docExtra: Array<Fact & { fromLabel: string }> = [];

    const residence = bill.metadata?.payeeResidence || vendorMeta?.payeeResidence;
    if (residence) docExtra.push({ attribute: 'payeeResidence', value: String(residence), fromLabel: 'vendor', evidence: { kind: 'declared' } });
    const paymentType = bill.metadata?.paymentType || vendorMeta?.paymentType;
    if (paymentType) docExtra.push({ attribute: 'paymentType', value: String(paymentType), fromLabel: 'bill', evidence: { kind: 'declared' } });
    if (bill.metadata?.supplyKind) {
      docExtra.push({ attribute: 'supplyKind', value: String(bill.metadata.supplyKind), fromLabel: 'bill', evidence: { kind: 'declared' } });
    }
    const collected = resolveBillTaxCollectedBySeller(bill);
    if (collected) {
      docExtra.push({ attribute: 'taxCollectedBySeller', value: collected, fromLabel: 'bill', evidence: { kind: 'declared' } });
    }

    const docComposed = mergeDocumentFacts(base, docExtra);
    const billLines = (bill.splits && bill.splits.length > 0 ? bill.splits : bill.items && bill.items.length > 0 ? bill.items : null);
    const outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }> = [];
    const displayLineFacts: Array<Fact & { fromLabel: string }> = [];

    if (billLines) {
      for (const line of billLines) {
        const lineExtra: Array<Fact & { fromLabel: string }> = [];
        const cat = resolveLineCat(line);
        if (cat) {
          lineExtra.push({ attribute: 'productCategory', value: cat, fromLabel: 'item', evidence: { kind: 'declared' } });
          displayLineFacts.push({ attribute: 'productCategory', value: cat, fromLabel: 'item', evidence: { kind: 'declared' } });
        }
        if (line.supplyKind) {
          lineExtra.push({ attribute: 'supplyKind', value: String(line.supplyKind), fromLabel: 'line', evidence: { kind: 'declared' } });
        }
        if (line.paymentType) {
          lineExtra.push({ attribute: 'paymentType', value: String(line.paymentType), fromLabel: 'line', evidence: { kind: 'declared' } });
        }
        const lineComposed = mergeDocumentFacts(docComposed, lineExtra);
        outcomes.push({ scope: 'line', outcome: evaluateRules(rules, lineComposed, { date, scope: 'line' }) });
      }
    } else {
      outcomes.push({ scope: 'line', outcome: evaluateRules(rules, docComposed, { date, scope: 'line' }) });
    }
    outcomes.push({ scope: 'document', outcome: evaluateRules(rules, docComposed, { date, scope: 'document' }) });

    const displayComposed = mergeDocumentFacts(docComposed, displayLineFacts);
    const docNum = bill.number || bill.billNumber || bill.id;
    const label = `${docNum}${bill.vendorName ? ` · ${bill.vendorName}` : ''}`;
    entries.push(finalizeEntry(`bill:${bill.id}`, 'bill', label, date, displayComposed, outcomes, bill.id));
  }

  return entries;
}

export type { FactAttribute };

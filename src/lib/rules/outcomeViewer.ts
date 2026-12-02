/**
 * C-57: Pure rule-outcome evaluator per workspace entry (entity-period profiles, sales invoices,
 * and purchase bills). Composes facts from `factSources(taxProfiles)` plus document, party, and
 * item metadata, then runs `evaluateRules(allTaxRules(), ...)` so every entry exposes its
 * applied, displaced, blocked, and undecided rules alongside official authority sources.
 */
import { documentEntityLabels } from '../tax/ilVatReturn';
import { placeState, type TaxPlace, type TaxProfiles } from '../tax/profile';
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

export interface OutcomeInvoiceInput {
  id: string;
  invoiceNumber?: string;
  customerName?: string;
  customerId?: string;
  status?: string;
  date?: string;
  issueDate?: string;
  dimensions?: Record<string, string>;
  items?: Array<{ itemId?: string; taxCategory?: string; dimensions?: Record<string, string> }>;
  shippingAddress?: { country?: string; state?: string; region?: string; county?: string; city?: string } | null;
  metadata?: { taxPlace?: TaxPlace | null; channel?: string; supplyKind?: string } & Record<string, unknown>;
}

export interface OutcomeBillInput {
  id: string;
  billNumber?: string;
  vendorName?: string;
  vendorId?: string;
  status?: string;
  date?: string;
  issueDate?: string;
  dimensions?: Record<string, string>;
  splits?: Array<{ dimensions?: Record<string, string> }>;
  selfAssessedTaxCents?: number;
  taxCents?: number;
  taxAmountCents?: number;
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
  country?: string;
  metadata?: Record<string, unknown>;
}

export interface OutcomeItemInput {
  id: string;
  taxCategory?: string;
  type?: string;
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
  const seen = new Set<string>();
  const items: OutcomeRuleItem[] = [];
  const pushUnique = (item: OutcomeRuleItem) => {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    items.push(item);
  };

  for (const { outcome } of outcomes) {
    for (const a of outcome.applied) {
      pushUnique({
        key: `applied:${a.rule.id}`,
        bucket: 'applied',
        rule: a.rule,
        reason: a.because.join('; '),
        effectSummary: summarizeTaxEffect(a.rule.effect),
      });
    }
    for (const d of outcome.displaced) {
      pushUnique({
        key: `displaced:${d.rule.id}`,
        bucket: 'displaced',
        rule: d.rule,
        reason: d.by,
        effectSummary: summarizeTaxEffect(d.rule.effect),
      });
    }
    for (const b of outcome.blocked) {
      pushUnique({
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
      pushUnique({
        key: `undecided:${u.rule.id}`,
        bucket: 'undecided',
        rule: u.rule,
        reason: detail,
        effectSummary: summarizeTaxEffect(u.rule.effect),
      });
    }
  }
  return items;
}

function buildEntry(
  id: string,
  kind: OutcomeEntryKind,
  label: string,
  date: string,
  composed: ComposedFacts,
  scopes: RuleScope[],
  rules: Array<Rule<TaxEffect>>,
  recordId?: string,
): OutcomeViewerEntry {
  const outcomes = scopes.map(scope => ({
    scope,
    outcome: evaluateRules(rules, composed, { date, scope }),
  }));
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
  const itemMap = new Map((input.items || []).map(it => [it.id, it]));

  const entries: OutcomeViewerEntry[] = [];

  // 1. Entity-period evaluation for books and configured label profiles
  if ((sources.books || []).length > 0) {
    const composed = composeFacts(sources, undefined, order, input.endDate);
    entries.push(buildEntry(
      'entity:books',
      'entity',
      input.profiles?.books?.name || 'Books',
      input.endDate,
      composed,
      ['entity-period'],
      rules,
    ));
  }
  for (const key of Object.keys(sources.labels || {}).sort()) {
    const sep = key.indexOf(':');
    if (sep <= 0) continue;
    const dim = key.slice(0, sep);
    const node = key.slice(sep + 1);
    const composed = composeFacts(sources, { [dim]: node }, order, input.endDate);
    const name = input.profiles?.labels?.[key]?.name || key;
    entries.push(buildEntry(`entity:${key}`, 'entity', name, input.endDate, composed, ['entity-period'], rules));
  }

  // 2. Sales invoices in period
  for (const inv of input.invoices || []) {
    const date = String(inv.date || inv.issueDate || '').slice(0, 10);
    if (!date || date < input.startDate || date > input.endDate) continue;
    const dims = documentEntityLabels(inv);
    const base = composeFacts(sources, dims, order, date);
    const customer = inv.customerId ? customerMap.get(inv.customerId) : undefined;
    const custPlace = (customer?.metadata as { taxPlace?: TaxPlace | null } | undefined)?.taxPlace;
    const place = inv.metadata?.taxPlace || inv.shippingAddress || custPlace;
    const extra: Array<Fact & { fromLabel: string }> = [];

    if (place) {
      const country = String(place.country || '').trim().toUpperCase();
      const st = placeState(place);
      if (country) extra.push({ attribute: 'country', value: country, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
      if (st) extra.push({ attribute: 'state', value: st, fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
      if (place.county) extra.push({ attribute: 'county', value: String(place.county).trim(), fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
      if (place.city) extra.push({ attribute: 'city', value: String(place.city).trim(), fromLabel: 'invoice.place', evidence: { kind: 'declared' } });
    }
    const buyerCountry = String(
      (inv.metadata?.taxPlace?.country || inv.shippingAddress?.country || custPlace?.country || customer?.country || ''),
    ).trim().toUpperCase();
    if (buyerCountry) {
      extra.push({ attribute: 'buyerCountry', value: buyerCountry, fromLabel: 'customer', evidence: { kind: 'declared' } });
    }
    const vatVerified = (customer?.metadata as { vatVerifiedBy?: string; vatVerifiedAt?: string } | undefined);
    if (customer?.taxId) {
      extra.push({
        attribute: 'buyerVatStatus',
        value: 'valid',
        fromLabel: 'customer.taxId',
        evidence: vatVerified?.vatVerifiedBy && vatVerified?.vatVerifiedAt
          ? { kind: 'authority', ref: customer.taxId, verifiedBy: vatVerified.vatVerifiedBy, verifiedAt: vatVerified.vatVerifiedAt }
          : { kind: 'declared', ref: customer.taxId },
      });
    }
    if (inv.metadata?.channel) {
      extra.push({ attribute: 'channel', value: String(inv.metadata.channel), fromLabel: 'invoice', evidence: { kind: 'declared' } });
    }
    if (inv.metadata?.supplyKind) {
      extra.push({ attribute: 'supplyKind', value: String(inv.metadata.supplyKind), fromLabel: 'invoice', evidence: { kind: 'declared' } });
    }
    for (const line of inv.items || []) {
      const cat = line.taxCategory || (line.itemId ? itemMap.get(line.itemId)?.taxCategory : undefined);
      if (cat) extra.push({ attribute: 'productCategory', value: cat, fromLabel: 'item', evidence: { kind: 'declared' } });
    }

    const composed = mergeDocumentFacts(base, extra);
    const label = `${inv.invoiceNumber || inv.id}${inv.customerName ? ` · ${inv.customerName}` : ''}`;
    entries.push(buildEntry(`invoice:${inv.id}`, 'invoice', label, date, composed, ['line', 'document'], rules, inv.id));
  }

  // 3. Purchase bills in period
  for (const bill of input.bills || []) {
    const date = String(bill.date || bill.issueDate || '').slice(0, 10);
    if (!date || date < input.startDate || date > input.endDate) continue;
    const dims = documentEntityLabels(bill);
    const base = composeFacts(sources, dims, order, date);
    const vendor = bill.vendorId ? vendorMap.get(bill.vendorId) : undefined;
    const vendorMeta = vendor?.metadata as { payeeResidence?: string; paymentType?: string } | undefined;
    const extra: Array<Fact & { fromLabel: string }> = [];

    const residence = bill.metadata?.payeeResidence || vendorMeta?.payeeResidence;
    if (residence) extra.push({ attribute: 'payeeResidence', value: String(residence), fromLabel: 'vendor', evidence: { kind: 'declared' } });
    const paymentType = bill.metadata?.paymentType || vendorMeta?.paymentType;
    if (paymentType) extra.push({ attribute: 'paymentType', value: String(paymentType), fromLabel: 'bill', evidence: { kind: 'declared' } });
    if (bill.metadata?.supplyKind) {
      extra.push({ attribute: 'supplyKind', value: String(bill.metadata.supplyKind), fromLabel: 'bill', evidence: { kind: 'declared' } });
    }
    const collected = bill.metadata?.taxCollectedBySeller
      || ((bill.taxAmountCents || bill.taxCents || 0) > 0 ? 'yes' : undefined);
    if (collected) {
      extra.push({ attribute: 'taxCollectedBySeller', value: String(collected), fromLabel: 'bill', evidence: { kind: 'declared' } });
    }

    const composed = mergeDocumentFacts(base, extra);
    const label = `${bill.billNumber || bill.id}${bill.vendorName ? ` · ${bill.vendorName}` : ''}`;
    entries.push(buildEntry(`bill:${bill.id}`, 'bill', label, date, composed, ['line', 'document'], rules, bill.id));
  }

  return entries;
}

export type { FactAttribute };

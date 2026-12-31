/**
 * C-57: Pure rule-outcome evaluator per workspace entry (entity-period profiles, sales invoices,
 * and purchase bills). Composes facts from `factSources(taxProfiles)` plus document, party, and
 * item metadata, then runs `evaluateRules(allTaxRules(), ...)` so every entry exposes its
 * applied, displaced, blocked, and undecided rules alongside official authority sources.
 */
import { calculateDocumentTax, type DocumentTaxInput } from '../documentMath';
import { COUNTED_SALES, COUNTED_PURCHASES } from '../../areas/tax/domain/taxCodes';
import { ilVatAreaFacts } from '../../areas/tax/domain/tax/ilVat';
import { documentEntityLabels } from '../../areas/tax/domain/tax/ilVatReturn';
import { placeState, type TaxPlace, type TaxProfiles } from '../../areas/tax/domain/tax/profile';
import { lineTaxCategory } from '../../areas/tax/domain/tax/usInvoiceTax';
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
import {
  isDomesticUsRule,
  isUsForeignExport,
  resolveBillLineTaxCategory,
  resolveInvoiceDestination,
  resolveLineUnitPriceUsdCents,
  selectBillLineRules,
  selectInvoiceLineRules,
} from './outcomeRuleSelection';
import { allTaxRules, type TaxEffect } from './packs';
import { evaluateRules, type Condition, type Rule, type RuleOutcome, type RuleScope } from './rules';
import { taxWords } from '../../locales/areas/tax-words';

export type OutcomeEntryKind = 'entity' | 'invoice' | 'bill';
export type DecisionBucket = 'applied' | 'displaced' | 'blocked' | 'undecided';

/**
 * One rule's outcome. `reason` is the flat text (CSV, search); the structured trail beside it is what a screen
 * shows (#1319 line 92), so a reader sees each condition that held, each fact still to be verified, the rule
 * that replaced this one, or what is left for a person to decide, instead of a joined code string.
 */
export interface OutcomeRuleItem {
  key: string; bucket: DecisionBucket; rule: Rule<TaxEffect>; reason: string; effectSummary: string;
  /** applied: the conditions that held (from the rule itself, as `evaluateRules` explains them) */
  because?: Condition[];
  /** blocked: the facts that must be verified, not only declared, before the rule can apply */
  missing?: FactAttribute[];
  /**
   * displaced: every rule that replaced it or switched it off. One document can displace the same rule on several
   * lines for different reasons (groceries on one line, medicine on another), so this is a list, never the first.
   */
  replacedBy?: string[];
  /** undecided: the facts that conflict, or the other rules in a loop of overrides */
  conflicting?: FactAttribute[];
  cycle?: string[];
}

/** One document line and the rules found for it alone (the entry's `items` join every line and the document). */
export interface OutcomeLineTrail { index: number; /** the line's description; '' when it has none */ label: string; items: OutcomeRuleItem[] }

export interface OutcomeViewerEntry {
  id: string; kind: OutcomeEntryKind; recordId?: string; label: string; date: string;
  composed: ComposedFacts; appliedCount: number; displacedCount: number; blockedCount: number; undecidedCount: number;
  items: OutcomeRuleItem[];
  /** invoices and bills with lines: the trail of each line, in the document's order */
  lines?: OutcomeLineTrail[];
}

export interface OutcomeInvoiceLineInput {
  itemId?: string; description?: string; productTaxCategory?: string; taxCategory?: string;
  supplyKind?: string; holidayBandId?: string; rateCents?: number; unitPriceCents?: number;
  priceCents?: number; amountCents?: number; quantity?: number; dimensions?: Record<string, string>;
}

export type PartialTaxPlace = {
  country?: string; state?: string; region?: string; county?: string; city?: string; district?: string;
};

export interface OutcomeInvoiceInput {
  id: string; number?: string; invoiceNumber?: string; customerName?: string; customerId?: string;
  status?: string; date?: string; issueDate?: string; currency?: string; exchangeRate?: number;
  dimensions?: Record<string, string>; items?: OutcomeInvoiceLineInput[];
  shippingAddress?: PartialTaxPlace | null;
  metadata?: { taxPlace?: TaxPlace | null; channel?: string; supplyKind?: string } & Record<string, unknown>;
}

export interface OutcomeBillLineInput {
  itemId?: string; description?: string; productTaxCategory?: string; taxCategory?: string;
  supplyKind?: string; paymentType?: string; dimensions?: Record<string, string>;
}

export interface OutcomeBillInput extends DocumentTaxInput {
  id: string; number?: string; billNumber?: string; vendorName?: string; vendorId?: string;
  status?: string; date?: string; issueDate?: string; dimensions?: Record<string, string>;
  splits?: OutcomeBillLineInput[]; items?: OutcomeBillLineInput[]; selfAssessedTaxCents?: number;
  metadata?: {
    paymentType?: string; payeeResidence?: string; supplyKind?: string; taxCollectedBySeller?: string;
  } & Record<string, unknown>;
}

export interface OutcomePartyInput {
  id: string; taxId?: string; vatNumber?: string; country?: string; metadata?: Record<string, unknown>;
}

export interface OutcomeItemInput {
  id: string; name?: string; sku?: string; itemType?: string; type?: string;
  productTaxCategory?: string; taxCategory?: string;
}

function formatRatePercent(rate: number): string {
  return String(Math.round(rate * 10_000) / 100);
}

export function summarizeTaxEffect(effect: TaxEffect): string {
  switch (effect.kind) {
    case 'rate':
      return `${effect.name} (${formatRatePercent(effect.rate)}%)`;
    case 'filing':
      return `${effect.form} (${effect.frequency})`;
    case 'nexus':
      return taxWords.t('outcomeViewer.nexusThreshold', { test: effect.test });
    case 'registration-threshold':
      return `${effect.scheme} (${effect.currency})`;
    case 'marketplace':
      return taxWords.t('outcomeViewer.marketplaceFacilitator', { stateName: effect.stateName });
    case 'withholding-default':
      return taxWords.t('outcomeViewer.withholding', { ratePercent: effect.ratePercent, paymentType: effect.paymentType });
    case 'reverse-charge':
      return taxWords.t('outcomeViewer.reverseCharge', { supply: effect.supply, supplierCountry: effect.supplierCountry });
    case 'flat-rate-scheme':
      return taxWords.t('outcomeViewer.flatRate', { percent: effect.percent, categoryName: effect.categoryName });
    case 'use-tax':
      return taxWords.t('outcomeViewer.useTax', { ratePercent: formatRatePercent(effect.rate) });
    case 'scheme-threshold':
      return `${effect.scheme} (${effect.currency})`;
    case 'import-vat':
      return taxWords.t('outcomeViewer.importVat', { supply: effect.supply, collectedBy: effect.collectedBy });
    case 'il-foreign-resident-service':
      return taxWords.t('outcomeViewer.305ForeignResidentZero', { ratePercent: formatRatePercent(effect.ordinaryRate) });
    case 'sales-tax-holiday':
      return taxWords.t('outcomeViewer.salesTaxHoliday', { holiday: effect.holiday });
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
  return Number.isFinite(value);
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

function resolveLineDimensions(
  lineDims: Record<string, string> | undefined,
  docDims: Record<string, string> | undefined,
): Record<string, string> {
  // a line's own label beats the document's in the same dimension; none at all composes like an empty set
  return { ...docDims, ...lineDims };
}

function dimensionsKey(dims: Record<string, string> | undefined): string {
  if (!dims) return '';
  return Object.entries(dims)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function mergeComposedSnapshots(snapshots: ComposedFacts[]): ComposedFacts {
  if (snapshots.length === 1) return snapshots[0];

  const attrs = new Set<FactAttribute>();
  for (const s of snapshots) {
    for (const k of Object.keys(s.facts) as FactAttribute[]) attrs.add(k);
  }

  const facts: ComposedFacts['facts'] = {};
  for (const attr of [...attrs].sort((a, b) => a.localeCompare(b))) {
    const pairs: Array<{ value: string; from: string }> = [];
    const seenValues = new Set<string>();
    let allVerified = true;
    for (const s of snapshots) {
      const f = s.facts[attr];
      if (!f) continue;
      allVerified = allVerified && f.verified;
      for (let i = 0; i < f.values.length; i++) {
        const val = f.values[i];
        if (!seenValues.has(val)) {
          seenValues.add(val);
          pairs.push({ value: val, from: f.from[i] || f.from[0] || '' });
        }
      }
    }
    // every attribute here comes from a snapshot's fact, so it has a value
    pairs.sort((a, b) => a.value.localeCompare(b.value));
    facts[attr] = {
      attribute: attr,
      values: pairs.map(p => p.value),
      from: pairs.map(p => p.from),
      verified: allVerified,
    };
  }

  const conflictMap = new Map<FactAttribute, Array<{ value: string; from: string }>>();
  for (const s of snapshots) {
    for (const c of s.conflicts) {
      const prev = conflictMap.get(c.attribute) ?? [];
      for (const cand of c.candidates) {
        if (!prev.some(p => p.value === cand.value && p.from === cand.from)) {
          prev.push(cand);
        }
      }
      conflictMap.set(c.attribute, prev);
    }
  }
  const conflicts = [...conflictMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([attribute, candidates]) => ({ attribute, candidates }));

  return { facts, conflicts };
}

const BUCKET_ORDER: Record<DecisionBucket, number> = {
  applied: 0,
  displaced: 1,
  blocked: 2,
  undecided: 3,
};

/** A fact the document or its line states; an empty value is no fact (mergeDocumentFacts skips it). */
function declared(attribute: FactAttribute, value: unknown, fromLabel: string): Fact & { fromLabel: string } {
  return { attribute, value: value ? String(value) : '', fromLabel, evidence: { kind: 'declared' } };
}

function mergeDocumentFacts(base: ComposedFacts, extra: Array<Fact & { fromLabel: string }>): ComposedFacts {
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

function unionOf<T>(a: T[] | undefined, b: T[] | undefined): T[] | undefined {
  if (!a) return b ? [...b] : undefined;
  if (!b) return a;
  return [...a, ...b.filter(x => !a.includes(x))];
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
    if (item.effectSummary && !existing.effectSummary.includes(item.effectSummary)) {
      existing.effectSummary = `${existing.effectSummary}; ${item.effectSummary}`;
    }
    existing.missing = unionOf(existing.missing, item.missing);
    existing.replacedBy = unionOf(existing.replacedBy, item.replacedBy);
    existing.conflicting = unionOf(existing.conflicting, item.conflicting);
    existing.cycle = unionOf(existing.cycle, item.cycle);
  };

  for (const { outcome } of outcomes) {
    for (const a of outcome.applied) {
      upsert({
        key: `applied:${a.rule.id}`,
        bucket: 'applied',
        rule: a.rule,
        reason: a.because.join('; '),
        effectSummary: summarizeTaxEffect(a.rule.effect),
        // evaluateRules explains an applied rule by its own conditions, each of which held
        because: a.rule.when,
      });
    }
    for (const d of outcome.displaced) {
      upsert({
        key: `displaced:${d.rule.id}`,
        bucket: 'displaced',
        rule: d.rule,
        reason: d.by,
        effectSummary: summarizeTaxEffect(d.rule.effect),
        replacedBy: [d.by],
      });
    }
    for (const b of outcome.blocked) {
      upsert({
        key: `blocked:${b.rule.id}`,
        bucket: 'blocked',
        rule: b.rule,
        reason: b.unverified.join(', '),
        effectSummary: summarizeTaxEffect(b.rule.effect),
        missing: [...b.unverified],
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
        ...(u.conflicting.length > 0 ? { conflicting: [...u.conflicting] } : { cycle: [...(u.cycle || [])] }),
      });
    }
  }
  return [...byKey.values()].sort(
    (a, b) => BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] || a.rule.id.localeCompare(b.rule.id),
  );
}

function pushEvaluatedLineOutcome(
  outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }>,
  selected: { activeRules: Array<Rule<TaxEffect>>; conditionalBlocked: Array<{ rule: Rule<TaxEffect>; unverified: FactAttribute[] }> },
  snapshot: ComposedFacts,
  date: string,
): RuleOutcome<TaxEffect> {
  const evaluated = evaluateRules(selected.activeRules, snapshot, { date, scope: 'line' });
  const outcome = selected.conditionalBlocked.length > 0
    ? { ...evaluated, blocked: [...evaluated.blocked, ...selected.conditionalBlocked] }
    : evaluated;
  outcomes.push({ scope: 'line', outcome });
  return outcome;
}

/** A line's own trail. `label` is the line's description, empty when it has none (the screen names it by number). */
function lineTrail(index: number, description: string | undefined, outcome: RuleOutcome<TaxEffect>): OutcomeLineTrail {
  return { index, label: (description || '').trim(), items: collectOutcomeItems([{ scope: 'line', outcome }]) };
}

function finalizeEntry(
  id: string,
  kind: OutcomeEntryKind,
  label: string,
  date: string,
  composed: ComposedFacts,
  outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }>,
  recordId?: string,
  lines?: OutcomeLineTrail[],
): OutcomeViewerEntry {
  const items = collectOutcomeItems(outcomes);
  return {
    id,
    kind,
    ...(recordId ? { recordId } : {}),
    ...(lines && lines.length > 0 ? { lines } : {}),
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
  bookCurrency?: string;
  invoices?: OutcomeInvoiceInput[];
  bills?: OutcomeBillInput[];
  customers?: OutcomePartyInput[];
  vendors?: OutcomePartyInput[];
  items?: OutcomeItemInput[];
  startDate: string;
  endDate: string;
  /** Include a non-counted document only while the viewer is following that document's explicit trail link. */
  focusDocumentId?: string;
  rules?: Array<Rule<TaxEffect>>;
}): OutcomeViewerEntry[] {
  const rules = input.rules ?? allTaxRules();
  const nonHolidayRules = rules.filter(r => r.effect.kind !== 'sales-tax-holiday');
  const nonHolidayNonUsRules = nonHolidayRules.filter(r => !isDomesticUsRule(r));
  const bookCur = String(input.bookCurrency || '').trim().toUpperCase();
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
    // by item id, else by the exact item name or SKU typed on the line; an item with no category has none
    return lineTaxCategory(line, catalogItems) || undefined;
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
    const focused = input.focusDocumentId === `invoice:${inv.id}`;
    if (!focused && (!date || date < input.startDate || date > input.endDate || !COUNTED_SALES.has(String(inv.status ?? '')))) continue;
    const customer = inv.customerId ? customerMap.get(inv.customerId) : undefined;
    const { place, buyerCountry, effectiveDestCountry } = resolveInvoiceDestination(inv, customer);
    const buyerVat = readBuyerVatNumber(customer);
    const vatVerified = customer?.metadata as { vatVerifiedBy?: string; vatVerifiedAt?: string } | undefined;

    const docCache = new Map<string, ComposedFacts>();
    const composeInvoiceForDims = (dims: Record<string, string> | undefined): ComposedFacts => {
      const key = dimensionsKey(dims);
      const cached = docCache.get(key);
      if (cached) return cached;

      const base = composeFacts(sources, dims, order, date);
      const sellerCountry = String(base.facts.country?.values[0] || '').trim().toUpperCase();
      const docExtra: Array<Fact & { fromLabel: string }> = [];
      let effectiveBase = base;

      if (place) {
        const destCountry = String(place.country || '').trim().toUpperCase();
        const st = placeState(place);
        const destCounty = String(place.county || '').trim();
        const destCity = String(place.city || '').trim();
        const destDistrict = String((place as { district?: string }).district || '').trim();
        // `place` always has a field set (resolveInvoiceDestination keeps only such a place)
        const sameCountryOrUnset = !sellerCountry || !destCountry || destCountry === sellerCountry;
        if (sameCountryOrUnset) {
          // Replace the destination's sub-national geographical facts as a unit so inherited seller
          // special areas (e.g. district: 'eilat') do not leak onto ordinary destinations.
          effectiveBase = clearInheritedPlaceFacts(base);
          const effectiveCountry = destCountry || sellerCountry;
          docExtra.push(
            declared('country', destCountry, 'invoice.place'),
            declared('state', st, 'invoice.place'),
            declared('county', destCounty, 'invoice.place'),
            declared('city', destCity, 'invoice.place'),
          );
          if (effectiveCountry === 'IL') {
            for (const areaFact of ilVatAreaFacts({ ...place, country: 'IL' })) {
              docExtra.push({ ...areaFact, fromLabel: 'invoice.place' });
            }
          } else {
            docExtra.push(declared('district', destDistrict, 'invoice.place'));
          }
        }
      }

      docExtra.push(declared('buyerCountry', buyerCountry, 'customer'));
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
      docExtra.push(declared('channel', inv.metadata?.channel, 'invoice'), declared('supplyKind', inv.metadata?.supplyKind, 'invoice'));

      const composed = mergeDocumentFacts(effectiveBase, docExtra);
      docCache.set(key, composed);
      return composed;
    };

    const lines = inv.items && inv.items.length > 0 ? inv.items : null;
    const outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }> = [];
    const lineSnapshots: ComposedFacts[] = [];

    const lineTrails: OutcomeLineTrail[] = [];
    if (lines) {
      for (const [lineIndex, line] of lines.entries()) {
        const lineDims = resolveLineDimensions(line.dimensions, inv.dimensions);
        const docForLine = composeInvoiceForDims(lineDims);
        const cat = resolveLineCat(line);
        const lineComposed = mergeDocumentFacts(docForLine, [declared('productCategory', cat, 'item'), declared('supplyKind', line.supplyKind, 'line')]);
        lineSnapshots.push(lineComposed);
        const unitPriceUsdCents = resolveLineUnitPriceUsdCents(line, inv, bookCur);
        const excludeDomesticUs = isUsForeignExport(lineComposed, effectiveDestCountry);
        const selected = selectInvoiceLineRules(
          rules,
          lineComposed,
          date,
          cat,
          line.holidayBandId,
          unitPriceUsdCents,
          excludeDomesticUs,
        );
        lineTrails.push(lineTrail(lineIndex, line.description, pushEvaluatedLineOutcome(outcomes, selected, lineComposed, date)));
      }
      for (const docSnapshot of docCache.values()) {
        const docRules = isUsForeignExport(docSnapshot, effectiveDestCountry) ? nonHolidayNonUsRules : nonHolidayRules;
        outcomes.push({ scope: 'document', outcome: evaluateRules(docRules, docSnapshot, { date, scope: 'document' }) });
      }
    } else {
      const docComposed = composeInvoiceForDims(documentEntityLabels(inv));
      lineSnapshots.push(docComposed);
      const excludeDomesticUs = isUsForeignExport(docComposed, effectiveDestCountry);
      const selected = selectInvoiceLineRules(rules, docComposed, date, undefined, undefined, null, excludeDomesticUs);
      pushEvaluatedLineOutcome(outcomes, selected, docComposed, date);
      const docRules = excludeDomesticUs ? nonHolidayNonUsRules : nonHolidayRules;
      outcomes.push({ scope: 'document', outcome: evaluateRules(docRules, docComposed, { date, scope: 'document' }) });
    }

    const displayComposed = mergeComposedSnapshots(lineSnapshots);
    const docNum = inv.number || inv.invoiceNumber || inv.id;
    const label = `${docNum}${inv.customerName ? ` · ${inv.customerName}` : ''}`;
    entries.push(finalizeEntry(`invoice:${inv.id}`, 'invoice', label, date, displayComposed, outcomes, inv.id, lineTrails));
  }

  // 3. Purchase bills in period
  for (const bill of input.bills || []) {
    const date = String(bill.date || bill.issueDate || '').slice(0, 10);
    const focused = input.focusDocumentId === `bill:${bill.id}`;
    if (!focused && (!date || date < input.startDate || date > input.endDate || !COUNTED_PURCHASES.has(String(bill.status ?? '')))) continue;
    const vendor = bill.vendorId ? vendorMap.get(bill.vendorId) : undefined;
    const vendorMeta = vendor?.metadata as { payeeResidence?: string; paymentType?: string } | undefined;
    const residence = bill.metadata?.payeeResidence || vendorMeta?.payeeResidence;
    const paymentType = bill.metadata?.paymentType || vendorMeta?.paymentType;
    const collected = resolveBillTaxCollectedBySeller(bill);

    const docCache = new Map<string, ComposedFacts>();
    const composeBillForDims = (dims: Record<string, string> | undefined): ComposedFacts => {
      const key = dimensionsKey(dims);
      const cached = docCache.get(key);
      if (cached) return cached;

      const base = composeFacts(sources, dims, order, date);
      const composed = mergeDocumentFacts(base, [
        declared('payeeResidence', residence, 'vendor'),
        declared('paymentType', paymentType, 'bill'),
        declared('supplyKind', bill.metadata?.supplyKind, 'bill'),
        declared('taxCollectedBySeller', collected, 'bill'),
      ]);
      docCache.set(key, composed);
      return composed;
    };

    const billLines = (bill.splits && bill.splits.length > 0 ? bill.splits : bill.items && bill.items.length > 0 ? bill.items : null);
    const outcomes: Array<{ scope: RuleScope; outcome: RuleOutcome<TaxEffect> }> = [];
    const lineSnapshots: ComposedFacts[] = [];

    const lineTrails: OutcomeLineTrail[] = [];
    if (billLines) {
      for (const [lineIndex, line] of billLines.entries()) {
        const lineDims = resolveLineDimensions(line.dimensions, bill.dimensions);
        const docForLine = composeBillForDims(lineDims);
        const lineComposed = mergeDocumentFacts(docForLine, [
          declared('productCategory', resolveLineCat(line), 'item'),
          declared('supplyKind', line.supplyKind, 'line'),
          declared('paymentType', line.paymentType, 'line'),
        ]);
        lineSnapshots.push(lineComposed);
        const billCat = resolveBillLineTaxCategory(line, itemById);
        lineTrails.push(lineTrail(lineIndex, line.description, pushEvaluatedLineOutcome(outcomes, selectBillLineRules(rules, lineComposed, date, billCat), lineComposed, date)));
      }
      for (const docSnapshot of docCache.values()) {
        outcomes.push({ scope: 'document', outcome: evaluateRules(nonHolidayRules, docSnapshot, { date, scope: 'document' }) });
      }
    } else {
      const docComposed = composeBillForDims(documentEntityLabels(bill));
      lineSnapshots.push(docComposed);
      pushEvaluatedLineOutcome(outcomes, selectBillLineRules(rules, docComposed, date, undefined), docComposed, date);
      outcomes.push({ scope: 'document', outcome: evaluateRules(nonHolidayRules, docComposed, { date, scope: 'document' }) });
    }

    const displayComposed = mergeComposedSnapshots(lineSnapshots);
    const docNum = bill.number || bill.billNumber || bill.id;
    const label = `${docNum}${bill.vendorName ? ` · ${bill.vendorName}` : ''}`;
    entries.push(finalizeEntry(`bill:${bill.id}`, 'bill', label, date, displayComposed, outcomes, bill.id, lineTrails));
  }

  return entries;
}

export type { FactAttribute };

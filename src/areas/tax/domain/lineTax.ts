/**
 * Tax on document lines (AI #3, item 7): a bill line may carry its own tax code, rate or tax amount,
 * the same way an invoice line carries `taxRate`. The line fields are the same ones the document
 * already uses (`taxRate`, `taxAmountCents`, `taxCodeId`, `taxTreatment`), so posting and reporting
 * keep one tax scheme. Lines without their own tax use the document's tax code. Pure.
 */
import { normalizeTaxRate } from '../../../lib/documentMath';
import {
  computeTax,
  effectiveRate,
  taxCodeFromRate,
  type TaxCode,
  type TaxComponent,
  type TaxRounding,
  type TaxTreatment,
} from './taxCodes';

export interface LineTaxFields {
  amountCents?: number;
  taxRate?: number;
  taxAmountCents?: number;
  taxCodeId?: string;
  taxTreatment?: TaxTreatment;
}

type TaxCodeLike = Pick<TaxCode, 'id' | 'name'> & {
  treatment?: TaxTreatment;
  rate?: number;
  components?: TaxComponent[];
};

export interface LineTaxOptions {
  pricesIncludeTax?: boolean;
  taxInclusive?: boolean;
  rounding?: TaxRounding;
  codes?: TaxCodeLike[];
  defaultCode?: TaxCode | null;
  defaultTaxRate?: number;
}

export interface LineTaxResult {
  /** The line's cost before tax (the entered amount less its included tax when prices include tax). */
  netCents: number;
  taxCents: number;
  selfAssessedCents: number;
  treatment: TaxTreatment;
  code: TaxCode | null;
  components: Array<TaxComponent & { taxCents: number }>;
}

export interface LineTaxPlan {
  /** At least one line carries its own tax fields. */
  marked: boolean;
  subtotalCents: number;
  taxCents: number;
  selfAssessedCents: number;
  amountCents: number;
  netCents: number;
  treatment: TaxTreatment;
  taxCodeId?: string;
  components: Array<TaxComponent & { taxCents: number }>;
  lines: LineTaxResult[];
}

const OWN_TAX_FIELDS = ['taxRate', 'taxAmountCents', 'taxCodeId', 'taxTreatment'] as const;

/** True when the line itself says something about tax (even "no tax"). */
export function isLineTaxMarked(line: unknown): boolean {
  if (!line || typeof line !== 'object') return false;
  const row = line as Record<string, unknown>;
  return OWN_TAX_FIELDS.some(field => Object.hasOwn(row, field) && row[field] !== undefined);
}

const normalizeCode = (code: TaxCodeLike): TaxCode => {
  const fromRate = taxCodeFromRate(code);
  return {
    id: fromRate.id,
    name: fromRate.name,
    treatment: fromRate.treatment,
    components: fromRate.components,
  };
};

const sameRate = (a: number, b: number) => Math.abs(a - b) < 1e-6;

function lineCode(line: LineTaxFields, opts: LineTaxOptions, marked: boolean): TaxCode | null {
  const codes = (opts.codes || []).map(normalizeCode);
  const defaultCode = opts.defaultCode ? normalizeCode(opts.defaultCode) : null;
  const ownRate = line.taxRate === undefined ? undefined : normalizeTaxRate(line.taxRate);
  const ownTreatment = line.taxTreatment;

  if (!marked) {
    if (defaultCode) return defaultCode;
    if (opts.defaultTaxRate && opts.defaultTaxRate > 0) {
      return { id: 'custom', name: 'Tax', treatment: 'standard', components: [{ name: 'Tax', rate: normalizeTaxRate(opts.defaultTaxRate) * 100 }] };
    }
    return null;
  }

  const byId = line.taxCodeId ? codes.find(code => code.id === line.taxCodeId) ?? null : null;
  const treatment = ownTreatment ?? byId?.treatment ?? 'standard';
  if (!byId && ownRate === undefined) {
    if (ownTreatment && ownTreatment !== 'standard') return { id: line.taxCodeId || '', name: line.taxCodeId || 'Tax', treatment: ownTreatment, components: [] };
    return null;
  }
  const code = byId ?? { id: line.taxCodeId || 'custom', name: line.taxCodeId || 'Tax', treatment, components: [] };
  if (ownRate === undefined) return code;
  const current = code.components.length ? effectiveRate(code.components) : 0;
  if (code.components.length && sameRate(ownRate, current)) return { ...code, treatment: ownTreatment ?? code.treatment };
  if (ownRate <= 0) return { id: code.id, name: code.name, treatment, components: [] };
  return { id: code.id, name: code.name, treatment, components: [{ name: code.name || 'Tax', rate: ownRate * 100 }] };
}

/** The tax one line carries, in the document's own currency. */
export function lineTax(line: LineTaxFields, opts: LineTaxOptions = {}, marked = isLineTaxMarked(line)): LineTaxResult {
  const inclusive = opts.pricesIncludeTax ?? opts.taxInclusive ?? false;
  const code = lineCode(line, opts, marked);
  const amount = Math.max(0, Math.round(Number(line.amountCents) || 0));
  const explicit = line.taxAmountCents !== undefined && line.taxAmountCents !== null && Number.isFinite(Number(line.taxAmountCents))
    ? Math.max(0, Math.round(Number(line.taxAmountCents)))
    : undefined;
  // An entered tax amount on a line with no code or rate is still tax on that line, unless the
  // line explicitly says it is not taxable.
  const treatment = code?.treatment
    ?? (explicit !== undefined && (line.taxTreatment === undefined || line.taxTreatment === 'standard') ? 'standard' : line.taxTreatment ?? 'out_of_scope');

  if (treatment === 'zero_rated' || treatment === 'exempt' || treatment === 'out_of_scope') {
    return { netCents: amount, taxCents: 0, selfAssessedCents: 0, treatment, code, components: [] };
  }
  if (treatment === 'reverse_charge') {
    if (!code) return { netCents: amount, taxCents: 0, selfAssessedCents: 0, treatment, code, components: [] };
    const computed = computeTax(amount, code, inclusive, opts.rounding);
    return {
      netCents: amount,
      taxCents: 0,
      selfAssessedCents: computed.selfAssessedCents,
      treatment,
      code,
      components: computed.components,
    };
  }

  const computed = code ? computeTax(amount, code, inclusive, opts.rounding) : null;
  const taxCents = explicit ?? computed?.taxCents ?? 0;
  let components = computed ? computed.components.map(part => ({ ...part })) : [];
  if (explicit !== undefined && explicit !== (computed?.taxCents ?? 0)) {
    if (components.length) {
      components[components.length - 1] = { ...components[components.length - 1], taxCents: components[components.length - 1].taxCents + explicit - (computed?.taxCents ?? 0) };
    } else if (explicit > 0) {
      components = [{ name: code?.name || 'Tax', rate: amount > 0 ? Math.round((explicit / amount) * 10000) / 100 : 0, taxCents: explicit }];
    }
  }
  return {
    netCents: inclusive ? Math.max(0, amount - taxCents) : amount,
    taxCents, selfAssessedCents: 0, treatment, code, components,
  };
}

/**
 * Plans the tax of all lines. Returns null when no line carries its own tax, so a document with one
 * document-level tax code keeps the existing documentTotals/calculateDocumentTax arithmetic exactly.
 */
export function planLineTaxes<T extends LineTaxFields>(lines: T[], opts: LineTaxOptions = {}): (LineTaxPlan & { lines: LineTaxResult[] }) | null {
  if (!Array.isArray(lines) || !lines.some(isLineTaxMarked)) return null;
  const inclusive = opts.pricesIncludeTax ?? opts.taxInclusive ?? false;
  const results = lines.map(line => lineTax(line, opts, isLineTaxMarked(line)));
  const subtotalCents = lines.reduce((sum, line) => sum + Math.max(0, Math.round(Number(line.amountCents) || 0)), 0);
  const taxCents = results.reduce((sum, row) => sum + row.taxCents, 0);
  const selfAssessedCents = results.reduce((sum, row) => sum + row.selfAssessedCents, 0);
  const amountCents = inclusive ? subtotalCents : subtotalCents + taxCents;
  const netCents = inclusive ? subtotalCents - taxCents : subtotalCents;

  const treatments = [...new Set(results.map(row => row.treatment))];
  const treatment: TaxTreatment = treatments.length === 1 ? treatments[0]
    : treatments.includes('standard') ? 'standard'
      : treatments.find(value => value !== 'out_of_scope') ?? 'out_of_scope';

  const ids = [...new Set(results.map(row => row.code?.id || ''))];
  const taxCodeId = ids.length === 1 && ids[0] ? ids[0] : undefined;

  const byPart = new Map<string, TaxComponent & { taxCents: number }>();
  for (const row of results) {
    for (const part of row.components) {
      if (!part || !Number.isFinite(Number(part.rate))) continue;
      const key = `${part.name}|${part.rate}|${part.compound ? 'c' : ''}`;
      const prior = byPart.get(key);
      if (prior) prior.taxCents += Math.round(Number(part.taxCents) || 0);
      else byPart.set(key, { ...part, taxCents: Math.round(Number(part.taxCents) || 0) });
    }
  }
  const components = [...byPart.values()];
  if (taxCents > 0 && components.length === 0) {
    components.push({ name: 'Tax', rate: subtotalCents > 0 ? Math.round((taxCents / subtotalCents) * 10000) / 100 : 0, taxCents });
  }

  return {
    marked: true,
    subtotalCents,
    taxCents,
    selfAssessedCents,
    amountCents,
    netCents: Math.max(0, netCents),
    treatment,
    ...(taxCodeId ? { taxCodeId } : {}),
    components,
    lines: results,
  };
}

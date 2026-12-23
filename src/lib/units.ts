import { stockWords } from '../locales/areas/stock-words';
/**
 * A-32 (tracker M-13, CG-02): units of measure on items — each, box, pack, kg, hour — with the
 * conversions a person needs on a line (how many singles are in a pack, what a weight means).
 *
 * Display and language only: the stock, the cost and the posting of an item never change here.
 * `InventoryItem.measurementUnit` holds one of `UNITS`' ids (or a word the workspace typed before
 * this list existed, which is shown as it is), and `unitsPerPackage` is how many singles one unit
 * holds. Pure.
 */

export type UnitKind = 'count' | 'weight' | 'volume' | 'time' | 'length';

export interface Unit {
  id: string;
  label: string;
  kind: UnitKind;
  /** the unit's plural for sentences: "2 boxes" */
  plural: string;
}

export const UNITS: Unit[] = [
  { id: 'each', get label() { return stockWords.t('units.each'); }, kind: 'count', get plural() { return stockWords.t('units.each'); } },
  { id: 'unit', get label() { return stockWords.t('units.unit'); }, kind: 'count', get plural() { return stockWords.t('units.units'); } },
  { id: 'box', get label() { return stockWords.t('units.box'); }, kind: 'count', get plural() { return stockWords.t('units.boxes'); } },
  { id: 'pack', get label() { return stockWords.t('units.pack'); }, kind: 'count', get plural() { return stockWords.t('units.packs'); } },
  { id: 'case', get label() { return stockWords.t('units.case'); }, kind: 'count', get plural() { return stockWords.t('units.cases'); } },
  { id: 'pallet', get label() { return stockWords.t('units.pallet'); }, kind: 'count', get plural() { return stockWords.t('units.pallets'); } },
  { id: 'dozen', get label() { return stockWords.t('units.dozen'); }, kind: 'count', get plural() { return stockWords.t('units.dozen'); } },
  { id: 'pair', get label() { return stockWords.t('units.pair'); }, kind: 'count', get plural() { return stockWords.t('units.pairs'); } },
  { id: 'set', get label() { return stockWords.t('units.set'); }, kind: 'count', get plural() { return stockWords.t('units.sets'); } },
  { id: 'kg', get label() { return stockWords.t('units.kg'); }, kind: 'weight', get plural() { return stockWords.t('units.kg'); } },
  { id: 'g', label: 'g', kind: 'weight', plural: 'g' },
  { id: 'lb', get label() { return stockWords.t('units.lb'); }, kind: 'weight', get plural() { return stockWords.t('units.lb'); } },
  { id: 'oz', get label() { return stockWords.t('units.oz'); }, kind: 'weight', get plural() { return stockWords.t('units.oz'); } },
  { id: 't', get label() { return stockWords.t('units.tonne'); }, kind: 'weight', get plural() { return stockWords.t('units.tonnes'); } },
  { id: 'l', get label() { return stockWords.t('units.litre'); }, kind: 'volume', get plural() { return stockWords.t('units.litres'); } },
  { id: 'ml', get label() { return stockWords.t('units.ml'); }, kind: 'volume', get plural() { return stockWords.t('units.ml'); } },
  { id: 'gal', get label() { return stockWords.t('units.gallon'); }, kind: 'volume', get plural() { return stockWords.t('units.gallons'); } },
  { id: 'm', get label() { return stockWords.t('units.metre'); }, kind: 'length', get plural() { return stockWords.t('units.metres'); } },
  { id: 'cm', get label() { return stockWords.t('units.cm'); }, kind: 'length', get plural() { return stockWords.t('units.cm'); } },
  { id: 'ft', get label() { return stockWords.t('units.foot'); }, kind: 'length', get plural() { return stockWords.t('units.feet'); } },
  { id: 'in', get label() { return stockWords.t('units.inch'); }, kind: 'length', get plural() { return stockWords.t('units.inches'); } },
  { id: 'hour', get label() { return stockWords.t('units.hour'); }, kind: 'time', get plural() { return stockWords.t('units.hours'); } },
  { id: 'day', get label() { return stockWords.t('units.day'); }, kind: 'time', get plural() { return stockWords.t('units.days'); } },
  { id: 'month', get label() { return stockWords.t('units.month'); }, kind: 'time', get plural() { return stockWords.t('units.months'); } },
];

// PURE: the server reads `singles` only, and without the marks these two would keep every unit's words in its build
const BY_ID = /* @__PURE__ */ new Map(/* @__PURE__ */ UNITS.map(u => [u.id.toLowerCase(), u]));

/** The unit for an id (case-insensitive), or undefined when the item carries a word this list lacks. */
export function unit(id: string | null | undefined): Unit | undefined {
  return id ? BY_ID.get(id.trim().toLowerCase()) : undefined;
}

/** What a screen shows for a unit: the known label, or the stored word exactly as it is. */
export function unitLabel(id: string | null | undefined): string {
  if (!id) return '';
  return unit(id)?.label ?? id;
}

/** The unit's plural for a sentence ("2 boxes"); an unknown word is left alone. */
export function unitPlural(id: string | null | undefined, quantity: number): string {
  if (!id) return '';
  const known = unit(id);
  if (!known) return id;
  return quantity === 1 ? known.label : known.plural;
}

/** "2 boxes", "1.5 kg", or just the number when the item has no unit. */
export function formatQuantity(quantity: number, id?: string | null): string {
  const number = Number.isInteger(quantity) ? String(quantity) : String(Math.round(quantity * 1000) / 1000);
  const label = unitPlural(id, quantity);
  return label ? `${number} ${label}` : number;
}

/** True when the two units measure the same kind of thing (a kg and a lb can be converted). */
export function sameKind(from: string | null | undefined, to: string | null | undefined): boolean {
  const a = unit(from);
  const b = unit(to);
  return Boolean(a && b && a.kind === b.kind);
}

/** Exact factors for the units this table can convert between, per kind (base: g, ml, cm, hour). */
const FACTORS: Record<string, number> = {
  kg: 1000, g: 1, lb: 453.59237, oz: 28.349523125, t: 1_000_000,
  l: 1000, ml: 1, gal: 3785.411784,
  m: 100, cm: 1, ft: 30.48, in: 2.54,
  hour: 1, day: 24, month: 730,
};

/**
 * A quantity changed from one unit to another of the same kind, or undefined when the two units do
 * not measure the same thing (a kg is not a box — the caller says so rather than inventing a factor).
 * Rounded to three decimals: a display conversion, never a cost or a stock figure.
 */
export function convertQuantity(quantity: number, from: string, to: string): number | undefined {
  if (!sameKind(from, to)) return undefined;
  const a = FACTORS[from.trim().toLowerCase()];
  const b = FACTORS[to.trim().toLowerCase()];
  if (a === undefined || b === undefined) return undefined;
  return Math.round((quantity * a / b) * 1000) / 1000;
}

/** How many singles a number of packages holds (unitsPerPackage is 1 when the item has none). */
export function singles(quantity: number, unitsPerPackage?: number | null): number {
  const per = unitsPerPackage && unitsPerPackage > 0 ? unitsPerPackage : 1;
  return Math.round(quantity * per * 1000) / 1000;
}

/** The package count a number of singles fills (the other direction). */
export function packages(quantity: number, unitsPerPackage?: number | null): number {
  const per = unitsPerPackage && unitsPerPackage > 0 ? unitsPerPackage : 1;
  return Math.round((quantity / per) * 1000) / 1000;
}

/**
 * The line a document shows for a quantity and its unit, with the package conversion when the item
 * has one: "2 packs (24 each)". Empty when the item has no unit at all.
 */
export function lineQuantityLabel(quantity: number, measurementUnit?: string | null, unitsPerPackage?: number | null): string {
  if (!measurementUnit) return '';
  const shown = formatQuantity(quantity, measurementUnit);
  if (!unitsPerPackage || unitsPerPackage <= 0 || unitsPerPackage === 1) return shown;
  return stockWords.t('units.each2', { shown, singles: singles(quantity, unitsPerPackage) });
}

/** Display price helpers for a per-unit price ("$12.50 per kg"); the money itself is unchanged. */
export function priceUnitLabel(measurementUnit?: string | null): string {
  const label = unitLabel(measurementUnit);
  return label ? stockWords.t('units.per', { label }) : '';
}

const COMPANION_UNIT = new Map<string, string>([
  ['kg', 'lb'], ['lb', 'kg'], ['g', 'kg'], ['oz', 'g'], ['t', 'kg'],
  ['l', 'gal'], ['gal', 'l'], ['ml', 'l'],
  ['m', 'ft'], ['ft', 'm'], ['cm', 'in'], ['in', 'cm'],
  ['day', 'hour'], ['month', 'hour'],
]);

/**
 * Display-only unit and same-kind conversion note for an invoice, bill, or quote line:
 * - Package counts: "2 packs (24 each)"
 * - Measured units with a companion in the same kind: "5 kg · 11.023 lb", "2 days · 48 hours"
 * - Plain 'each' without a multi-unit package returns '' so single-count lines stay uncluttered.
 * Never alters posted quantities, stock moves, cost, or money.
 */
export function lineUnitSummary(
  quantity: number,
  measurementUnit?: string | null,
  unitsPerPackage?: number | null,
): string {
  if (!measurementUnit || !Number.isFinite(quantity) || quantity <= 0) return '';
  const trimmed = measurementUnit.trim();
  if (!trimmed) return '';
  const normalized = trimmed.toLowerCase();
  const hasPackage = Boolean(unitsPerPackage && unitsPerPackage > 1);
  if (normalized === 'each' && !hasPackage) return '';
  const base = lineQuantityLabel(quantity, trimmed, unitsPerPackage);
  const target = COMPANION_UNIT.get(normalized);
  if (!target) return base;
  const converted = convertQuantity(quantity, normalized, target);
  if (converted === undefined || converted <= 0) return base;
  return `${base} · ${formatQuantity(converted, target)}`;
}

export const UNIT_IDS = /* @__PURE__ */ UNITS.map(u => u.id);

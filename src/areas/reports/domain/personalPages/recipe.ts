/**
 * Personal pages (PLAN part 23, steps 3 and 5): one checked recipe form for a page a person puts together.
 *
 * A page is a saved, checked description and never holds a figure: every amount is read from the server when the
 * page opens, with the reader's own rights. Version 1 (the old form) is read into the current form without a
 * change of figures. A page from a newer version opens for reading only and is kept byte for byte.
 *
 * This module is pure (browser and server safe). It lives in the Reports area's domain layer; src/lib/ownPages.ts
 * re-exports it until the Reports folder moves.
 */
import { addToDateISO } from '../../../../lib/calendarDate';
import {
  addDaysYMD, getComparePeriod, getFiscalQuarter, getFiscalYearBounds, getReportPeriod, type CompareMode, type ReportPeriod,
} from '../../../../lib/fiscalCalendar';
import { formatLabelExpression, parseLabelExpression } from '../../../../lib/labelExpression';
import { validCustomReportPeriod } from '../../../../lib/reportCustomPeriod';

// --- what a report can do

/** What a report can do on a page. A test holds this table to the contracts the server declares. */
export interface OwnPageReport { dates: 'period' | 'as-of'; labels: boolean; compare: boolean; cash?: boolean; tab?: string }
export const OWN_PAGE_REPORTS: Readonly<Record<string, OwnPageReport>> = {
  'books-overview': { dates: 'as-of', labels: true, compare: false },
  'profit-and-loss': { dates: 'period', labels: true, compare: true, cash: true, tab: 'pnl' },
  'balance-sheet': { dates: 'as-of', labels: true, compare: true, tab: 'balance-sheet' },
  'cash-flow-statement': { dates: 'period', labels: true, compare: true, tab: 'cash-flow' },
  'trial-balance': { dates: 'as-of', labels: true, compare: true, tab: 'trial-balance' },
  'sales-by-customer': { dates: 'period', labels: true, compare: true },
  'expenses-by-vendor': { dates: 'period', labels: true, compare: true },
  'ar-aging-summary': { dates: 'as-of', labels: true, compare: false, tab: 'ar-aging' },
  'ap-aging-summary': { dates: 'as-of', labels: true, compare: false, tab: 'ap-aging' },
  'open-invoices': { dates: 'as-of', labels: true, compare: false, tab: 'ar-aging' },
  'open-bills': { dates: 'as-of', labels: true, compare: false, tab: 'ap-aging' },
  'budget-vs-actual': { dates: 'period', labels: false, compare: false, tab: 'budget-actual' },
  'tax-summary': { dates: 'period', labels: true, compare: true, tab: 'tax-liability' },
  'inventory-valuation': { dates: 'as-of', labels: false, compare: false, tab: 'inventory-valuation' },
  'payment-ledger': { dates: 'period', labels: false, compare: false },
  'general-ledger': { dates: 'period', labels: true, compare: false, tab: 'general-ledger' },
  'month-end-checklist': { dates: 'as-of', labels: false, compare: false },
  profitability: { dates: 'period', labels: false, compare: false },
  'depreciation-ledger': { dates: 'period', labels: false, compare: false },
  'vendor-withholding': { dates: 'period', labels: false, compare: false, tab: 'vendor-withholding' },
  'vendor-1099-readiness': { dates: 'as-of', labels: false, compare: false },
};

export const OWN_PAGE_PERIODS = [
  'this-month', 'last-month', 'this-quarter', 'last-quarter', 'this-year', 'last-year', 'last-12-months',
] as const;
export type MovingPeriod = (typeof OWN_PAGE_PERIODS)[number];

export interface OwnPagePart {
  report: string;
  period: MovingPeriod | ReportPeriod;
  compare: CompareMode;
  /** the reports' label filter in its text form (labelExpression.ts), or '' */
  labels: string;
  /** cash basis, for the reports that can read cash entries */
  basis?: 'cash';
  /** one account row, for a figure the page promises */
  account?: string;
  /** one vendor row, for a figure the page promises */
  vendor?: string;
}
export interface OwnPage { name: string; parts: OwnPagePart[] }

export const MAX_OWN_PAGES = 20;
export const MAX_PAGE_PARTS = 8;
export const MAX_PAGE_NAME = 60;
export const MAX_PART_LABELS = 300;
/** What the person's profile keeps of one setting (layoutPreferences.ts); a list that is longer would not follow them */
export const MAX_STORED = 20_000;
export const MAX_PAGE_CHOICES = 16;
export const MAX_PAGE_ID = 64;
export const MAX_CHOICE_VALUES = 40;
export const MAX_DEPENDENCY_DEPTH = 8;

/** The recipe version this program reads and writes. A page with a higher version opens for reading only. */
export const RECIPE_VERSION = 2;
/** A page with `sets` choices is version 3, so the older program keeps it aside as a newer page. */
export const RECIPE_VERSION_WITH_CHOICE_SETS = 3;
export type RecipeVersion = 2 | 3;
/** The choice value that means all values of a label: no label clause is added. */
export const LABEL_ALL_VALUE = '';
/** The old form, read into the current one on open. */
export const LEGACY_RECIPE_VERSION = 1;

/** The old key stays for the live program and for version 1 pages; the new form lives under its own key. */
export const LEGACY_OWN_PAGES_PREFIX = 'ledgerflow:own-pages:v1:';
export const OWN_PAGES_PREFIX = 'ledgerflow:own-pages:v2:';
export const legacyOwnPagesKey = (uid: string, workspace: string): string => `${LEGACY_OWN_PAGES_PREFIX}${JSON.stringify([uid, workspace])}`;
export const ownPagesKey = (uid: string, workspace: string): string => `${OWN_PAGES_PREFIX}${JSON.stringify([uid, workspace])}`;

// --- legacy (version 1) checks, kept whole so old pages and links behave exactly as before

/** One part, checked: null when the report is unknown or the period makes no sense. What a report cannot do is left out. */
export function validPart(value: unknown): OwnPagePart | null {
  if (!value || typeof value !== 'object') return null;
  const part = value as Partial<OwnPagePart>;
  const report = typeof part.report === 'string' && Object.hasOwn(OWN_PAGE_REPORTS, part.report) ? OWN_PAGE_REPORTS[part.report] : undefined;
  if (!report) return null;
  let period: OwnPagePart['period'];
  if (typeof part.period === 'string') {
    const known = OWN_PAGE_PERIODS.find(p => p === part.period);
    if (!known) return null;
    period = known;
  } else {
    if (!part.period || !validCustomReportPeriod(part.period)) return null;
    period = { startDate: part.period.startDate, endDate: part.period.endDate };
  }
  let labels = '';
  if (part.labels) {
    // a label filter that cannot be used is never dropped in silence: the figures would then be for everything
    if (typeof part.labels !== 'string' || part.labels.length > MAX_PART_LABELS || !report.labels) return null;
    try { labels = formatLabelExpression(parseLabelExpression(part.labels)); } catch { return null; }
  }
  const compare = report.compare && (part.compare === 'previous' || part.compare === 'lastYear') ? part.compare : 'none';
  return { report: part.report!, period, compare, labels };
}

export function validPage(value: unknown): OwnPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<OwnPage>;
  const name = typeof page.name === 'string' ? page.name.trim() : '';
  if (!name || name.length > MAX_PAGE_NAME || !Array.isArray(page.parts)) return null;
  if (!page.parts.length || page.parts.length > MAX_PAGE_PARTS) return null;
  const parts = page.parts.map(validPart);
  return parts.every((p): p is OwnPagePart => p !== null) ? { name, parts } : null;
}

/** Read an old (version 1) page or link part for the new form: a request a report cannot honour stays in place. */
function legacyPart(value: unknown): OwnPagePart | null {
  if (!value || typeof value !== 'object') return null;
  const part = value as Partial<OwnPagePart>;
  const report = typeof part.report === 'string' && Object.hasOwn(OWN_PAGE_REPORTS, part.report) ? OWN_PAGE_REPORTS[part.report] : undefined;
  if (!report) return null;
  let period: OwnPagePart['period'];
  if (typeof part.period === 'string') {
    const known = OWN_PAGE_PERIODS.find(p => p === part.period);
    if (!known) return null;
    period = known;
  } else {
    if (!part.period || !validCustomReportPeriod(part.period)) return null;
    period = { startDate: part.period.startDate, endDate: part.period.endDate };
  }
  let labels = '';
  if (part.labels) {
    if (typeof part.labels !== 'string' || part.labels.length > MAX_PART_LABELS) return null;
    try { labels = formatLabelExpression(parseLabelExpression(part.labels)); } catch { return null; }
  }
  const compare: CompareMode = part.compare === 'previous' || part.compare === 'lastYear' ? part.compare : 'none';
  return { report: part.report!, period, compare, labels };
}

function legacyPage(value: unknown): OwnPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<OwnPage>;
  const name = typeof page.name === 'string' ? page.name.trim() : '';
  if (!name || name.length > MAX_PAGE_NAME || !Array.isArray(page.parts)) return null;
  if (!page.parts.length || page.parts.length > MAX_PAGE_PARTS) return null;
  const parts = page.parts.map(legacyPart);
  return parts.every((p): p is OwnPagePart => p !== null) ? { name, parts } : null;
}

export function parseOwnPages(raw: string | null): OwnPage[] {
  try {
    const value = JSON.parse(raw || 'null') as { version?: unknown; pages?: unknown } | null;
    if (value?.version !== LEGACY_RECIPE_VERSION || !Array.isArray(value.pages)) return [];
    const names = new Set<string>();
    return value.pages.flatMap(item => {
      const page = validPage(item);
      if (!page || names.has(page.name.toLowerCase())) return [];
      names.add(page.name.toLowerCase());
      return [page];
    }).slice(0, MAX_OWN_PAGES);
  } catch { return []; }
}

export type OwnPageProblem = 'name' | 'duplicate' | 'empty' | 'full';
/** The list with this page in it (in the place of `replaces`, if named), or why it cannot be kept. */
export function withOwnPage(pages: readonly OwnPage[], page: OwnPage, replaces?: string): { pages: OwnPage[] } | { problem: OwnPageProblem } {
  if (!page.name.trim() || page.name.trim().length > MAX_PAGE_NAME) return { problem: 'name' };
  const checked = validPage(page);
  if (!checked) return { problem: 'empty' };
  if (pages.some(p => p.name !== replaces && p.name.toLowerCase() === checked.name.toLowerCase())) return { problem: 'duplicate' };
  const at = pages.findIndex(p => p.name === replaces);
  const next = at < 0 ? [...pages, checked] : pages.map((p, i) => (i === at ? checked : p));
  if (next.length > MAX_OWN_PAGES || serializeOwnPages(next).length > MAX_STORED) return { problem: 'full' };
  return { pages: next };
}
export const serializeOwnPages = (pages: readonly OwnPage[]): string => JSON.stringify({ version: LEGACY_RECIPE_VERSION, pages });

// --- the current form (version 2): fixed ids, bricks, named choices, layers, dependencies

/** The four layers, the last one wins: our standard, a starter for the kind of business, the company or role, the person. */
export const RECIPE_LAYERS = ['standard', 'starter', 'company', 'person'] as const;
export type RecipeLayer = (typeof RECIPE_LAYERS)[number];

/** Known bricks. Today only `report` is built; the other kinds may be stored empty and wait for step 6 and later. */
export const KNOWN_BRICKS = ['report', 'number', 'table', 'chart', 'list', 'filter', 'button', 'text'] as const;
export type BrickKind = (typeof KNOWN_BRICKS)[number];

export type BrickProblemReason = 'unknown-report' | 'compare-not-supported' | 'labels-not-supported' | 'basis-not-supported' | 'account-not-supported' | 'vendor-not-supported' | 'account-unknown' | 'vendor-unknown';
export interface BrickProblem { reason: BrickProblemReason; report?: string }

/** The books a page is checked against: the label ids and values, accounts and vendors that really exist there. */
export interface RecipeContext {
  labelIds?: readonly string[];
  labelValues?: Readonly<Record<string, readonly string[]>>;
  freeLabelIds?: readonly string[];
  accountIds?: readonly string[];
  vendorIds?: readonly string[];
  /** the books' own check of a brick's label filter (known labels, values and syntax) */
  labelFilterValid?: (labels: string) => boolean;
}

/** What picking a value of a choice changes on the bricks that listen to it. */
export type RecipeChoiceSets = 'label' | 'period' | 'compare';
export interface RecipeChoice {
  id: string;
  name: string;
  /** fixed values for the choices that are not a label; a label choice has no fixed list (empty here) */
  values: string[];
  /** the value picked now, one of `values` */
  value: string;
  /** what the choice changes; pages saved before this have none and keep their kind */
  sets?: RecipeChoiceSets;
  /** the label id, when `sets` is `'label'` */
  label?: string;
}
export interface RecipeBrick {
  id: string;
  kind: BrickKind;
  /** a report brick */
  report?: string;
  period?: OwnPagePart['period'];
  compare?: CompareMode;
  labels?: string;
  /** cash basis, for a report that can read cash entries */
  basis?: 'cash';
  /** one account id: show only that account's row (a figure the page promises) */
  account?: string;
  /** one vendor id: show only that vendor's row */
  vendor?: string;
  /** names of the page's choices this brick listens to */
  listensTo?: string[];
  /** ids of the page's bricks or choices this brick depends on */
  dependsOn?: string[];
}
export interface PageRecipe {
  version: RecipeVersion;
  /** fixed id: a renamed page keeps it */
  id: string;
  name: string;
  layer: RecipeLayer;
  bricks: RecipeBrick[];
  choices: RecipeChoice[];
}
export type StoreOrder = { recipeId: string } | { newerIndex: number };
/** What this program reads from the stored text: pages it can show, and newer pages it keeps but cannot open. */
export interface RecipeStore {
  recipes: PageRecipe[];
  /** pages made by a newer version: kept byte for byte, shown for reading only */
  newer: { name: string; raw: unknown }[];
  /** the outer fields of the stored object; kept when a newer program wrote it */
  outer?: Record<string, unknown>;
  /** the original order of current recipes and newer pages */
  order?: StoreOrder[];
}

const ID = /^[a-z][a-z0-9-]{0,39}$/;
const WORD = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const hasText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
/** Text in a name, a choice or a label filter is shown by React as text, never as HTML; `<>` and old text stay valid. */
const safeText = (value: unknown, max: number): value is string => hasText(value, max);
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (obj: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(obj).every(k => allowed.includes(k));

const BRICK_KEYS = ['id', 'kind', 'report', 'period', 'compare', 'labels', 'basis', 'account', 'vendor', 'listensTo', 'dependsOn'] as const;
const CHOICE_KEYS = ['id', 'name', 'values', 'value', 'sets', 'label'] as const;
const PAGE_KEYS = ['version', 'id', 'name', 'layer', 'bricks', 'choices'] as const;
/** A label id or a row id: ids the workspace really has may be of any length up to 120, never with a slash. */
const hasRef = (value: unknown): value is string => safeText(value, 120) && !value.includes('/');
export const ACCOUNT_ROW_REPORTS: readonly string[] = ['profit-and-loss'];
export const VENDOR_ROW_REPORTS: readonly string[] = ['ap-aging-summary'];

function validPeriod(value: unknown): OwnPagePart['period'] | null {
  if (typeof value === 'string') return OWN_PAGE_PERIODS.find(p => p === value) ?? null;
  if (!isObject(value) || !sameKeys(value, ['startDate', 'endDate'])) return null;
  if (typeof value.startDate !== 'string' || typeof value.endDate !== 'string' || !DATE.test(value.startDate) || !DATE.test(value.endDate)) return null;
  return validCustomReportPeriod({ startDate: value.startDate, endDate: value.endDate }) ? { startDate: value.startDate, endDate: value.endDate } : null;
}

function validIdList(value: unknown, max: number): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !WORD.test(item) || out.includes(item)) return null;
    out.push(item);
  }
  return out;
}

/** Check one choice. Strict: an unknown key is refused, never kept. A label choice has no fixed list of values. */
export function checkChoice(value: unknown, context?: RecipeContext): RecipeChoice | null {
  if (!isObject(value) || !sameKeys(value, CHOICE_KEYS)) return null;
  if (typeof value.id !== 'string' || !ID.test(value.id) || !safeText(value.name, 60)) return null;
  if (value.sets === 'label') {
    if (!hasRef(value.label)) return null;
    // a label choice takes its values from the books' labels, not from a list frozen into the page
    if (value.values !== undefined && (!Array.isArray(value.values) || value.values.length > 0)) return null;
    if (typeof value.value !== 'string' || value.value.length > 120 || value.value.includes('/') || (value.value !== '' && !value.value.trim())) return null;
    if (context?.labelIds && !context.labelIds.includes(value.label)) return null;
    if (value.value !== '' && context?.labelValues && !(context?.freeLabelIds ?? []).includes(value.label)) {
      const allowed = context.labelValues[value.label];
      if (!allowed || !allowed.includes(value.value)) return null;
    }
    return { id: value.id, name: value.name, values: [], value: value.value, sets: 'label', label: value.label };
  }
  if (!Array.isArray(value.values) || !value.values.length || value.values.length > MAX_CHOICE_VALUES) return null;
  const values: string[] = [];
  for (const item of value.values) {
    if (!safeText(item, 80) || values.includes(item)) return null;
    values.push(item);
  }
  if (typeof value.value !== 'string' || !values.includes(value.value)) return null;
  if (value.sets === undefined) {
    if (value.label !== undefined) return null;
    return { id: value.id, name: value.name, values, value: value.value };
  }
  if (value.sets !== 'period' && value.sets !== 'compare') return null;
  if (value.label !== undefined) return null;
  if (value.sets === 'period' && values.some(v => !(OWN_PAGE_PERIODS as readonly string[]).includes(v))) return null;
  if (value.sets === 'compare' && values.some(v => v !== 'none' && v !== 'previous' && v !== 'lastYear')) return null;
  return { id: value.id, name: value.name, values, value: value.value, sets: value.sets };
}

/** Check one brick. A request a report cannot honour is kept whole; the problem is reported, never dropped. */
export function checkBrick(value: unknown): RecipeBrick | null {
  if (!isObject(value) || !sameKeys(value, BRICK_KEYS)) return null;
  if (typeof value.id !== 'string' || !ID.test(value.id)) return null;
  const kind = value.kind === undefined ? 'report' : value.kind;
  if (typeof kind !== 'string' || !(KNOWN_BRICKS as readonly string[]).includes(kind)) return null;
  const listensTo = validIdList(value.listensTo, MAX_PAGE_CHOICES);
  const dependsOn = validIdList(value.dependsOn, MAX_PAGE_CHOICES + MAX_PAGE_PARTS);
  if (!listensTo || !dependsOn) return null;
  if (kind !== 'report') {
    // other bricks are held empty for later steps: no report, dates, labels or row ids ride on them
    if (value.report !== undefined || value.period !== undefined || value.compare !== undefined || value.labels !== undefined
      || value.basis !== undefined || value.account !== undefined || value.vendor !== undefined) return null;
    return {
      id: value.id, kind: kind as BrickKind,
      ...(listensTo.length ? { listensTo } : {}), ...(dependsOn.length ? { dependsOn } : {}),
    };
  }
  if (typeof value.report !== 'string' || !value.report || value.report.length > 64 || /[<>'";\s]/.test(value.report)) return null;
  const period = validPeriod(value.period);
  if (!period) return null;
  if (value.compare !== undefined && value.compare !== 'none' && value.compare !== 'previous' && value.compare !== 'lastYear') return null;
  const compare: CompareMode = value.compare === 'previous' || value.compare === 'lastYear' ? value.compare : 'none';
  if (value.basis !== undefined && value.basis !== 'accrual' && value.basis !== 'cash') return null;
  const basis = value.basis === 'cash' ? 'cash' as const : undefined;
  if (value.account !== undefined && !hasRef(value.account)) return null;
  if (value.vendor !== undefined && !hasRef(value.vendor)) return null;
  let labels = '';
  if (value.labels !== undefined && value.labels !== '') {
    if (typeof value.labels !== 'string' || value.labels.length > MAX_PART_LABELS) return null;
    try { labels = formatLabelExpression(parseLabelExpression(value.labels)); } catch { return null; }
  }
  return {
    id: value.id, kind: 'report', report: value.report, period, compare, labels,
    ...(basis ? { basis } : {}), ...(typeof value.account === 'string' ? { account: value.account } : {}),
    ...(typeof value.vendor === 'string' ? { vendor: value.vendor } : {}),
    ...(listensTo.length ? { listensTo } : {}), ...(dependsOn.length ? { dependsOn } : {}),
  };
}

/** What a report cannot do for this brick, with the reason; null when it can do all that was asked. */
export function brickProblem(brick: RecipeBrick, context?: RecipeContext): BrickProblem | null {
  if (brick.kind !== 'report') return null;
  const report = brick.report && Object.hasOwn(OWN_PAGE_REPORTS, brick.report) ? OWN_PAGE_REPORTS[brick.report] : undefined;
  if (!report) return { reason: 'unknown-report', report: brick.report };
  if (brick.compare && brick.compare !== 'none' && !report.compare) return { reason: 'compare-not-supported', report: brick.report };
  if (brick.labels && brick.labels !== '' && !report.labels) return { reason: 'labels-not-supported', report: brick.report };
  if (brick.basis === 'cash' && !report.cash) return { reason: 'basis-not-supported', report: brick.report };
  if (brick.account && (!brick.report || !ACCOUNT_ROW_REPORTS.includes(brick.report))) return { reason: 'account-not-supported', report: brick.report };
  if (brick.account && context?.accountIds && !context.accountIds.includes(brick.account)) return { reason: 'account-unknown', report: brick.report };
  if (brick.vendor && (!brick.report || !VENDOR_ROW_REPORTS.includes(brick.report))) return { reason: 'vendor-not-supported', report: brick.report };
  if (brick.vendor && context?.vendorIds && !context.vendorIds.includes(brick.vendor)) return { reason: 'vendor-unknown', report: brick.report };
  return null;
}

/** Check a whole recipe: ids, limits, known bricks, known choices and what depends on what (no circle, no depth over 8). */
export function checkRecipe(value: unknown, context?: RecipeContext): PageRecipe | null {
  if (!isObject(value) || !sameKeys(value, PAGE_KEYS)) return null;
  if (value.version !== undefined && value.version !== RECIPE_VERSION && value.version !== RECIPE_VERSION_WITH_CHOICE_SETS) return null;
  if (typeof value.id !== 'string' || value.id.length > MAX_PAGE_ID || !/^[a-zA-Z0-9:_-]+$/.test(value.id)) return null;
  if (!safeText(value.name, MAX_PAGE_NAME)) return null;
  const layer = value.layer === undefined ? 'person' : value.layer;
  if (typeof layer !== 'string' || !(RECIPE_LAYERS as readonly string[]).includes(layer)) return null;
  const rawChoices = value.choices === undefined ? [] : value.choices;
  if (!Array.isArray(rawChoices) || rawChoices.length > MAX_PAGE_CHOICES) return null;
  if (!Array.isArray(value.bricks) || !value.bricks.length || value.bricks.length > MAX_PAGE_PARTS) return null;
  const choices: RecipeChoice[] = [];
  for (const raw of rawChoices) { const c = checkChoice(raw, context); if (!c || choices.some(x => x.id === c.id)) return null; choices.push(c); }
  const bricks: RecipeBrick[] = [];
  for (const raw of value.bricks) {
    const b = checkBrick(raw);
    if (!b || bricks.some(x => x.id === b.id)) return null;
    if (context?.accountIds && b.account && !context.accountIds.includes(b.account)) return null;
    if (context?.vendorIds && b.vendor && !context.vendorIds.includes(b.vendor)) return null;
    if (b.labels && context?.labelFilterValid && !context.labelFilterValid(b.labels)) return null;
    bricks.push(b);
  }
  const version: RecipeVersion = choices.some(c => c.sets !== undefined) ? RECIPE_VERSION_WITH_CHOICE_SETS : RECIPE_VERSION;
  if (value.version !== undefined && value.version !== version) return null;
  const ids = new Set([...choices.map(c => c.id), ...bricks.map(b => b.id)]);
  const choiceIds = new Set(choices.map(c => c.id)), brickIds = new Set(bricks.map(b => b.id));
  for (const b of bricks) {
    for (const name of b.listensTo ?? []) if (!choiceIds.has(name)) return null;
    for (const name of b.dependsOn ?? []) if (!ids.has(name) || name === b.id) return null;
  }
  // what depends on what: bricks may depend on bricks; a circle or a chain deeper than 8 is refused
  const graph = new Map(bricks.map(b => [b.id, (b.dependsOn ?? []).filter(id => brickIds.has(id))]));
  const depth = (id: string, trail: Set<string>, limit: number): number => {
    if (trail.has(id) || limit <= 0) return Infinity;
    const next = graph.get(id) ?? [];
    if (!next.length) return 1;
    const seen = new Set(trail).add(id);
    return 1 + Math.max(...next.map(n => depth(n, seen, limit - 1)));
  };
  for (const b of bricks) if (depth(b.id, new Set(), MAX_DEPENDENCY_DEPTH) > MAX_DEPENDENCY_DEPTH) return null;
  const recipe: PageRecipe = { version, id: value.id, name: value.name.trim(), layer: layer as RecipeLayer, bricks, choices };
  if (JSON.stringify(recipe).length > MAX_STORED) return null;
  return recipe;
}

/** A stable id for a page that was saved before pages had ids: the same name gives the same id. */
export function pageIdFor(name: string): string {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < name.length; i++) { const c = name.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = ((b << 5) + b + c) >>> 0; }
  return `legacy-${a.toString(36)}-${b.toString(36)}`;
}

let nextPageId = 0;
/** A fresh id for a new page: it does not come from the name, so a freed name can be used again. */
export function newPageId(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  let id: string;
  do {
    nextPageId += 1;
    id = `page-${Date.now().toString(36)}-${nextPageId.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  } while (used.has(id));
  return id;
}

/** Read an old (version 1) page into the current form. The figures, order and link stay the same. */
export function recipeFromOwnPage(page: OwnPage, id: string = pageIdFor(page.name)): PageRecipe {
  return {
    version: RECIPE_VERSION, id, name: page.name.trim(), layer: 'person', choices: [],
    bricks: page.parts.map((p, i) => ({
      id: `r${i + 1}`, kind: 'report', report: p.report, period: p.period, compare: p.compare, labels: p.labels,
    })),
  };
}

/** A recipe as the older API sees it: name and parts, in the same order. */
export function recipeToOwnPage(recipe: PageRecipe): OwnPage {
  return {
    name: recipe.name,
    parts: recipe.bricks.flatMap((b): OwnPagePart[] => (b.kind === 'report' && b.report && b.period ? [{
      report: b.report, period: b.period, compare: b.compare ?? 'none', labels: b.labels ?? '',
    }] : [])),
  };
}

const newerName = (item: unknown): string => (isObject(item) && typeof item.name === 'string' ? item.name.trim() : '');

/** Read stored text: old pages, current pages, and newer pages kept as they are. Damaged current rows are left out. */
export function parseRecipeStore(raw: string | null): RecipeStore {
  try {
    const parsed = JSON.parse(raw || 'null') as unknown;
    if (!isObject(parsed) || !Array.isArray(parsed.pages)) return { recipes: [], newer: [] };
    const version = parsed.version;
    if (typeof version !== 'number' || version < LEGACY_RECIPE_VERSION) return { recipes: [], newer: [] };
    const recipes: PageRecipe[] = [];
    const newer: RecipeStore['newer'] = [];
    const order: StoreOrder[] = [];
    const names = new Set<string>();
    const ids = new Set<string>();
    const addNewer = (item: unknown) => { order.push({ newerIndex: newer.length }); newer.push({ name: newerName(item), raw: item }); };
    if (version === LEGACY_RECIPE_VERSION) {
      for (const item of parsed.pages) {
        if (recipes.length >= MAX_OWN_PAGES) continue;
        const old = legacyPage(item);
        if (!old) continue;
        const recipe = recipeFromOwnPage(old);
        const lower = recipe.name.toLowerCase();
        if (names.has(lower) || ids.has(recipe.id)) continue;
        names.add(lower); ids.add(recipe.id); recipes.push(recipe); order.push({ recipeId: recipe.id });
      }
      return { recipes, newer, order };
    }
    const futureOuter = version > RECIPE_VERSION;
    for (const item of parsed.pages) {
      const itemVersion = isObject(item) ? item.version : undefined;
      // version 3 is this program's own page with `sets` choices; version 2 stays for pages without them
      const ourItem = isObject(item) && (futureOuter ? itemVersion === RECIPE_VERSION : (itemVersion === undefined || itemVersion === RECIPE_VERSION || itemVersion === RECIPE_VERSION_WITH_CHOICE_SETS));
      if (!ourItem) {
        if (futureOuter || (isObject(item) && typeof itemVersion === 'number' && itemVersion > RECIPE_VERSION_WITH_CHOICE_SETS)) addNewer(item);
        continue;
      }
      if (recipes.length >= MAX_OWN_PAGES) {
        if (futureOuter) addNewer(item);
        continue;
      }
      const recipe = checkRecipe(item);
      if (!recipe) {
        if (futureOuter) addNewer(item);
        continue;
      }
      const lower = recipe.name.toLowerCase();
      if (names.has(lower) || ids.has(recipe.id)) {
        if (futureOuter) addNewer(item);
        continue;
      }
      names.add(lower); ids.add(recipe.id); recipes.push(recipe); order.push({ recipeId: recipe.id });
    }
    const store: RecipeStore = { recipes, newer, order };
    if (version >= RECIPE_VERSION) store.outer = { ...parsed };
    return store;
  } catch { return { recipes: [], newer: [] }; }
}

const sealBrick = (b: RecipeBrick): Record<string, unknown> => ({
  id: b.id,
  ...(b.kind !== 'report' ? { kind: b.kind } : {}),
  ...(b.kind === 'report' ? {
    report: b.report, period: b.period, ...(b.compare && b.compare !== 'none' ? { compare: b.compare } : {}),
    ...(b.labels ? { labels: b.labels } : {}),
    ...(b.basis === 'cash' ? { basis: 'cash' } : {}), ...(b.account ? { account: b.account } : {}),
    ...(b.vendor ? { vendor: b.vendor } : {}),
  } : {}),
  ...(b.listensTo?.length ? { listensTo: b.listensTo } : {}),
  ...(b.dependsOn?.length ? { dependsOn: b.dependsOn } : {}),
});

const sealRecipe = (recipe: PageRecipe, withVersion = false): Record<string, unknown> => ({
  ...(recipe.version === RECIPE_VERSION_WITH_CHOICE_SETS ? { version: RECIPE_VERSION_WITH_CHOICE_SETS }
    : withVersion ? { version: RECIPE_VERSION } : {}),
  id: recipe.id, name: recipe.name,
  ...(recipe.layer !== 'person' ? { layer: recipe.layer } : {}),
  bricks: recipe.bricks.map(sealBrick),
  ...(recipe.choices.length ? { choices: recipe.choices.map(c => ({
    id: c.id, name: c.name, ...(c.sets === 'label' ? {} : { values: c.values }), value: c.value,
    ...(c.sets ? { sets: c.sets } : {}), ...(c.label ? { label: c.label } : {}),
  })) } : {}),
});

/** The stored text of the list: compact current recipes and newer pages untouched, byte for byte, with outer fields. */
export function serializeRecipeStore(store: Pick<RecipeStore, 'recipes' | 'newer'> & Partial<Pick<RecipeStore, 'outer' | 'order'>>): string {
  const outer: Record<string, unknown> = store.outer && typeof store.outer.version === 'number' && store.outer.version >= RECIPE_VERSION ? { ...store.outer } : { version: RECIPE_VERSION };
  if (typeof outer.version !== 'number') outer.version = RECIPE_VERSION;
  const futureOuter = (outer.version as number) > RECIPE_VERSION;
  const recipes = store.recipes.map(r => sealRecipe(r, futureOuter));
  const byId = new Map(recipes.map(r => [String(r.id), r]));
  const pages: unknown[] = [];
  const usedRecipe = new Set<string>();
  const usedNewer = new Set<number>();
  if (store.order) {
    for (const entry of store.order) {
      if ('recipeId' in entry) {
        const r = byId.get(entry.recipeId);
        if (r && !usedRecipe.has(entry.recipeId)) { pages.push(r); usedRecipe.add(entry.recipeId); }
      } else {
        const n = store.newer[entry.newerIndex];
        if (n !== undefined && !usedNewer.has(entry.newerIndex)) { pages.push(n.raw); usedNewer.add(entry.newerIndex); }
      }
    }
  }
  for (const r of recipes) if (!usedRecipe.has(String(r.id))) pages.push(r);
  store.newer.forEach((n, i) => { if (!usedNewer.has(i)) pages.push(n.raw); });
  outer.pages = pages;
  return JSON.stringify(outer);
}

export type RecipeProblem = OwnPageProblem | 'invalid';
/** The stored text with this recipe in it (in the place of `replaces`, if named), or why it cannot be kept. */
export function withRecipe(raw: string | null, recipe: PageRecipe, replaces?: string, context?: RecipeContext): { text: string; store: RecipeStore } | { problem: RecipeProblem } {
  const store = parseRecipeStore(raw);
  const checked = checkRecipe(recipe, context);
  if (!checked) return { problem: 'invalid' };
  const replaced = replaces === undefined ? undefined : store.recipes.find(r => r.id === replaces || r.name === replaces);
  if (replaces !== undefined && !replaced) return { problem: 'invalid' };
  if (store.recipes.some(r => r.id !== replaced?.id && r.id === checked.id)) return { problem: 'duplicate' };
  if (store.recipes.some(r => r.id !== replaced?.id && r.name.toLowerCase() === checked.name.toLowerCase()) || store.newer.some(n => n.name && n.name.toLowerCase() === checked.name.toLowerCase())) return { problem: 'duplicate' };
  const recipes = replaced ? store.recipes.map(r => (r.id === replaced.id ? checked : r)) : [...store.recipes, checked];
  if (recipes.length > MAX_OWN_PAGES) return { problem: 'full' };
  const order = store.order ? store.order.map(e => ('recipeId' in e && replaced && e.recipeId === replaced.id ? { recipeId: checked.id } : e)) : undefined;
  if (order && !replaced) order.push({ recipeId: checked.id });
  const nextStore: RecipeStore = { recipes, newer: store.newer, ...(store.outer ? { outer: store.outer } : {}), ...(order ? { order } : {}) };
  const text = serializeRecipeStore(nextStore);
  // a change that makes the stored text smaller is always allowed, even when it was already over the limit
  if (text.length > MAX_STORED && (raw === null || text.length >= raw.length)) return { problem: 'full' };
  return { text, store: nextStore };
}

/** The stored text without this page, and the page with its place, or why it cannot be kept. */
export function removeRecipe(raw: string | null, target: string): { text: string; store: RecipeStore; recipe: PageRecipe; index: number } | { problem: RecipeProblem } {
  const store = parseRecipeStore(raw);
  const index = store.recipes.findIndex(r => r.id === target || r.name === target);
  if (index < 0) return { problem: 'invalid' };
  const recipe = store.recipes[index];
  const recipes = store.recipes.filter((_, i) => i !== index);
  const order = store.order ? store.order.filter(e => !('recipeId' in e && e.recipeId === recipe.id)) : undefined;
  const nextStore: RecipeStore = { recipes, newer: store.newer, ...(store.outer ? { outer: store.outer } : {}), ...(order ? { order } : {}) };
  const text = serializeRecipeStore(nextStore);
  // removing a page makes the list smaller, so it is allowed even when what is left is still over the limit
  if (text.length > MAX_STORED && (raw === null || text.length >= raw.length)) return { problem: 'full' };
  return { text, store: nextStore, recipe, index };
}

/** Put a removed page back at its place in the current list, keeping every page saved after it was removed. */
export function restoreRecipe(raw: string | null, recipe: PageRecipe, index: number, context?: RecipeContext): { text: string; store: RecipeStore } | { problem: RecipeProblem } {
  const store = parseRecipeStore(raw);
  const checked = checkRecipe(recipe, context);
  if (!checked) return { problem: 'invalid' };
  if (store.recipes.some(r => r.id === checked.id || r.name.toLowerCase() === checked.name.toLowerCase())) return { problem: 'duplicate' };
  if (store.newer.some(n => n.name && n.name.toLowerCase() === checked.name.toLowerCase())) return { problem: 'duplicate' };
  if (store.recipes.length + 1 > MAX_OWN_PAGES) return { problem: 'full' };
  const at = Math.max(0, Math.min(index, store.recipes.length));
  const recipes = [...store.recipes.slice(0, at), checked, ...store.recipes.slice(at)];
  let order: StoreOrder[] | undefined;
  if (store.order) {
    order = [...store.order];
    const nextId = store.recipes[at]?.id;
    const before = nextId === undefined ? -1 : order.findIndex(e => 'recipeId' in e && e.recipeId === nextId);
    if (before >= 0) order.splice(before, 0, { recipeId: checked.id });
    else {
      let last = -1;
      order.forEach((e, i) => { if ('recipeId' in e) last = i; });
      if (last >= 0) order.splice(last + 1, 0, { recipeId: checked.id });
      else order.unshift({ recipeId: checked.id });
    }
  }
  const nextStore: RecipeStore = { recipes, newer: store.newer, ...(store.outer ? { outer: store.outer } : {}), ...(order ? { order } : {}) };
  const text = serializeRecipeStore(nextStore);
  if (text.length > MAX_STORED && (raw === null || text.length >= raw.length)) return { problem: 'full' };
  return { text, store: nextStore };
}

/** The value of a choice now: the person's pick when it is allowed, else the stored one. */
export function pickedChoiceValue(choice: RecipeChoice, picks: Readonly<Record<string, string>> = {}): string {
  const picked = picks[choice.id];
  if (choice.sets === 'label') return picked !== undefined ? picked : choice.value;
  return picked !== undefined && choice.values.includes(picked) ? picked : choice.value;
}

/** The values of one label, read from the books' label nodes; a renamed value keeps its id. */
export function labelChoiceValues(
  label: string,
  dimensions: ReadonlyArray<{ id: string }>,
  nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string; status?: string }>,
): { labelExists: boolean; values: Array<{ id: string; name: string }> } {
  const labelExists = dimensions.some(dimension => dimension.id === label);
  const seen = new Set<string>();
  const values = nodes
    .filter(node => node.dimensionId === label && node.status !== 'archived' && !seen.has(node.id) && seen.add(node.id))
    .map(node => ({ id: node.id, name: node.description || node.id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { labelExists, values };
}

/** Why a label choice cannot show its value on this page; null when it can. An unknown or deleted label never means "all". */
export function labelChoiceProblem(
  choice: RecipeChoice,
  dimensions: ReadonlyArray<{ id: string }>,
  nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string; status?: string }>,
  picks: Readonly<Record<string, string>> = {},
): 'unknown-label' | 'missing-value' | null {
  if (choice.sets !== 'label' || !choice.label) return null;
  const { labelExists, values } = labelChoiceValues(choice.label, dimensions, nodes);
  if (!labelExists) return 'unknown-label';
  const value = pickedChoiceValue(choice, picks);
  if (value !== LABEL_ALL_VALUE && !values.some(item => item.id === value)) return 'missing-value';
  return null;
}

/** Add a label choice to a brick's own labels, keeping both conditions. Null when the choice is outside the brick's own clause. */
function applyLabelChoice(labels: string, labelId: string, value: string): { labels: string } | null {
  if (value === LABEL_ALL_VALUE) return { labels };
  const clauses = labels ? [...parseLabelExpression(labels).clauses] : [];
  const at = clauses.findIndex(clause => clause.dimensionId === labelId);
  if (at < 0) {
    clauses.push({ dimensionId: labelId, values: [value] });
  } else {
    const existing = clauses[at];
    if (existing.exclude) {
      // the brick excludes some values: the chosen value must not be one of them; the include clause keeps both true
      if (existing.values.includes(value)) return null;
      clauses[at] = { dimensionId: labelId, values: [value] };
    } else if (existing.beneath) {
      // a beneath clause includes only the values named and their descendants; only the same named value is certain here
      if (!existing.values.includes(value)) return null;
      clauses[at] = { dimensionId: labelId, values: [value] };
    } else {
      if (!existing.values.includes(value)) return null;
      clauses[at] = { dimensionId: labelId, values: [value] };
    }
  }
  return { labels: formatLabelExpression({ clauses }) };
}

/** True when a label choice asks for a value the brick's own label clause does not include. */
export function choiceLabelConflict(brick: RecipeBrick, choices: readonly RecipeChoice[], picks: Readonly<Record<string, string>> = {}): boolean {
  if (brick.kind !== 'report' || !brick.report || !brick.period) return false;
  let labels = brick.labels ?? '';
  for (const id of brick.listensTo ?? []) {
    const choice = choices.find(c => c.id === id);
    if (!choice || choice.sets !== 'label' || !choice.label) continue;
    const next = applyLabelChoice(labels, choice.label, pickedChoiceValue(choice, picks));
    if (!next) return true;
    labels = next.labels;
  }
  return false;
}

/**
 * What one report brick asks for once the person's picks are applied: its own period, comparison and labels, with each
 * choice it listens to changing what that choice sets. A label choice narrows the brick's own labels, never widens
 * them; when the choice is outside the brick's own label clause this returns null and the page says so.
 */
export function brickPartWithChoices(brick: RecipeBrick, choices: readonly RecipeChoice[], picks: Readonly<Record<string, string>> = {}): OwnPagePart | null {
  if (brick.kind !== 'report' || !brick.report || !brick.period) return null;
  let period = brick.period;
  let compare: CompareMode = brick.compare ?? 'none';
  let labels = brick.labels ?? '';
  for (const id of brick.listensTo ?? []) {
    const choice = choices.find(c => c.id === id);
    if (!choice) continue;
    const value = pickedChoiceValue(choice, picks);
    if (choice.sets === 'label' && choice.label) {
      const next = applyLabelChoice(labels, choice.label, value);
      if (!next) return null;
      labels = next.labels;
    } else if (choice.sets === 'period') period = value as MovingPeriod;
    else if (choice.sets === 'compare') compare = value as CompareMode;
  }
  return {
    report: brick.report, period, compare, labels,
    ...(brick.basis === 'cash' ? { basis: 'cash' } : {}),
    ...(brick.account ? { account: brick.account } : {}),
    ...(brick.vendor ? { vendor: brick.vendor } : {}),
  };
}

/** The accounts in a figure: the account itself and every account under it in the chart. */
export function accountFamily(accounts: ReadonlyArray<{ id: string; parentId?: string }>, accountId: string): string[] {
  const children = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    children.set(account.parentId, [...(children.get(account.parentId) ?? []), account.id]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const child of children.get(id) ?? []) visit(child);
  };
  visit(accountId);
  return out;
}

export interface EntryPeriod { startDate?: string; endDate: string }
export interface OwnPageEntryRequest { path: string; period: EntryPeriod; accountId: string; which: 'now' | 'earlier' }

function entriesPath(part: OwnPagePart, accountId: string, dates: EntryPeriod, workspaceId: string): string {
  const report = OWN_PAGE_REPORTS[part.report];
  const query = new URLSearchParams({ workspaceId, accountId });
  if (report?.dates === 'period' && dates.startDate) { query.set('startDate', dates.startDate); query.set('endDate', dates.endDate); }
  else query.set('endDate', dates.endDate);
  if (part.basis === 'cash' && report?.cash) query.set('basis', 'cash');
  if (part.labels) query.set('labels', part.labels);
  return `/api/v1/reports/registry/general-ledger?${query}`;
}

/** The existing general-ledger request for the entries behind one account figure of this part, with its dates and labels. */
export function entriesRequest(part: OwnPagePart, accountId: string, workspaceId: string, today: string, fiscalStart = 1): { path: string; period: EntryPeriod } {
  const report = OWN_PAGE_REPORTS[part.report];
  const full = ownPagePeriod(part.period, today, fiscalStart);
  const period: EntryPeriod = report?.dates === 'period' ? { startDate: full.startDate, endDate: full.endDate } : { endDate: full.endDate };
  return { path: entriesPath(part, accountId, period, workspaceId), period };
}

/** The entries behind a figure: every account in its family, now and (with a comparison) in the earlier period. */
export function entriesRequests(part: OwnPagePart, accountIds: readonly string[], workspaceId: string, today: string, fiscalStart = 1): OwnPageEntryRequest[] {
  const report = OWN_PAGE_REPORTS[part.report];
  const full = ownPagePeriod(part.period, today, fiscalStart);
  const now: EntryPeriod = report?.dates === 'period' ? { startDate: full.startDate, endDate: full.endDate } : { endDate: full.endDate };
  const periods: Array<{ which: 'now' | 'earlier'; period: EntryPeriod }> = [{ which: 'now', period: now }];
  if (report?.compare && part.compare !== 'none') {
    const before = getComparePeriod(full.startDate, full.endDate, part.compare);
    if (before) periods.push({ which: 'earlier', period: report.dates === 'period' ? { startDate: before.startDate, endDate: before.endDate } : { endDate: before.endDate } });
  }
  return accountIds.flatMap(accountId => periods.map(({ which, period }) => ({
    path: entriesPath(part, accountId, period, workspaceId), period, accountId, which,
  })));
}

/** A page with one brick that cannot be shown: the brick stays, the reason stays with it. */
export function recipeProblems(recipe: PageRecipe, context?: RecipeContext): { brick: RecipeBrick; problem: BrickProblem }[] {
  return recipe.bricks.flatMap(brick => { const problem = brickProblem(brick, context); return problem ? [{ brick, problem }] : []; });
}

/** The old page form with the choices as they are on screen, so a link carries the chosen house in its labels. */
export function linkedOwnPage(recipe: PageRecipe, picks: Readonly<Record<string, string>> = {}): OwnPage {
  const parts = recipe.bricks.flatMap((brick): OwnPagePart[] => {
    const part = brickPartWithChoices(brick, recipe.choices, picks);
    return part ? [part] : [];
  });
  return { name: recipe.name, parts };
}

// --- as a link: `books=<id>&page=<name>&part=<report>~<period>~<comparison>~<labels>`, one `part` for each report

const PAGE_KEYS_URL = ['books', 'page', 'part'] as const;
const periodText = (period: OwnPagePart['period']) => (typeof period === 'string' ? period : `${period.startDate}_${period.endDate}`);

export function ownPageLink(page: OwnPage, books: string, href: string): string {
  const url = new URL(href);
  url.search = new URLSearchParams([
    ['report', 'my-pages'], ['books', books], ['page', page.name],
    ...page.parts.map(p => ['part', [p.report, periodText(p.period), p.compare, ...(p.labels ? [p.labels] : [])].join('~')]),
  ]).toString();
  url.hash = 'reports';
  return url.toString();
}

/** The page a link describes; null when there is none, `'invalid'` when a part of it cannot be read. */
export function ownPageFromLink(search: string): { books: string; page: OwnPage } | 'invalid' | null {
  const params = new URLSearchParams(search);
  const parts = params.getAll('part');
  if (!params.has('page') || !parts.length) return null;
  const page = legacyPage({
    name: params.get('page'),
    parts: parts.map(text => {
      const [report, period = '', compare, ...labels] = text.split('~');
      const [startDate, endDate] = period.split('_');
      return { report, period: endDate ? { startDate, endDate } : period, compare, labels: labels.join('~') };
    }),
  });
  const books = params.get('books') ?? '';
  return page && books ? { books, page } : 'invalid';
}

/** The link read into the current recipe form; `'invalid'` as above, `null` when there is no page in the address. */
export function recipeFromLink(search: string): { books: string; recipe: PageRecipe } | 'invalid' | null {
  const read = ownPageFromLink(search);
  if (!read || read === 'invalid') return read;
  return { books: read.books, recipe: recipeFromOwnPage(read.page) };
}

/** The address without the page in it. */
export function withoutOwnPage(href: string): string {
  const url = new URL(href);
  for (const key of PAGE_KEYS_URL) url.searchParams.delete(key);
  return url.toString();
}

// --- dates

/** The dates a moving period stands for on `today` (the books' own day), by the books' fiscal year. */
export function ownPagePeriod(period: OwnPagePart['period'], today: string, fiscalStart = 1): ReportPeriod {
  if (typeof period !== 'string') return period;
  const monthStart = `${today.slice(0, 7)}-01`;
  const endOfMonth = addDaysYMD(addToDateISO(monthStart, { months: 1 }), -1);
  const quarter = () => { const q = getFiscalQuarter(today, fiscalStart); return { startDate: q.startDate, endDate: q.endDate }; };
  const year = () => getReportPeriod('year', getFiscalYearBounds(today, fiscalStart).fiscalYear, 0, 0, fiscalStart);
  switch (period) {
    case 'this-month': return { startDate: monthStart, endDate: endOfMonth };
    case 'last-month': return getComparePeriod(monthStart, endOfMonth, 'previous')!;
    case 'this-quarter': return quarter();
    case 'last-quarter': { const q = quarter(); return getComparePeriod(q.startDate, q.endDate, 'previous')!; }
    case 'this-year': return year();
    case 'last-year': { const y = year(); return getComparePeriod(y.startDate, y.endDate, 'previous')!; }
    case 'last-12-months': return { startDate: addToDateISO(monthStart, { months: -11 }), endDate: endOfMonth };
  }
}

/** What one part asks the server: the report now and, with a comparison, the same report then. */
export function partRequests(part: OwnPagePart, workspaceId: string, today: string, fiscalStart = 1): { now: string; earlier: string | null; period: ReportPeriod; comparePeriod: ReportPeriod | null } {
  const report = OWN_PAGE_REPORTS[part.report];
  const period = ownPagePeriod(part.period, today, fiscalStart);
  const comparePeriod = report?.compare ? getComparePeriod(period.startDate, period.endDate, part.compare) : null;
  const path = (dates: ReportPeriod) => {
    const query = new URLSearchParams({ workspaceId });
    if (report?.dates === 'period') { query.set('startDate', dates.startDate); query.set('endDate', dates.endDate); }
    // the balance sheet names its day `endDate`, the other reports of one day `asOfDate`
    else query.set(part.report === 'balance-sheet' ? 'endDate' : 'asOfDate', dates.endDate);
    if (part.basis === 'cash' && report?.cash) query.set('basis', 'cash');
    if (part.labels) query.set('labels', part.labels);
    return `/api/v1/reports/registry/${encodeURIComponent(part.report)}?${query}`;
  };
  return { now: path(period), earlier: comparePeriod ? path(comparePeriod) : null, period, comparePeriod };
}

// --- now beside then

const cellNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The shape of a report answer this module reads and gives back (holds the server's ReportOutput without importing it). */
export interface RecipeReportColumn { id: string; header: string; kind: string; align?: 'left' | 'right' }
export interface RecipeReportRow { id: string; cells: Record<string, string | number | null> }
export interface RecipeReportOutput {
  reportId: string; title: string; category: string; generatedAt: string; emptyMessage: string;
  columns: readonly RecipeReportColumn[]; rows: readonly RecipeReportRow[]; totals?: Record<string, string | number | null>;
}

/**
 * One report with, beside every amount, the amount then and the change. A row that is only in one of the two
 * (an account that was not used then, a customer who bought nothing now) stands there with nothing on the other side.
 */
export function compareOutputs<T extends RecipeReportOutput>(now: T, then: T, words: { before: (column: string) => string; change: (column: string) => string }, header: (column: T['columns'][number]) => string = c => c.header): T {
  const amounts = now.columns.filter(c => c.kind === 'money_cents').map(c => c.id);
  const beforeId = (id: string) => `${id}:before`;
  const changeId = (id: string) => `${id}:change`;
  const cells = (a: RecipeReportRow['cells'] | undefined, b: RecipeReportRow['cells'] | undefined): RecipeReportRow['cells'] => {
    const out: RecipeReportRow['cells'] = { ...(a ?? b) };
    for (const id of amounts) {
      // a row that is missing had no movement; an empty cell of a row that is there stays empty
      const x = a ? cellNumber(a[id]) : 0;
      const y = b ? cellNumber(b[id]) : 0;
      out[id] = x;
      out[beforeId(id)] = y;
      out[changeId(id)] = x === null && y === null ? null : (x ?? 0) - (y ?? 0);
    }
    if (!a) for (const c of now.columns) if (c.kind === 'integer') out[c.id] = 0;
    return out;
  };
  const thenRows = new Map(then.rows.map(row => [row.id, row]));
  const rows: RecipeReportRow[] = now.rows.map(row => ({ ...row, cells: cells(row.cells, thenRows.get(row.id)?.cells) }));
  // a row only the earlier report has goes after the row it followed there, so it stays in its own section
  let after = -1;
  for (const row of then.rows) {
    const at = rows.findIndex(r => r.id === row.id);
    if (at >= 0) { after = at; continue; }
    after += 1;
    rows.splice(after, 0, { ...row, drilldown: undefined, cells: cells(undefined, row.cells) } as RecipeReportRow);
  }
  return {
    ...now,
    columns: now.columns.flatMap(c => (c.kind !== 'money_cents' ? [c] : [
      c,
      { id: beforeId(c.id), header: words.before(header(c)), kind: c.kind, align: c.align },
      { id: changeId(c.id), header: words.change(header(c)), kind: c.kind, align: c.align },
    ])),
    rows,
    ...(now.totals || then.totals ? { totals: cells(now.totals ?? {}, then.totals ?? {}) } : {}),
  } as T;
}

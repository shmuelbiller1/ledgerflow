import type { Bill, ChartAccount, DimensionDefinition, DimensionNode } from '../types';

/** Drafting hints only, inside the existing record metadata; never posting instructions. */
export interface DocumentDefaults {
  accountId?: string;
  taxCodeId?: string;
  dimensions?: Record<string, string>;
}
const text = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 500) : '';
export function cleanDocumentDefaults(value: unknown): DocumentDefaults {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const dimensions = source.dimensions && typeof source.dimensions === 'object' && !Array.isArray(source.dimensions)
    ? Object.fromEntries(Object.entries(source.dimensions).filter(([key, value]) => key && key.length <= 100 && !['__proto__', 'constructor', 'prototype', 'category'].includes(key.toLowerCase()) && text(value)).map(([key, value]) => [key.toLowerCase(), text(value)])) : {};
  return {
    ...(text(source.accountId) ? { accountId: text(source.accountId) } : {}),
    ...(text(source.taxCodeId) ? { taxCodeId: text(source.taxCodeId) } : {}),
    ...(Object.keys(dimensions).length ? { dimensions } : {}),
  };
}
export function documentDefaultsOf(record?: { metadata?: Record<string, unknown>; defaultTaxCodeId?: string } | null): DocumentDefaults {
  const defaults = cleanDocumentDefaults(record?.metadata?.documentDefaults);
  return { ...defaults, ...(record?.defaultTaxCodeId ? { taxCodeId: record.defaultTaxCodeId } : {}) };
}
/** An item's tax default is its own `defaultTaxCodeId` field only: a tax code left in its metadata is never read. */
export function itemDocumentDefaultsOf(record?: { metadata?: Record<string, unknown>; defaultTaxCodeId?: string } | null): DocumentDefaults {
  const { taxCodeId: _metadataTax, ...defaults } = cleanDocumentDefaults(record?.metadata?.documentDefaults);
  return { ...defaults, ...(record?.defaultTaxCodeId ? { taxCodeId: record.defaultTaxCodeId } : {}) };
}
export function defaultsMetadata(metadata: Record<string, unknown> | undefined, defaults: DocumentDefaults): Record<string, unknown> {
  const { documentDefaults: _old, ...rest } = metadata || {};
  const clean = cleanDocumentDefaults(defaults);
  return { ...rest, ...(Object.keys(clean).length ? { documentDefaults: clean } : {}) };
}

/** Unknown axes/archived value IDs never fill; free text remains supported, as in LineLabels. */
export function availableDocumentDefaults(defaults: DocumentDefaults, axes: DimensionDefinition[], nodes: DimensionNode[]): DocumentDefaults {
  return { ...defaults, dimensions: Object.fromEntries(Object.entries(defaults.dimensions || {}).filter(([key, value]) =>
    axes.some(axis => axis.id.toLowerCase() === key && axis.id !== 'category') &&
    !nodes.some(node => node.dimensionId.toLowerCase() === key && node.id === value && node.status === 'archived'))) };
}

/** Existing values and explicitly edited empty fields win; account choices come from the caller's side. */
export function fillLineDefaults<L extends { accountId: string; dimensions?: Record<string, string> }>(line: L, defaults: DocumentDefaults, accounts: Pick<ChartAccount, 'id' | 'isArchived'>[], edited: ReadonlySet<string> = new Set()): L {
  const dimensions = { ...line.dimensions };
  for (const [key, value] of Object.entries(defaults.dimensions || {})) {
    if (!Object.hasOwn(dimensions, key) && !edited.has(`label:${key}`)) dimensions[key] = value;
  }
  return {
    ...line,
    ...(!line.accountId && !edited.has('account') && defaults.accountId && accounts.some(a => a.id === defaults.accountId && !a.isArchived) ? { accountId: defaults.accountId } : {}),
    ...(Object.keys(dimensions).length ? { dimensions } : {}),
  };
}

/** Three newest loaded, non-cancelled bills must agree, across ALL their lines. Not complete history. */
export function vendorHistoryDefaults(bills: Bill[], vendorId: string): DocumentDefaults | null {
  const recent = bills.filter(b => b.vendorId === vendorId && !['void', 'draft', 'cancelled', 'rejected'].includes(b.status))
    .sort((a, b) => (b.date || b.issueDate || '').localeCompare(a.date || a.issueDate || '') || b.id.localeCompare(a.id)).slice(0, 3);
  if (recent.length < 3 || recent.some(b => !b.splits?.length)) return null;
  const lines = recent.flatMap(b => b.splits!);
  const accountId = lines[0].accountId && lines.every(line => line.accountId === lines[0].accountId) ? lines[0].accountId : '';
  const dimensions = Object.fromEntries(Object.entries(lines[0].dimensions || {}).filter(([key, value]) => value && lines.every(line => line.dimensions?.[key] === value)));
  const defaults = cleanDocumentDefaults({ accountId, dimensions });
  return Object.keys(defaults).length ? defaults : null;
}

/** Days since 1970-01-01 for a YYYY-MM-DD date, by calendar arithmetic (no Date, so no time zone). */
const dayNumber = (iso: string | undefined) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return null;
  let y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  y -= mo <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
};

/** The YYYY-MM-DD date of a day number (the inverse of dayNumber). */
const dateOfDay = (days: number) => {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${String(y).padStart(4, '0')}-${two(m)}-${two(d)}`;
};

/**
 * I-23: how many days after its date a vendor's bills fall due, from their most recent bill (void,
 * draft, cancelled and rejected ones do not count). Null when there is no such bill, or its due date
 * is missing, before its date, or more than a year later (then the form keeps its own default).
 */
export function usualDueDaysForVendor(bills: ReadonlyArray<Pick<Bill, 'vendorId' | 'status' | 'date' | 'issueDate' | 'dueDate' | 'id'>>, vendorId: string): number | null {
  const latest = bills
    .filter(b => b.vendorId === vendorId && !['void', 'draft', 'cancelled', 'rejected'].includes(b.status) && dayNumber(b.date || b.issueDate) !== null && dayNumber(b.dueDate) !== null)
    .sort((a, b) => (b.date || b.issueDate || '').localeCompare(a.date || a.issueDate || '') || b.id.localeCompare(a.id))[0];
  if (!latest) return null;
  const days = dayNumber(latest.dueDate)! - dayNumber(latest.date || latest.issueDate)!;
  return Number.isInteger(days) && days >= 0 && days <= 366 ? days : null;
}

/** A YYYY-MM-DD date plus whole days, by the calendar (no time zone can move it). */
export function addCalendarDays(isoDate: string, days: number): string {
  const start = dayNumber(isoDate);
  return start === null ? isoDate : dateOfDay(start + days);
}

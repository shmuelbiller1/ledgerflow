import { assertGuestSession, guestRows, guestSession, SAMPLE_WORKSPACE_ID, writeGuestBatch } from './db/guestDatabase';
import { previewNumber } from './documentNumbers';
import type { NumberedDocument, NumberingScopeOption } from '../services/documentNumbers';
import { appHelpWords } from '../locales/areas/app-help';
import { BASE_LANGUAGE, isLanguage, localized, type Language } from '../locales/config';

const tables: Record<NumberedDocument, string> = {
  invoice: 'invoices',
  bill: 'bills',
  estimate: 'estimates',
  creditNote: 'creditNotes',
  vendorCredit: 'vendorCredits',
  payment: 'payments',
};

const hebrewPrefixes: Record<NumberedDocument, string> = {
  invoice: 'חש',
  bill: 'ספק',
  estimate: 'הצ',
  creditNote: 'זכ',
  vendorCredit: 'זס',
  payment: 'קב',
};

export interface GuestSeries {
  type: NumberedDocument;
  entityId?: string;
  language?: Language;
  prefix: string;
  nextNumber: number;
  padding: number;
  next: string;
  highestUsed: number;
}

function scope(workspaceId: string) {
  const session = guestSession();
  assertGuestSession(session);
  if (workspaceId !== SAMPLE_WORKSPACE_ID) throw new Error(appHelpWords.t('guestNumbering.onlySampleCompanyCanAllocate'));
  return session!;
}

function cleanScope(opt?: NumberingScopeOption): { entityId?: string; language?: Language } {
  const ent = typeof opt?.entityId === 'string' && opt.entityId.trim() ? opt.entityId.trim() : undefined;
  const lang = isLanguage(opt?.language) ? opt.language : undefined;
  return {
    ...(ent ? { entityId: ent } : {}),
    ...(lang ? { language: lang } : {}),
  };
}

function counterId(type: NumberedDocument, opt?: NumberingScopeOption): string {
  const clean = cleanScope(opt);
  if (!clean.entityId && !clean.language) return type;
  return `${type}${clean.entityId ? `__e_${encodeURIComponent(clean.entityId)}` : ''}${clean.language ? `__l_${clean.language}` : ''}`;
}

function defaultSamplePrefix(type: NumberedDocument, opt?: NumberingScopeOption): string {
  const clean = cleanScope(opt);
  if (!clean.entityId && !clean.language) return `SAMPLE-${type.toUpperCase()}-`;
  const code = localized({ en: `SAMPLE-${type.toUpperCase()}`, he: hebrewPrefixes[type] }, clean.language ?? BASE_LANGUAGE);
  if (!clean.entityId) return `${code}-`;
  const slug = clean.entityId.replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 8);
  return (slug ? `${code}-${slug}-` : `${code}-`).slice(0, 20);
}

function highest(type: NumberedDocument, prefix: string) {
  let used = 0;
  for (const row of guestRows(tables[type])) {
    const number = row.data.number;
    if (typeof number === 'string' && number.startsWith(prefix) && /^\d+$/.test(number.slice(prefix.length))) {
      used = Math.max(used, Number(number.slice(prefix.length)));
    }
  }
  return used;
}

export function readGuestSeries(workspaceId: string, type: NumberedDocument, opt?: NumberingScopeOption): GuestSeries {
  scope(workspaceId);
  const clean = cleanScope(opt);
  const id = counterId(type, clean);
  const counter = guestRows('sampleCounters').find(row => row.id === id)?.data;
  const prefix = String(counter?.prefix ?? defaultSamplePrefix(type, clean));
  const nextNumber = Number(counter?.next ?? 1);
  const padding = Number(counter?.padding ?? 4);
  return {
    type,
    ...(clean.entityId ? { entityId: clean.entityId } : {}),
    ...(clean.language ? { language: clean.language } : {}),
    prefix,
    nextNumber,
    padding,
    next: previewNumber(prefix, nextNumber, padding),
    highestUsed: highest(type, prefix),
  };
}

export function readGuestNumbering(workspaceId: string, opt?: NumberingScopeOption) {
  return (Object.keys(tables) as NumberedDocument[]).map(type => readGuestSeries(workspaceId, type, opt));
}

export function saveGuestNumbering(
  workspaceId: string,
  type: NumberedDocument,
  input: { prefix: string; nextNumber: number; padding: number; entityId?: string; language?: Language },
  opt?: NumberingScopeOption,
) {
  const session = scope(workspaceId);
  if (!Object.hasOwn(tables, type)) throw new Error(appHelpWords.t('guestNumbering.chooseDocumentType'));
  if (typeof input.prefix !== 'string' || input.prefix.length > 20 || Array.from(input.prefix).some(character => character.charCodeAt(0) < 32)) {
    throw new Error(appHelpWords.t('guestNumbering.enterPrefixUp20Characters'));
  }
  if (!Number.isSafeInteger(input.nextNumber) || input.nextNumber < 1 || input.nextNumber >= Number.MAX_SAFE_INTEGER || !Number.isInteger(input.padding) || input.padding < 1 || input.padding > 10) {
    throw new Error(appHelpWords.t('guestNumbering.enterPositiveNextNumber1'));
  }
  const clean = cleanScope(opt ?? { entityId: input.entityId, language: input.language });
  const used = highest(type, input.prefix);
  if (input.nextNumber <= used) throw new Error(appHelpWords.t('guestNumbering.numberAlreadyUsedStartHigher', { used: used + 1 }));
  writeGuestBatch([{
    op: 'set',
    table: 'sampleCounters',
    id: counterId(type, clean),
    data: {
      workspaceId,
      prefix: input.prefix,
      next: input.nextNumber,
      padding: input.padding,
      ...(clean.entityId ? { entityId: clean.entityId } : {}),
      ...(clean.language ? { language: clean.language } : {}),
    },
  }], session);
  return readGuestSeries(workspaceId, type, clean);
}

/** The number allocation would give now, without changing the sample company's counter. */
export function previewGuestNumber(workspaceId: string, type: NumberedDocument, opt?: NumberingScopeOption) {
  const series = readGuestSeries(workspaceId, type, opt);
  const next = Math.max(series.nextNumber, series.highestUsed + 1);
  if (!Number.isSafeInteger(next) || next < 1 || !Number.isSafeInteger(next + 1)) {
    throw new Error(appHelpWords.t('guestNumbering.sampleNumberingSeriesExhaustedChoose'));
  }
  return previewNumber(series.prefix, next, series.padding);
}

export function allocateGuestNumber(workspaceId: string, type: NumberedDocument, opt?: NumberingScopeOption) {
  const session = scope(workspaceId);
  const clean = cleanScope(opt);
  const series = readGuestSeries(workspaceId, type, clean);
  const next = Math.max(series.nextNumber, series.highestUsed + 1);
  if (!Number.isSafeInteger(next) || next < 1 || !Number.isSafeInteger(next + 1)) {
    throw new Error(appHelpWords.t('guestNumbering.sampleNumberingSeriesExhaustedChoose'));
  }
  writeGuestBatch([{
    op: 'set',
    table: 'sampleCounters',
    id: counterId(type, clean),
    data: {
      workspaceId,
      prefix: series.prefix,
      padding: series.padding,
      next: next + 1,
      ...(clean.entityId ? { entityId: clean.entityId } : {}),
      ...(clean.language ? { language: clean.language } : {}),
    },
  }], session);
  return previewNumber(series.prefix, next, series.padding);
}

/**
 * The filings each entity owes for a year (PLAN §10): for the books and for each entity (one label value or
 * several, ARCH-3), its facts (composed from every dimension, inherited from parents) are run through the
 * entity-period filing rules on every date in the year when a fact starts or ends, and on the year's last day. Each answer keeps the evidence trail: what is
 * due and why, what is blocked because a fact is only declared, and what is undecided because facts
 * conflict. Read-only. Pure.
 */
import { byCodeUnit } from '../codeUnitOrder';
import { composeFacts, type FactSources } from '../rules/facts';
import { evaluateRules, type Rule } from '../rules/rules';
import type { FilingEffect, TaxEffect } from '../rules/packs/shared';
import { filingPack } from '../rules/packs/filingPack';

export interface EntityFilings {
  /** 'books', a label key ('world:tx'), or several joined with '+' ('world:tx+entity:llc') */
  entity: string;
  due: Array<{ ruleId: string; form: string; frequency: FilingEffect['frequency']; due: string; because: string[]; source: string; status: string;
    /** ARCH-3: the dates in the year on which the rule applied (each date a fact started or ended, and the year end) */
    dates: string[] }>;
  blocked: Array<{ ruleId: string; form: string; unverified: string[] }>;
  undecided: Array<{ ruleId: string; form: string; conflicting: string[] }>;
}

const formOf = (r: Rule<TaxEffect>) => (r.effect.kind === 'filing' ? r.effect.form : r.name);

/** The label selection of an entity key: {} for the books, one or more `dimension:node` joined with '+'. */
export function entitySelection(entity: string): { dimensions: Record<string, string>; order: string[] } {
  if (entity === 'books') return { dimensions: {}, order: [] };
  const dimensions: Record<string, string> = {};
  const order: string[] = [];
  // F3: use '/' as the combination separator — a label id can never contain '/' (dimensions.ts:23),
  // so this cannot misread a single key, unlike split('+') which breaks on ids that contain '+'.
  for (const part of entity.split('/')) {
    const at = part.indexOf(':');
    if (at <= 0) continue;
    const dimension = part.slice(0, at);
    if (!(dimension in dimensions)) order.push(dimension);
    dimensions[dimension] = part.slice(at + 1);
  }
  return { dimensions, order };
}

/**
 * Calendar-day arithmetic without any UTC getters (A-231: no getUTC* outside tests).
 * All dates here are ISO midnight strings; dayNumber converts them to an integer count of
 * days since 1970-01-01 and back, so ±1 day is pure integer arithmetic.
 */
function dateToDayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  const y0 = y - 1;
  const leapYears = (y0 / 4) | 0 - (y0 / 100) | 0 + (y0 / 400) | 0;
  const dayOfYear = (y - 1970) * 365 + leapYears;
  const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const isLeap = (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 1 : 0;
  let days = dayOfYear;
  for (let i = 0; i < m - 1; i++) days += monthDays[i];
  days += isLeap && m > 2 ? 1 : 0;
  return days + d - 1;
}

function dayNumberToDate(days: number): string {
  let y = 1970;
  let accumulated = 0;
  while (true) {
    const yDays = 365 + ((y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 1 : 0);
    if (accumulated + yDays > days) break;
    accumulated += yDays;
    y++;
  }
  const doy = days - accumulated;
  const isLeap = (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0));
  const monthDays = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let m = 0;
  while (m < 12 && doy >= monthDays[m]) {
    doy -= monthDays[m];
    m++;
  }
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(doy + 1).padStart(2, '0')}`;
}

function prevDay(iso: string): string { return dayNumberToDate(dateToDayNumber(iso) - 1); }
function nextDay(iso: string): string { return dayNumberToDate(dateToDayNumber(iso) + 1); }

/**
 * ARCH-3: the dates on which the facts can differ within the year: the year end, every fact's start date in
 * the year, and the day each fact ends (its last day in force). Evaluating on each of them sees every
 * distinct state of the facts during the year, not just the one on 31 December.
 */
export function factChangeDates(sources: FactSources, year: number): string[] {
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  // F1: evaluate on every edge of every distinct state of the facts during the year — not just the
  // year end and the fact change dates. Without the year start and the day before/after each change,
  // a fact that starts mid-year hides the state that preceded it (e.g. a US C-corp before an IL label
  // kicks in on 2026-06-01), so filings owed for Jan–May disappear.
  const dates = new Set<string>([first, last]);
  const all = [...(sources.books || []), ...Object.values(sources.labels || {}).flat()];
  for (const f of all) {
    if (f.validFrom && f.validFrom >= first && f.validFrom <= last) {
      const vf = f.validFrom.slice(0, 10);
      dates.add(vf);
      // the day before the fact starts is the last day of the previous state
      const prevStr = prevDay(vf);
      if (prevStr >= first) dates.add(prevStr);
    }
    if (f.validTo && f.validTo >= first && f.validTo <= last) {
      const vt = f.validTo.slice(0, 10);
      dates.add(vt);
      // the day after the fact ends is the first day of the next state
      const nextStr = nextDay(vt);
      if (nextStr <= last) dates.add(nextStr);
    }
  }
  return [...dates].sort(byCodeUnit);
}

export function entityFilings(sources: FactSources, entities: string[], year: number, rules: Array<Rule<TaxEffect>> = filingPack().rules): EntityFilings[] {
  const yearEnd = `${year}-12-31`;
  const dates = factChangeDates(sources, year);
  const filingRules = rules.filter(r => r.scope === 'entity-period' && r.effect.kind === 'filing');
  // F1: also examine filing rules' own validity dates — a rule active only during a middle
  // period of the year (e.g. validFrom 2026-06-01, validTo 2026-12-31) must be evaluated on
  // those boundary dates, not just on the fact change dates.
  for (const r of filingRules) {
    if (r.validFrom && r.validFrom >= `${year}-01-01` && r.validFrom <= `${year}-12-31`) {
      dates.push(r.validFrom.slice(0, 10));
    }
    if (r.validTo && r.validTo >= `${year}-01-01` && r.validTo <= `${year}-12-31`) {
      dates.push(r.validTo.slice(0, 10));
      // the day after the rule ends is the first day of the next state
      const vt = r.validTo.slice(0, 10);
      const nextStr = nextDay(vt);
      if (nextStr <= `${year}-12-31`) dates.push(nextStr);
    }
  }
  return ['books', ...entities].map(entity => {
    const { dimensions, order } = entitySelection(entity);
    const due = new Map<string, EntityFilings['due'][number]>();
    const blocked = new Map<string, EntityFilings['blocked'][number]>();
    const undecided = new Map<string, EntityFilings['undecided'][number]>();
    // the year end first, so the order of what is due at the year end is kept
    for (const date of [yearEnd, ...dates.filter(d => d !== yearEnd)]) {
      const facts = composeFacts(sources, dimensions, order, date);
      const o = evaluateRules(filingRules, facts, { date, scope: 'entity-period' });
      for (const { rule, because } of o.applied) {
        const seen = due.get(rule.id);
        if (seen) { seen.dates.push(date); continue; }
        const e = rule.effect as FilingEffect;
        due.set(rule.id, { ruleId: rule.id, form: e.form, frequency: e.frequency, due: e.due, because, source: rule.source.url, status: rule.status, dates: [date] });
      }
      for (const b of o.blocked) if (!blocked.has(b.rule.id)) blocked.set(b.rule.id, { ruleId: b.rule.id, form: formOf(b.rule), unverified: b.unverified });
      for (const u of o.undecided) if (!undecided.has(u.rule.id)) undecided.set(u.rule.id, { ruleId: u.rule.id, form: formOf(u.rule), conflicting: u.conflicting });
    }
    for (const d of due.values()) d.dates.sort(byCodeUnit);
    // a rule that applied on some date is due; it is not also reported as blocked or undecided
    return {
      entity,
      due: [...due.values()],
      blocked: [...blocked.values()].filter(b => !due.has(b.ruleId)),
      undecided: [...undecided.values()].filter(u => !due.has(u.ruleId)),
    };
  });
}

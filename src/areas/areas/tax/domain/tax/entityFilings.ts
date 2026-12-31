/**
 * The filings each entity owes for a year (PLAN §10): for the books and for each entity (one label value or
 * several, ARCH-3), its facts (composed from every dimension, inherited from parents) are run through the
 * entity-period filing rules on every date in the year when a fact starts or ends, and on the year's last day. Each answer keeps the evidence trail: what is
 * due and why, what is blocked because a fact is only declared, and what is undecided because facts
 * conflict. Read-only. Pure.
 */
import { byCodeUnit } from '../../../../lib/codeUnitOrder';
import { addDaysYMD, civilDateParts } from '../../../../lib/calendarDate';
import { composeFacts, type FactSources } from '../../../../lib/rules/facts';
import { evaluateRules, type Rule } from '../../../../lib/rules/rules';
import type { FilingEffect, TaxEffect } from '../../../../lib/rules/packs/shared';
import { filingPack } from '../../../../lib/rules/packs/filingPack';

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

/** Normalize a date or ISO timestamp before comparing it with date-only year boundaries. */
function boundaryDateInYear(value: unknown, year: number): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(value.trim());
  if (!match) return null;
  const date = match[1];
  const parts = civilDateParts(date);
  if (parts?.year !== year || (value.trim().length > 10 && !Number.isFinite(Date.parse(value.trim())))) return null;
  return date;
}

/** The label selection of an entity key: {} for the books, one or more `dimension:node` joined with '+'. */
export function entitySelection(entity: string): { dimensions: Record<string, string>; order: string[] } {
  if (entity === 'books') return { dimensions: {}, order: [] };
  const dimensions: Record<string, string> = {};
  const order: string[] = [];
  for (const part of entity.split('+')) {
    const at = part.indexOf(':');
    if (at <= 0) continue;
    const dimension = part.slice(0, at);
    if (!(dimension in dimensions)) order.push(dimension);
    const encodedValue = part.slice(at + 1);
    try { dimensions[dimension] = decodeURIComponent(encodedValue); } catch { dimensions[dimension] = encodedValue; }
  }
  return { dimensions, order };
}

/**
 * ARCH-3: the dates on which the facts can differ within the year: the year end, every fact's start date in
 * the year, and the day each fact ends (its last day in force). Evaluating on each of them sees every
 * distinct state of the facts during the year, not just the one on 31 December.
 */
export function factChangeDates(sources: FactSources, year: number): string[] {
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  // F1: evaluate on every edge of every distinct state of the facts during the year — not just the
  // year end and the fact change dates. Without the day after each change, a fact that ends mid-year
  // hides the state that follows it (e.g. a US C-corp after an IL label ends on 2026-05-31), so
  // filings owed for Jun–Dec disappear.
  const dates = new Set<string>([first, last]);
  const all = [...(sources.books || []), ...Object.values(sources.labels || {}).flat()];
  for (const f of all) {
    const validFrom = boundaryDateInYear(f.validFrom, year);
    if (validFrom) dates.add(validFrom);
    const vt = boundaryDateInYear(f.validTo, year);
    if (vt) {
      dates.add(vt);
      // the day after the fact ends is the first day of the next state
      const nextStr = addDaysYMD(vt, 1);
      if (nextStr <= last) dates.add(nextStr);
    }
  }
  return [...dates].sort(byCodeUnit);
}

export function entityFilings(sources: FactSources, entities: string[], year: number, rules: Array<Rule<TaxEffect>> = filingPack().rules): EntityFilings[] {
  const yearEnd = `${year}-12-31`;
  const dates = new Set(factChangeDates(sources, year));
  const filingRules = rules.filter(r => r.scope === 'entity-period' && r.effect.kind === 'filing');
  // F1: also examine filing rules' own validity dates — a rule active only during a middle
  // period of the year (e.g. validFrom 2026-06-01, validTo 2026-12-31) must be evaluated on
  // those boundary dates, not just on the fact change dates.
  for (const r of filingRules) {
    const validFrom = boundaryDateInYear(r.validFrom, year);
    if (validFrom) dates.add(validFrom);
    const vt = boundaryDateInYear(r.validTo, year);
    if (vt) {
      dates.add(vt);
      // the day after the rule ends is the first day of the next state
      const nextStr = addDaysYMD(vt, 1);
      if (nextStr <= `${year}-12-31`) dates.add(nextStr);
    }
  }
  return ['books', ...entities].map(entity => {
    const { dimensions, order } = entitySelection(entity);
    const due = new Map<string, EntityFilings['due'][number]>();
    const blocked = new Map<string, EntityFilings['blocked'][number]>();
    const undecided = new Map<string, EntityFilings['undecided'][number]>();
    // Year end first preserves the ordering of currently due forms. Include the year start and all distinct boundaries.
    for (const date of [yearEnd, ...[...dates].filter(d => d !== yearEnd).sort(byCodeUnit)]) {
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

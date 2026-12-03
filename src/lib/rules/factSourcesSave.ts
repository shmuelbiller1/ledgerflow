/**
 * C-56: saving the facts of the books and of label values (`workspaces.factSources`, PLAN §10). The list is
 * replaced whole through the server command `savedlist.facts`; this file is the check and the stamping it
 * runs. Pure.
 *
 * Who verified a fact, and when, is never taken from the request. A fact asks to be verified with
 * `evidence.verify: true` (it must have evidence other than "declared"); the server then stamps the caller and
 * the workspace's day. A fact saved again unchanged keeps the stamp it had. Any other change to it (its value,
 * dates, kind of evidence or reference) drops the stamp, so an edited fact is declared again until someone
 * verifies it. A `verifiedBy` or `verifiedAt` sent by the browser is ignored.
 */
import type { Evidence, Fact, FactAttribute, FactSources } from './facts';

/** Every attribute the rules know (`FactAttribute`); the type check below keeps the two lists equal. */
export const FACT_ATTRIBUTES = [
  'legalForm', 'taxTreatment', 'exemptStatus', 'country', 'state', 'county', 'city', 'district', 'activity',
  'productCategory', 'accountingMethod', 'channel', 'paymentType', 'payeeResidence', 'buyerCountry',
  'buyerVatStatus', 'supplyKind', 'taxCollectedBySeller', 'schemeCategory', 'registration',
] as const satisfies readonly FactAttribute[];
// a FactAttribute missing from the list above fails to compile here
type MissingAttribute = Exclude<FactAttribute, (typeof FACT_ATTRIBUTES)[number]>;
const allAttributesListed: [MissingAttribute] extends [never] ? true : MissingAttribute = true;
void allAttributesListed;

const EVIDENCE_KINDS: ReadonlySet<string> = new Set(['declared', 'document', 'registration', 'authority']);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day: 2026-02-31 and 2026-13-01 have the shape but are no day, and would become a boundary. */
const isDay = (v: string) => { if (!YMD.test(v)) return false; const t = Date.parse(`${v}T00:00:00Z`); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v; };
/** `dimensionId:nodeId`, each an ID as the dimension commands accept it (1–120 characters, no slash, any script). */
const ID_PART = (part: string) => part.length >= 1 && part.length <= 120 && part === part.trim() && !part.includes('/') && !/\p{Cc}/u.test(part);
const isLabelKey = (key: string) => { const at = key.indexOf(':'); return at > 0 && ID_PART(key.slice(0, at)) && ID_PART(key.slice(at + 1)); };
export const MAX_FACTS_PER_HOLDER = 200;
export const MAX_FACT_LABELS = 500;

/** A fact as the browser sends it: `evidence.verify` asks the server to verify it now. */
type SentFact = Fact & { evidence?: Evidence & { verify?: unknown } };

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

function factProblem(raw: unknown, where: string): string | null {
  if (!isRecord(raw)) return `${where}: each fact is an object`;
  if (typeof raw.attribute !== 'string' || !(FACT_ATTRIBUTES as readonly string[]).includes(raw.attribute)) return `${where}: unknown attribute "${String(raw.attribute)}"`;
  if (!text(raw.value, 200)) return `${where}: ${String(raw.attribute)} needs a value (200 characters at most)`;
  for (const key of ['validFrom', 'validTo'] as const) {
    if (raw[key] !== undefined && raw[key] !== null && !(typeof raw[key] === 'string' && isDay(raw[key] as string))) return `${where}: ${key} is a date (YYYY-MM-DD)`;
  }
  if (typeof raw.validFrom === 'string' && typeof raw.validTo === 'string' && raw.validFrom > raw.validTo) return `${where}: validFrom is after validTo`;
  if (raw.evidence !== undefined && raw.evidence !== null) {
    if (!isRecord(raw.evidence) || typeof raw.evidence.kind !== 'string' || !EVIDENCE_KINDS.has(raw.evidence.kind)) return `${where}: evidence is declared, a document, a registration or an authority`;
    if (raw.evidence.ref !== undefined && raw.evidence.ref !== null && !text(raw.evidence.ref, 200)) return `${where}: the evidence reference is text (200 characters at most)`;
    if (raw.evidence.verify === true && raw.evidence.kind === 'declared') return `${where}: a declared fact cannot be verified; add the document, registration or authority that shows it`;
  }
  return null;
}

/** What is wrong with a sent `factSources`, in words; null when it can be saved. */
export function factSourcesProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'Send the facts as { books, labels }';
  const unknown = Object.keys(value).filter(k => k !== 'books' && k !== 'labels');
  if (unknown.length) return `Unknown part of the facts: ${unknown.join(', ')}`;
  const holders: Array<[string, unknown]> = [];
  if (value.books !== undefined && value.books !== null) holders.push(['the books', value.books]);
  if (value.labels !== undefined && value.labels !== null) {
    if (!isRecord(value.labels)) return 'labels is an object keyed dimension:value';
    const keys = Object.keys(value.labels);
    if (keys.length > MAX_FACT_LABELS) return `${MAX_FACT_LABELS} label values at most`;
    for (const key of keys) {
      if (!isLabelKey(key)) return `"${key}" is not a label value key (dimension:value)`;
      holders.push([key, value.labels[key]]);
    }
  }
  for (const [where, facts] of holders) {
    if (!Array.isArray(facts)) return `${where}: the facts are a list`;
    if (facts.length > MAX_FACTS_PER_HOLDER) return `${where}: ${MAX_FACTS_PER_HOLDER} facts at most`;
    for (const fact of facts) {
      const problem = factProblem(fact, where);
      if (problem) return problem;
    }
  }
  return null;
}

/** The parts of a fact that its verification vouches for: changing one of them asks for a new check. */
const vouchedFor = (f: Fact) => JSON.stringify([f.attribute, f.value.trim(), f.validFrom || '', f.validTo || '', f.evidence?.kind || 'declared', f.evidence?.ref?.trim() || '']);

/**
 * The facts to store: trimmed, the browser's stamps dropped, a fact saved again unchanged keeping its stamp,
 * and a fact that asks (`evidence.verify`) stamped with the caller and `today`. Call only after
 * `factSourcesProblem` answered null.
 */
export function stampFactSources(sent: FactSources, stored: FactSources | null | undefined, verifier: string, today: string): { facts: FactSources; verified: number } {
  const before = new Map<string, Fact>();
  for (const [holder, facts] of [['books', stored?.books] as const, ...Object.entries(stored?.labels || {})]) {
    for (const f of facts || []) if (f?.evidence?.verifiedBy && f.evidence.verifiedAt) before.set(`${holder}|${vouchedFor(f)}`, f);
  }
  let verified = 0;
  const clean = (holder: string, facts: readonly SentFact[] | undefined): Fact[] => (facts || []).map(f => {
    const fact: Fact = {
      attribute: f.attribute,
      value: f.value.trim(),
      ...(f.validFrom ? { validFrom: f.validFrom } : {}),
      ...(f.validTo ? { validTo: f.validTo } : {}),
    };
    if (f.evidence) fact.evidence = { kind: f.evidence.kind, ...(f.evidence.ref?.trim() ? { ref: f.evidence.ref.trim() } : {}) };
    const kept = before.get(`${holder}|${vouchedFor(fact)}`)?.evidence;
    if (fact.evidence && fact.evidence.kind !== 'declared') {
      if (f.evidence?.verify === true) fact.evidence = { ...fact.evidence, verifiedBy: verifier, verifiedAt: today };
      else if (kept?.verifiedBy && kept.verifiedAt) fact.evidence = { ...fact.evidence, verifiedBy: kept.verifiedBy, verifiedAt: kept.verifiedAt };
    }
    if (fact.evidence?.verifiedBy) verified++;
    return fact;
  });
  const books = clean('books', sent.books as SentFact[] | undefined);
  const labels = Object.fromEntries(Object.entries(sent.labels || {}).map(([key, facts]) => [key, clean(key, facts as SentFact[])]).filter(([, facts]) => facts.length));
  return {
    facts: { ...(books.length ? { books } : {}), ...(Object.keys(labels).length ? { labels } : {}) },
    verified,
  };
}

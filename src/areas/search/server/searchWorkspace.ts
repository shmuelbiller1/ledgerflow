import type { Firestore } from '../../../server/db/firestore';
import { parseSearchQuery, rankSearchDocuments, type SearchDocument, type ScoredSearchDocument } from '../domain/searchQuery';
import { buildSearchDocument, SEARCH_COLLECTIONS, type SearchRole } from './searchFields';

export interface SearchHit {
  collection: string;
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  field: string;
  line?: number;
  snippet: string;
  mark?: string;
  nav: { recordType?: string; tab?: string; sub?: string };
}

export interface SearchAnswer {
  hits: SearchHit[];
  count: number;
  /** words the server used after removing question words, amounts and month/status words */
  terms: string[];
  incomplete?: boolean;
}

const PER_COLLECTION = 90;
const MAX_CANDIDATES = 700;
const MAX_HITS = 60;
const SCAN_FALLBACK = 1200;

interface CandidateRow {
  collection: string;
  id: string;
  data: Record<string, unknown>;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function sqlConditions(query: ReturnType<typeof parseSearchQuery>): { sql: string; params: unknown[] } | null {
  const params: unknown[] = [];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const parts: string[] = [];
  for (const term of query.textTerms) {
    const patterns = [`%${escapeLike(term)}%`];
    if (term.length >= 4) {
      // A small typo can change the start or the end of a word. One edge stays close enough
      // for the trigram index and the shared matcher makes the final decision.
      const edge = term.length <= 5 ? 2 : term.length <= 10 ? 3 : 4;
      patterns.push(`%${escapeLike(term.slice(0, edge))}%`, `%${escapeLike(term.slice(-edge))}%`);
    }
    const likes = patterns.map(pattern => `data::text ILIKE ${add(pattern)} ESCAPE '\\'`);
    parts.push(`(${likes.join(' OR ')} OR data::text <% ${add(term)})`);
  }
  for (const number of query.numbers) {
    if (number.digits.length >= 2) parts.push(`data::text ILIKE ${add(`%${number.digits}%`)}`);
  }
  if (query.month || query.year) {
    const month = query.month ? String(query.month).padStart(2, '0') : '';
    const year = query.year ? String(query.year) : '';
    const pattern = year && month ? `%${year}-${month}%` : month ? `%-${month}-%` : `%${year}-%`;
    parts.push(`data::text ILIKE ${add(pattern)}`);
  }
  if (query.unpaid) {
    const statuses = ['sent', 'open', 'overdue', 'partial', 'pending', 'unpaid', 'due'];
    const likes = statuses.map(status => `data::text ILIKE ${add(`%${status}%`)} ESCAPE '\\'`);
    parts.push(`(${likes.join(' OR ')})`);
  }
  if (!parts.length) return null;
  return { sql: parts.join(' AND '), params };
}

async function sqlCandidates(db: Firestore, workspaceId: string, query: ReturnType<typeof parseSearchQuery>, role: SearchRole): Promise<CandidateRow[]> {
  const conditions = sqlConditions(query);
  if (!conditions) return [];
  const params: unknown[] = [workspaceId, ...conditions.params];
  // The conditions were built with $1 as workspaceId, so shift their placeholders by one.
  const shifted = conditions.sql.replace(/\$(\d+)/g, (_whole, n: string) => `$${Number(n) + 1}`);
  const parts = SEARCH_COLLECTIONS.map(collection =>
    `(select '${collection}'::text as collection, id, data from ${db.tableSource(collection)} where workspace_id = $1 and ${shifted})`,
  );
  const sql = `select collection, id, data from (`
    + `select collection, id, data, row_number() over (partition by collection order by id) as rn `
    + `from (${parts.join(' union all ')}) all_rows`
    + `) ranked where rn <= ${PER_COLLECTION} limit ${MAX_CANDIDATES}`;
  const rows = await db.readRows<{ collection: string; id: string; data: Record<string, unknown> | string }>(sql, params);
  void role;
  return rows.map((row: { collection: string; id: string; data: Record<string, unknown> | string }) => ({
    collection: row.collection,
    id: row.id,
    data: typeof row.data === 'string' ? JSON.parse(row.data) as Record<string, unknown> : row.data,
  }));
}

async function collectionCandidates(db: Firestore, workspaceId: string, query: ReturnType<typeof parseSearchQuery>, role: SearchRole): Promise<CandidateRow[]> {
  const rows: CandidateRow[] = [];
  for (const collection of SEARCH_COLLECTIONS) {
    try {
      // Only the live workspace is searched. The query has already been checked by the route.
      const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).limit(SCAN_FALLBACK).get();
      for (const doc of snap.docs) rows.push({ collection, id: doc.id, data: doc.data() as Record<string, unknown> });
    } catch {
      // best-effort: a collection that does not exist in a small test database contributes nothing.
    }
  }
  void query;
  void role;
  return rows;
}

function toHit(hit: ScoredSearchDocument): SearchHit {
  const match = hit.matches[0];
  const field = match?.field;
  return {
    collection: hit.document.collection,
    id: hit.document.id,
    type: hit.document.type,
    title: hit.document.title,
    ...(hit.document.subtitle ? { subtitle: hit.document.subtitle } : {}),
    field: field?.key || 'value',
    ...(field?.line ? { line: field.line } : {}),
    snippet: match?.snippet || '',
    ...(match?.mark ? { mark: match.mark } : {}),
    nav: hit.document.nav || {},
  };
}

function dedupeDocs(docs: SearchDocument[]): SearchDocument[] {
  const seen = new Set<string>();
  return docs.filter(doc => {
    const key = `${doc.collection}/${doc.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Search the person's own workspace. Every candidate is turned into a role-filtered document
 * before matching, so hidden fields cannot move a result, change its marked text, or add to
 * the count. Search text is never logged and never sent to another service.
 */
export async function searchWorkspace(
  db: Firestore,
  workspaceId: string,
  role: SearchRole,
  rawQuery: string,
  today?: string,
): Promise<SearchAnswer> {
  const query = parseSearchQuery(rawQuery, today);
  if (!query.textTerms.length && !query.numbers.length && !query.month && !query.year && !query.unpaid) {
    return { hits: [], count: 0, terms: [] };
  }
  let candidates: CandidateRow[];
  let incomplete = false;
  const canSql = typeof (db as unknown as { readRows?: unknown }).readRows === 'function';
  if (canSql) {
    try {
      candidates = await sqlCandidates(db, workspaceId, query, role);
    } catch {
      // A test or a small deployment without the trigram migration still searches, using the
      // same field builder and matcher over the collection API.
      incomplete = true;
      try {
        candidates = await collectionCandidates(db, workspaceId, query, role);
      } catch {
        candidates = [];
      }
    }
  } else {
    try {
      candidates = await collectionCandidates(db, workspaceId, query, role);
    } catch {
      candidates = [];
    }
  }
  const docs = dedupeDocs(candidates
    .map(row => buildSearchDocument(row.collection, row.id, row.data, role, workspaceId))
    .filter((doc): doc is SearchDocument => Boolean(doc)));
  const ranked = rankSearchDocuments(query, docs, MAX_HITS);
  const hits = ranked.map(toHit);
  return {
    hits,
    count: hits.length,
    // Search words are not echoed by the server: no result can carry hidden text or make a log of it.
    terms: [],
    ...(incomplete ? { incomplete: true } : {}),
  };
}

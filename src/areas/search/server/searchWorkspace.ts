import type pg from 'pg';
import type { Firestore } from '../../../server/db/firestore';
import { tableSource as pgTableSource } from '../../../server/db/pg/sandbox';
import { foldSearchText, parseSearchQuery, rankSearchDocuments, type SearchDocument, type ScoredSearchDocument } from '../domain/searchQuery';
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

export interface SearchActor {
  userId: string;
  role: SearchRole;
  aal?: string;
  admin?: boolean;
}

export class SearchUnavailableError extends Error {
  constructor() {
    super('Search is not available right now');
    this.name = 'SearchUnavailableError';
  }
}

const PER_COLLECTION = 90;
const TYPO_PER_COLLECTION = 90;
const MAX_HITS = 60;
const TYPO_MIN_HITS = 8;

interface CandidateRow {
  collection: string;
  id: string;
  data: Record<string, unknown>;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The tenant source the signed-in person may read from: viewer reads the masked vendor view, writers the table. */
const pgTables = { tableSource: pgTableSource };
const tables = {
  tableSource(collection: string, actor: SearchActor): string {
    if (collection === 'vendors' && actor.role === 'viewer' && !actor.admin) {
      return `(select id, data, workspace_id, public.lf_search_fold(public.lf_search_text('vendors', data)) as search_text from ${pgTables.tableSource('vendorDirectory')}) v`;
    }
    return `${pgTables.tableSource(collection)} t`;
  },
};

function numberConditions(query: ReturnType<typeof parseSearchQuery>, add: (value: unknown) => string): string[] {
  const conditions: string[] = [];
  for (const number of query.numbers) {
    if (number.digits.length < 2) continue;
    const likes = [`search_text LIKE ${add(`%${escapeLike(number.digits)}%`)} ESCAPE '\\'`];
    const folded = foldSearchText(number.raw);
    if (folded && folded !== number.digits) likes.push(`search_text LIKE ${add(`%${escapeLike(folded)}%`)} ESCAPE '\\'`);
    conditions.push(`(${likes.join(' OR ')})`);
  }
  return conditions;
}

function sharedConditions(query: ReturnType<typeof parseSearchQuery>, add: (value: unknown) => string): { conditions: string[]; patterns: string[] } {
  const conditions: string[] = [];
  const patterns: string[] = [];
  for (const term of query.textTerms) {
    const pattern = `%${escapeLike(term)}%`;
    patterns.push(pattern);
    conditions.push(`search_text LIKE ${add(pattern)} ESCAPE '\\'`);
  }
  conditions.push(...numberConditions(query, add));
  if (query.month || query.year) {
    const month = query.month ? String(query.month).padStart(2, '0') : '';
    const year = query.year ? String(query.year) : '';
    // Dates are folded to words separated by spaces (2025-03-10 -> 2025 03 10).
    const pattern = year && month ? `%${year} ${month}%` : month ? `% ${month} %` : `%${year}%`;
    conditions.push(`search_text LIKE ${add(pattern)} ESCAPE '\\'`);
  }
  if (query.unpaid) {
    const statuses = ['sent', 'open', 'overdue', 'partial', 'pending', 'unpaid', 'due'];
    const likes = statuses.map(status => `search_text LIKE ${add(`%${status}%`)} ESCAPE '\\'`);
    conditions.push(`(${likes.join(' OR ')})`);
  }
  return { conditions, patterns };
}

async function exactCandidates(
  client: pg.PoolClient,
  workspaceId: string,
  actor: SearchActor,
  query: ReturnType<typeof parseSearchQuery>,
): Promise<{ rows: CandidateRow[]; truncated: boolean }> {
  const all: CandidateRow[] = [];
  let truncated = false;
  for (const collection of SEARCH_COLLECTIONS) {
    const params: unknown[] = [workspaceId];
    const add = (value: unknown) => { params.push(value); return `$${params.length}`; };
    const { conditions } = sharedConditions(query, add);
    if (!conditions.length) continue;
    const scoreParts: string[] = [];
    for (const term of query.textTerms) {
      const termPattern = add(`%${escapeLike(term)}%`);
      const exact = add(`(^| )${escapeRegex(term)}( |$)`);
      const prefix = add(`(^| )${escapeRegex(term)}`);
      scoreParts.push(`(case when search_text ~ ${exact} then 30 when search_text ~ ${prefix} then 20 when search_text LIKE ${termPattern} ESCAPE '\\' then 10 else 0 end)`);
    }
    const score = scoreParts.length ? scoreParts.join(' + ') : '0';
    const sql = `select id, data, score from (
        select id, data, search_text, (${score}) as score
        from ${tables.tableSource(collection, actor)}
        where workspace_id = $1 and ${conditions.join(' AND ')}
      ) matched
      order by score desc, length(search_text), search_text, id
      limit ${PER_COLLECTION + 1}`;
    const result = await client.query<{ id: string; data: Record<string, unknown> | string }>(sql, params);
    if (result.rows.length > PER_COLLECTION) truncated = true;
    for (const row of result.rows.slice(0, PER_COLLECTION)) {
      all.push({ collection, id: row.id, data: typeof row.data === 'string' ? JSON.parse(row.data) as Record<string, unknown> : row.data });
    }
  }
  return { rows: all, truncated };
}

const typoEligible = (term: string): boolean => term.length >= 4 && /\p{L}/u.test(term);

async function typoCandidates(
  client: pg.PoolClient,
  workspaceId: string,
  actor: SearchActor,
  query: ReturnType<typeof parseSearchQuery>,
): Promise<{ rows: CandidateRow[]; truncated: boolean }> {
  const typoTerms = query.textTerms.filter(typoEligible);
  if (!typoTerms.length) return { rows: [], truncated: false };
  const all: CandidateRow[] = [];
  let truncated = false;
  for (const collection of SEARCH_COLLECTIONS) {
    const params: unknown[] = [workspaceId];
    const add = (value: unknown) => { params.push(value); return `$${params.length}`; };
    const conditions: string[] = [];
    for (const term of query.textTerms) {
      const pattern = add(`%${escapeLike(term)}%`);
      if (typoEligible(term)) {
        const word = add(term);
        conditions.push(`(search_text LIKE ${pattern} ESCAPE '\\' OR search_text %> ${word})`);
      } else {
        conditions.push(`search_text LIKE ${pattern} ESCAPE '\\'`);
      }
    }
    conditions.push(...numberConditions(query, add));
    if (query.month || query.year) {
      const month = query.month ? String(query.month).padStart(2, '0') : '';
      const year = query.year ? String(query.year) : '';
      const pattern = year && month ? `%${year} ${month}%` : month ? `% ${month} %` : `%${year}%`;
      conditions.push(`search_text LIKE ${add(pattern)} ESCAPE '\\'`);
    }
    if (query.unpaid) {
      const statuses = ['sent', 'open', 'overdue', 'partial', 'pending', 'unpaid', 'due'];
      conditions.push(`(${statuses.map(status => `search_text LIKE ${add(`%${status}%`)} ESCAPE '\\'`).join(' OR ')})`);
    }
    if (!conditions.length) continue;
    const simParts = typoTerms.map(term => `word_similarity(${add(term)}, search_text)`).join(' + ');
    const sql = `select id, data, sim from (
        select id, data, search_text, (${simParts}) as sim
        from ${tables.tableSource(collection, actor)}
        where workspace_id = $1 and ${conditions.join(' AND ')}
      ) matched
      order by sim desc, length(search_text), search_text, id
      limit ${TYPO_PER_COLLECTION + 1}`;
    const result = await client.query<{ id: string; data: Record<string, unknown> | string }>(sql, params);
    if (result.rows.length > TYPO_PER_COLLECTION) truncated = true;
    for (const row of result.rows.slice(0, TYPO_PER_COLLECTION)) {
      all.push({ collection, id: row.id, data: typeof row.data === 'string' ? JSON.parse(row.data) as Record<string, unknown> : row.data });
    }
  }
  return { rows: all, truncated };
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

function claimsFor(actor: SearchActor): string {
  return JSON.stringify({
    sub: actor.userId,
    role: 'authenticated',
    aal: actor.aal === 'aal2' ? 'aal2' : 'aal1',
    ...(actor.admin ? { app_metadata: { admin: true } } : {}),
  });
}

function logUnavailable(err: unknown): void {
  // Never log the typed words, SQL parameters or the database detail that could carry them.
  const code = err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : undefined;
  const name = err instanceof Error ? err.name : 'Error';
  console.error('[search] unavailable', { name, ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}) });
}

/**
 * Search the person's own workspace using the database rights of that signed-in person.
 * Every candidate is read inside an authenticated transaction (RLS applies), then only the
 * allowlisted fields for that role are built into a searchable document before matching.
 * Search text is never logged and never sent to another service.
 */
export async function searchWorkspace(
  db: Firestore,
  workspaceId: string,
  actor: SearchActor,
  rawQuery: string,
  today?: string,
): Promise<SearchAnswer> {
  const query = parseSearchQuery(rawQuery, today);
  if (!query.textTerms.length && !query.numbers.length && !query.month && !query.year && !query.unpaid) {
    return { hits: [], count: 0, terms: [] };
  }
  let client: pg.PoolClient | null = null;
  try {
    if (!actor.userId || !actor.role) throw new SearchUnavailableError();
    client = await db.pool.connect();
    await client.query('begin');
    await client.query('set local role authenticated');
    await client.query("select set_config('request.jwt.claims', $1, true)", [claimsFor(actor)]);
    await client.query("select set_config('pg_trgm.word_similarity_threshold', '0.30', true)");
    const exact = await exactCandidates(client, workspaceId, actor, query);
    let incomplete = exact.truncated;
    let candidates = exact.rows;
    const buildDocs = (rows: CandidateRow[]) => dedupeDocs(rows
      .map(row => buildSearchDocument(row.collection, row.id, row.data, actor.role, workspaceId))
      .filter((doc): doc is SearchDocument => Boolean(doc)));
    let docs = buildDocs(candidates);
    let ranked = rankSearchDocuments(query, docs, MAX_HITS + 1);
    if (ranked.length < TYPO_MIN_HITS) {
      const typo = await typoCandidates(client, workspaceId, actor, query);
      if (typo.truncated) incomplete = true;
      if (typo.rows.length) {
        candidates = candidates.concat(typo.rows);
        docs = buildDocs(candidates);
        ranked = rankSearchDocuments(query, docs, MAX_HITS + 1);
      }
    }
    await client.query('rollback');
    if (ranked.length > MAX_HITS) {
      incomplete = true;
      ranked = ranked.slice(0, MAX_HITS);
    }
    const hits = ranked.map(toHit);
    return {
      hits,
      count: hits.length,
      // Search words are not echoed by the server: no result can carry hidden text or make a log of it.
      terms: [],
      ...(incomplete ? { incomplete: true } : {}),
    };
  } catch (err) {
    if (client) {
      try { await client.query('rollback'); } catch (rollbackErr) { logUnavailable(rollbackErr); /* best-effort rollback; the main fault is logged below without words */ }
    }
    if (err instanceof SearchUnavailableError) throw err;
    logUnavailable(err);
    throw new SearchUnavailableError();
  } finally {
    client?.release();
  }
}

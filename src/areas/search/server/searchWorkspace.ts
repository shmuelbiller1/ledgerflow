import type pg from 'pg';
import type { Firestore } from '../../../server/db/firestore';
import { tableSource as pgTableSource } from '../../../server/db/pg/sandbox';
import { foldSearchText, parseSearchQuery, rankSearchDocuments, type SearchDocument, type ScoredSearchDocument } from '../domain/searchQuery';
import { buildSearchDocument, SEARCH_COLLECTIONS, type SearchRole } from './searchFields';
import { PRIVATE_PAPER_KINDS } from '../../work/server';
import { companyScopeFor, dealInScope, type CompanyScope, type Deal } from '../../crm/server';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { workspaceToday as workspaceDay } from '../../../lib/approvalDelegation';
import { hasPlatformAdminOverride } from '../../platform/server/platformAdminDirectory';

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
  platformAdminDirectoryChecked?: boolean;
}

function searchAdminOverride(actor: SearchActor): boolean {
  return hasPlatformAdminOverride({
    admin: actor.admin,
    platformAdminDirectoryChecked: actor.platformAdminDirectoryChecked,
  });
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
const STATEMENT_TIMEOUT = '3000ms';

/** Status words are compared with the status field itself, never as a substring of other words. */
const UNPAID_STATUSES = ['unpaid', 'open', 'overdue', 'sent', 'partially_paid', 'partial', 'pending', 'due', 'authorized', 'approved', 'issued'];
const STATUS_FIELDS = ['status', 'approvalStatus', 'paymentStatus', 'state'];

interface CandidateId {
  collection: string;
  id: string;
}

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

/** The signed-in person reads the rows: viewer reads the masked vendor view, writers the table. */
function readCollection(collection: string, actor: SearchActor): string {
  return collection === 'vendors' && actor.role === 'viewer' && !searchAdminOverride(actor) ? 'vendorDirectory' : collection;
}

/** Named `tableSource` so the sandbox SQL inventory sees a scoped source, not raw document SQL. */
const tableSource = { tableSource: pgTableSource as (name: string) => string };

function isStatementTimeout(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === '57014');
}

async function guardedQuery<T extends pg.QueryResultRow>(
  client: pg.PoolClient,
  sql: string,
  params: unknown[],
  onCut: () => void,
): Promise<T[] | null> {
  await client.query('savepoint lf_search_query');
  try {
    const result = await client.query<T>(sql, params);
    await client.query('release savepoint lf_search_query');
    return result.rows;
  } catch (err) {
    if (!isStatementTimeout(err)) throw err;
    await client.query('rollback to savepoint lf_search_query');
    await client.query('release savepoint lf_search_query');
    onCut();
    return null;
  }
}

function unpaidCondition(add: (value: unknown) => string): string {
  const statuses = add(UNPAID_STATUSES);
  const checks = STATUS_FIELDS.map(field =>
    `replace(public.lf_search_fold(coalesce(data->>'${field}', '')), ' ', '_') = any(${statuses}::text[])`);
  return `(${checks.join(' OR ')})`;
}

function numberConditions(query: ReturnType<typeof parseSearchQuery>, add: (value: unknown) => string): string[] {
  const conditions: string[] = [];
  for (const number of query.numbers) {
    if (number.digits.length < 2) continue;
    if (number.decimal) {
      // Decimal amounts match the canonical amount text only, never digits inside a name or number.
      const canonical = foldSearchText(number.value.toFixed(3));
      if (canonical) conditions.push(`(' ' || search_text || ' ') LIKE ${add(`% ${escapeLike(canonical)} %`)} ESCAPE '\\'`);
      continue;
    }
    // Phone fields store their compact digits in search_text too, so 15550188 finds +1 555 0188
    // without a non-indexable replace(...) over the whole text.
    const likes = [`search_text LIKE ${add(`%${escapeLike(number.digits)}%`)} ESCAPE '\\'`];
    const folded = foldSearchText(number.raw);
    if (folded && folded !== number.digits) likes.push(`search_text LIKE ${add(`%${escapeLike(folded)}%`)} ESCAPE '\\'`);
    conditions.push(`(${likes.join(' OR ')})`);
  }
  return conditions;
}

function dateCondition(query: ReturnType<typeof parseSearchQuery>, add: (value: unknown) => string): string | null {
  const monthValue = query.month ?? query.period?.month;
  const yearValue = query.year ?? query.period?.year;
  if (!monthValue && !yearValue) return null;
  const month = monthValue ? String(monthValue).padStart(2, '0') : '';
  const year = yearValue ? String(yearValue) : '';
  // Dates are folded to words separated by spaces (2025-03-10 -> 2025 03 10).
  const pattern = year && month ? `%${year} ${month}%` : month ? `% ${month} %` : `%${year}%`;
  return `search_text LIKE ${add(pattern)} ESCAPE '\\'`;
}

function sharedConditions(query: ReturnType<typeof parseSearchQuery>, add: (value: unknown) => string): string[] {
  const conditions: string[] = [];
  for (const term of query.textTerms) {
    const pattern = `%${escapeLike(term)}%`;
    conditions.push(`search_text LIKE ${add(pattern)} ESCAPE '\\'`);
  }
  conditions.push(...numberConditions(query, add));
  const date = dateCondition(query, add);
  if (date) conditions.push(date);
  if (query.unpaid) conditions.push(unpaidCondition(add));
  return conditions;
}

function privatePaperCondition(collection: string, add: (value: unknown) => string): string {
  if (collection !== 'documents') return '';
  // Private papers are never readable in step 2; leave them out before the index limit.
  return ` and not (coalesce(data->>'kind', '') = any(${add([...PRIVATE_PAPER_KINDS])}::text[]))`;
}

function dealScopeCondition(collection: string, scope: CompanyScope, add: (value: unknown) => string): string {
  if (collection !== 'deals' || !scope) return '';
  // Same fail-closed company scope as dealInScope: a missing or different label is hidden before the limit.
  const dimension = add(scope.dimensionId);
  const value = add(scope.value);
  return ` and jsonb_typeof(data->'labels') = 'object' and data->'labels'->> ${dimension} = ${value}`;
}

async function exactCandidateIds(
  client: pg.PoolClient,
  workspaceId: string,
  query: ReturnType<typeof parseSearchQuery>,
  dealScope: CompanyScope,
): Promise<{ ids: CandidateId[]; cut: boolean }> {
  const ids: CandidateId[] = [];
  let cut = false;
  for (const collection of SEARCH_COLLECTIONS) {
    const params: unknown[] = [workspaceId];
    const add = (value: unknown) => { params.push(value); return `$${params.length}`; };
    const conditions = sharedConditions(query, add);
    if (!conditions.length) continue;
    const privateCondition = privatePaperCondition(collection, add) + dealScopeCondition(collection, dealScope, add);
    const scoreParts: string[] = [];
    for (const term of query.textTerms) {
      const termPattern = add(`%${escapeLike(term)}%`);
      const exact = add(`(^| )${escapeRegex(term)}( |$)`);
      const prefix = add(`(^| )${escapeRegex(term)}`);
      scoreParts.push(`(case when search_text ~ ${exact} then 30 when search_text ~ ${prefix} then 20 when search_text LIKE ${termPattern} ESCAPE '\\' then 10 else 0 end)`);
    }
    const score = scoreParts.length ? scoreParts.join(' + ') : '0';
    const sql = `select id from (
        select id, search_text, (${score}) as score
        from ${tableSource.tableSource(collection)}
        where workspace_id = $1 and ${conditions.join(' AND ')}${privateCondition}
      ) matched
      order by score desc, length(search_text), search_text, id
      limit ${PER_COLLECTION + 1}`;
    const result = await guardedQuery<{ id: string }>(client, sql, params, () => { cut = true; });
    if (result === null) { cut = true; break; }
    for (const row of result.slice(0, PER_COLLECTION)) ids.push({ collection, id: String(row.id) });
  }
  return { ids, cut };
}

const typoEligible = (term: string): boolean => term.length >= 4 && /\p{L}/u.test(term);

async function typoCandidateIds(
  client: pg.PoolClient,
  workspaceId: string,
  query: ReturnType<typeof parseSearchQuery>,
  dealScope: CompanyScope,
): Promise<{ ids: CandidateId[]; cut: boolean }> {
  const typoTerms = query.textTerms.filter(typoEligible);
  if (!typoTerms.length) return { ids: [], cut: false };
  const ids: CandidateId[] = [];
  let cut = false;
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
    const date = dateCondition(query, add);
    if (date) conditions.push(date);
    if (query.unpaid) conditions.push(unpaidCondition(add));
    if (!conditions.length) continue;
    const privateCondition = privatePaperCondition(collection, add) + dealScopeCondition(collection, dealScope, add);
    const simParts = typoTerms.map(term => `word_similarity(${add(term)}, search_text)`).join(' + ');
    const sql = `select id from (
        select id, search_text, (${simParts}) as sim
        from ${tableSource.tableSource(collection)}
        where workspace_id = $1 and ${conditions.join(' AND ')}${privateCondition}
      ) matched
      order by sim desc, length(search_text), search_text, id
      limit ${TYPO_PER_COLLECTION + 1}`;
    const result = await guardedQuery<{ id: string }>(client, sql, params, () => { cut = true; });
    if (result === null) { cut = true; break; }
    for (const row of result.slice(0, TYPO_PER_COLLECTION)) ids.push({ collection, id: String(row.id) });
  }
  return { ids, cut };
}

async function readRowsByIds(
  client: pg.PoolClient,
  workspaceId: string,
  actor: SearchActor,
  ids: CandidateId[],
): Promise<{ rows: CandidateRow[]; cut: boolean }> {
  const grouped = new Map<string, string[]>();
  for (const candidate of ids) {
    const list = grouped.get(candidate.collection) ?? [];
    if (!list.includes(candidate.id)) list.push(candidate.id);
    grouped.set(candidate.collection, list);
  }
  const rows: CandidateRow[] = [];
  let cut = false;
  for (const collection of SEARCH_COLLECTIONS) {
    const collectionIds = grouped.get(collection);
    if (!collectionIds || !collectionIds.length) continue;
    const sql = `select id, data from ${tableSource.tableSource(readCollection(collection, actor))} where workspace_id = $1 and id = any($2::text[])`;
    const result = await guardedQuery<{ id: string; data: Record<string, unknown> | string }>(
      client, sql, [workspaceId, collectionIds], () => { cut = true; },
    );
    if (result === null) { cut = true; break; }
    for (const row of result) {
      rows.push({
        collection,
        id: String(row.id),
        data: typeof row.data === 'string' ? JSON.parse(row.data) as Record<string, unknown> : row.data,
      });
    }
  }
  return { rows, cut };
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
    ...(searchAdminOverride(actor) ? { app_metadata: { admin: true } } : {}),
  });
}

function logUnavailable(err: unknown): void {
  // Never log the typed words, SQL parameters or the database detail that could carry them.
  const code = err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : undefined;
  const name = err instanceof Error ? err.name : 'Error';
  console.error('[search] unavailable', { name, ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}) });
}

/**
 * Search the person's own workspace in two steps. The server first finds candidate ids with the
 * trigram index on search_text (never shown, logged or counted). Then it reads those ids in an
 * authenticated transaction, so the database's own rules decide which rows and masked fields come
 * back; only those rows are matched, ranked and shown. A candidate cap from the first step is never
 * reported as "incomplete"; only a cutoff in the second step or a timed-out query is.
 * Search text is never logged and never sent to another service.
 */
export async function searchWorkspace(
  db: Firestore,
  workspaceId: string,
  actor: SearchActor,
  rawQuery: string,
  today?: string,
  nowIso: string = new Date().toISOString(),
): Promise<SearchAnswer> {
  if (!rawQuery.trim()) return { hits: [], count: 0, terms: [] };
  let client: pg.PoolClient | null = null;
  try {
    if (!actor.userId || !actor.role) throw new SearchUnavailableError();
    client = await db.pool.connect();
    await client.query('begin');
    await client.query(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await client.query("select set_config('pg_trgm.word_similarity_threshold', '0.30', true)");
    let cut = false;
    const workspaceRow = await client.query<{ data: Record<string, unknown> | string }>(
      `select data from ${tableSource.tableSource('workspaces')} where id = $1 limit 1`,
      [workspaceId],
    );
    const rawWorkspace = workspaceRow.rows[0]?.data;
    const workspaceData = typeof rawWorkspace === 'string' ? JSON.parse(rawWorkspace) as Record<string, unknown> : rawWorkspace;
    // "last month" is the workspace's own day, not the server's day, unless a test supplies one.
    const query = parseSearchQuery(rawQuery, today ?? workspaceDay(workspaceData, nowIso));
    if (!query.textTerms.length && !query.numbers.length && !query.month && !query.year && !query.unpaid) {
      await client.query('rollback');
      return { hits: [], count: 0, terms: [] };
    }
    const homeCurrency = bookCurrencyFrom(workspaceData);
    // The CRM's central company scope decides which deals this caller may see.
    const dealScope = companyScopeFor(workspaceData, db.sandboxId ? 'assistant' : 'person');

    // Step 1: candidate ids using the trigram index, before taking on the signed-in person's role.
    const exactIds = await exactCandidateIds(client, workspaceId, query, dealScope);
    cut = cut || exactIds.cut;

    // Step 2: read those ids as the person; RLS and column masks apply here.
    await client.query('set local role authenticated');
    await client.query("select set_config('request.jwt.claims', $1, true)", [claimsFor(actor)]);
    const exactRead = await readRowsByIds(client, workspaceId, actor, exactIds.ids);
    cut = cut || exactRead.cut;
    const buildDocs = (rows: CandidateRow[]) => dedupeDocs(rows
      .filter(row => row.collection !== 'deals' || dealInScope(row.data as unknown as Pick<Deal, 'labels'>, dealScope))
      .map(row => buildSearchDocument(row.collection, row.id, row.data, actor.role, workspaceId, homeCurrency))
      .filter((doc): doc is SearchDocument => Boolean(doc)));
    let docs = buildDocs(exactRead.rows);
    let ranked = rankSearchDocuments(query, docs, MAX_HITS + 1);
    if (ranked.length < TYPO_MIN_HITS && !cut) {
      // A typo lookup also starts from index candidate ids, then reads them as the person.
      await client.query('reset role');
      const typoIds = await typoCandidateIds(client, workspaceId, query, dealScope);
      cut = cut || typoIds.cut;
      await client.query('set local role authenticated');
      await client.query("select set_config('request.jwt.claims', $1, true)", [claimsFor(actor)]);
      const typoRead = await readRowsByIds(client, workspaceId, actor, typoIds.ids);
      cut = cut || typoRead.cut;
      if (typoRead.rows.length) {
        docs = buildDocs(exactRead.rows.concat(typoRead.rows));
        ranked = rankSearchDocuments(query, docs, MAX_HITS + 1);
      }
    }
    await client.query('rollback');
    if (ranked.length > MAX_HITS) {
      cut = true;
      ranked = ranked.slice(0, MAX_HITS);
    }
    const hits = ranked.map(toHit);
    return {
      hits,
      count: hits.length,
      // Search words are not echoed by the server: no result can carry hidden text or make a log of it.
      terms: [],
      ...(cut ? { incomplete: true } : {}),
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

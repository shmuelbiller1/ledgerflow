import { booksCurrency } from '../../lib/bookCurrency';
import { requireLiveDb } from '../db/firestore';
/**
 * The Practice view (BD-01, src/lib/practice.ts): for each workspace the person can open (owner or
 * member), what is waiting there. Each count is one query over only those workspaces' own rows,
 * grouped by workspace; a table the database doesn't have yet counts nothing.
 */
import type { Firestore } from '../db/firestore';
import { openable } from './workspaceGroupService';
import { monthCloseState, workspaceRole, type PeriodLockSettings } from '../../lib/periodLock';
import { monthBefore, sortPractice, type PracticeRow } from '../../lib/practice';
import { computeCloseReadiness } from '../../lib/practiceAutomation';
import type { LedgerHealth } from '../../lib/ledgerHealth';

export async function practiceRows(db: Firestore, uid: string, today: string): Promise<PracticeRow[]> {
  requireLiveDb(db, 'Practice dashboard');
  const ids = [...(await openable(db, uid))];
  if (ids.length === 0) return [];
  const existing = await db.tables();
  // Only these fragments may be interpolated into the count query: callers pass a key, never SQL text.
  const COUNT_WHERE = {
    pendingBankLines: `data->>'status' = 'pending'`,
    allRows: 'true',
    loginRequiredBanks: `data->>'status' = 'login_required'`,
    openClientQueries: `data->>'status' = 'open'`,
    draftRows: `data->>'status' = 'draft'`,
  } as const;
  const counts = async (table: string, whereKey: keyof typeof COUNT_WHERE): Promise<Map<string, number>> => {
    if (!existing.has(table)) return new Map();
    const { rows } = await db.pool.query(`select workspace_id as id, count(*)::int as n from ${db.tableSource(table)} where workspace_id = any($1) and ${COUNT_WHERE[whereKey]} group by 1`, [ids]);
    return new Map(rows.map(r => [String(r.id), Number(r.n)]));
  };
  const bankLines = await counts('bankLines', 'pendingBankLines');
  const totalBankLines = await counts('bankLines', 'allRows');
  const noTouchBankLines = new Map<string, number>();
  if (existing.has('bankLines') && existing.has('transactions')) {
    const { rows } = await db.pool.query(
      `select b.workspace_id as id, count(*)::int as n
         from ${db.tableSource('bankLines')} b
        where b.workspace_id = any($1)
          and coalesce(b.data->>'status', 'pending') in ('matched', 'reconciled', 'completed', 'posted')
          and (b.data->>'matchedTransactionId') is not null
          and coalesce(b.data->>'humanEdited', 'false') <> 'true'
          and (
            jsonb_array_length(coalesce(b.data->'ruleIdsApplied', '[]'::jsonb)) > 0
            or (b.data->'suggestion'->>'accountId') is not null
            or coalesce(b.data->>'acceptedUnchanged', 'false') = 'true'
          )
          and exists (
            select 1 from ${db.tableSource('transactions')} t
             where t.workspace_id = b.workspace_id
               and t.id = b.data->>'matchedTransactionId'
               and coalesce(t.data->>'status', 'completed') not in ('draft', 'void', 'cancelled', 'reversed')
               and coalesce(t.data->'metadata'->>'editedByHuman', 'false') <> 'true'
               -- MA12: untouched also means the entry still sits on the suggested account — the same
               -- test computeNoTouchRate does: no suggestion, no lines, any line on it, or no line elsewhere
               and (
                 nullif(b.data->'suggestion'->>'accountId', '') is null
                 or coalesce(jsonb_array_length(case when jsonb_typeof(t.data->'lines') = 'array' then t.data->'lines' end), 0) = 0
                 or exists (
                   select 1 from jsonb_array_elements(
                     case when jsonb_typeof(t.data->'lines') = 'array' then t.data->'lines' else '[]'::jsonb end
                   ) el
                   where nullif(el->>'accountId', '') = nullif(b.data->'suggestion'->>'accountId', '')
                 )
                 or not exists (
                   select 1 from jsonb_array_elements(
                     case when jsonb_typeof(t.data->'lines') = 'array' then t.data->'lines' else '[]'::jsonb end
                   ) el
                   where nullif(el->>'accountId', '') is not null
                     and nullif(el->>'accountId', '') is distinct from nullif(b.data->'suggestion'->>'accountId', '')
                 )
               )
          )
        group by 1`,
      [ids],
    );
    for (const r of rows) noTouchBankLines.set(String(r.id), Number(r.n));
  }
  const bankLogins = await counts('banks', 'loginRequiredBanks');
  const questions = await counts('clientQueries', 'openClientQueries');
  const drafts = [await counts('transactions', 'draftRows'), await counts('invoices', 'draftRows'), await counts('bills', 'draftRows')];
  // bills in force with no file attached to them
  const withoutFile = new Map<string, number>();
  if (existing.has('bills') && existing.has('documents')) {
    const { rows } = await db.pool.query(
      `select b.workspace_id as id, count(*)::int as n from ${db.tableSource('bills')} b
       where b.workspace_id = any($1) and coalesce(b.data->>'status', '') not in ('draft', 'void', 'cancelled', 'rejected')
         and not exists (select 1 from ${db.tableSource('documents')} d where d.workspace_id = b.workspace_id and d.data->>'linkedId' = b.id)
       group by 1`, [ids]);
    for (const r of rows) withoutFile.set(String(r.id), Number(r.n));
  }
  const next = new Map<string, { date: string; description: string }>();
  if (existing.has('recurring')) {
    const { rows } = await db.pool.query(
      `select distinct on (workspace_id) workspace_id as id, data->>'nextOccurrence' as date, data->>'description' as description from ${db.tableSource('recurring')}
       where workspace_id = any($1) and coalesce(data->>'isActive', 'true') <> 'false' and coalesce(data->>'status', 'active') = 'active' and data->>'nextOccurrence' is not null
       order by workspace_id, data->>'nextOccurrence'`, [ids]);
    for (const r of rows) next.set(String(r.id), { date: String(r.date).slice(0, 10), description: String(r.description || '') });
  }
  const groups = new Map<string, string[]>();
  for (const d of (await db.collection('workspaceGroups').where('ownerUid', '==', uid).get()).docs) {
    const g = d.data() || {};
    for (const id of (Array.isArray(g.workspaceIds) ? g.workspaceIds as string[] : [])) groups.set(id, [...(groups.get(id) || []), String(g.name || '')]);
  }
  const lastMonth = monthBefore(today);
  const snaps = await db.getAll(...ids.map(id => db.collection('workspaces').doc(id)));
  return sortPractice(snaps.filter(s => s.exists).map(s => {
    const ws = (s.data() || {}) as PeriodLockSettings & { name?: string; currency?: string; ledgerHealth?: LedgerHealth };
    const health = ws.ledgerHealth?.checkedAt ? { serious: Number(ws.ledgerHealth.counts?.high) || 0, warnings: Number(ws.ledgerHealth.counts?.medium) || 0, checkedAt: String(ws.ledgerHealth.checkedAt) } : null;
    const id = s.id;
    const pendingLines = bankLines.get(id) || 0;
    const totalLines = totalBankLines.get(id) || 0;
    const noTouchCount = noTouchBankLines.get(id) || 0;
    const logins = bankLogins.get(id) || 0;
    const openQuestions = questions.get(id) || 0;
    const draftCount = drafts.reduce((sum, m) => sum + (m.get(id) || 0), 0);
    const missingFiles = withoutFile.get(id) || 0;
    const closed = ['hard', 'soft'].includes(monthCloseState(lastMonth, ws));
    const readiness = computeCloseReadiness({
      bankLines: pendingLines,
      bankLogins: logins,
      questions: openQuestions,
      drafts: draftCount,
      billsWithoutFile: missingFiles,
      lastMonthClosed: closed,
      health,
    });
    return {
      workspaceId: id, name: String(ws.name || id), role: workspaceRole(ws, uid), currency: booksCurrency(ws), groups: groups.get(id) || [],
      bankLines: pendingLines, bankLogins: logins, questions: openQuestions,
      drafts: draftCount,
      billsWithoutFile: missingFiles,
      lastMonth, lastMonthClosed: closed,
      nextRecurring: next.get(id) || null,
      health,
      noTouch: {
        noTouchCount,
        totalBankLines: totalLines,
        ratePercent: totalLines > 0 ? Math.round((noTouchCount / totalLines) * 1000) / 10 : null,
      },
      closeReadiness: {
        score: readiness.score,
        grade: readiness.grade,
      },
    };
  }));
}

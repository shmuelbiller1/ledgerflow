import { sha256Hex } from '../../lib/auditHashChain';
import type { ChartAccount, Transaction } from '../../types';
import type { Firestore, Transaction as DbTransaction } from '../db/firestore';
import { calculateNetIncome, isPostable, lineAmount, transactionDate } from '../../lib/txFilters';
import { labelValueReader, lineLabelShares } from '../../lib/labelShares';
import { loadLabelValues } from '../reports/labelledReports';
import { byCodeUnit } from '../../lib/codeUnitOrder';

export const UNASSIGNED = 'Unassigned';
/** Changes whenever the account/earnings conversion semantics stored in snapshots change. */
const HOME_ROUNDING_VERSION = 1;
export type Cents = Record<string, number>;
export type LabelCents = Record<string, Record<string, Cents>>;

export interface PeriodBalances {
  workspaceId: string;
  asOf: string;
  accounts: Cents;
  byLabel: LabelCents;
  retainedEarnings: number;
  entryCount: number;
  checksum: string;
  debits?: Cents;
  credits?: Cents;
  lines?: Cents;
  labelLines?: Record<string, Cents>;
  /** ARCH-6: by-label figures share split lines by weight (lineLabelShares); older snapshots are not used by label */
  labelShares?: boolean;
  /** CUR-1b: converted home totals are allocated before splitting; older labelled buckets must be rebuilt. */
  labelHomeShares?: boolean;
  /** Read-time FX rounds signed half ties symmetrically; absent/other versions cannot seed any balance read. */
  homeRoundingVersion?: number;
  builtAt: string;
  builtBy: string;
  stale?: boolean;
  staleSince?: string;
}

export interface BalancesAsOf {
  workspaceId: string;
  date: string;
  accounts: Cents;
  retainedEarnings: number;
  byLabel?: LabelCents;
  debits?: Cents;
  credits?: Cents;
  lines?: Cents;
  labelLines?: Record<string, Cents>;
  snapshot: { asOf: string; checksum: string } | null;
  entriesRead: number;
}

export type Entry = Transaction & { _updated?: string };

export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export const snapshotId = (workspaceId: string, asOf: string) => `${workspaceId}_${asOf}`;
export const entryOf = (d: { id: string; data: () => unknown; updateTime?: { toDate: () => Date } }): Entry =>
  ({ ...(d.data() as Transaction), id: d.id, _updated: d.updateTime?.toDate().toISOString() });

let known: { exists: boolean; at: number } | null = null;
let warned = false;

function recordPeriodBalancesReady(exists: boolean): boolean {
  known = { exists, at: Date.now() };
  if (!exists && !warned) {
    warned = true;
    console.warn('[balances] the periodBalances table is missing: apply supabase/migrations/20261023000000_period_balances.sql. Balances are summed from every entry until then.');
  }
  return exists;
}

/** Whether the periodBalances table exists (cached; looked for again after a minute when missing). */
export async function periodBalancesReady(db: Firestore, tx?: DbTransaction): Promise<boolean> {
  if (tx && typeof tx.tablesExist === 'function') {
    const exists = await tx.tablesExist('periodBalances');
    return db.sandboxId ? exists : recordPeriodBalancesReady(exists);
  }
  if (db.sandboxId) return db.tablesExist('periodBalances');
  if (known && (known.exists || Date.now() - known.at < 60_000)) return known.exists;
  try {
    return recordPeriodBalancesReady(await db.tablesExist('periodBalances'));
  } catch {
    return recordPeriodBalancesReady(false);
  }
}

/** @internal Resets cached periodBalances readiness state between unit tests. */
export function resetPeriodBalancesReadyForTests(): void {
  known = null;
  warned = false;
}

type CentsMap = Map<string, number>;
const add = (map: CentsMap, key: string, cents: number) => { map.set(key, (map.get(key) ?? 0) + cents); };
const toCents = (map: CentsMap): Cents => Object.assign(Object.create(null) as Cents, Object.fromEntries(map));
const prune = (map: Cents): Cents => Object.fromEntries(Object.entries(map).filter(([, v]) => v !== 0)) as Cents;
const norm = (kind: string) => kind.normalize('NFC').toLowerCase().trim();
const ownValue = <T>(source: Record<string, T> | undefined, key: string): T | undefined =>
  source && Object.hasOwn(source, key) ? source[key] : undefined;

/** The label kinds an entry's lines can carry a value for (what getLineDimension reads), plus "category". */
export function labelKinds(entries: Transaction[]): Set<string> {
  const kinds = new Set<string>(['category']);
  for (const tx of entries) {
    Object.keys(tx.dimensions || {}).forEach(k => kinds.add(norm(k)));
    if (tx.projectId) kinds.add('project');
    if (tx.classId) kinds.add('class');
    if (tx.locationId) kinds.add('location');
    const tags = [...(tx.tags || [])];
    for (const line of tx.lines || []) {
      if (!line) continue;
      Object.keys(line.dimensions || {}).forEach(k => kinds.add(norm(k)));
      for (const allocation of line.splitAllocations || []) Object.keys(allocation.dimensions || {}).forEach(k => kinds.add(norm(k)));
      for (const k of ['class', 'location', 'project', 'department'] as const) if (line[k]) kinds.add(k);
      tags.push(...(line.tags || []));
    }
    for (const tag of tags) if (typeof tag === 'string' && tag.includes(':')) kinds.add(norm(tag.split(':')[0]));
  }
  kinds.delete('');
  return kinds;
}

/** Sums postable entries (already chosen by date) into accounts and, for the given kinds, by label. */
export interface Sums { accounts: Cents; byLabel: LabelCents; count: number; debits: Cents; credits: Cents; lines: Cents; labelLines: Record<string, Cents> }

/** `homeCurrency`: the books' (CUR-1b), for entries without a stored home amount. */
export function sumEntries(entries: Transaction[], kinds: Iterable<string> = [], homeCurrency?: string): Sums {
  const accounts: CentsMap = new Map();
  const debits: CentsMap = new Map();
  const credits: CentsMap = new Map();
  const lines: CentsMap = new Map();
  const kindList = [...kinds];
  const byLabel = new Map<string, Map<string, CentsMap>>(kindList.map(k => [k, new Map()]));
  const labelLines = new Map<string, CentsMap>(kindList.map(k => [k, new Map()]));
  let count = 0;
  for (const tx of entries) {
    if (!isPostable(tx)) continue;
    count++;
    for (const line of tx.lines || []) {
      if (!line || typeof line.accountId !== 'string') continue;
      const cents = lineAmount(line, tx, homeCurrency);
      add(accounts, line.accountId, cents);
      add(lines, line.accountId, 1);
      if (cents > 0) add(debits, line.accountId, cents);
      if (cents < 0) add(credits, line.accountId, -cents);
      for (const kind of kindList) {
        // ARCH-6: the same split as the by-label reports (a split line counts its share under each value)
        for (const share of lineLabelShares(line, tx, kind, homeCurrency)) {
          const value = share.value || UNASSIGNED;
          const values = byLabel.get(kind)!;
          let perValue = values.get(value);
          if (!perValue) { perValue = new Map(); values.set(value, perValue); }
          add(perValue, line.accountId, share.line === line ? cents : lineAmount(share.line, tx, homeCurrency));
          add(labelLines.get(kind)!, value, 1);
        }
      }
    }
  }
  const labelOut = Object.create(null) as LabelCents;
  for (const [kind, values] of byLabel) {
    labelOut[kind] = Object.assign(Object.create(null) as Record<string, Cents>, Object.fromEntries([...values].map(([v, m]) => [v, toCents(m)])));
  }
  const labelLinesOut = Object.assign(Object.create(null) as Record<string, Cents>, Object.fromEntries([...labelLines].map(([k, m]) => [k, toCents(m)])));
  return { accounts: toCents(accounts), byLabel: labelOut, count, debits: toCents(debits), credits: toCents(credits), lines: toCents(lines), labelLines: labelLinesOut };
}

function checksumOf(entries: Entry[]): string {
  const keys = entries.filter(isPostable).map(e => `${e.id}@${e._updated || ''}`).sort(byCodeUnit);
  // The same SHA-256 as node:crypto, but it also runs in a guest's browser, where the reports use this file too.
  return sha256Hex(keys.join('\n'));
}

/** CUR-1b: the books' currency as stored on the workspace, or undefined for an old workspace without one. */
export function bookCurrencyOf(workspace: { currency?: unknown } | undefined): string | undefined {
  return typeof workspace?.currency === 'string' && workspace.currency ? workspace.currency : undefined;
}

/**
 * The snapshot of the entries given (all of the workspace's, any date: those after `asOf` are left out).
 * `homeCurrency`: the books' (CUR-1b), so every writer (year close, stock close, build, rebuild) stores the same figures.
 */
export function snapshotFromEntries(workspaceId: string, asOf: string, accounts: ChartAccount[], entries: Entry[], builtBy: string, homeCurrency?: string): PeriodBalances {
  const mine = entries.filter(e => { const d = transactionDate(e); return d !== '' && d <= asOf; });
  const sums = sumEntries(mine, labelKinds(mine.filter(isPostable)), homeCurrency);
  const byLabel = Object.fromEntries(Object.entries(sums.byLabel).map(([kind, values]) => [
    kind, Object.fromEntries(Object.entries(values).map(([v, c]) => [v, prune(c)]).filter(([, c]) => Object.keys(c).length > 0)),
  ])) as LabelCents;
  return {
    workspaceId, asOf, accounts: prune(sums.accounts), byLabel,
    retainedEarnings: calculateNetIncome(mine, accounts, '1970-01-01', asOf, homeCurrency).netIncome,
    entryCount: sums.count, checksum: checksumOf(mine),
    debits: sums.debits, credits: sums.credits, lines: sums.lines, labelLines: sums.labelLines, builtAt: new Date().toISOString(), builtBy, stale: false, labelShares: true, labelHomeShares: true, homeRoundingVersion: HOME_ROUNDING_VERSION,
  };
}

/** Reads, inside a database transaction, what a snapshot at `asOf` needs. Reads only: write it with writeSnapshot. */
export async function readSnapshotInputs(db: Firestore, t: DbTransaction, workspaceId: string, asOf: string) {
  const [accountsSnap, entriesSnap] = await Promise.all([
    t.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId)),
    t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '<', nextDay(asOf))),
  ]);
  return {
    accounts: accountsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount),
    entries: entriesSnap.docs.map(entryOf),
  };
}

export function writeSnapshot(db: Firestore, t: DbTransaction, snapshot: PeriodBalances): void {
  t.set(db.collection('periodBalances').doc(snapshotId(snapshot.workspaceId, snapshot.asOf)), { ...snapshot });
}

/** Builds (or rebuilds) the snapshot at `asOf` in one serializable transaction, so no entry can change between the read and the write. */
export async function buildSnapshot(db: Firestore, workspaceId: string, asOf: string, builtBy = 'server'): Promise<PeriodBalances> {
  if (!DATE.test(asOf)) throw new Error(`A snapshot date is YYYY-MM-DD (got "${asOf}")`);
  return db.runTransaction(async t => {
    const { accounts, entries } = await readSnapshotInputs(db, t, workspaceId, asOf);
    const workspace = await t.get(db.collection('workspaces').doc(workspaceId));
    const snapshot = snapshotFromEntries(workspaceId, asOf, accounts, entries, builtBy, bookCurrencyOf(workspace.data()));
    writeSnapshot(db, t, snapshot);
    return snapshot;
  });
}

/** Every snapshot of the workspace, fresh or stale (none while the table is missing). */
export async function snapshotsOf(db: Firestore, workspaceId: string): Promise<PeriodBalances[]> {
  if (!(await periodBalancesReady(db))) return [];
  const snap = await db.collection('periodBalances').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => d.data() as PeriodBalances);
}

/** The snapshot `balancesAsOf(db, ws, date)` reads: the newest fresh one on or before `date`, or null. */
export async function freshSnapshot(db: Firestore, workspaceId: string, date: string): Promise<PeriodBalances | null> {
  if (db.sandboxId) return null;
  const fresh = (await snapshotsOf(db, workspaceId))
    .filter(s => s.stale !== true && s.homeRoundingVersion === HOME_ROUNDING_VERSION && DATE.test(s.asOf) && s.asOf <= date)
    .sort((a, b) => b.asOf.localeCompare(a.asOf));
  return fresh[0] || null;
}

const sumOf = (...parts: Array<Cents | undefined>): Cents => {
  const total: CentsMap = new Map();
  for (const part of parts) Object.entries(part || {}).forEach(([k, c]) => add(total, k, c));
  return toCents(total);
};
const plus = (base: Cents | undefined, more: Cents): Cents => sumOf(base, more);

/** Every account's balance (and, on request, by label) at the end of `date`. */
export async function balancesAsOf(db: Firestore, workspaceId: string, date: string, options: { byLabel?: boolean } = {}): Promise<BalancesAsOf> {
  if (!DATE.test(date)) throw new Error(`A balance date is YYYY-MM-DD (got "${date}")`);
  const found = await freshSnapshot(db, workspaceId, date);
  // ARCH-6/CUR-1b: old labelled snapshots predate either split shares or convert-before-split FX.
  // Account/earnings rounding compatibility is already enforced for every read in freshSnapshot.
  // Label-specific compatibility is additional: current-rounding account-only snapshots remain usable.
  const snapshot = options.byLabel && found && (found.labelShares !== true || found.labelHomeShares !== true) ? null : found;
  let query = db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '<', nextDay(date));
  if (snapshot) query = query.where('date', '>=', nextDay(snapshot.asOf));
  // the post-snapshot entries are converted with the books' currency, like the snapshot itself (CUR-1b, Codex #1086)
  const [accountsSnap, entriesSnap, workspace, nodes] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    query.get(),
    db.collection('workspaces').doc(workspaceId).get(),
    options.byLabel ? loadLabelValues(db, workspaceId) : [],
  ]);
  const homeCurrency = bookCurrencyOf(workspace.data());
  const accounts = accountsSnap.docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
  const entries = entriesSnap.docs.map(entryOf).filter(e => {
    const d = transactionDate(e);
    return d !== '' && d <= date && (!snapshot || d > snapshot.asOf);
  });
  const kinds = options.byLabel ? new Set([...labelKinds(entries.filter(isPostable)), ...Object.keys(snapshot?.byLabel || {})]) : [];
  const sums = sumEntries(entries, kinds, homeCurrency);
  const total = sumOf(snapshot?.accounts, sums.accounts);
  const result: BalancesAsOf = {
    workspaceId, date, accounts: prune(total),
    retainedEarnings: (snapshot?.retainedEarnings || 0) + calculateNetIncome(entries, accounts, '1970-01-01', date, homeCurrency).netIncome,
    snapshot: snapshot ? { asOf: snapshot.asOf, checksum: snapshot.checksum } : null,
    entriesRead: entries.length,
  };
  const gross = !snapshot || (snapshot.debits && snapshot.credits && snapshot.lines && snapshot.labelLines);
  if (gross) {
    result.debits = prune(plus(snapshot?.debits, sums.debits));
    result.credits = prune(plus(snapshot?.credits, sums.credits));
    result.lines = prune(plus(snapshot?.lines, sums.lines));
  }
  if (options.byLabel) {
    const byLabel: LabelCents = Object.create(null) as LabelCents;
    // a snapshot holds what the lines said; a value's code, name and spellings are one value here as in every report
    const readers = new Map([...kinds].map(kind => [kind, labelValueReader(kind, nodes)] as const));
    const valueOf = (kind: string, raw: string) => (raw === UNASSIGNED ? raw : readers.get(kind)!(raw));
    for (const kind of kinds) {
      const base = snapshot ? (ownValue(snapshot.byLabel, kind) ?? { [UNASSIGNED]: snapshot.accounts }) : {};
      const merged = new Map<string, CentsMap>();
      for (const [written, cents] of [...Object.entries(base), ...Object.entries(sums.byLabel[kind] || {})]) {
        const value = valueOf(kind, written);
        let into = merged.get(value);
        if (!into) { into = new Map(); merged.set(value, into); }
        for (const [id, c] of Object.entries(cents)) add(into, id, c);
      }
      byLabel[kind] = Object.fromEntries([...merged].map(([v, c]) => [v, prune(toCents(c))] as const).filter(([, c]) => Object.keys(c).length > 0));
    }
    result.byLabel = byLabel;
    if (gross) {
      const labelLines: Record<string, Cents> = Object.create(null) as Record<string, Cents>;
      for (const kind of kinds) {
        const base = snapshot ? (ownValue(snapshot.labelLines, kind) ?? { [UNASSIGNED]: Object.values(snapshot.lines || {}).reduce((a, b) => a + b, 0) }) : {};
        labelLines[kind] = prune(plus(base, sums.labelLines[kind] || {}));
      }
      result.labelLines = labelLines;
    }
  }
  return result;
}

function closedYearEndsFromLogs(lockDate: string, logs: Array<{ data(): unknown }>): string[] {
  if (!lockDate) return [];
  const ends = new Set<string>();
  for (const d of logs) {
    const data = d.data() as Record<string, unknown>;
    const details = (data.details || {}) as { closingDate?: unknown; lockPeriod?: unknown };
    if (details.lockPeriod === true && typeof details.closingDate === 'string' && DATE.test(details.closingDate) && details.closingDate <= lockDate) ends.add(details.closingDate);
  }
  return [...ends].sort(byCodeUnit);
}

/** Rebuild eligibility is shared by command plans and relock/job rebuilds. */
function snapshotNeedsRebuild(snapshot: PeriodBalances): boolean {
  return snapshot.stale === true || snapshot.homeRoundingVersion !== HOME_ROUNDING_VERSION
    || snapshot.labelShares !== true || snapshot.labelHomeShares !== true;
}

export function snapshotRebuildDates(existing: PeriodBalances[], workspace: Record<string, unknown> | undefined, logs: Array<{ data(): unknown }>): string[] {
  const lockDate = typeof workspace?.lockDate === 'string' ? workspace.lockDate : '';
  const have = new Map(existing.map(snapshot => [snapshot.asOf, snapshot]));
  const wanted = new Set([
    ...closedYearEndsFromLogs(lockDate, logs),
    ...existing.filter(snapshotNeedsRebuild).map(snapshot => snapshot.asOf),
  ]);
  return [...wanted].filter(asOf => !have.has(asOf) || snapshotNeedsRebuild(have.get(asOf)!)).sort(byCodeUnit);
}

/** Read-only plan for the dates that the snapshot rebuild command would write. */
export async function snapshotRebuildPlan(db: Firestore, workspaceId: string): Promise<string[]> {
  if (!(await periodBalancesReady(db))) return [];
  const [snapshots, workspace, logs] = await Promise.all([
    db.collection('periodBalances').where('workspaceId', '==', workspaceId).get(),
    db.collection('workspaces').doc(workspaceId).get(),
    db.collection('auditLogs').where('workspaceId', '==', workspaceId).where('action', '==', 'FISCAL_YEAR_CLOSE').get(),
  ]);
  return snapshotRebuildDates(
    snapshots.docs.map(doc => doc.data() as PeriodBalances),
    workspace.data(),
    logs.docs,
  );
}

/** Rebuild every stale/closed-year snapshot inside the command runner's single serializable transaction. */
export async function rebuildSnapshotsInTransaction(db: Firestore, tx: DbTransaction, workspaceId: string, builtBy = 'server'): Promise<{ built: string[] }> {
  if (!(await periodBalancesReady(db, tx))) return { built: [] };
  const [snapshots, workspace, logs] = await Promise.all([
    tx.get(db.collection('periodBalances').where('workspaceId', '==', workspaceId)),
    tx.get(db.collection('workspaces').doc(workspaceId)),
    tx.get(db.collection('auditLogs').where('workspaceId', '==', workspaceId).where('action', '==', 'FISCAL_YEAR_CLOSE')),
  ]);
  const built = snapshotRebuildDates(
    snapshots.docs.map(doc => doc.data() as PeriodBalances),
    workspace.data(),
    logs.docs,
  );
  const inputs = await Promise.all(built.map(asOf => readSnapshotInputs(db, tx, workspaceId, asOf)));
  const rebuilt = built.map((asOf, index) => snapshotFromEntries(
    workspaceId, asOf, inputs[index].accounts, inputs[index].entries, builtBy, bookCurrencyOf(workspace.data()),
  ));
  for (const snapshot of rebuilt) writeSnapshot(db, tx, snapshot);
  return { built };
}

/**
 * The rebuild path: the snapshots of years closed before L-123 (none yet), and every stale or old-format one. Run by the server
 * only (open question 3): on request of an owner, after a reopened range is closed again, and by a job.
 */
export async function rebuildSnapshots(db: Firestore, workspaceId: string, builtBy = 'server'): Promise<{ built: string[] }> {
  const built = await snapshotRebuildPlan(db, workspaceId);
  for (const asOf of built) await buildSnapshot(db, workspaceId, asOf, builtBy);
  return { built };
}

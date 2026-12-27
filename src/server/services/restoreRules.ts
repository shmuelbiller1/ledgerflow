import { isPostable, lineAmount, transactionDate } from '../../lib/txFilters';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { booksCurrency } from '../../lib/bookCurrency';
import { later, postingLock, worldValuesOfEntry, type PeriodLockSettings, type WorldPeriodLockSettings } from '../../lib/periodLock';
import type { ChartAccount, Transaction } from '../../types';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';

/** What restoring a backup must keep true (workspaceRestoreService.ts): where a label value is stored, and closed months. */

type CompanyLocks = Record<string, WorldPeriodLockSettings>;

/**
 * A label value is stored under "<books>_<label>_<code>" and says its code itself. A backup carries the code as its id, so
 * the row's key is made again here; without it the value would come back under its bare code and lose it. Backups of books
 * that an earlier restore left like that are put right the same way. The code may hold spaces, as when it is saved.
 */
export function labelValueRow(workspaceId: string, rawId: unknown, fields: Record<string, unknown>): { rowId: string; code: string } | undefined {
  const { dimensionId } = fields;
  if (typeof rawId !== 'string' || typeof dimensionId !== 'string' || !dimensionId.trim()) return undefined;
  const home = `${workspaceId}_${dimensionId}_`;
  const code = rawId.startsWith(home) ? rawId.slice(home.length) : rawId;
  if (!code.trim() || code.length > 120 || `${dimensionId}${code}`.includes('/')) return undefined;
  return { rowId: `${home}${code}`, code };
}

export const companyLocks = (workspace: DocumentData): CompanyLocks => {
  const locks = workspace.worldPeriodLocks;
  return locks && typeof locks === 'object' && !Array.isArray(locks) ? locks as CompanyLocks : {};
};

/** The closed months of each company after a restore: only forward, as for the whole books. A backup never opens one. */
export function companyLocksForward(now: CompanyLocks, inBackup: CompanyLocks): CompanyLocks {
  return Object.fromEntries([...new Set([...Object.keys(inBackup), ...Object.keys(now)])].map(code => {
    const [own, was] = [now[code], inBackup[code]];
    const dates = (a?: WorldPeriodLockSettings['beneath'], b?: WorldPeriodLockSettings['beneath']) => Object.fromEntries(
      (['lockDate', 'softLockDate'] as const).map(key => [key, later(a?.[key], b?.[key])] as const).filter(([, date]) => date));
    const beneath = dates(own?.beneath, was?.beneath);
    return [code, {
      ...was, ...own, ...dates(own, was), names: [...new Set([...(own?.names || []), ...(was?.names || [])])],
      // days that are open for a while are open in these books, not in the backup
      lockException: own?.lockException ?? null,
      ...(Object.keys(beneath).length ? { beneath } : {}),
    }];
  }));
}

const CLOSING_ACTIONS = ['PERIOD_CLOSED', 'PERIOD_REOPENED', 'PERIOD_PARTIAL_UNLOCK', 'PERIOD_RELOCKED', 'FISCAL_YEAR_CLOSE'];

/** Whether anybody closed or opened a month after the backup was made; a file that does not say when it was made counts as older. */
export async function closingChangedSince(db: Firestore, t: DbTransaction, workspaceId: string, exportedAt: unknown): Promise<boolean> {
  if (typeof exportedAt !== 'string') return true;
  const pressed = await t.get(db.collection('auditLogs').where('workspaceId', '==', workspaceId).where('action', 'in', CLOSING_ACTIONS));
  return pressed.docs.some(d => String(d.data()?.timestamp || '') >= exportedAt);
}

interface Books { entries: DocumentData[]; accounts: DocumentData[] }

/**
 * The first month that is closed for everybody (for the whole books, or for one company) and has other figures in the
 * backup; null when every closed month stays as it is. Accounts are matched by code or name, as an archive has new ids.
 */
export function changedClosedMonth(workspace: DocumentData, now: Books, inBackup: Books): string | null {
  const settings = workspace as PeriodLockSettings;
  const owner = String(workspace.uid || '');
  const currency = booksCurrency(workspace);
  const figures = ({ entries, accounts }: Books) => {
    const names = new Map((accounts as ChartAccount[]).map(a => [a.id, String(a.code || a.name || a.id)]));
    const sums = new Map<string, number>();
    for (const entry of entries as Transaction[]) {
      if (!isPostable(entry)) continue;
      const day = transactionDate(entry);
      if (postingLock(day, settings, owner, worldValuesOfEntry(entry, settings))?.kind !== 'hard') continue;
      for (const line of entry.lines || []) {
        const key = JSON.stringify([day.slice(0, 7), names.get(line.accountId) ?? line.accountId, worldValuesOfEntry({ dimensions: entry.dimensions, lines: [line] }, settings)]);
        sums.set(key, (sums.get(key) || 0) + lineAmount(line, entry, currency));
      }
    }
    return sums;
  };
  const [a, b] = [figures(now), figures(inBackup)];
  const months = [...new Set([...a.keys(), ...b.keys()])].filter(key => (a.get(key) || 0) !== (b.get(key) || 0)).map(key => (JSON.parse(key) as [string])[0]);
  return months.sort(byCodeUnit)[0] ?? null;
}

/** When a backup was last put back over these books, from their history. A deleted workspace that was brought back has the same word there, and no file. */
export async function lastRestoreAt(db: Firestore, workspaceId: string): Promise<string | null> {
  const found = await db.collection('auditLogs').where('workspaceId', '==', workspaceId).where('action', '==', 'WORKSPACE_RESTORED').get();
  return found.docs.map(doc => doc.data()).filter(row => (row.details as { counts?: unknown } | undefined)?.counts !== undefined)
    .reduce<string | null>((latest, row) => (String(row.timestamp) > (latest ?? '') ? String(row.timestamp) : latest), null);
}

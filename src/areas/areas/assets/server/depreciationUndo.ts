/**
 * A depreciation run is undone by reversing its entry. The assets carry what was posted for them, so they give it back
 * in the same transaction: otherwise the next run takes those months for posted and never posts them again.
 */
import type { DocumentData, DocumentReference, Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { DEPRECIATION_RUN, depreciationCharges } from '../reads/assetHistory';
import type { FixedAsset, Transaction } from '../../../types';
import { HttpError } from '../../../server/auth/requestUser';

export interface AssetGivenBack { ref: DocumentReference; update: { accumulatedDepreciationCents: number; depreciatedThrough: string | null; updatedAt: string } }

/**
 * Whether something was done with the asset on the depreciation of `month`, which would no longer add up without it. A
 * month can have more than one run (work added after the first): what was done before this run does not rest on it.
 */
function usedSince(asset: FixedAsset, month: string, before: (transactionId: string) => boolean): 'sold' | 'moved' | undefined {
  if (asset.status === 'disposed') return 'sold';
  if ((asset.partialDisposals || []).some(p => (p.before?.depreciatedThrough ?? '') >= month && !before(p.transactionId))) return 'sold';
  const carried = (asset.transfers || []).some(m => m.transactionId && (m.through === undefined ? String(m.date).slice(0, 7) : m.through ?? '') >= month && !before(m.transactionId));
  return carried ? 'moved' : undefined;
}

/** When a row was written, to compare two of them; undefined when it does not say. */
const writtenAt = (row: DocumentData | undefined): number | undefined => {
  const at = row?.createdAt as { toMillis?: () => number } | string | undefined;
  const ms = typeof at === 'string' ? Date.parse(at) : at?.toMillis?.();
  return Number.isFinite(ms) ? ms : undefined;
};

/** What each asset of a run gets back when its entry is reversed; read before any write. Undefined for another entry. */
export async function depreciationToUndo(db: Firestore, t: DbTransaction, entry: Transaction): Promise<AssetGivenBack[] | undefined> {
  if (entry.metadata?.type !== DEPRECIATION_RUN) return undefined;
  const month = String(entry.metadata.month || String(entry.date).slice(0, 7));
  const amounts = depreciationCharges([entry]);
  if (amounts.size === 0) return [];
  const runs = (await t.get(db.collection('transactions').where('workspaceId', '==', entry.workspaceId).where('metadata.type', '==', DEPRECIATION_RUN))).docs.map(d => ({ ...d.data(), id: d.id }) as Transaction);
  const others = depreciationCharges(runs.filter(r => r.id !== entry.id));
  const now = new Date().toISOString();
  const back: AssetGivenBack[] = [];
  for (const [assetId, charges] of amounts) {
    const ref = db.collection('assets').doc(assetId);
    const asset = (await t.get(ref)).data() as FixedAsset | undefined;
    if (!asset || asset.workspaceId !== entry.workspaceId) continue; // removed from the register: nothing carries it
    const entries = [...(asset.partialDisposals || []), ...(asset.transfers || [])].flatMap(x => x.transactionId ?? []);
    const rows = entries.length ? await t.getAll(...entries.map(x => db.collection('transactions').doc(x))) : [];
    const written = new Map(rows.map(r => [r.id, writtenAt(r.data())])), run = writtenAt(entry);
    const used = usedSince(asset, month, x => run !== undefined && (written.get(x) ?? Infinity) < run);
    if (used === 'sold') throw new HttpError(`${asset.name} was sold or scrapped, whole or in part, after this depreciation; undo that on the asset first`, 409);
    if (used === 'moved') throw new HttpError(`${asset.name} was moved with this depreciation; undo the move on the asset first`, 409);
    // the last month that still stands for it: another run, or a part sold (which posts its months itself)
    const months = [...(others.get(assetId) || []).map(c => c.month), ...(asset.partialDisposals || []).map(p => p.date.slice(0, 7))].sort((a, b) => a.localeCompare(b));
    back.push({ ref, update: {
      accumulatedDepreciationCents: Math.max(0, (asset.accumulatedDepreciationCents || 0) - charges.reduce((sum, c) => sum + c.cents, 0)),
      depreciatedThrough: months.at(-1) ?? null, updatedAt: now,
    } });
  }
  return back;
}

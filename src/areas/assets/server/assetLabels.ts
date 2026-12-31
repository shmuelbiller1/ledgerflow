/**
 * Under which labels (branch, project…) the books keep a fixed asset, and what its entries post there.
 *
 * An asset says its labels itself (`dimensions`, given when it is added or moved). One saved without them gets its bill
 * line's labels with its first depreciation or sale. One whose depreciation was already posted without labels keeps
 * posting it so until somebody moves the asset: what is taken back has to be taken from where it is.
 */
import type { Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { labelKey } from '../../../kernel/templates/TransactionTemplates';
import { disposalLines, type DisposalAccounts, type DisposalInput, type DisposalLine } from '../domain/assetDisposal';
import { lineLabels } from '../../../services/ledgerPost/creditLabels';
import type { Bill, FixedAsset } from '../../../types';

type Labels = Record<string, string> | undefined;

export interface AssetLabels {
  cost: Labels;
  depreciation: Labels;
  /** the labels to save on the asset: it had none of its own, and takes its bill line's from now on */
  adopted?: Record<string, string>;
}

export async function assetLabels(db: Firestore, t: DbTransaction, asset: FixedAsset): Promise<AssetLabels> {
  if (asset.dimensions) { const own = lineLabels(asset); return { cost: own, depreciation: own }; }
  const bill = asset.sourceBillId ? (await t.get(db.collection('bills').doc(asset.sourceBillId))).data() as Bill | undefined : undefined;
  const line = bill?.workspaceId === asset.workspaceId ? bill?.splits?.[asset.sourceBillLine ?? 0] : undefined;
  const cost = lineLabels(line as { dimensions?: Record<string, string> } | undefined);
  if (!cost || (asset.accumulatedDepreciationCents || 0) > 0) return { cost, depreciation: undefined };
  return { cost, depreciation: cost, adopted: cost };
}

export const underOneLabel = (labels: AssetLabels) => labelKey(labels.cost) === labelKey(labels.depreciation);

export const under = <L extends object>(lines: readonly L[], labels: Labels): Array<L & { dimensions?: Record<string, string> }> =>
  lines.map(l => ({ ...l, ...(labels ? { dimensions: { ...labels } } : {}) }));

/**
 * The entry of a sale or disposal. When the depreciation is under other labels than the cost, each side balances by
 * itself: the branch that holds the cost gets the money and the loss, and taking the depreciation back is a gain where it is.
 */
export function labelledDisposalLines(input: DisposalInput, accounts: DisposalAccounts, labels: AssetLabels): DisposalLine[] {
  if (underOneLabel(labels)) return under(disposalLines(input, accounts), labels.cost);
  return [
    ...under(disposalLines({ ...input, postedDepreciationCents: 0, catchUpCents: 0 }, accounts), labels.cost),
    ...under(disposalLines({ ...input, costCents: 0, proceedsCents: 0 }, accounts), labels.depreciation),
  ];
}

type Account = { id: string; name: string };

/**
 * The entry of a move to other accounts, other labels or both: cost and depreciation leave where they are and arrive
 * where they go. When the labels change, what is left of its value passes through `between` (if there is one), so both
 * branches balance. `costStays`: the books already keep the cost where it goes, only the depreciation follows.
 */
export function movedAssetLines(
  amounts: { costCents: number; accumulatedCents: number },
  from: { asset?: Account; accumulated?: Account; labels: AssetLabels },
  to: { asset?: Account; accumulated?: Account; labels: Labels },
  options: { between?: Account; costStays?: boolean } = {},
): DisposalLine[] {
  const lines: DisposalLine[] = [];
  const move = (cents: number, out: Account | undefined, into: Account | undefined, labels: Labels) => {
    if (!out || !into || !cents) return;
    const otherLabels = labelKey(labels) !== labelKey(to.labels);
    if (out.id === into.id && !otherLabels) return;
    const line = (account: Account, amountCents: number, at: Labels) => under([{ accountId: account.id, accountName: account.name, amountCents }], at)[0];
    lines.push(line(into, cents, to.labels), line(out, -cents, labels));
    if (otherLabels && options.between) lines.push(line(options.between, -cents, to.labels), line(options.between, cents, labels));
  };
  move(amounts.costCents, from.asset, to.asset, options.costStays ? to.labels : from.labels.cost);
  move(-amounts.accumulatedCents, from.accumulated, to.accumulated, from.labels.depreciation);
  const byKey = new Map<string, DisposalLine>();
  for (const l of lines) {
    const key = `${l.accountId}|${labelKey(l.dimensions)}`;
    const at = byKey.get(key);
    byKey.set(key, at ? { ...at, amountCents: at.amountCents + l.amountCents } : l);
  }
  return [...byKey.values()].filter(l => l.amountCents !== 0);
}

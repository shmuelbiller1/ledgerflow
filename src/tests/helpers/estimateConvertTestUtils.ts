import { runRegisteredCommand, type CommandRunnerDependencies } from '../../server/utils/commandExecutor';
import { estimateConvertCommand } from '../../server/commands/estimates';
import { convertEstimateToInvoice } from '../../lib/estimateConverter';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedWorkspace, workspaceId } from './commandTestUtils';
import type { Estimate } from '../../types';

/** The books a draft invoice is prepared against (the A-185 harness): accounts, the customer, open tables. */
export function seedBooks(db: MemoryDb, ws: string): void {
  Object.assign(db, { tablesExist: async () => true });
  seedWorkspace(db, ws);
  const accounts = [
    { id: `${ws}_cash`, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${ws}_ar`, name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: `${ws}_sales`, name: 'Sales Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: `${ws}_tax`, name: 'Sales Tax Payable', type: 'liability', category: 'Taxes', code: '2200' },
  ];
  for (const account of accounts) db.seed(`chartAccounts/${account.id}`, { workspaceId: ws, uid: owner.uid, balanceCents: 0, ...account });
  db.seed(`customers/${ws}_c1`, { id: `${ws}_c1`, workspaceId: ws, uid: owner.uid, name: 'Bright Side Co' });
}

export type Row = Record<string, unknown>;

export const quote = (fields: Row = {}): Row => ({
  id: 'est_1', workspaceId, uid: owner.uid, number: 'EST-1042', customerId: `${workspaceId}_c1`, customerName: 'Bright Side Co',
  date: '2026-11-16', expiryDate: '2026-12-16', amountCents: 250_000, currency: 'USD', status: 'sent',
  lines: [{ description: 'Five chairs', quantity: 5, unitPriceCents: 50_000, amountCents: 250_000 }],
  ...fields,
});

/** The invoice document exactly as the screen sends it: the converter's draft, its number and the link back. */
export function buildWholeInvoice(est: Row, number = 'INV-1001'): Record<string, unknown> {
  const { id: _id, uid: _uid, workspaceId: _ws, ...draft } = convertEstimateToInvoice(est as unknown as Estimate);
  return {
    ...draft,
    id: `invoice-${number.toLowerCase()}`,
    uid: owner.uid,
    workspaceId,
    createdAt: '2026-12-11T10:00:00.000Z',
    number,
    currency: String(est.currency || 'USD'),
    metadata: { convertedFromEstimateId: est.id, convertedFromEstimateNumber: est.number },
  };
}

/** Serialize commits the way PostgreSQL's SERIALIZABLE isolation does: transactions run one at a time. */
export class SerialDb extends MemoryDb {
  private tail: Promise<unknown> = Promise.resolve();
  override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
    const next = this.tail.then(() => super.runTransaction(handler));
    this.tail = next.catch(() => undefined);
    return next as Promise<T>;
  }
}

export function runConvert(db: MemoryDb, input: unknown, user = owner, deps?: CommandRunnerDependencies, operationId?: string) {
  return runRegisteredCommand(fakeRequest(user, { workspaceId, input }, operationId), { definition: estimateConvertCommand, workspaceId, input },
    deps ?? runnerDependencies(db));
}

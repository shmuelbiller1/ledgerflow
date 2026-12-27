import { runRegisteredCommand, type CommandRunnerDependencies } from '../../server/utils/commandExecutor';
import { estimateConvertCommand } from '../../server/commands/estimates';
import { convertEstimateToInvoice } from '../../lib/estimateConverter';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedBooks, workspaceId } from './commandTestUtils';
import type { Estimate } from '../../types';
import type { DomainEventEnvelope } from '../../server/events/domainEvents';

export { seedBooks, SerialDb } from './commandTestUtils';

export type Row = Record<string, unknown>;

export const quote = (fields: Row = {}): Row => ({
  id: 'est_1', workspaceId, uid: owner.uid, number: 'EST-1042', customerId: `${workspaceId}_c1`, customerName: 'Bright Side Co',
  date: '2026-11-16', expiryDate: '2027-12-16', amountCents: 250_000, currency: 'USD', status: 'sent',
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

/** A serial database with the books seeded and one accepted order at `estimates/est_1`. */
export function seedAcceptedOrder(db: MemoryDb): Row {
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  return order;
}

/** Runner dependencies whose outbox records delivered events in order. */
export function captureOutbox(db: MemoryDb) {
  const events: DomainEventEnvelope[] = [];
  const dependencies = runnerDependencies(db);
  dependencies.outboxWriter = (_ctx, _tx, envelopes) => { events.push(...envelopes); return []; };
  return { events, dependencies };
}

export function runConvert(db: MemoryDb, input: unknown, user = owner, deps?: CommandRunnerDependencies, operationId?: string) {
  return runRegisteredCommand(fakeRequest(user, { workspaceId, input }, operationId), { definition: estimateConvertCommand, workspaceId, input },
    deps ?? runnerDependencies(db));
}

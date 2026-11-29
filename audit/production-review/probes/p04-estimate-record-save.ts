// P-04-6: record.save on an accepted estimate. estimate.save refuses lines/amountCents once accepted, and
// plainRecordGuards locks ESTIMATE_DEAL_KEYS — which name totalCents/items, while estimates store amountCents.
import { recordSaveCommand } from '../../../src/server/commands/plainRecords';
const accepted = { id: 'est1', workspaceId: 'ws1', status: 'accepted', customerId: 'c1', currency: 'USD', amountCents: 10_000, orderedAt: '2026-10-01T00:00:00Z',
  lines: [{ description: 'Widget', quantity: 1, unitPriceCents: 10_000, amountCents: 10_000 }], milestones: [{ id: 'm1', label: 'Deposit', percent: 50 }] };
let written: Record<string, unknown> | undefined;
const db = { collection: () => ({ doc: (id?: string) => ({ id: id || 'new' }) }) };
const tx = { get: async () => ({ exists: true, data: () => structuredClone(accepted) }), set: (_r: unknown, row: Record<string, unknown>) => { written = row; } };
const ctx = { db, workspaceId: 'ws1', actor: 'u_book', role: 'bookkeeper', user: { uid: 'u_book' }, workspace: {} } as never;
for (const [label, data] of [['lines (guarded key)', { lines: [] }], ['amountCents', { amountCents: 50_000 }], ['milestones', { milestones: [{ id: 'm1', label: 'All', percent: 100 }] }]] as const) {
  written = undefined;
  try { await recordSaveCommand.handler(ctx, tx as never, { collection: 'estimates', id: 'est1', data } as never); console.log(`${label.padEnd(20)} ACCEPTED → ${JSON.stringify(Object.fromEntries(Object.entries(written!).filter(([k]) => k in data)))}`); }
  catch (e) { console.log(`${label.padEnd(20)} REFUSED  → ${(e as Error).message}`); }
}

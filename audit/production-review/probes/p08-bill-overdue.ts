// P-08-7: bills list "Overdue" badge (src/components/purchases/billColumns.tsx:111) vs the bill page (BillRecordPage.tsx:109).
// Run: TZ=America/New_York npx tsx audit/production-review/probes/p08-bill-overdue.ts
import { daysOverdue } from '../../../src/lib/aging';
const listRule = (b: { dueDate?: string; status: string }, now: Date) => Boolean(b.dueDate && new Date(b.dueDate) < now && b.status !== 'paid' && b.status !== 'void');
const now = new Date(2026, 10, 22, 10, 0, 0); // 22 Nov 2026 10:00 local
const today = '2026-11-22';
for (const b of [{ id: 'due today', dueDate: '2026-11-22', status: 'open', totalCents: 50_000, amountPaidCents: 0 }, { id: 'draft, due yesterday', dueDate: '2026-11-21', status: 'draft', totalCents: 50_000, amountPaidCents: 0 }]) {
  let page: unknown; try { page = daysOverdue(b as never, today); } catch (e) { page = (e as Error).message; }
  console.log(`TZ=${process.env.TZ} now=${now.toString().slice(0, 24)} bill "${b.id}" (${b.status}, due ${b.dueDate}): list badge Overdue=${listRule(b, now)} | bill page daysOverdue=${page}`);
}

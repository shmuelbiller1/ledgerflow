import type { Deal, Lead } from '../model';
import { addDaysYMD, getLocalDateISO } from '../../../lib/calendarDate';

const SAMPLE_UID = 'owner-sample';
const CURRENCY = 'USD';

/** A few made-up leads and deals for the guest sample books. Nothing here touches real books. */
export function guestCrmSampleRows(workspaceId: string, today = getLocalDateISO()): { leads: Lead[]; deals: Deal[] } {
  const stamp = `${today}T09:00:00.000Z`;
  const lead = (id: string, name: string, companyName: string, email: string, source: string, notes?: string): Lead => ({
    id, uid: SAMPLE_UID, workspaceId, name, companyName, email, source, ...(notes ? { notes } : {}),
    ownerUid: SAMPLE_UID, createdBy: SAMPLE_UID, createdAt: stamp, updatedAt: stamp,
  });
  const deal = (id: string, title: string, leadId: string, expectedAmountCents: number, stage: string, closeInDays: number): Deal => ({
    id, uid: SAMPLE_UID, workspaceId, title, leadId, expectedAmountCents, currency: CURRENCY,
    expectedCloseDate: addDaysYMD(today, closeInDays), stage, ownerUid: SAMPLE_UID, labels: {},
    createdBy: SAMPLE_UID, createdAt: stamp, updatedAt: stamp,
  });
  const leads = [
    lead('sample-lead-northwind', 'Dana Levi', 'Northwind Traders', 'dana@example.test', 'Referral', 'Asked about a spring order.'),
    lead('sample-lead-harborlight', 'Maya Chen', 'Harborlight Studio', 'maya@example.test', 'Website', 'Needs new signs for two rooms.'),
    lead('sample-lead-cedar', 'Tomas Novak', 'Cedar & Pine Ltd', 'tomas@example.test', 'Trade show', 'Wants a yearly supply plan.'),
  ];
  const deals = [
    deal('sample-deal-northwind', 'Northwind spring order', leads[0].id, 185_000, 'new', 14),
    deal('sample-deal-harborlight', 'Harborlight signs', leads[1].id, 320_000, 'qualified', 30),
    deal('sample-deal-cedar', 'Cedar & Pine yearly supply', leads[2].id, 540_000, 'proposal', 45),
  ];
  return { leads, deals };
}

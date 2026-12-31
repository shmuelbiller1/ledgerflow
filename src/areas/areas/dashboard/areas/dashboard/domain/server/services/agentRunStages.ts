/**
 * #1470 D01: what happened to each evidence step, read from the stored bill/outbox rows.
 * Read-only: the run view never treats a proposal or a draft as posted or paid.
 */
import type { Firestore } from '../db/firestore';
import type { AgentRunRecord, AgentRunStep } from './agentRuns';

import type {
  AgentRunStepStages, EvidenceStageState, RecordStageState, PaymentStageState, DeliveryStageState,
} from '../../services/agentRuns';
export type { AgentRunStepStages } from '../../services/agentRuns';

type BillRow = {
  id?: string;
  status?: string;
  number?: string;
  documentNumber?: string;
  amountCents?: number;
  amountPaidCents?: number;
};

type OutboxRow = { status?: string; envelope?: { entityId?: string } };

function evidenceOf(step: AgentRunStep): AgentRunStepStages['evidence'] {
  const state: EvidenceStageState = step.status === 'needs_reading'
    ? 'needs_reading'
    : step.status === 'prepared' || step.linked
      ? 'linked'
      : step.proposal ? 'proposed' : 'none';
  return { state, documentId: step.canonicalDocumentId || step.documentId, sourceVersion: step.sourceVersion };
}

function recordOf(bill: BillRow | null, hasBillId: boolean, unavailable: boolean): RecordStageState {
  if (!hasBillId) return 'none';
  if (unavailable) return 'unavailable';
  if (!bill) return 'deleted';
  const status = String(bill.status || '').toLowerCase();
  if (status === 'void' || status === 'cancelled' || status === 'rejected') return 'void';
  const total = Math.max(0, Math.round(Number(bill.amountCents) || 0));
  const paid = Math.max(0, Math.round(Number(bill.amountPaidCents) || 0));
  if (status === 'draft') return 'draft';
  if (status === 'paid' || (total > 0 && paid >= total)) return 'paid';
  if (status === 'partially_paid' || status === 'partly_paid') return 'partly_paid';
  if (['pending', 'approved', 'unpaid', 'overdue'].includes(status)) return 'posted';
  if (paid > 0 && paid < total) return 'partly_paid';
  if (status === 'deleted') return 'deleted';
  return 'other';
}

function paymentOf(bill: BillRow | null, record: RecordStageState): AgentRunStepStages['payment'] {
  if (record === 'unavailable') return { state: 'unknown', amountPaidCents: 0, totalCents: 0 };
  if (!bill || record === 'deleted' || record === 'void' || record === 'none') return { state: 'none', amountPaidCents: 0, totalCents: 0 };
  const total = Math.max(0, Math.round(Number(bill.amountCents) || 0));
  const paid = Math.max(0, Math.round(Number(bill.amountPaidCents) || 0));
  const state: PaymentStageState = record === 'paid' || (total > 0 && paid >= total) ? 'paid' : paid > 0 ? 'partly_paid' : 'unpaid';
  return { state, amountPaidCents: paid, totalCents: total };
}

export async function buildRunStepStages(
  db: Firestore,
  run: Pick<AgentRunRecord, 'workspaceId' | 'steps'>,
): Promise<Record<string, AgentRunStepStages>> {
  const billIds = [...new Set(run.steps.map(step => step.billId).filter((id): id is string => Boolean(id)))];
  const bills = new Map<string, BillRow>();
  const unavailableBills = new Set<string>();
  await Promise.all(billIds.map(async id => {
    try {
      const snap = await db.collection('bills').doc(id).get();
      const data = snap.data() as BillRow | undefined;
      if (snap.exists && data && (data as { workspaceId?: string }).workspaceId === run.workspaceId) {
        bills.set(id, { ...data, id: data.id || id });
      }
    } catch {
      // A failed read is not evidence that the bill was deleted; report it as unavailable.
      unavailableBills.add(id);
    }
  }));
  const eventsByBill = new Map<string, OutboxRow[]>();
  if (billIds.length > 0) {
    try {
      const PAGE = 500;
      let offset = 0;
      while (true) {
        const snap = await db.collection('outboxEvents')
          .where('workspaceId', '==', run.workspaceId)
          .where('envelope.entityId', 'in', billIds)
          .limit(PAGE)
          .offset(offset)
          .get();
        for (const doc of snap.docs) {
          const row = doc.data() as OutboxRow;
          const entityId = row.envelope?.entityId;
          if (!entityId) continue;
          eventsByBill.set(entityId, [...(eventsByBill.get(entityId) || []), row]);
        }
        offset += snap.docs.length;
        if (snap.docs.length < PAGE) break;
      }
    } catch {
      // Delivery stays unknown ('none') rather than failing the whole run view.
    }
  }

  return buildStagesFromRows(run, bills, unavailableBills, eventsByBill);
}

function buildStagesFromRows(
  run: Pick<AgentRunRecord, 'workspaceId' | 'steps'>,
  bills: Map<string, BillRow>,
  unavailableBills: Set<string>,
  eventsByBill: Map<string, OutboxRow[]>,
): Record<string, AgentRunStepStages> {
  const stages: Record<string, AgentRunStepStages> = {};
  for (const step of run.steps) {
    const bill = step.billId ? bills.get(step.billId) ?? null : null;
    const record = recordOf(bill, Boolean(step.billId), Boolean(step.billId && unavailableBills.has(step.billId)));
    const events = step.billId ? eventsByBill.get(step.billId) || [] : [];
    const statuses = events.map(event => String(event.status || 'pending'));
    const delivery: DeliveryStageState = events.length === 0
      ? 'none'
      : statuses.some(status => status === 'dead_letter') ? 'failed'
        : statuses.some(status => ['pending', 'processing', 'retry'].includes(status)) ? 'pending'
          : statuses.every(status => status === 'delivered') ? 'delivered'
            : 'pending';
    stages[step.documentId] = {
      evidence: evidenceOf(step),
      proposal: { state: step.proposal ? (step.billId ? 'draft_created' : 'proposed') : 'none' },
      record: {
        state: record,
        ...(step.billId ? { billId: step.billId } : {}),
        ...(bill && (bill.number || bill.documentNumber) ? { billNumber: String(bill.number || bill.documentNumber) } : {}),
      },
      payment: paymentOf(bill, record),
      delivery: { state: delivery, events: events.length },
    };
  }
  return stages;
}

/** Load bills and outbox rows for many runs at once, for the run list. */
export async function buildRunStepStagesForRuns(
  db: Firestore,
  workspaceId: string,
  runs: Pick<AgentRunRecord, 'workspaceId' | 'steps'>[],
): Promise<Record<string, AgentRunStepStages>[]> {
  const billIds = [...new Set(runs.flatMap(run => run.steps.map(step => step.billId)).filter((id): id is string => Boolean(id)))];
  const bills = new Map<string, BillRow>();
  const unavailableBills = new Set<string>();
  if (billIds.length > 0) {
    try {
      for (let i = 0; i < billIds.length; i += 500) {
        const refs = billIds.slice(i, i + 500).map(id => db.collection('bills').doc(id));
        const snaps = await db.getAll(...refs);
        for (const snap of snaps) {
          const data = snap.data() as BillRow | undefined;
          if (snap.exists && data && (data as { workspaceId?: string }).workspaceId === workspaceId) {
            bills.set(snap.id, { ...data, id: data.id || snap.id });
          }
        }
      }
    } catch {
      for (const id of billIds) unavailableBills.add(id);
    }
  }
  const eventsByBill = new Map<string, OutboxRow[]>();
  if (billIds.length > 0) {
    try {
      const PAGE = 500;
      for (let i = 0; i < billIds.length; i += 30) {
        const chunk = billIds.slice(i, i + 30);
        let offset = 0;
        while (true) {
          const snap = await db.collection('outboxEvents')
            .where('workspaceId', '==', workspaceId)
            .where('envelope.entityId', 'in', chunk)
            .limit(PAGE)
            .offset(offset)
            .get();
          for (const doc of snap.docs) {
            const row = doc.data() as OutboxRow;
            const entityId = row.envelope?.entityId;
            if (!entityId) continue;
            eventsByBill.set(entityId, [...(eventsByBill.get(entityId) || []), row]);
          }
          offset += snap.docs.length;
          if (snap.docs.length < PAGE) break;
        }
      }
    } catch {
      // Delivery stays unknown ('none') rather than failing the whole run list.
    }
  }
  return runs.map(run => buildStagesFromRows(run, bills, unavailableBills, eventsByBill));
}

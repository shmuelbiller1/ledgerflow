/**
 * CRM read routes (docs/design/CRM.md §3), mounted at /api/v1/workspaces/:workspaceId/crm.
 * Every route checks membership (the mount checks the workspace role), applies the central company
 * scope before it reads or totals, and never writes. Writes go through the crm.* commands only.
 */
import express from 'express';
import { getDb } from '../../../server/db/firestore';
import { companyScopeFor, visibleDeals } from '../domain/companyScope';
import { forecastRows, type ForecastRate } from '../domain/forecast';
import { crmStagesOf, type Deal, type Lead } from '../model';
import { paidReading } from '../domain/paid';

export const crmRouter = express.Router({ mergeParams: true });

type Row = Record<string, unknown>;
const param = (req: express.Request, key: string) => String((req.params as Record<string, string>)[key] ?? '');
const queryText = (req: express.Request, key: string) => {
  const value = req.query[key];
  return typeof value === 'string' ? value.trim() : '';
};

async function workspaceOf(workspaceId: string): Promise<Row> {
  const snapshot = await getDb().collection('workspaces').doc(workspaceId).get();
  return (snapshot.data() as Row | undefined) || {};
}

async function rowsOf(collection: string, workspaceId: string): Promise<Row[]> {
  const snapshot = await getDb().collection(collection).where('workspaceId', '==', workspaceId).get();
  return snapshot.docs.map(doc => ({ ...(doc.data() as Row), id: doc.id }));
}

function matchesQuery(deal: Deal, q: string, lead: Lead | undefined): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [deal.title, deal.currency, deal.stage, lead?.name, lead?.companyName].some(value => String(value || '').toLowerCase().includes(needle));
}

interface PersonRow { uid: string; name: string; email?: string }

/** People choices show a name or email, never only the raw uid. */
async function peopleOf(workspace: Row): Promise<PersonRow[]> {
  const uids = [...new Set([
    ...(workspace.uid ? [String(workspace.uid)] : []),
    ...(Array.isArray(workspace.members) ? workspace.members.map(String) : []),
    ...(workspace.roles && typeof workspace.roles === 'object' ? Object.keys(workspace.roles as Row) : []),
  ])].filter(Boolean);
  if (uids.length === 0) return [];
  const docs = await getDb().getAll(...uids.map(uid => getDb().collection('users').doc(uid)));
  return uids.map((uid, index) => {
    const data = (docs[index]?.data() as Row | undefined) || {};
    const email = typeof data.email === 'string' ? data.email : undefined;
    const name = String(data.displayName || email || uid);
    return { uid, name, ...(email ? { email } : {}) };
  });
}

/** Invoices made from these estimates (whole or parts of an order), also when another screen made them. */
async function invoicesFromEstimates(workspaceId: string, estimateIds: string[]): Promise<Row[]> {
  const found = await Promise.all([...new Set(estimateIds.filter(Boolean))].map(id => getDb().collection('invoices')
    .where('workspaceId', '==', workspaceId).where('metadata.convertedFromEstimateId', '==', id).get()));
  return found.flatMap(snapshot => snapshot.docs.map(doc => ({ ...(doc.data() as Row), id: doc.id })));
}

async function rowsByIds(collection: string, workspaceId: string, ids: string[]): Promise<Row[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const docs = await getDb().getAll(...unique.map(id => getDb().collection(collection).doc(id)));
  return docs
    .filter(doc => doc.exists && (doc.data() as Row | undefined)?.workspaceId === workspaceId)
    .map(doc => ({ ...(doc.data() as Row), id: doc.id }));
}

crmRouter.get('/leads', async (req, res) => {
  try {
    const workspaceId = param(req, 'workspaceId');
    const q = queryText(req, 'q').toLowerCase();
    const owner = queryText(req, 'ownerUid');
    const workspace = await workspaceOf(workspaceId);
    const leads = (await rowsOf('leads', workspaceId)) as unknown as Lead[];
    const people = await peopleOf(workspace);
    const shown = leads
      .filter(lead => (!owner || lead.ownerUid === owner) && (!q || [lead.name, lead.companyName, lead.email, lead.phone, lead.source].some(value => String(value || '').toLowerCase().includes(q))))
      .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
    res.json({ status: 'success', leads: shown, people });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'The leads could not be read', details: err instanceof Error ? err.message : String(err) });
  }
});

crmRouter.get('/deals', async (req, res) => {
  try {
    const workspaceId = param(req, 'workspaceId');
    const workspace = await workspaceOf(workspaceId);
    const scope = companyScopeFor(workspace, 'person');
    const [deals, leads] = await Promise.all([rowsOf('deals', workspaceId) as unknown as Promise<Deal[]>, rowsOf('leads', workspaceId) as unknown as Promise<Lead[]>]);
    const leadById = new Map(leads.map(lead => [lead.id, lead]));
    const q = queryText(req, 'q');
    const stage = queryText(req, 'stage');
    const owner = queryText(req, 'ownerUid');
    const shown = visibleDeals(deals, scope)
      .filter(deal => (!stage || deal.stage === stage) && (!owner || deal.ownerUid === owner) && matchesQuery(deal, q, deal.leadId ? leadById.get(deal.leadId) : undefined))
      .sort((a, b) => String(a.expectedCloseDate || '').localeCompare(String(b.expectedCloseDate || '')) || a.title.localeCompare(b.title));
    res.json({ status: 'success', deals: shown, stages: crmStagesOf(workspace), scope, people: await peopleOf(workspace) });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'The deals could not be read', details: err instanceof Error ? err.message : String(err) });
  }
});

crmRouter.get('/deals/:dealId', async (req, res) => {
  try {
    const workspaceId = param(req, 'workspaceId');
    const dealId = param(req, 'dealId');
    const workspace = await workspaceOf(workspaceId);
    const scope = companyScopeFor(workspace, 'person');
    const dealSnapshot = await getDb().collection('deals').doc(dealId).get();
    const dealData = dealSnapshot.data() as Row | undefined;
    const deal = dealSnapshot.exists && dealData && dealData.workspaceId === workspaceId
      ? visibleDeals([{ ...dealData, id: dealId } as unknown as Deal], scope)[0]
      : undefined;
    if (!deal) return res.status(404).json({ status: 'error', message: 'That deal is not in this workspace.', code: 'NOT_FOUND' });
    const [leadRows, linkedEstimates, linkedInvoices, taskRows, people] = await Promise.all([
      deal.leadId ? rowsByIds('leads', workspaceId, [deal.leadId]) : Promise.resolve([]),
      rowsByIds('estimates', workspaceId, deal.estimateIds ?? []),
      // Only the deal's own invoices and those made from its estimates, never the whole book.
      Promise.all([
        rowsByIds('invoices', workspaceId, deal.invoiceIds ?? []),
        invoicesFromEstimates(workspaceId, deal.estimateIds ?? []),
      ]).then(([linked, made]) => [...new Map([...linked, ...made].map(row => [String(row.id), row])).values()]),
      // The deal's own task rows only: indexed by the record they point at.
      getDb().collection('documents').where('workspaceId', '==', workspaceId).where('kind', '==', 'task')
        .where('record.type', '==', 'deal').where('record.id', '==', deal.id).get()
        .then(snapshot => snapshot.docs.map(doc => ({ ...(doc.data() as Row), id: doc.id }))),
      peopleOf(workspace),
    ]);
    const linkedIds = [...(deal.estimateIds ?? []), ...(deal.invoiceIds ?? []), ...linkedInvoices.map(row => String(row.id))];
    const historyIds = [...new Set([deal.id, ...linkedIds])];
    // The audit trail is searched by entity id rather than read whole.
    const history = await getDb().collection('auditLogs').where('workspaceId', '==', workspaceId).where('entityId', 'in', historyIds).get()
      .then((snapshot): Row[] => snapshot.docs.map(doc => ({ ...(doc.data() as Row), id: doc.id })));
    const estimateOrder = new Map((deal.estimateIds ?? []).map((id, index) => [id, index]));
    const invoiceOrder = new Map([...(deal.invoiceIds ?? []), ...linkedInvoices.map(row => String(row.id))].map((id, index) => [id, index]));
    linkedEstimates.sort((a, b) => (estimateOrder.get(String(a.id)) ?? 0) - (estimateOrder.get(String(b.id)) ?? 0));
    linkedInvoices.sort((a, b) => (invoiceOrder.get(String(a.id)) ?? 0) - (invoiceOrder.get(String(b.id)) ?? 0));
    const sortedHistory = history
      .filter(row => (row.entityType === 'deals' && row.entityId === deal.id) || linkedIds.includes(String(row.entityId)))
      .sort((a, b) => String(b.timestamp || b.createdAt || '').localeCompare(String(a.timestamp || a.createdAt || '')))
      .slice(0, 100);
    res.json({
      status: 'success', deal,
      lead: leadRows[0] || null,
      estimates: linkedEstimates, invoices: linkedInvoices, ...paidReading(deal, linkedInvoices, linkedEstimates),
      tasks: taskRows, history: sortedHistory, people,
      notes: (deal.metadata as Row | undefined)?.recordNotes || [],
    });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'The deal could not be read', details: err instanceof Error ? err.message : String(err) });
  }
});

crmRouter.get('/forecast', async (req, res) => {
  try {
    const workspaceId = param(req, 'workspaceId');
    const workspace = await workspaceOf(workspaceId);
    const deals = (await rowsOf('deals', workspaceId)) as unknown as Deal[];
    const from = queryText(req, 'from') || '0000-01';
    const to = queryText(req, 'to') || '9999-12';
    const targetCurrency = queryText(req, 'targetCurrency').toUpperCase();
    const rate = Number(queryText(req, 'rate'));
    const rateFrom = queryText(req, 'rateFrom').toUpperCase();
    const rateTo = queryText(req, 'rateTo').toUpperCase() || targetCurrency;
    const rates: ForecastRate[] = Number.isFinite(rate) && rate > 0 && rateFrom && rateTo ? [{ from: rateFrom, to: rateTo, rate }] : [];
    const rows = forecastRows({
      deals, stages: crmStagesOf(workspace), scope: companyScopeFor(workspace, 'person'), months: { from, to },
      ...(targetCurrency ? { conversion: { targetCurrency, rates } } : {}),
    });
    res.json({ status: 'success', rows });
  } catch (err) {
    res.status(500).json({ status: 'error', message: 'The forecast could not be read', details: err instanceof Error ? err.message : String(err) });
  }
});

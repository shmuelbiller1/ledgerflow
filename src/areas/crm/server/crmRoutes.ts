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

function paidSummary(invoices: Row[]): { byCurrency: Record<string, { invoicedCents: number; paidCents: number }>; paid: boolean } {
  const byCurrency: Record<string, { invoicedCents: number; paidCents: number }> = {};
  let counted = 0;
  for (const invoice of invoices) {
    const currency = String(invoice.currency || '').toUpperCase();
    if (!currency) continue;
    counted++;
    const amount = Number(invoice.amountCents) || 0;
    const status = String(invoice.status || '').toLowerCase();
    const paidAmount = invoice.amountPaidCents !== undefined ? Number(invoice.amountPaidCents) || 0 : (status === 'paid' ? amount : 0);
    const bucket = byCurrency[currency] ?? { invoicedCents: 0, paidCents: 0 };
    bucket.invoicedCents += amount;
    bucket.paidCents += paidAmount;
    byCurrency[currency] = bucket;
  }
  return { byCurrency, paid: counted > 0 && Object.values(byCurrency).every(bucket => bucket.invoicedCents > 0 && bucket.paidCents >= bucket.invoicedCents) };
}

crmRouter.get('/leads', async (req, res) => {
  try {
    const workspaceId = param(req, 'workspaceId');
    const q = queryText(req, 'q').toLowerCase();
    const owner = queryText(req, 'ownerUid');
    const leads = (await rowsOf('leads', workspaceId)) as unknown as Lead[];
    const shown = leads
      .filter(lead => (!owner || lead.ownerUid === owner) && (!q || [lead.name, lead.companyName, lead.email, lead.phone, lead.source].some(value => String(value || '').toLowerCase().includes(q))))
      .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
    res.json({ status: 'success', leads: shown });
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
    res.json({ status: 'success', deals: shown, stages: crmStagesOf(workspace), scope });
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
    const [deals, leads, estimates, invoices, tasks, audit] = await Promise.all([
      rowsOf('deals', workspaceId) as unknown as Promise<Deal[]>, rowsOf('leads', workspaceId) as unknown as Promise<Lead[]>,
      rowsOf('estimates', workspaceId), rowsOf('invoices', workspaceId),
      rowsOf('documents', workspaceId).then(rows => rows.filter(row => row.kind === 'task')), rowsOf('auditLogs', workspaceId),
    ]);
    const deal = visibleDeals(deals, scope).find(entry => entry.id === dealId);
    if (!deal) return res.status(404).json({ status: 'error', message: 'That deal is not in this workspace.', code: 'NOT_FOUND' });
    const linkedEstimates = (deal.estimateIds ?? []).map(id => estimates.find(row => row.id === id)).filter((row): row is Row => Boolean(row));
    const linkedInvoices = (deal.invoiceIds ?? []).map(id => invoices.find(row => row.id === id)).filter((row): row is Row => Boolean(row));
    const dealTasks = tasks.filter(task => {
      const record = task.record as { type?: unknown; id?: unknown } | undefined;
      return record?.type === 'deal' && record?.id === deal.id;
    });
    const history = audit
      .filter(row => (row.entityType === 'deals' && row.entityId === deal.id) || (deal.invoiceIds ?? []).includes(String(row.entityId)) || (deal.estimateIds ?? []).includes(String(row.entityId)))
      .sort((a, b) => String(b.timestamp || b.createdAt || '').localeCompare(String(a.timestamp || a.createdAt || '')))
      .slice(0, 100);
    res.json({
      status: 'success', deal,
      lead: deal.leadId ? leads.find(lead => lead.id === deal.leadId) || null : null,
      estimates: linkedEstimates, invoices: linkedInvoices, ...paidSummary(linkedInvoices),
      tasks: dealTasks, history,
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

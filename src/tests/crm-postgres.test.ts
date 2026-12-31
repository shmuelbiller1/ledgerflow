/**
 * AI #3 CRM proof in the real PostgreSQL database over HTTP:
 *  - two people at once make one invoice for a deal (never two);
 *  - merging two customers moves deals.customerId and leads.convertedCustomerId, and a customer
 *    still named by a deal or a lead cannot be deleted;
 *  - a viewer reads the CRM but changes nothing; a stranger reads nothing and changes nothing;
 *  - the backup (archive) carries leads and deals.
 */
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('AI #3 CRM on PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let viewer: { uid: string; token: string };
  let stranger: { uid: string; token: string };

  before(async () => {
    app = await startCompanies('ai3-crm');
    c = await app.company({ name: 'CRM Proof Co', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await app.db.collection('workspaces').doc(c.id).set({ plan: 'pro', maxSeats: 10, bypassBilling: true }, { merge: true });
    viewer = await c.colleague('viewer');
    stranger = await c.colleague('stranger');
    await c.run('workspace.removemember', { memberUid: stranger.uid });
  });
  after(async () => { await app.stop(); });

  const getAs = async (path: string, token: string) => callApi(app.base, 'GET', `${path}?workspaceId=${encodeURIComponent(c.id)}`, { token });

  test('two people at once make one invoice for the same deal', async () => {
    const lead = await c.run('crm.leadcreate', { lead: { name: 'Dana Levi', companyName: 'Concurrent Ltd', email: 'concurrent@example.test', taxNumber: 'IL-777-001' } });
    const deal = await c.run('crm.dealcreate', { deal: { title: 'One invoice only', leadId: lead.lead.id, expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: {} } });
    const before = (await c.rows('invoices')).length;
    const customersBefore = (await c.rows('customers')).length;
    const [a, b] = await Promise.all([
      c.run('crm.dealinvoice', { dealId: deal.deal.id }),
      c.run('crm.dealinvoice', { dealId: deal.deal.id }),
    ]);
    assert.equal([a.created, b.created].filter(Boolean).length, 1, 'exactly one caller made the invoice');
    assert.equal(a.invoiceId, b.invoiceId, 'both callers get the same invoice');
    assert.equal(a.number, b.number);
    const invoices = await c.rows('invoices');
    assert.equal(invoices.length, before + 1, 'one invoice row');
    assert.equal((await c.rows('customers')).length, customersBefore + 1, 'one customer made, and the tax number copied');
    const customer = (await c.rows('customers')).find(row => row.id === a.customerId);
    assert.equal(customer?.taxNumber, 'IL-777-001');
    const storedDeal = (await c.rows('deals')).find(row => row.id === deal.deal.id);
    assert.deepEqual(storedDeal?.invoiceIds, [a.invoiceId]);
    const storedLead = (await c.rows('leads')).find(row => row.id === lead.lead.id);
    assert.equal(storedLead?.convertedCustomerId, a.customerId);
  });

  test('two people at once make one invoice from the deal estimate and convert it once', async () => {
    const lead = await c.run('crm.leadcreate', { lead: { name: 'Eli Cohen', companyName: 'Estimate Concurrent Ltd', email: 'estimate-concurrent@example.test', taxNumber: 'IL-777-002' } });
    const deal = await c.run('crm.dealcreate', { deal: { title: 'Estimate invoice only', leadId: lead.lead.id, expectedAmountCents: 120000, expectedCloseDate: '2027-01-31', labels: {} } });
    const estimate = await c.run('crm.dealestimate', { dealId: deal.deal.id });
    const invoicesBefore = (await c.rows('invoices')).length;
    const [a, b] = await Promise.all([
      c.run('crm.dealinvoice', { dealId: deal.deal.id }),
      c.run('crm.dealinvoice', { dealId: deal.deal.id }),
    ]);
    assert.equal([a.created, b.created].filter(Boolean).length, 1, 'exactly one caller made the invoice');
    assert.equal(a.invoiceId, b.invoiceId, 'both callers get the same invoice');
    assert.equal((await c.rows('invoices')).length, invoicesBefore + 1, 'one invoice row');
    const storedEstimate = (await c.rows('estimates')).find(row => row.id === estimate.estimateId);
    assert.equal(storedEstimate?.status, 'converted');
    assert.equal(storedEstimate?.convertedInvoiceId, a.invoiceId);
    const storedDeal = (await c.rows('deals')).find(row => row.id === deal.deal.id);
    assert.deepEqual(storedDeal?.invoiceIds, [a.invoiceId]);
  });

  test('two simultaneous converts of one deal estimate always return the same one invoice', async () => {
    const lead = await c.run('crm.leadcreate', { lead: { name: 'Simultaneous', companyName: 'Simultaneous Ltd', email: 'simultaneous@example.test' } });
    const deal = await c.run('crm.dealcreate', { deal: { title: 'Simultaneous convert', leadId: lead.lead.id, expectedAmountCents: 90000, expectedCloseDate: '2027-01-31', labels: {} } });
    const estimate = await c.run('crm.dealestimate', { dealId: deal.deal.id });
    const invoicesBefore = (await c.rows('invoices')).length;
    const { setConvertEstimateReadHookForTests } = await import('../areas/crm/server/convertService');
    let release!: () => void;
    let pausedSeen!: () => void;
    const paused = new Promise<void>(resolve => { pausedSeen = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    let pausedOnce = false;
    setConvertEstimateReadHookForTests(async estimateId => {
      if (estimateId !== estimate.estimateId || pausedOnce) return;
      pausedOnce = true;
      pausedSeen();
      await resume;
    });
    try {
      // Caller A reads the unconverted estimate and pauses; caller B converts and commits;
      // A resumes on the stale read, conflicts, retries and opens B's invoice.
      const aRun = c.run('crm.dealinvoice', { dealId: deal.deal.id });
      await paused;
      const b = await c.run('crm.dealinvoice', { dealId: deal.deal.id });
      release();
      const a = await aRun;
      assert.equal([a.created, b.created].filter(Boolean).length, 1, 'exactly one caller made the invoice');
      assert.equal(b.created, true, 'the caller that ran while the other was paused made the invoice');
      assert.equal(a.created, false, 'the paused caller opened the committed invoice');
      assert.equal(a.invoiceId, b.invoiceId, 'both callers get the same invoice');
      assert.equal(a.number, b.number, 'both callers get the same number');
      assert.equal((await c.rows('invoices')).length, invoicesBefore + 1, 'one invoice row');
      const storedEstimate = (await c.rows('estimates')).find(row => row.id === estimate.estimateId);
      assert.equal(storedEstimate?.status, 'converted');
      assert.equal(storedEstimate?.convertedInvoiceId, a.invoiceId, 'estimate links the shared invoice');
      const storedDeal = (await c.rows('deals')).find(row => row.id === deal.deal.id);
      assert.deepEqual(storedDeal?.invoiceIds, [a.invoiceId]);
    } finally {
      release();
      setConvertEstimateReadHookForTests(null);
    }
  });

  test('merging customers moves deals and converted leads; a referenced customer cannot be deleted', async () => {
    const keep = await c.run('customer.create', { customer: { name: 'Acme Ltd', email: 'shared@example.test', taxNumber: 'IL-100' } });
    const dup = await c.run('customer.create', { customer: { name: 'Acme Holdings', email: 'shared@example.test' } });
    const keepId = String(keep.customer.id);
    const dupId = String(dup.customer.id);
    const dealDirect = await c.run('crm.dealcreate', { deal: { title: 'Direct deal', customerId: dupId, expectedAmountCents: 5000, expectedCloseDate: '2027-02-01', labels: {} } });
    const lead = await c.run('crm.leadcreate', { lead: { name: 'Merged Lead', companyName: 'Acme Holdings', email: 'lead@example.test' } });
    const dealViaLead = await c.run('crm.dealcreate', { deal: { title: 'Lead deal', leadId: lead.lead.id, expectedAmountCents: 7000, expectedCloseDate: '2027-02-01', labels: {} } });
    await c.run('crm.dealestimate', { dealId: dealViaLead.deal.id, customerId: dupId });
    assert.equal((await c.rows('leads')).find(row => row.id === lead.lead.id)?.convertedCustomerId, dupId);

    await c.run('contact.merge', { side: 'customer', keepId, mergeId: dupId });
    const deals = await c.rows('deals');
    assert.equal(deals.find(row => row.id === dealDirect.deal.id)?.customerId, keepId, 'deal.customerId moved to kept customer');
    assert.equal(deals.find(row => row.id === dealViaLead.deal.id)?.customerId, keepId, 'converted deal moved too');
    assert.equal((await c.rows('leads')).find(row => row.id === lead.lead.id)?.convertedCustomerId, keepId, 'lead.convertedCustomerId moved');

    // A customer named only by a lead (its deal removed) is still in use.
    const leadOnly = await c.run('customer.create', { customer: { name: 'Lead-only Customer', email: 'leadonly@example.test' } });
    const leadOnlyId = String(leadOnly.customer.id);
    const lead2 = await c.run('crm.leadcreate', { lead: { name: 'Lead Only', companyName: 'Lead-only Customer', email: 'leadonly@example.test' } });
    const deal2 = await c.run('crm.dealcreate', { deal: { title: 'Lead-only deal', leadId: lead2.lead.id, expectedAmountCents: 3000, expectedCloseDate: '2027-02-01', labels: {} } });
    await c.run('crm.dealestimate', { dealId: deal2.deal.id, customerId: leadOnlyId });
    await c.run('crm.dealremove', { dealId: deal2.deal.id });
    const blocked = await c.refused('contact.delete', { side: 'customer', id: leadOnlyId });
    assert.equal(blocked.status, 409, `lead reference keeps the customer in use: ${JSON.stringify(blocked.body)}`);

    // A customer named by a deal is in use as well.
    const used = await c.run('customer.create', { customer: { name: 'Deal-only Customer', email: 'dealonly@example.test' } });
    const usedId = String(used.customer.id);
    const deal3 = await c.run('crm.dealcreate', { deal: { title: 'Deal-only deal', customerId: usedId, expectedAmountCents: 3000, expectedCloseDate: '2027-02-01', labels: {} } });
    const blockedDeal = await c.refused('contact.delete', { side: 'customer', id: usedId });
    assert.equal(blockedDeal.status, 409, `deal reference keeps the customer in use: ${JSON.stringify(blockedDeal.body)}`);
    void deal3;
  });

  test('a viewer reads the CRM but cannot change it; a stranger reads nothing and changes nothing', async () => {
    const deal = await c.run('crm.dealcreate', { deal: { title: 'Viewer target', expectedAmountCents: 1000, expectedCloseDate: '2027-03-01', labels: {} } });
    const offer = await c.run('crm.dealcreate', { deal: { title: 'Viewer estimate target', expectedAmountCents: 1200, expectedCloseDate: '2027-03-01', labels: {} } });

    const viewerLeads = await getAs(`/api/v1/workspaces/${c.id}/crm/leads`, viewer.token);
    assert.equal(viewerLeads.status, 200, JSON.stringify(viewerLeads.json));
    const viewerDeals = await getAs(`/api/v1/workspaces/${c.id}/crm/deals`, viewer.token);
    assert.equal(viewerDeals.status, 200, JSON.stringify(viewerDeals.json));
    assert.ok(((viewerDeals.json as { deals?: Array<{ id: string }> }).deals || []).some(row => row.id === deal.deal.id));
    const viewerDetail = await getAs(`/api/v1/workspaces/${c.id}/crm/deals/${deal.deal.id}`, viewer.token);
    assert.equal(viewerDetail.status, 200, JSON.stringify(viewerDetail.json));
    assert.equal(((viewerDetail.json as { deal?: { title?: string } }).deal?.title), 'Viewer target');

    for (const [name, input] of [
      ['crm.leadcreate', { lead: { name: 'Viewer lead' } }],
      ['crm.dealcreate', { deal: { title: 'Viewer deal', expectedAmountCents: 100, expectedCloseDate: '2027-03-01', labels: {} } }],
      ['crm.dealupdate', { id: deal.deal.id, data: { title: 'Changed by viewer' } }],
      ['crm.dealstage', { dealId: deal.deal.id, stage: 'won' }],
      ['crm.dealestimate', { dealId: offer.deal.id }],
    ] as const) {
      const answer = await c.refused(name, input as never, viewer.token);
      assert.equal(answer.status, 403, `viewer ${name}: ${JSON.stringify(answer.body)}`);
    }
    assert.equal((await c.rows('deals')).find(row => row.id === deal.deal.id)?.title, 'Viewer target', 'viewer changed nothing');

    const strangerLeads = await getAs(`/api/v1/workspaces/${c.id}/crm/leads`, stranger.token);
    assert.ok(strangerLeads.status >= 400 && strangerLeads.status < 500, `stranger reads no leads: ${strangerLeads.status}`);
    const strangerDeals = await getAs(`/api/v1/workspaces/${c.id}/crm/deals`, stranger.token);
    assert.ok(strangerDeals.status >= 400 && strangerDeals.status < 500, `stranger reads no deals: ${strangerDeals.status}`);
    const strangerDetail = await getAs(`/api/v1/workspaces/${c.id}/crm/deals/${deal.deal.id}`, stranger.token);
    assert.ok(strangerDetail.status >= 400 && strangerDetail.status < 500, `stranger reads no deal detail: ${strangerDetail.status}`);
    for (const [name, input] of [
      ['crm.leadcreate', { lead: { name: 'Stranger lead' } }],
      ['crm.dealcreate', { deal: { title: 'Stranger deal', expectedAmountCents: 100, expectedCloseDate: '2027-03-01', labels: {} } }],
      ['crm.dealstage', { dealId: deal.deal.id, stage: 'won' }],
    ] as const) {
      const answer = await c.refused(name, input as never, stranger.token);
      assert.ok(answer.status === 403 || answer.status === 404, `stranger ${name}: ${answer.status}`);
    }
    assert.equal((await c.rows('deals')).find(row => row.id === deal.deal.id)?.title, 'Viewer target', 'stranger changed nothing');
  });

  test('the workspace archive carries leads and deals', async () => {
    const answer = await callApi(app.base, 'GET', `/api/v1/workspaces/${c.id}/export?format=json`, { token: app.token });
    assert.equal(answer.status, 200, JSON.stringify(answer.json).slice(0, 300));
    const backup = answer.json as Record<string, unknown>;
    const leads = (backup.leads ?? (backup.data as Record<string, unknown> | undefined)?.leads) as unknown[] | undefined;
    const deals = (backup.deals ?? (backup.data as Record<string, unknown> | undefined)?.deals) as unknown[] | undefined;
    assert.ok(Array.isArray(leads) && leads.length >= 2, `the backup lists leads: ${Object.keys(backup).slice(0, 12).join(', ')}`);
    assert.ok(Array.isArray(deals) && deals.length >= 2, 'the backup lists deals');
  });
});

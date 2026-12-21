/** Summarize already-exported assistant turns and legacy AI task rows for offline reconciliation; no DB or provider access.
 * Usage: node scripts/cr7-provider-cost-report.mjs [--confirm-aligned] < input.json
 * Input is { "metrics": [...], "invoice": [...] }; omit invoice for summary only. Metrics are
 * billingLedgerTraces data objects, prefiltered to a chosen UTC period and
 * provider/account. The report has no workspace IDs, prompts, answers or invoice-derived assumptions.
 * Partial reported costs are NOT invoices or complete totals. Preserve unknown calls and old rows.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const whole = n => Number.isSafeInteger(n) && n >= 0;
const cost = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const modelName = s => typeof s === 'string' && /^[a-zA-Z0-9._:/-]{1,120}$/.test(s);

export function summarizeProviderCosts(rows) {
  if (!Array.isArray(rows)) throw new Error('Expected an array of exported trace rows');
  const groups = new Map();
  let settledTurns = 0, unsettledReservations = 0, legacyUnattributedCalls = 0, malformedTurns = 0;
  const add = (route, entry) => {
    const key = JSON.stringify([route, entry.model]);
    const current = groups.get(key) ?? { route, model: entry.model, calls: 0, reportedCalls: 0, reportedCostCents: null };
    current.calls += entry.calls;
    current.reportedCalls += entry.reportedCalls;
    if (entry.reportedCalls) current.reportedCostCents = (current.reportedCostCents ?? 0) + entry.reportedCostCents;
    if (!whole(current.calls) || !whole(current.reportedCalls) || (current.reportedCostCents !== null && !cost(current.reportedCostCents))) throw new Error('Report overflow');
    groups.set(key, current);
  };
  for (const row of rows) {
    if (typeof row?.algorithmName === 'string' && row.algorithmName.startsWith('AI_TASK_')) {
      // Historical task traces record each attempt individually, including failed attempts.
      // Validate the whole row before counting anything so a malformed call cannot disappear.
      if (!Array.isArray(row.calls) || row.calls.some(call => !call || !modelName(call.model) ||
          (call.providerCostCents !== undefined && !cost(call.providerCostCents)))) {
        malformedTurns++;
        continue;
      }
      for (const call of row.calls) {
        const reported = call.providerCostCents !== undefined;
        add('legacy-task', { model: call.model, calls: 1, reportedCalls: reported ? 1 : 0,
          ...(reported ? { reportedCostCents: call.providerCostCents } : {}) });
      }
      continue;
    }
    if (!row || row.algorithmName !== 'ASSISTANT_TURN') continue;
    if (!row.assistantTurn || typeof row.assistantTurn !== 'object' || Array.isArray(row.assistantTurn)) { malformedTurns++; continue; }
    const turn = row.assistantTurn;
    if (turn.reserved === true) { unsettledReservations++; continue; }
    settledTurns++;
    if (!whole(turn.modelCalls)) { malformedTurns++; continue; }
    const route = turn.costRoute === 'live-read' || turn.costRoute === 'sandbox' ? turn.costRoute : 'unknown';
    if (turn.providerCostByModel === undefined) {
      legacyUnattributedCalls += turn.modelCalls;
      if (!whole(legacyUnattributedCalls)) throw new Error('Report overflow');
      continue;
    }
    const entries = turn.providerCostByModel;
    if (!Array.isArray(entries) || entries.some(e => !e || !modelName(e.model) || !whole(e.calls) || !whole(e.reportedCalls) || e.reportedCalls > e.calls ||
        (e.reportedCalls === 0 ? e.reportedCostCents !== undefined : !cost(e.reportedCostCents))) ||
        entries.reduce((sum, e) => sum + e.calls, 0) !== turn.modelCalls) {
      malformedTurns++;
      continue;
    }
    for (const entry of entries) add(route, entry);
  }
  return { settledTurns, unsettledReservations, legacyUnattributedCalls, malformedTurns,
    groups: [...groups.values()].map(g => ({ ...g, unreportedCalls: g.calls - g.reportedCalls,
      complete: g.calls === g.reportedCalls })).sort((a, b) => a.route.localeCompare(b.route) || a.model.localeCompare(b.model)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length !== 2 && !(process.argv.length === 3 && process.argv[2] === '--confirm-aligned')) {
    throw new Error('Supply scoped JSON on stdin and optionally --confirm-aligned after checking account, period and scope');
  }
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a metrics object');
  const confirmed = process.argv.length === 3;
  if (input.invoice !== undefined && !confirmed) throw new Error('Invoice comparison requires --confirm-aligned');
  if (confirmed && input.invoice === undefined) throw new Error('No invoice supplied for comparison');
  const report = summarizeProviderCosts(input.metrics);
  const output = confirmed
    ? { report, reconciliation: reconcileProviderInvoice(report, input.invoice, true) }
    : report;
  console.log(JSON.stringify(output, null, 2));
}

/** Compare model totals only after the operator independently confirms the invoice and export use
 * the same provider account, UTC window and model scope. An invoice is not attributable by route;
 * missing or partial coverage never produces a misleading variance. Amounts are USD cents. */
export function reconcileProviderInvoice(report, invoiceLines, scopeAligned) {
  if (typeof scopeAligned !== 'boolean' || !report || !Array.isArray(report.groups) ||
      !whole(report.legacyUnattributedCalls) || !whole(report.malformedTurns) || !whole(report.unsettledReservations) ||
      !Array.isArray(invoiceLines)) throw new Error('Invalid invoice reconciliation input');
  const byModel = new Map();
  for (const group of report.groups) {
    if (!group || !modelName(group.model) || !whole(group.calls) || !whole(group.reportedCalls) || group.reportedCalls > group.calls ||
        (group.reportedCalls === 0 ? group.reportedCostCents !== null : !cost(group.reportedCostCents))) throw new Error('Invalid report group');
    const item = byModel.get(group.model) ?? { model: group.model, calls: 0, reportedCalls: 0, reportedCostCents: null, invoiceCostCents: null };
    item.calls += group.calls;
    item.reportedCalls += group.reportedCalls;
    if (group.reportedCalls) item.reportedCostCents = (item.reportedCostCents ?? 0) + group.reportedCostCents;
    if (!whole(item.calls) || !whole(item.reportedCalls) || (item.reportedCostCents !== null && !cost(item.reportedCostCents))) throw new Error('Reconciliation overflow');
    byModel.set(group.model, item);
  }
  const seen = new Set();
  for (const line of invoiceLines) {
    if (!line || !modelName(line.model) || !cost(line.costCents) || seen.has(line.model)) throw new Error('Invalid or duplicate invoice model');
    seen.add(line.model);
    const item = byModel.get(line.model) ?? { model: line.model, calls: 0, reportedCalls: 0, reportedCostCents: null, invoiceCostCents: null };
    item.invoiceCostCents = line.costCents;
    byModel.set(line.model, item);
  }
  const globalComplete = scopeAligned && report.legacyUnattributedCalls === 0 && report.malformedTurns === 0 && report.unsettledReservations === 0;
  return [...byModel.values()].sort((a, b) => a.model.localeCompare(b.model)).map(item => {
    const comparable = globalComplete && item.calls > 0 && item.calls === item.reportedCalls && item.invoiceCostCents !== null;
    const varianceCents = comparable ? item.reportedCostCents - item.invoiceCostCents : null;
    if (varianceCents !== null && !Number.isFinite(varianceCents)) throw new Error('Reconciliation overflow');
    return { ...item, comparable, varianceCents };
  });
}

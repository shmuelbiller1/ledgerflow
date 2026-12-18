/** Offline aid for reviewing possible historical duplicate invoice payments. Not a reconciliation,
 * refund instruction, or database repair. Supply an authorized, complete export for ONE workspace:
 *   node scripts/cr1-duplicate-session-audit.mjs < scoped-export.json
 * Input: { "workspaceId": "...", "events": [...] }, from an authorized single-workspace export.
 * The CLI emits counts only, not identifiers; the exported function returns sensitive identifiers
 * for an authorized local investigation. Nothing calls Stripe or changes data.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export function findDuplicateSessionCandidates(rows, workspaceId) {
  if (!Array.isArray(rows) || !nonempty(workspaceId)) throw new Error('Expected exported event array and a workspace ID');
  const events = new Set();
  const sessions = new Map();
  let malformedRows = 0;
  let successfulRows = 0;
  let incompleteSuccessfulRows = 0;
  for (const row of rows) {
    // Refuse a mixed export instead of filtering silently and suggesting a complete audit.
    if (!row || typeof row !== 'object' || Array.isArray(row) || row.workspaceId !== workspaceId) {
      throw new Error('Every row must belong to the requested workspace');
    }
    if (!nonempty(row.id) || events.has(row.id)) throw new Error('Missing or duplicate event ID');
    events.add(row.id);
    if (!nonempty(row.outcome)) { malformedRows++; continue; }
    if (row.outcome !== 'recorded' && row.outcome !== 'recorded_overpaid') continue;
    successfulRows++;
    if (!nonempty(row.sessionId) || !nonempty(row.paymentId)) { incompleteSuccessfulRows++; continue; }
    const group = sessions.get(row.sessionId) ?? [];
    group.push({ eventId: row.id, paymentId: row.paymentId });
    sessions.set(row.sessionId, group);
  }
  const candidates = [];
  for (const [sessionId, records] of sessions) {
    if (new Set(records.map(record => record.paymentId)).size < 2) continue;
    candidates.push({ sessionId, records: records.sort((a, b) => a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0) });
  }
  candidates.sort((a, b) => a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
  return { examinedRows: rows.length, successfulRows, malformedRows, incompleteSuccessfulRows, candidates,
    limitations: 'Candidates are not confirmed duplicates or refunds. Export completeness, missing events, payment history, Stripe settlement, reversals and disputes require independent review.' };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length !== 2) throw new Error('Supply an authorized scoped JSON export on stdin');
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const report = findDuplicateSessionCandidates(input.events, input.workspaceId);
  // Identifiers can be sensitive: stdout is often collected by CI or command history.
  const { candidates, ...summary } = report;
  console.log(JSON.stringify({ ...summary, candidateSessions: candidates.length }, null, 2));
}

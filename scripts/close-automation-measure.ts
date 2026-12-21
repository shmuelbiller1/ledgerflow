/**
 * Read-only month-end close automation measurement (#1319).
 *
 * Real workspace export (no database or credentials needed; supply an export the workspace owner
 * authorized; see docs/CLOSE_AUTOMATION_MEASUREMENT.md for the exact JSON fields):
 *   npx tsx scripts/close-automation-measure.ts --month 2026-11 --input path/to/export.json [--workspaces ws_a,ws_b]
 *
 * Or against a disposable loopback database prepared with `npm run db:test-setup`:
 *   NODE_ENV=test LF_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55432/postgres \
 *     npx tsx scripts/close-automation-measure.ts --month 2026-11 [--workspaces ws_a,ws_b]
 *
 * It reads `bankLines` and `transactions` and prints counts plus one rate. No write happens.
 * With zero bank-feed lines in scope the rate is `null`, never a guessed percentage. A real
 * customer figure needs an authorized export or read-only copy; this repository has no
 * representative production dataset, so docs/CLOSE_AUTOMATION_MEASUREMENT.md records no figure.
 */
import { readFileSync } from 'node:fs';
import { measureCloseAutomationFromExport } from '../src/lib/closeAutomationExport';

async function main() {
  const args = process.argv.slice(2);
  const allowed = new Set(['--month', '--workspaces', '--input']);
  for (let i = 0; i < args.length; i += 2) {
    if (!allowed.has(args[i])) throw new Error(`Unknown argument: ${args[i]}`);
    if (args[i + 1] === undefined || args[i + 1]!.trim() === '' || args[i + 1]!.startsWith('--')) throw new Error(`Missing value for ${args[i]}`);
  }
  const valueOf = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const month = valueOf('--month') || new Date().toISOString().slice(0, 7);
  const workspaceIds = valueOf('--workspaces')?.split(',').map(s => s.trim()).filter(Boolean);
  const inputPath = valueOf('--input');

  if (inputPath) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(inputPath, 'utf8'));
    } catch (err) {
      throw new Error(`Cannot read workspace export ${inputPath}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    const summary = measureCloseAutomationFromExport(raw, month, workspaceIds);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.ratePercent === null) {
      console.log('\nNo bank-feed lines in scope for this month: the rate is null (no data, not 0%).');
    }
    return;
  }

  const url = process.env.LF_TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || !url || !['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) {
    throw new Error('Requires --input <workspace export.json>, or NODE_ENV=test and LF_TEST_DATABASE_URL pointing to a disposable loopback database');
  }
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../src/server/db/firestore');
  const { measureCloseAutomation } = await import('../src/server/services/closeAutomationService');
  const db = getDb();
  try {
    const summary = await measureCloseAutomation(db, { month, ...(workspaceIds?.length ? { workspaceIds } : {}) });
    console.log(JSON.stringify(summary, null, 2));
    if (summary.ratePercent === null) {
      console.log('\nNo bank-feed lines in scope for this month: the rate is null (no data, not 0%).');
    }
  } finally {
    await db.terminate();
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});

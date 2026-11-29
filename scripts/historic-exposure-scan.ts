/**
 * Historic exposure scan (audit #1002 follow-up): lists one workspace's records written before the fixes that may
 * be duplicate postings (ID-01), foreign entries settled 1:1 (CL-01), or yen / three-decimal amounts stored at
 * the wrong scale (MU-01 / IM-01). Read-only: nothing is written. Each line is a lead to check, not a correction.
 *
 *   npx tsx scripts/historic-exposure-scan.ts --workspace <id> [--before YYYY-MM-DD] [--window 120] [--out exposure.csv]
 *
 * --before: leave out records created on or after this day (the day the fixes reached this database).
 * --window: seconds within which two identical records count as a likely retry (default 120).
 * Exit code 0 when nothing is found, 3 when there are leads, 1 on an error.
 */
import { writeFileSync } from 'node:fs';
import { getDb } from '../src/server/db/firestore';
import { scanWorkspaceHistoricExposure } from '../src/server/services/historicExposureService';
import { EXPOSURE_CSV_HEADERS, exposureCsvRows } from '../src/lib/historicExposure';
import { toCsv } from '../src/lib/csvExport';

/** An omitted flag is undefined; a flag given with no value (or followed by another flag) is null, and refused. */
function arg(args: string[], name: string): string | null | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  return value === undefined || value.startsWith('--') ? null : value;
}

async function run() {
  const args = process.argv.slice(2);
  const workspaceId = arg(args, '--workspace');
  const before = arg(args, '--before');
  const windowText = arg(args, '--window');
  const out = arg(args, '--out');
  if (!workspaceId || before === null || out === null || windowText === null
    || (before !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(before)) || (windowText !== undefined && !(Number(windowText) > 0))) {
    process.stderr.write('Usage: npx tsx scripts/historic-exposure-scan.ts --workspace <workspaceId> [--before YYYY-MM-DD] [--window seconds] [--out file.csv]\n');
    process.exit(1);
  }
  const db = getDb();
  const result = await scanWorkspaceHistoricExposure(db, { workspaceId, before, windowSeconds: windowText ? Number(windowText) : undefined });
  // the shared writer: every cell quoted and formula-guarded (a stored currency or description is untrusted text)
  const csv = toCsv([...EXPOSURE_CSV_HEADERS], exposureCsvRows(result.findings)) + '\r\n';
  if (out) writeFileSync(out, csv); else process.stdout.write(csv);
  const count = (check: string, severity?: string) => result.findings.filter(f => f.check === check && (!severity || f.severity === severity)).length;
  process.stderr.write(`Scanned ${Object.entries(result.scanned).map(([k, v]) => `${v} ${k}`).join(', ')} in ${result.baseCurrency} books.\n`
    + `Duplicate postings: ${count('duplicate-posting', 'likely')} likely, ${count('duplicate-posting', 'review')} to review. `
    + `1:1 foreign rates: ${count('fx-rate-one', 'likely')} likely, ${count('fx-rate-one', 'review')} to review. `
    + `Minor-unit scale: ${count('minor-units', 'likely')} likely, ${count('minor-units', 'review')} to review.\n`
    + (out ? `Written to ${out}.\n` : ''));
  await db.terminate();
  process.exit(result.findings.length ? 3 : 0);
}

run().catch(err => {
  process.stderr.write(`historic exposure scan failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});

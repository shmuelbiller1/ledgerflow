import path from 'node:path';
import { convertFolder } from './i18n-convert.js';

/**
 * `npm run i18n:convert <folder> [--area <name>] [--dry-run]` — see `scripts/i18n-convert.ts` (I18N-1).
 *
 * Prints what it wrote, what it rewired, and — the part that matters — every pair it left alone and
 * why, so nothing is "converted" by guesswork.
 */
const args = process.argv.slice(2);
const positional: string[] = [];
let area: string | undefined;
let dryRun = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--dry-run') dryRun = true;
  else if (arg === '--area') {
    area = args[++i];
  } else if (arg.startsWith('--area=')) {
    area = arg.slice('--area='.length);
  } else if (!arg.startsWith('--')) positional.push(arg);
}

const folder = positional[0];
if (!folder) {
  console.error('Usage: npm run i18n:convert <folder> [--area <name>] [--dry-run]');
  console.error('  e.g. npm run i18n:convert src/components/sales --dry-run');
  process.exit(1);
}

const report = convertFolder({ folder, area, dryRun });
const rewired = report.changes.filter(change => change.action === 'rewrite');
const listed = report.changes.filter(change => change.action === 'table');

console.log(`${report.area}: ${report.rows.length} row${report.rows.length === 1 ? '' : 's'}, ` +
  `${rewired.length} choice${rewired.length === 1 ? '' : 's'} rewired to t('…'), ` +
  `${listed.length} row${listed.length === 1 ? '' : 's'} written and left in place.`);
if (dryRun) console.log('Dry run: nothing was written.');

for (const file of report.written) console.log(`  table   ${path.relative(process.cwd(), file)}`);
for (const file of report.rewritten) console.log(`  rewired ${file}`);
for (const change of rewired) console.log(`    ${change.file}:${change.line}  t('${change.id}')  ${change.en} / ${change.he}`);
for (const change of listed) console.log(`  listed  ${change.file}:${change.line}  ${change.id} (a row of an existing table; its reader needs rewiring)`);
if (report.unsure.length > 0) {
  console.log(`${report.unsure.length} left for a person:`);
  for (const unsure of report.unsure) console.log(`  ${unsure.file}:${unsure.line}  ${unsure.reason}`);
}
if (rewired.length > 0 && !dryRun) {
  console.log('Next: npm run lint:types, then open the changed screens in both languages.');
}

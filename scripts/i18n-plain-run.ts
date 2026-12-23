/**
 * `npm run i18n:convert <folder or file>… --plain` — moves a folder's plain English into the text table.
 *
 *   --dry-run            change nothing; list what would move and what has no Hebrew yet
 *   --hebrew <file.json> the translations: `{ "English": "Hebrew" }`, or `"<area>::English"` for one area only;
 *                        a text the table already holds needs no entry
 *   --also <file:line>   a place a person has checked: its text is shown, never stored (may be repeated)
 *
 * It writes nothing at all while a text has no Hebrew. What it lists as unsure is left for a person.
 */
import fs from 'node:fs';
import { AREAS_DIR, readAreaFile } from './i18n-files';
import { areaFor } from './i18n-areas';
import { convertPlain, type PlainResult } from './i18n-plain-convert';
import { screenSourceFiles } from './i18n-plain-scan';

/** The Hebrew the table already has for an English text, when every row of that text says the same. */
export function hebrewInTable(rootDir: string): Map<string, string> {
  const found = new Map<string, string>();
  const differs = new Set<string>();
  for (const file of fs.readdirSync(`${rootDir}/${AREAS_DIR}`).sort()) {
    const area = file.replace(/\.ts$/, '');
    const en = readAreaFile(rootDir, 'en', area);
    const he = readAreaFile(rootDir, 'he', area);
    for (const [id, text] of Object.entries(en)) {
      if (!he[id]) continue;
      if (found.has(text) && found.get(text) !== he[id]) differs.add(text);
      found.set(text, he[id]);
    }
  }
  for (const text of differs) found.delete(text);
  return found;
}

export function runPlain(args: string[], rootDir = process.cwd()): PlainResult {
  const values = (flag: string) => args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));
  const taken = new Set([...values('--hebrew'), ...values('--also')]);
  const paths = args.filter(arg => !arg.startsWith('--') && !taken.has(arg)).map(arg => arg.replace(/\/$/, ''));
  const files = screenSourceFiles(rootDir).filter(file => !paths.length || paths.some(path => file === path || file.startsWith(`${path}/`)));
  const hebrew = hebrewInTable(rootDir);
  for (const file of values('--hebrew')) for (const [en, he] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>)) hebrew.set(en, he);
  return convertPlain({ rootDir, files, areaFor, hebrew, also: new Set(values('--also')), dryRun: args.includes('--dry-run') });
}

export function reportPlain(result: PlainResult, dryRun: boolean): void {
  console.log(`${dryRun ? 'would change' : 'changed'} ${result.changed.length} files, ${result.rows.length} places`);
  for (const miss of result.missingHebrew) console.log(`no Hebrew: ${miss.file} [${miss.area}] ${JSON.stringify(miss.en)}`);
  for (const item of result.listed) console.log(`unsure: ${item.file}:${item.line} ${item.why}: ${item.text}`);
}

/** `npm run i18n:convert … --plain`, from the command line. */
export function plainCommand(args: string[]): never {
  reportPlain(runPlain(args), args.includes('--dry-run'));
  process.exit(0);
}

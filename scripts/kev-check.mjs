#!/usr/bin/env node
/**
 * DEF-158 (SEC-9c): fail when an installed npm package has a vulnerability on CISA's Known Exploited
 * Vulnerabilities list, unless an unexpired exception in security-kev-exceptions.json says why.
 *
 *   node scripts/kev-check.mjs            (reads package-lock.json; needs api.osv.dev and www.cisa.gov)
 */
import fs from 'node:fs';
import { lockfilePackages, kevMatches, vulnIdsByPackage, printable as p } from './kev-check-lib.mjs';

// CISA publishes the catalog on its site and, identically, in its own GitHub repository (cisagov/kev-data).
// cisa.gov sometimes does not answer GitHub's runners at all (3 Dec: connect timeout), so the mirror is the
// second source. Both are CISA's; nothing else is trusted.
const KEV_URLS = [
  'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
  'https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json',
];
const OSV = 'https://api.osv.dev/v1';

/** Three tries, each with a time limit; a refused or silent connection is retried like an error status. */
async function json(url, init) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return await res.json();
      if (attempt >= 3) throw new Error(`${url}: ${res.status}`);
    } catch (err) {
      if (attempt >= 3) throw new Error(`${url}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    await new Promise(r => setTimeout(r, 1000 * attempt));
  }
}

async function kevCatalog() {
  const failures = [];
  for (const url of KEV_URLS) {
    try {
      const catalog = await json(url);
      if (Array.isArray(catalog?.vulnerabilities)) return catalog;
      failures.push(`${url}: not a KEV catalog`);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  // no catalog is a failed check, never a clean one
  throw new Error(`The CISA KEV catalog could not be read: ${failures.join('; ')}`);
}

const packages = lockfilePackages(JSON.parse(fs.readFileSync('package-lock.json', 'utf8')));
const vulnIds = await vulnIdsByPackage(packages, async queries => (await json(`${OSV}/querybatch`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries }),
})).results);
const records = new Map();
for (const id of new Set([...vulnIds.values()].flat())) records.set(id, await json(`${OSV}/vulns/${encodeURIComponent(id)}`));
const vulnsByPackage = new Map([...vulnIds].map(([pkg, ids]) => [pkg, ids.map(id => records.get(id))]));

const kev = await kevCatalog();
const exceptions = fs.existsSync('security-kev-exceptions.json') ? JSON.parse(fs.readFileSync('security-kev-exceptions.json', 'utf8')).exceptions ?? [] : [];
const today = new Date().toISOString().slice(0, 10);
const { blocking, accepted, expired } = kevMatches({ vulnsByPackage, kev, exceptions, today });

const lines = [
  `## Actively exploited vulnerabilities (CISA KEV, ${p(kev.catalogVersion ?? 'latest', 40)})`,
  `${packages.length} installed packages; ${vulnIds.size} with a known vulnerability (OSV); ${blocking.length} on the KEV list without a valid exception; ${accepted.length} accepted.`,
  ...blocking.map(r => `- **${p(r.package)}** ${p(r.cve)} (${p(r.osv)}) — exploited, CISA due ${p(r.dueDate, 40)}${r.ransomware ? ', used in ransomware' : ''}${expired.includes(r) ? ' — its exception expired or runs past 30 days' : ''}`),
  ...accepted.map(r => `- accepted until ${p(r.expires, 40)}: ${p(r.package)} ${p(r.cve)} — ${p(r.reason)}`),
];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
if (blocking.length) {
  console.error(`\n${blocking.length} package(s) have an actively exploited vulnerability: upgrade them, or add a dated exception with a reason to security-kev-exceptions.json.`);
  process.exit(1);
}

#!/usr/bin/env node
/**
 * DEF-158 (SEC-9c): fail when an installed npm package has a vulnerability on CISA's Known Exploited
 * Vulnerabilities list, unless an unexpired exception in security-kev-exceptions.json says why.
 *
 *   node scripts/kev-check.mjs            (reads package-lock.json; needs api.osv.dev and www.cisa.gov)
 */
import fs from 'node:fs';
import { lockfilePackages, kevMatches, vulnIdsByPackage, printable as p } from './kev-check-lib.mjs';

const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
const OSV = 'https://api.osv.dev/v1';

async function json(url, init) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, init);
    if (res.ok) return res.json();
    if (attempt >= 3) throw new Error(`${url}: ${res.status}`);
    await new Promise(r => setTimeout(r, 1000 * attempt));
  }
}

const packages = lockfilePackages(JSON.parse(fs.readFileSync('package-lock.json', 'utf8')));
const vulnIds = await vulnIdsByPackage(packages, async queries => (await json(`${OSV}/querybatch`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries }),
})).results);
const records = new Map();
for (const id of new Set([...vulnIds.values()].flat())) records.set(id, await json(`${OSV}/vulns/${encodeURIComponent(id)}`));
const vulnsByPackage = new Map([...vulnIds].map(([pkg, ids]) => [pkg, ids.map(id => records.get(id))]));

const kev = await json(KEV_URL);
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

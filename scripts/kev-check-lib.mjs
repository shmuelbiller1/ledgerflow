/**
 * DEF-158 (SEC-9c): which of our npm packages carry a vulnerability that is being exploited right now.
 *
 * OSV (osv-scanner, `npm audit`) says what is *known* to be vulnerable; CISA's Known Exploited
 * Vulnerabilities catalog (KEV) says what attackers are *using*. A KEV match is fixed first, with
 * a deadline: the weekly job fails until it is fixed or written down as an accepted exception with
 * an expiry date and a reason (security-kev-exceptions.json). This file holds the pure logic; the
 * network calls are in kev-check.mjs.
 */

/** Every distinct name@version installed, from an npm v3 lockfile. */
export function lockfilePackages(lock) {
  const seen = new Map();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path || !entry?.version) continue;
    const name = entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    if (!name) continue;
    seen.set(`${name}@${entry.version}`, { name, version: entry.version });
  }
  return [...seen.values()].sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

/** The CVE ids of an OSV record: its own id when it is one, and its aliases. */
export function cveIds(osvRecord) {
  const ids = [osvRecord?.id, ...(osvRecord?.aliases ?? [])].filter(id => typeof id === 'string' && /^CVE-\d{4}-\d{4,}$/.test(id));
  return [...new Set(ids)];
}

/** An exception may run at most this many days, so an accepted risk is looked at again monthly. */
export const MAX_EXCEPTION_DAYS = 30;

function addDays(day, days) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * An exception counts only with a reason, until its expiry date (YYYY-MM-DD, inclusive), and only if
 * that date is at most MAX_EXCEPTION_DAYS away: a far-off date would quietly accept the risk for good.
 */
export function activeException(exceptions, cve, pkg, today) {
  const latest = addDays(today, MAX_EXCEPTION_DAYS);
  return exceptions.find(e => e.cve === cve && e.package === pkg
    && typeof e.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.expires) && e.expires >= today && e.expires <= latest
    && typeof e.reason === 'string' && e.reason.trim()) ?? null;
}

/**
 * KEV matches for the installed packages. `vulnsByPackage` maps name@version to OSV records;
 * `kev` is CISA's catalog. Returns { blocking, accepted, expired } rows.
 */
export function kevMatches({ vulnsByPackage, kev, exceptions = [], today }) {
  const listed = new Map((kev?.vulnerabilities ?? []).map(v => [v.cveID, v]));
  const blocking = [], accepted = [], expired = [];
  for (const [pkg, records] of vulnsByPackage) {
    for (const record of records) {
      for (const cve of cveIds(record)) {
        const entry = listed.get(cve);
        if (!entry) continue;
        const row = { package: pkg, osv: record.id, cve, dateAdded: entry.dateAdded, dueDate: entry.dueDate, ransomware: entry.knownRansomwareCampaignUse === 'Known' };
        const exception = activeException(exceptions, cve, pkg, today);
        if (exception) accepted.push({ ...row, reason: exception.reason, expires: exception.expires });
        else {
          if (exceptions.some(e => e.cve === cve && e.package === pkg)) expired.push(row);
          blocking.push(row);
        }
      }
    }
  }
  const order = (a, b) => `${a.package} ${a.cve}`.localeCompare(`${b.package} ${b.cve}`);
  return { blocking: blocking.sort(order), accepted: accepted.sort(order), expired: expired.sort(order) };
}

/**
 * Text from OSV, CISA or the exceptions file, made safe to print in the log and the job summary:
 * control characters (a newline could forge a log line or a summary heading) become spaces, and the
 * length is capped.
 */
export function printable(value, max = 300) {
  const text = String(value ?? '').replace(/\p{Cc}/gu, ' ');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * The OSV vulnerability ids of every package, following OSV's pagination: a result with a
 * `next_page_token` is asked again with that token until no token comes back, so a vulnerability on a
 * later page is never missed. `queryBatch(queries)` posts to /v1/querybatch and returns its `results`.
 * An answer of the wrong length throws: a scan that cannot account for every package is not clean.
 */
export async function vulnIdsByPackage(packages, queryBatch, chunkSize = 500) {
  const ids = new Map();
  let pending = packages.map(pkg => ({ pkg, pageToken: undefined }));
  for (let round = 0; pending.length; round++) {
    if (round > 50) throw new Error('OSV kept returning more pages after 50 rounds');
    const next = [];
    for (let i = 0; i < pending.length; i += chunkSize) {
      const chunk = pending.slice(i, i + chunkSize);
      const results = await queryBatch(chunk.map(({ pkg, pageToken }) => ({
        package: { name: pkg.name, ecosystem: 'npm' }, version: pkg.version, ...(pageToken ? { page_token: pageToken } : {}),
      })));
      if (!Array.isArray(results) || results.length !== chunk.length) throw new Error(`OSV answered ${results?.length ?? 'nothing'} results for ${chunk.length} queries`);
      results.forEach((result, j) => {
        const key = `${chunk[j].pkg.name}@${chunk[j].pkg.version}`;
        for (const v of result?.vulns ?? []) ids.set(key, [...new Set([...(ids.get(key) ?? []), v.id])]);
        if (result?.next_page_token) next.push({ pkg: chunk[j].pkg, pageToken: result.next_page_token });
      });
    }
    pending = next;
  }
  return ids;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { lockfilePackages, cveIds, kevMatches, printable, vulnIdsByPackage } from './kev-check-lib.mjs';

test('installed packages come from the lockfile, once per name@version', () => {
  const lock = { packages: {
    '': { name: 'app', version: '1.0.0' },
    'node_modules/a': { version: '1.0.0' },
    'node_modules/b/node_modules/a': { version: '1.0.0' },
    'node_modules/@s/c': { version: '2.0.0' },
    'node_modules/link': { resolved: '../x' },
  } };
  assert.deepEqual(lockfilePackages(lock).map(p => `${p.name}@${p.version}`), ['@s/c@2.0.0', 'a@1.0.0']);
});

test('CVE ids come from the OSV id and its aliases', () => {
  assert.deepEqual(cveIds({ id: 'GHSA-x', aliases: ['CVE-2026-12345', 'CVE-2026-12345', 'OTHER-1'] }), ['CVE-2026-12345']);
  assert.deepEqual(cveIds({ id: 'CVE-2025-0001' }), ['CVE-2025-0001']);
});

test('a KEV match blocks unless an unexpired, reasoned exception covers that package', () => {
  const kev = { vulnerabilities: [{ cveID: 'CVE-2026-1111', dateAdded: '2026-11-01', dueDate: '2026-11-22', knownRansomwareCampaignUse: 'Known' }] };
  const vulnsByPackage = new Map([
    ['a@1.0.0', [{ id: 'GHSA-a', aliases: ['CVE-2026-1111'] }]],
    ['b@2.0.0', [{ id: 'GHSA-b', aliases: ['CVE-2026-9999'] }]], // known, not exploited
  ]);
  const none = kevMatches({ vulnsByPackage, kev, today: '2026-12-03' });
  assert.equal(none.blocking.length, 1);
  assert.deepEqual(none.blocking[0], { package: 'a@1.0.0', osv: 'GHSA-a', cve: 'CVE-2026-1111', dateAdded: '2026-11-01', dueDate: '2026-11-22', ransomware: true });

  const ok = kevMatches({ vulnsByPackage, kev, today: '2026-12-03', exceptions: [{ cve: 'CVE-2026-1111', package: 'a@1.0.0', expires: '2026-12-10', reason: 'not reachable: only used by the test runner' }] });
  assert.deepEqual([ok.blocking.length, ok.accepted.length], [0, 1]);

  const late = kevMatches({ vulnsByPackage, kev, today: '2026-12-11', exceptions: [{ cve: 'CVE-2026-1111', package: 'a@1.0.0', expires: '2026-12-10', reason: 'x' }] });
  assert.deepEqual([late.blocking.length, late.expired.length], [1, 1], 'an expired exception blocks again');

  const noReason = kevMatches({ vulnsByPackage, kev, today: '2026-12-03', exceptions: [{ cve: 'CVE-2026-1111', package: 'a@1.0.0', expires: '2027-01-01', reason: ' ' }] });
  assert.equal(noReason.blocking.length, 1, 'an exception needs a reason');

  const otherVersion = kevMatches({ vulnsByPackage, kev, today: '2026-12-03', exceptions: [{ cve: 'CVE-2026-1111', package: 'a@0.9.0', expires: '2027-01-01', reason: 'old' }] });
  assert.equal(otherVersion.blocking.length, 1, 'an exception is for one installed version');

  const tooLong = kevMatches({ vulnsByPackage, kev, today: '2026-12-03', exceptions: [{ cve: 'CVE-2026-1111', package: 'a@1.0.0', expires: '2027-06-01', reason: 'later' }] });
  assert.equal(tooLong.blocking.length, 1, 'an exception may run at most 30 days');

  const edge = kevMatches({ vulnsByPackage, kev, today: '2026-12-03', exceptions: [{ cve: 'CVE-2026-1111', package: 'a@1.0.0', expires: '2027-01-02', reason: 'upgrade blocked upstream' }] });
  assert.equal(edge.accepted.length, 1, 'exactly 30 days is allowed');
});

test('text from outside is printed without control characters and capped', () => {
  assert.equal(printable('pkg@1.0.0\n## forged heading\r\x1b[31m'), 'pkg@1.0.0 ## forged heading  [31m');
  assert.equal(printable('x'.repeat(10), 4), 'xxxx…');
  assert.equal(printable(undefined), '');
});

test('OSV pages are followed until no token is left, and a short answer fails the scan', async () => {
  const pkgs = [{ name: 'a', version: '1.0.0' }, { name: 'b', version: '2.0.0' }];
  const sent = [];
  const pages = { undefined: { a: { vulns: [{ id: 'GHSA-1' }], next_page_token: 't1' }, b: {} }, t1: { a: { vulns: [{ id: 'GHSA-2' }], next_page_token: 't2' } }, t2: { a: { vulns: [{ id: 'GHSA-3' }] } } };
  const ids = await vulnIdsByPackage(pkgs, async queries => {
    sent.push(queries);
    return queries.map(q => pages[q.page_token][q.package.name]);
  }, 1);
  assert.deepEqual(ids.get('a@1.0.0'), ['GHSA-1', 'GHSA-2', 'GHSA-3'], 'the vulnerability on the third page is found');
  assert.equal(ids.has('b@2.0.0'), false);
  assert.deepEqual(sent.slice(2).map(q => q[0].page_token), ['t1', 't2']);
  await assert.rejects(vulnIdsByPackage(pkgs, async () => [{}]), /1 results for 2 queries/);
});

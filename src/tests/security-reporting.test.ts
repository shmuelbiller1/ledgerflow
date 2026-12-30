import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

function hasPrivateAdvisoryLink(text: string): boolean {
  const urls = text.match(/https:\/\/[^\s)\]>"'\u0060]+/g) ?? [];
  return urls.some(raw => {
    try {
      const parsed = new URL(raw.replace(/[.,;:]+$/, ''));
      return parsed.protocol === 'https:'
        && parsed.hostname === 'github.com'
        && parsed.pathname === '/shmuelbiller1/ledgerflow/security/advisories/new';
    } catch {
      return false;
    }
  });
}

test('security problems have a private reporting path and no public issue path', () => {
  const advisory = 'https://github.com/shmuelbiller1/ledgerflow/security/advisories/new';
  const policy = fs.readFileSync('SECURITY.md', 'utf8');
  assert.ok(hasPrivateAdvisoryLink(policy), 'the policy links to private vulnerability reporting');
  assert.match(policy, /do not[\s\S]{0,80}public GitHub issues/i);

  const txt = fs.readFileSync('public/.well-known/security.txt', 'utf8');
  assert.match(txt, new RegExp(`^Contact: ${advisory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  const expires = /^Expires: (.+)$/m.exec(txt)?.[1] || '';
  assert.ok(Date.parse(expires) > Date.parse('2027-01-01T00:00:00.000Z'), 'security.txt expiry is in the future');
  assert.match(txt, /^Preferred-Languages: en$/m);
  assert.match(txt, /^Policy: https:\/\/github\.com\/shmuelbiller1\/ledgerflow\/blob\/main\/SECURITY\.md$/m);

  const template = fs.readFileSync('.github/ISSUE_TEMPLATE/config.yml', 'utf8');
  assert.ok(hasPrivateAdvisoryLink(template), 'the issue template sends reports to the private advisory form');
  assert.match(template, /do not post it publicly/i);
  assert.match(template, /blank_issues_enabled: false/);
});

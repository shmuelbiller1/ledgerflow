/**
 * #1319 Phase 1A / Phase 3: the intercompany and addability guides name real files and real functions. If one of
 * them moves or is renamed, this fails so the guide is updated in the same change instead of quietly going stale.
 */
import { otherHalfId } from '../areas/reports/domain/intercompanyDeal';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chainAuditEntries, verifyAuditHashChain } from '../lib/auditHashChain';

const root = process.cwd();
const GUIDES = ['docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md', 'docs/MULTI_ENTITY_INTERCOMPANY.md'];

function backticked(text: string): string[] {
  return Array.from(text.matchAll(/`([^`\n]+)`/g), m => m[1]);
}

for (const guide of GUIDES) {
  test(`${guide}: every src/ or docs/ path it names exists`, () => {
    const text = fs.readFileSync(path.join(root, guide), 'utf8');
    const paths = backticked(text)
      .map(s => s.split(/\s|\(/)[0])
      .filter(s => /^(src|docs)\//.test(s) && !s.includes('<'));
    assert.ok(paths.length >= 5, `${guide} names files`);
    for (const p of paths) assert.ok(fs.existsSync(path.join(root, p)), `${guide} names ${p}, which does not exist`);
  });
}

test('the extension points the addability guide names are still exported where it says', () => {
  const exportsOf = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const expectations: Array<[string, string[]]> = [
    ['src/server/integrations/syncEngine.ts', ['registerIntegrationSyncAdapter', 'IntegrationSyncAdapter', 'sweepScheduledIntegrationSyncs', 'retryQuarantinedSyncException']],
    ['src/server/integrations/inboundWebhookGateway.ts', ['registerInboundWebhookProcessor', 'verifyInboundWebhookSignature']],
    ['src/server/integrations/commandIngestion.ts', ['ingestExternalRecordViaCommand', 'classifyRefusalReasonCode']],
    ['src/server/integrations/connectionVault.ts', ['INTEGRATION_PROVIDERS', 'upsertIntegrationConnection', 'getIntegrationCredentials', 'rotateIntegrationCredentials']],
    ['src/areas/banking/domain/bankCsvRows.ts', ['mapBankCsvRows', 'bankCsvAmountMinor', 'bankCsvDecimalStyle', 'bankCsvDate', 'assertReadableText']],
    ['src/lib/rules/packs/index.ts', ['taxRulePacks', 'taxRulePackProblems']],
    ['src/lib/tax/capability.ts', ['TAX_CAPABILITY_TABLE', 'taxCapabilityCsvValue', 'TAX_CAPABILITY_PDF_TABLE', 'taxCapabilityPdfLine']],
    ['src/server/utils/safeFetch.ts', ['safeFetch', 'validateSafeUrl', 'resolveSafeTarget']],
    ['src/server/routes/logsUploadRoutes.ts', ['detectDateOrder']],
  ];
  for (const [file, names] of expectations) {
    const source = exportsOf(file);
    for (const name of names) {
      assert.match(source, new RegExp(`export\\s+(?:async\\s+)?(?:function|const|interface|type)\\s+${name}\\b`), `${file} no longer exports ${name}`);
    }
  }
});

test('the intercompany guide matches the command: a cross-currency transfer needs the arriving amount', () => {
  const command = fs.readFileSync(path.join(root, 'src/server/commands/journalIntercompany.ts'), 'utf8');
  assert.match(command, /targetAmountCents: integer\.optional\(\)/, 'targetAmountCents is optional in the input');
  assert.match(command, /say how much arrives in \$\{targetCurrency\} \(targetAmountCents\)\.`, 400\)/, 'the 400 names the field');
  assert.match(command, /has no currency set[^`]*`, 409\)/, 'a book without a currency is refused with 409');
  assert.match(command, /postingLock\(entry\.date, workspace, ctx\.actor, worldValuesOfEntry\(entry, workspace as never\)\)/, 'both sides are checked against their own and their world locks');
  // review on #1330: the transfer legs default to a cash account (not the clearing account), and pairing is by entry id
  assert.match(command, /sourceAccountId \|\| sourceAccounts\.find\(a => a\.role === 'cash' \|\| a\.subtype === 'cash'\)/, 'the sender leg defaults to cash');
  assert.match(command, /targetAccountId \|\| targetAccounts\.find\(a => a\.role === 'cash' \|\| a\.subtype === 'cash'\)/, 'the receiver leg defaults to cash');
  const pairing = fs.readFileSync(path.join(root, 'src/lib/selfBalancingDimensions.ts'), 'utf8');
  assert.match(pairing, /const partnerId = otherHalfId\(item\.tx\)/, 'verify pairs by entry id, not by the hash');
  assert.equal(otherHalfId({ metadata: { targetTxId: 'other-entry', sharedIdentityHash: 'hash' } }), 'other-entry');
  assert.match(pairing, /status = 'unsupported_translation'/, 'a missing rate blocks the pair');
  const screen = fs.readFileSync(path.join(root, 'src/components/finance/IntercompanyManager.tsx'), 'utf8');
  assert.match(screen, /targetAmountCents: target\.cents/, 'the screen sends the arriving amount');
});

// review on #1330: the audit chain is tamper evidence for the records present, not proof the history is complete
test('the intercompany guide describes the audit chain as tamper evidence, the way the verifier behaves', () => {
  const guide = fs.readFileSync(path.join(root, 'docs/MULTI_ENTITY_INTERCOMPANY.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(guide, /\*\*tamper evidence\*\*/);
  assert.match(guide, /not proof that the history is complete/);
  assert.doesNotMatch(guide, /proves the \*\*audit records\*\* were not changed or removed/);
  const chain = chainAuditEntries([1, 2, 3].map(n => ({ id: `a${n}`, workspaceId: 'w', action: 'post', timestamp: `2026-12-0${n}T00:00:00.000Z` })));
  assert.equal(verifyAuditHashChain(chain).valid, true);
  assert.equal(verifyAuditHashChain([chain[0], { ...chain[1], action: 'edited' }, chain[2]]).valid, false, 'an edited record fails');
  assert.equal(verifyAuditHashChain([chain[0], chain[2]]).valid, false, 'a gap between present records fails');
  assert.equal(verifyAuditHashChain(chain.slice(0, 2)).valid, true, 'records cut from the end still verify');
  assert.equal(verifyAuditHashChain(chain.slice(1)).valid, true, 'records cut from the start still verify');
  assert.match(guide, /cut from either end/);
  assert.equal(verifyAuditHashChain([]).valid, true, 'an empty log verifies');
  // review on #1346: a kept head hash anchors history up to its record, not after it; the hash covers some fields only
  assert.doesNotMatch(guide, /shows nothing after it was cut/);
  assert.match(guide, /nothing up to that record was changed, removed or rewritten; it says nothing about records after it/);
  assert.equal(chain.slice(0, 2)[1].entryHash, chain[1].entryHash, 'cutting record 3 leaves record 2 and its hash as they were');
  assert.match(guide, /fields outside the hash such as the email, can change without a failure/);
  assert.equal(verifyAuditHashChain(chain.map((r, i) => (i === 1 ? { ...r, userEmail: 'other@example.test' } : r))).valid, true, 'the email is not hashed');
});

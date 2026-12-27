/**
 * Automation rules are saved (found by Codex during C-5): Settings → Rules and "Create rule" in
 * the transaction list only changed the copy in the open page, in a format the engine ignored,
 * and "apply to existing" reported success without saving the transactions. Budgets could never
 * be added (the workspace was read from a store that doesn't hold it).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, relative } from 'path';
import { changedRuleFields } from '../hooks/useAutoRules';
import { applyRuleAction } from '../lib/rulesEngine';
import type { AutoRule } from '../types';
import { makeTransaction } from './fixtures';
import { allScreenFiles, sourceFilesForLegacyRoots } from '../../scripts/source-sets.mjs';

function sourceFiles(folders: string[]): string[] {
  return sourceFilesForLegacyRoots(process.cwd(), folders, { includeTests: false, includeGenerated: false, includeDeclarations: false })
    .filter(file => /\.(ts|tsx)$/.test(file))
    .map(file => join(process.cwd(), file));
}

describe('Saving automation rules', () => {
  test('only the fields a rule changed are sent to the server', () => {
    const before = makeTransaction({ id: 't1', description: 'AWS invoice', tags: ['cloud'], lines: [{ accountId: 'a', amountCents: 100 }, { accountId: 'b', amountCents: -100 }] });
    const after = { ...before, description: '[IT] AWS invoice', tags: ['cloud', 'it'] };
    assert.deepEqual(changedRuleFields(before, after), { description: '[IT] AWS invoice', tags: ['cloud', 'it'] });
    assert.deepEqual(changedRuleFields(before, { ...before }), {});
  });

  test('rule notes use the supported field and the diff cannot send source metadata', () => {
    const before = makeTransaction({ notes: 'Old note', metadata: { invoiceId: 'inv-1', notes: 'Legacy note' } });
    const rule = { id: 'notes', name: 'Annotate', condition: {}, action: { setNotes: 'Saved rule note', descriptionSuffix: ' [review]' } } as AutoRule;
    const after = applyRuleAction(rule, before).modifiedTx;
    assert.deepEqual(changedRuleFields(before, after), { notes: 'Saved rule note', description: `${before.description} [review]` });
    assert.deepEqual(changedRuleFields(before, { ...before, metadata: { invoiceId: '', isReversal: true } }), {}, 'even unexpected metadata differences cannot reach the batch');
  });

  test('rule state changes follow successful persistence commands', () => {
    const allowed = new Set([
      'src/hooks/useAutoRules.ts', 'src/hooks/useLedgerData.ts', 'src/stores/useLedgerStore.ts',
      'src/hooks/transactionActions/ruleActions.ts',
    ]);
    const offenders = sourceFiles(['src']).filter(f => !f.includes('/tests/'))
      .map(f => relative(process.cwd(), f).replace(/\\/g, '/'))
      .filter(f => !allowed.has(f) && /\bsetAutoRules\(/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, [], 'screens must not set automation rules directly');
    const actions = readFileSync('src/hooks/transactionActions/ruleActions.ts', 'utf8');
    for (const command of ['autorule.create', 'autorule.update', 'autorule.delete']) {
      assert.ok(actions.includes(`runCommand('${command}'`), `rule actions must persist ${command} before updating cached state`);
    }
  });

  test('no screen reads the open workspace from the ledger store', () => {
    const offenders = allScreenFiles(process.cwd(), { includeTests: false, includeGenerated: false, includeDeclarations: false })
      .map(file => join(process.cwd(), file))
      .filter(f => /useLedgerStore\([^)]*currentWorkspaceId/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, []);
  });
});

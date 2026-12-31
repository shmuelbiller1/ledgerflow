/**
 * #1319 / #1493 Prelint finding 2: checked inventory of every posting-period lock caller.
 *
 * Every call to postingLock / assertPostingOpen / assertPeriodOpen must pass the entry's world
 * values (or WORLDS_UNKNOWN where the path cannot know the world, so a workspace with per-world
 * locks refuses it). Adding a new caller or dropping the world argument fails this test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allCommandFiles } from '../../scripts/source-sets.mjs';

const ROOT = process.cwd();

/** Every source file that enforces the posting lock, by posting path. */
const INVENTORY: Record<string, string[]> = {
  'routes and middleware': [
    'src/server/middleware/periodLock.ts',
    'src/server/routes/transactions/crudRoutes.ts',
  ],
  'command runner and sandbox apply': [
    'src/server/utils/commandExecutor.ts',
    'src/server/commands/sandboxStepCommands.ts',
  ],
  'commands': [
    'src/server/commands/consolidation.ts',
    'src/server/commands/journalEdit.ts',
    'src/server/commands/journalIntercompany.ts',
    'src/server/commands/journalReverse.ts',
    'src/server/commands/periods.ts',
    'src/server/commands/worldEliminations.ts',
  ],
  'canonical validator and hooks': [
    'src/kernel/validation/TransactionValidator.ts',
    'src/hooks/transactionActions/shared.ts',
  ],
  'bulk updates and commits': [
    'src/server/services/ledgerBatchUpdate.ts',
    'src/server/services/ledgerBulkCommit.ts',
    'src/server/services/dimensionMigrationService.ts',
  ],
  'imports': [
    'src/lib/migrationImport.ts',
    'src/server/services/payrollImportService.ts',
  ],
  'services': [
    'src/server/db/firestore.ts',
    'src/server/services/accountMergeService.ts',
    'src/areas/assets/server/assetDisposalService.ts',
    'src/areas/setup/server/setupLabelRepairs.ts',
    'src/areas/assets/server/assetTransferService.ts',
    'src/areas/stock/server/cogsRecognitionService.ts',
    'src/areas/stock/server/consignmentMoveService.ts',
    'src/server/services/creditService.ts',
    'src/server/services/deliveryService.ts',
    'src/server/services/depositService.ts',
    'src/server/services/documentPostService.ts',
    'src/areas/banking/server/freedBankLines.ts',
    'src/server/services/journalDocumentService.ts',
    'src/areas/stock/server/landedCostService.ts',
    'src/server/services/payRunService.ts',
    'src/server/services/paymentApplyService.ts',
    'src/server/services/paymentService.ts',
    'src/server/services/paymentVoidService.ts',
    'src/areas/assets/server/placeInServiceService.ts',
    'src/server/services/prepaidService.ts',
    'src/server/services/recategorizeService.ts',
    'src/areas/banking/server/reconciliationSessionWriteService.ts',
    'src/areas/banking/server/reconciliationWriteService.ts',
    'src/server/services/recordingAlone.ts',
    'src/server/services/recurringService.ts',
    'src/server/services/repostService.ts',
    'src/server/services/restoreRules.ts',
    'src/areas/stock/server/stockAdjustmentService.ts',
    'src/areas/stock/server/stockRevaluationService.ts',
    'src/areas/stock/server/stockTransferService.ts',
    'src/server/services/tagService.ts',
  ],
};

const functionNames = ['postingLock', 'assertPostingOpen', 'assertPeriodOpen'] as const;
const requiredArgs: Record<(typeof functionNames)[number], number> = {
  postingLock: 4,
  assertPostingOpen: 4,
  assertPeriodOpen: 5,
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/** Source offsets of real calls (not function declarations/imports), with their top-level arguments. */
function callsOf(source: string, name: string): Array<{ args: string[]; line: number }> {
  const out: Array<{ args: string[]; line: number }> = [];
  const pattern = new RegExp(`\\b${name}\\s*\\(`, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const before = source.slice(Math.max(0, match.index - 24), match.index);
    if (/\bfunction\s+$/.test(before) || /\bimport\b/.test(before)) continue;
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let quote: string | null = null;
    let escaped = false;
    const args: string[] = [];
    let start = open + 1;
    let close = -1;
    for (let i = open; i < source.length; i++) {
      const ch = source[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        depth--;
        if (depth === 0) {
          args.push(source.slice(start, i).trim());
          close = i;
          break;
        }
      } else if (ch === ',' && depth === 1) {
        args.push(source.slice(start, i).trim());
        start = i + 1;
      }
    }
    assert.notEqual(close, -1, `unbalanced call to ${name} at line ${source.slice(0, match.index).split('\n').length}`);
    out.push({ args, line: source.slice(0, match.index).split('\n').length });
    pattern.lastIndex = close + 1;
  }
  return out;
}

test('inventory lists every source file that calls the posting lock', () => {
  const listed = new Set(Object.values(INVENTORY).flat());
  const actual = new Set<string>();
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (rel.startsWith('src/tests/') || rel === 'src/lib/periodLock.ts') continue;
    const source = fs.readFileSync(file, 'utf8');
    const hasCall = functionNames.some(name => callsOf(source, name).length > 0);
    const isMiddlewareWrapper = rel === 'src/server/commands/sandboxStepCommands.ts'
      && source.includes('assertCommandCommitAccess(');
    if (hasCall || isMiddlewareWrapper) actual.add(rel);
  }
  assert.deepEqual([...actual].sort(), [...listed].sort(), 'update the posting-path inventory for any new lock caller');
});

test('every posting lock call passes entry world values (or WORLDS_UNKNOWN) and fails closed', () => {
  const checked: string[] = [];
  for (const file of new Set(Object.values(INVENTORY).flat())) {
    const full = path.join(ROOT, file);
    const source = fs.readFileSync(full, 'utf8');
    for (const name of functionNames) {
      for (const call of callsOf(source, name)) {
        const required = requiredArgs[name];
        assert.ok(call.args.length >= required,
          `${file}:${call.line} ${name} must pass ${required} arguments, got ${call.args.length}: ${call.args.join(', ')}`);
        const worlds = call.args[required - 1];
        assert.match(worlds, /\b(WORLDS_UNKNOWN|\w*[Ww]orlds|worldValuesOfEntry|worldValuesOfPayload)\b/,
          `${file}:${call.line} ${name} must pass world values or WORLDS_UNKNOWN, got: ${worlds}`);
        checked.push(`${file}:${call.line} ${name}`);
      }
    }
  }
  // Guard against an empty/incorrect scan: the known core paths must be checked.
  for (const expected of [
    'src/kernel/validation/TransactionValidator.ts',
    'src/server/middleware/periodLock.ts',
    'src/server/utils/commandExecutor.ts',
    'src/server/services/documentPostService.ts',
    'src/server/services/ledgerBatchUpdate.ts',
    'src/server/services/paymentService.ts',
    'src/areas/banking/server/reconciliationSessionWriteService.ts',
    'src/lib/migrationImport.ts',
    'src/server/commands/worldEliminations.ts',
  ]) {
    assert.ok(checked.some(entry => entry.startsWith(expected + ':')), `${expected} must be checked`);
  }
  const sandbox = fs.readFileSync(path.join(ROOT, 'src/server/commands/sandboxStepCommands.ts'), 'utf8');
  assert.match(sandbox, /assertCommandCommitAccess\(command, workspace, user, workspaceId, date, commandWorlds\(command, input, workspace\)\)/, 'sandbox apply must pass the command\'s worlds to the commit lock');
});

test('a command that leaves the company to its service is one whose service checks the entry', () => {
  // each of these is refused and allowed, company by company, in closed-company-payments-postgres.test.ts. Add one only
  // with its lines there: without the check in its service, a closed month of one company would be open to it
  const found = allCommandFiles(ROOT, { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')).flatMap(f =>
    fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\n {2}name: '/).slice(1).filter(part => /checksOwnWorlds: true/.test(part)).map(part => part.slice(0, part.indexOf("'"))));
  assert.deepEqual(found.sort(), ['payment.apply', 'payment.creditapply', 'payment.creditrefund', 'payment.deposit', 'payment.receive', 'payment.void']);
});

test('database trigger and its real-Postgres test cover the per-world lock', () => {
  const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/20261221130000_per_world_period_locks.sql'), 'utf8');
  assert.match(migration, /create or replace function public\.lf_guard\(\)/);
  assert.match(migration, /private\.lf_period_open_row\(/);
  assert.match(migration, /worldPeriodLocks/);
  const dbTest = fs.readFileSync(path.join(ROOT, 'src/tests/multi-entity-world-trigger-db.test.ts'), 'utf8');
  assert.match(dbTest, /LF_TEST_DATABASE_URL/);
  assert.match(dbTest, /closed world is refused/);
});

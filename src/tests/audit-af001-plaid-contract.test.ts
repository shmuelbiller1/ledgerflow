/**
 * Independent audit Pass A — AF-001 durable bank cursor.
 * The route's pagination helper (syncAllPages) has executable tests in plaid-sync-cursor.test.ts.
 * Fixed (#151, AI #1): /sync stores the downloaded rows as bank lines in the same database
 * transaction that moves syncCursor (src/areas/banking/server/plaidIngest.ts; behaviour proved against a
 * real database in plaid-sync-ingest.test.ts). This file pins that contract in the source so the
 * cursor can never again be saved on its own.
 * Evidence: audit/function-audit/AF-001-bank-cursor-durability.md
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

test('AF-001-F1 (fixed): /sync saves syncCursor only together with the rows, in one transaction', () => {
  const route = read('src/server/routes/plaidRoutes.ts');
  const ingest = read('src/areas/banking/server/plaidIngest.ts');
  // the cursor is part of the update handed to storePlaidSync, never a bank update of its own
  assert.match(route, /storePlaidSync\(db,[\s\S]*bankUpdate:[\s\S]*syncCursor:\s*nextCursor/, 'cursor travels with the rows');
  assert.equal(/doc\.ref\.update\(\{[^}]*syncCursor/.test(route), false, 'no bank update saves the cursor on its own');
  // the rows and the cursor are written inside one runTransaction
  assert.match(ingest, /runTransaction\(async \(t\) => \{[\s\S]*t\.create\(db\.collection\('bankLines'\)[\s\S]*t\.update\(db\.collection\('banks'\)/, 'lines and cursor in one transaction');
});

test('AF-001-F2: the Banking screen "Sync Feed" path needs no rows of its own (the server stores them)', () => {
  const banking = read('src/components/banking/Banking.tsx');
  assert.match(banking, /fetch\('\/api\/v1\/plaid\/sync'/, 'the sync call exists');
  // the payload fields exist in the response but only toasts are derived from them
  assert.equal(/data\.transactions|data\.modified|data\.removed/.test(banking), false,
    'the screen only reports the result; the rows are already bank lines on the server (F1)');
});

test('AF-001-F3: the legacy feed importer no longer books the rows the server already stored', () => {
  const importer = read('src/areas/banking/ui/BankFeedImport.tsx');
  // the call is still here; since part 3 it names its path in runCommand rather than typing its own fetch
  assert.match(importer, /path: '\/api\/v1\/plaid\/sync'/, 'the importer calls sync');
  // the rows are bank lines on the server; mapping them into the review list would book them twice (Codex on #439)
  assert.equal(/data\.transactions\s*\|\|\s*\[\]\)\.map/.test(importer), false, 'returned rows are not staged for a second import');
  assert.equal(/data\.modified|data\.removed/.test(importer), false,
    'the importer does not handle bank corrections itself: the server applies them to stored lines (plaid-sync-ingest.test.ts)');
  // fixed: the CSV path books the other side to the bank account the person chose, never a placeholder id
  assert.equal(/'offset-bank'/.test(importer), false, 'no placeholder bank account id');
  assert.match(importer, /accountId:\s*bankAccount\.id/, 'the chosen bank account takes the other side of each row');
  assert.match(importer, /resolveAccountRole\(a\) === 'cash'/, 'only cash (bank) accounts can be chosen');
});

test('AF-001-F4: a healthy sync with zero changes still reports success:false in the JSON contract', () => {
  const route = read('src/server/routes/plaidRoutes.ts');
  assert.match(route, /success:\s*transactions\.length\s*>\s*0/,
    'OBSERVED CONTRACT: zero-change sync responds success:false even though the cursor advanced fine');
});

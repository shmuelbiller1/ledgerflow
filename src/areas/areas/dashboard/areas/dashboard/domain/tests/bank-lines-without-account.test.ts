/** #1659 Bank: lines of a file that named no account. A transfer has two of them, one for each account: money out, money in. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entriesToAgree, statementBefore, waitsForBankLine } from '../areas/banking/domain/bankAgreement';
import { bankClearance } from '../areas/banking/domain/bankClearance';
import type { BankStatementLine, Transaction } from '../types';

const move = { id: 'move', date: '2026-05-03', description: 'To savings', status: 'reconciled', type: 'actual', lines: [{ accountId: 'savings', amountCents: 30_000 }, { accountId: 'checking', amountCents: -30_000 }] } as unknown as Transaction;
const line = (id: string, date: string, amountCents: number) => ({ id, uid: 'u', workspaceId: 'w', date, description: id, amountCents, status: 'matched', matchedTransactionId: 'move' }) as BankStatementLine;
const out = line('out', '2026-05-03', -30_000), into = line('in', '2026-05-05', 30_000);

test('one line clears the side whose money went its way; the other side still waits', () => {
  const both = new Set(['checking', 'savings']);
  assert.equal(waitsForBankLine([out], both, [])(move), true);
  assert.equal(waitsForBankLine([out], new Set(['checking']), [])(move), false);
  assert.equal(waitsForBankLine([out, into], both, [])(move), false);
  const seen = (id: string, lines: BankStatementLine[]) => entriesToAgree([move], { id }, '2026-05-31', [], lines, 'USD').map(e => e.seen);
  assert.deepEqual([seen('checking', [out]), seen('savings', [out]), seen('savings', [out, into])], [[true], [false], [true]]);
  const atBank = (id: string, to: string) => bankClearance(id, [move], [out, into], '2026-05-01', to, 'USD', []).bankBalanceCents;
  assert.deepEqual([atBank('checking', '2026-05-04'), atBank('savings', '2026-05-05')], [-30_000, 30_000]);
  assert.ok(atBank('savings', '2026-05-04') === 0);
});

test('a statement goes on from the last one before it, and of two on one day from the one finished last', () => {
  const done = (id: string, statementDate: string, completedAt: string) => ({ id, statementDate, completedAt });
  const list = [done('june', '2026-06-30', '2'), done('may, again', '2026-05-31', '4'), done('may', '2026-05-31', '3')];
  assert.equal(statementBefore(list, '2026-06-29')?.id, 'may, again');
  assert.equal(statementBefore(list, '2026-07-31')?.id, 'june');
  assert.equal(statementBefore(list, '2026-05-01'), undefined);
});

test('after a finished statement a match is taken back: the statement still has the entry, the other bank never saw it, and the free line can go back', () => {
  const at = (accountId: string, statementDate: string) => ({ accountId, statementDate, reconciledTransactionIds: ['move'] });
  const cleared = (id: string, lines: BankStatementLine[], done: Array<ReturnType<typeof at>>) => bankClearance(id, [move], lines, '2026-05-01', '2026-06-30', 'USD', done).rows.map(r => r.clearedOn);
  const free = { ...out, status: 'pending', matchedTransactionId: undefined } as BankStatementLine;
  assert.deepEqual(cleared('checking', [into], [at('checking', '2026-05-31')]), ['2026-05-31'], 'its statement has it, though only the other side holds a line');
  assert.deepEqual(cleared('savings', [], [at('checking', '2026-05-31')]), [null], 'nothing in savings ever showed it');
  assert.deepEqual(cleared('checking', [out], [at('checking', '2026-05-31')]), ['2026-05-03'], 'the line says the earlier day');
  const waits = (lines: BankStatementLine[], accounts: string[]) => waitsForBankLine(lines, new Set(accounts), [at('checking', '2026-05-31')])(move);
  assert.deepEqual([waits([], ['checking']), waits([free], ['checking']), waits([into], ['checking']), waits([], ['savings']), waits([into], ['savings'])], [false, true, false, true, false]);
});

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addMinor, convert, minor, parseIdIn, sameCurrency, workspaceIdOf,
  type Minor, type Rate, type WorkspaceId,
} from '../kernel/brands';

describe('kernel brands', () => {
  test('minor accepts whole safe integers and refuses fractions and unsafe values', () => {
    const amount = minor(1250, 'USD');
    assert.equal(amount, 1250);
    assert.throws(() => minor(12.5, 'USD'), /whole number/);
    assert.throws(() => minor(Number.MAX_SAFE_INTEGER + 1, 'USD'), /whole number/);
    assert.equal(minor(100, 'JPY'), 100);
    assert.equal(minor(1234, 'KWD'), 1234);
  });

  test('addMinor adds amounts of one currency', () => {
    assert.equal(addMinor(minor(100, 'USD'), minor(250, 'USD')), 350);
    assert.equal(addMinor(minor(100, 'JPY'), minor(1, 'JPY')), 101);
  });

  test('convert rounds through one rate and refuses a bad rate', () => {
    const usd = minor(1000, 'USD');
    const rate = 3.7 as Rate<'USD', 'ILS'>;
    const ils: Minor<'ILS'> = convert(usd, rate);
    assert.equal(ils, 3700);
    assert.throws(() => convert(usd, 0 as Rate<'USD', 'ILS'>), /positive and finite/);
    assert.throws(() => convert(usd, -1 as Rate<'USD', 'ILS'>), /positive and finite/);
  });

  test('sameCurrency compares run-time currency codes', () => {
    assert.equal(sameCurrency('USD', 'USD'), true);
    assert.equal(sameCurrency('USD', 'JPY'), false);
  });

  test('parseIdIn binds a record id to the allowed workspace only', () => {
    const workspaceA = workspaceIdOf('ws_a');
    const id = parseIdIn(workspaceA, 'vendors', 'v_1', 'ws_a');
    assert.equal(id, 'v_1');
    assert.throws(() => parseIdIn(workspaceA, 'vendors', 'v_2', 'ws_b'), /not in the allowed workspace/);
    assert.throws(() => parseIdIn(workspaceA, 'vendors', '', 'ws_a'), /non-empty/);
    assert.throws(() => workspaceIdOf('  '), /non-empty/);
    const typed: WorkspaceId = workspaceA;
    assert.equal(typed, 'ws_a');
  });
});

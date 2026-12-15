import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from '../server/db/firestore';
import type { ExternalEntityLinkRecord } from '../server/integrations/externalLinks';
import {
  auditExternalEntityLinks,
  rawImportRowForPreparedRow,
  resolveImportRowExternalId,
} from '../server/integrations/importerLinks';
import { MemoryDb } from './helpers/commandTestUtils';

test('prepared import row numbers select their own zero-based source rows', () => {
  const rows = [{ externalId: 'qbo_A' }, { externalId: 'qbo_B' }, { externalId: 'qbo_C' }];
  assert.equal(rawImportRowForPreparedRow(rows, 2), rows[0]);
  assert.equal(rawImportRowForPreparedRow(rows, 3), rows[1]);
  assert.equal(rawImportRowForPreparedRow(rows, 4), rows[2]);
  assert.equal(rawImportRowForPreparedRow(rows, 1), undefined);
  assert.equal(resolveImportRowExternalId(rawImportRowForPreparedRow(rows, 3)), 'qbo_B');
});

test('external link audit reports verified, mismatched and unknown source lineage in one scope', async () => {
  const db = new MemoryDb();
  const scope = { workspaceId: 'ws-a', provider: 'quickbooks' as const, connectionId: 'conn-a', entityType: 'customer' as const };
  const now = '2026-12-15T12:00:00.000Z';
  const makeLink = (overrides: Partial<ExternalEntityLinkRecord>): ExternalEntityLinkRecord => ({
    ...scope,
    id: 'link-default',
    externalId: 'qbo-default',
    internalId: 'customer-default',
    externalVersion: null,
    contentHash: null,
    syncedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  const links = [
    makeLink({ id: 'link-unknown', externalId: 'qbo_A', internalId: 'customer-1' }),
    makeLink({ id: 'link-mismatch', externalId: 'qbo_B', internalId: 'customer-2' }),
    makeLink({ id: 'link-verified', externalId: 'qbo_C', internalId: 'customer-3' }),
    makeLink({ id: 'link-other-connection', connectionId: 'conn-b', externalId: 'qbo_A', internalId: 'customer-1' }),
    makeLink({ id: 'link-other-workspace', workspaceId: 'ws-b', externalId: 'qbo_A', internalId: 'customer-1' }),
  ];
  for (const link of links) {
    await db.collection('externalEntityLinks').doc(link.id).set({ ...link } as unknown as Record<string, unknown>);
  }

  const report = await auditExternalEntityLinks(db as unknown as Firestore, scope, link => {
    assert.equal(link.workspaceId, scope.workspaceId);
    assert.equal(link.provider, scope.provider);
    assert.equal(link.connectionId, scope.connectionId);
    assert.equal(link.entityType, scope.entityType);
    if (link.internalId === 'customer-1') return null;
    if (link.internalId === 'customer-2') return 'qbo_B_expected';
    return 'qbo_C';
  });

  assert.deepEqual(report.scope, scope);
  assert.deepEqual(report.counts, { total: 3, checked: 2, verified: 1, mismatch: 1, unknown: 1 });
  assert.deepEqual(report.entries.map(entry => [entry.externalId, entry.status, entry.expectedExternalId]), [
    ['qbo_A', 'unknown', null],
    ['qbo_B', 'mismatch', 'qbo_B_expected'],
    ['qbo_C', 'verified', 'qbo_C'],
  ]);
  assert.deepEqual(links.map(link => link.internalId), [
    'customer-1', 'customer-2', 'customer-3', 'customer-1', 'customer-1',
  ], 'the audit is read-only');
});

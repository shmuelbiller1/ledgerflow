import { stubFetchWithBodies } from './helpers/dom';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import React from 'react';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RequestUser } from '../server/auth/requestUser';
import { numberingUpdateCommand } from '../server/commands/numbering';
import { workspaceNextNumberCommand } from '../server/commands/workspaceSettings';
import { createNumberingRouter } from '../server/routes/numberingRoutes';
import { allocateNextNumber, defaultPrefix, numberingDocId } from '../server/services/numberingService';
import { executeCommand } from '../server/utils/commandExecutor';
import NumberingSettings from '../components/platform/settings/NumberingSettings';
import { useLedgerStore } from '../stores/useLedgerStore';
import { nextDocumentNumber } from '../services/documentNumbers';
import { startGuestDatabase, initializeGuestDatabase, endGuestDatabase, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { readGuestNumbering, saveGuestNumbering } from '../lib/guestNumbering';
import {
  captureResponse,
  fakeRequest,
  MemoryDb,
  owner,
  runnerDependencies,
  seedWorkspace,
  workspaceId,
} from './helpers/commandTestUtils';
import { setComponentWorkspace } from './helpers/componentFixtures';

afterEach(() => {
  cleanup();
  endGuestDatabase();
});

test('A-131: Hebrew and per-entity numbering series allocate independently without gaps or touching workspace default', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { members: [owner.uid] });

  assert.equal(defaultPrefix('invoice', '2026-12-04', { language: 'he' }), 'חש-2026-');
  assert.equal(defaultPrefix('payment', '2026-12-04', { language: 'he' }), 'קב-2026-');
  assert.equal(defaultPrefix('invoice', '2026-12-04', { entityId: 'IL-NORTH', language: 'he' }), 'חש-IL-NORTH-2026-');

  const defaultOne = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04');
  const heNorthOne = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', {
    entityId: 'IL-NORTH',
    language: 'he',
  });
  const enNorthOne = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', {
    entityId: 'IL-NORTH',
    language: 'en',
  });
  const heNorthTwo = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', {
    entityId: 'IL-NORTH',
    language: 'he',
  });
  const defaultTwo = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04');

  assert.equal(defaultOne, 'INV-2026-0001');
  assert.equal(defaultTwo, 'INV-2026-0002');
  assert.equal(heNorthOne, 'חש-IL-NORTH-2026-0001');
  assert.equal(heNorthTwo, 'חש-IL-NORTH-2026-0002');
  assert.equal(enNorthOne, 'INV-IL-NORTH-2026-0001');

  // workspace.nextnumber command supports optional entityId + language and idempotently replays
  const deps = runnerDependencies(db);
  const res = captureResponse();
  const outcome = await executeCommand(
    fakeRequest(owner, { workspaceId, input: { type: 'invoice', entityId: 'IL-NORTH', language: 'he' } }),
    res.response,
    {
      definition: workspaceNextNumberCommand,
      workspaceId,
      input: { type: 'invoice', entityId: 'IL-NORTH', language: 'he' },
    },
    deps,
  );
  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal((outcome.data as { number: string }).number, 'חש-IL-NORTH-2026-0003');
  }

  // Unscoped series remains stored at numberingSeries/${workspaceId}_invoice with nextNumber 3
  assert.equal((await db.collection('numberingSeries').doc(`${workspaceId}_invoice`).get()).data()?.nextNumber, 3);
  assert.equal(
    (await db.collection('numberingSeries').doc(numberingDocId(workspaceId, 'invoice', { entityId: 'IL-NORTH', language: 'he' })).get()).data()?.nextNumber,
    4,
  );
});

test('A-131: numberingRoutes GET/PUT and numbering.update save custom Hebrew entity prefixes, block cross-series collisions, and preserve scope on inverse', async () => {
  const db = new MemoryDb();
  const deps = runnerDependencies(db);
  seedWorkspace(db, workspaceId, { members: [owner.uid] });
  db.seed(`invoices/${workspaceId}_inv-he-1`, { workspaceId, number: 'חש/צפון-004' });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: RequestUser }).user = owner;
    next();
  });
  app.use('/api/v1/workspaces/:workspaceId/numbering', createNumberingRouter(deps));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // Reject collision against an existing Hebrew invoice number in the workspace
    const collided = await fetch(`${base}/api/v1/workspaces/${workspaceId}/numbering/invoice`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prefix: 'חש/צפון-',
        nextNumber: 4,
        padding: 3,
        entityId: 'IL-NORTH',
        language: 'he',
      }),
    });
    assert.equal(collided.status, 400);
    const collidedBody = await collided.json() as { message: string };
    assert.match(collidedBody.message, /חש\/צפון-004 is already used/);

    // Save valid nextNumber above highestUsed
    const saved = await fetch(`${base}/api/v1/workspaces/${workspaceId}/numbering/invoice`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prefix: 'חש/צפון-',
        nextNumber: 5,
        padding: 3,
        entityId: 'IL-NORTH',
        language: 'he',
      }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as { series: { next: string; entityId?: string; language?: string; highestUsed: number } };
    assert.equal(savedBody.series.next, 'חש/צפון-005');
    assert.equal(savedBody.series.entityId, 'IL-NORTH');
    assert.equal(savedBody.series.language, 'he');
    assert.equal(savedBody.series.highestUsed, 4);

    // Scoped GET returns the saved Hebrew entity series while unscoped GET still returns default
    const scopedRes = await fetch(`${base}/api/v1/workspaces/${workspaceId}/numbering?entityId=IL-NORTH&language=he`);
    assert.equal(scopedRes.status, 200);
    const scopedBody = await scopedRes.json() as { series: Array<{ type: string; next: string; entityId?: string; language?: string }> };
    const scopedInv = scopedBody.series.find(s => s.type === 'invoice');
    assert.equal(scopedInv?.next, 'חש/צפון-005');
    assert.equal(scopedInv?.entityId, 'IL-NORTH');
    assert.equal(scopedInv?.language, 'he');

    const defaultRes = await fetch(`${base}/api/v1/workspaces/${workspaceId}/numbering`);
    const defaultBody = await defaultRes.json() as { series: Array<{ type: string; prefix: string; entityId?: string }> };
    const defaultInv = defaultBody.series.find(s => s.type === 'invoice');
    assert.match(defaultInv?.prefix || '', /^INV-\d{4}-$/);
    assert.equal(defaultInv?.entityId, undefined);

    // Inverse preserves entityId + language
    const cmdRes = captureResponse();
    const updateOutcome = await executeCommand(
      fakeRequest(owner, {
        workspaceId,
        input: { type: 'invoice', prefix: 'חש/צפון-', nextNumber: 12, padding: 3, entityId: 'IL-NORTH', language: 'he' },
      }),
      cmdRes.response,
      {
        definition: numberingUpdateCommand,
        workspaceId,
        input: { type: 'invoice', prefix: 'חש/צפון-', nextNumber: 12, padding: 3, entityId: 'IL-NORTH', language: 'he' },
      },
      deps,
    );
    assert.equal(updateOutcome.ok, true);
    if (updateOutcome.ok) {
      const inv = numberingUpdateCommand.inverse?.(
        { type: 'invoice', prefix: 'חש/צפון-', nextNumber: 12, padding: 3, entityId: 'IL-NORTH', language: 'he' },
        updateOutcome.data as never,
      );
      assert.deepEqual(inv, {
        command: 'numbering.update',
        input: {
          type: 'invoice',
          prefix: 'חש/צפון-',
          nextNumber: 5,
          padding: 3,
          entityId: 'IL-NORTH',
          language: 'he',
        },
      });
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test('A-131: NumberingSettings UI switches entity and Hebrew language scope and saves scoped series', async () => {
  setComponentWorkspace('owner');
  useLedgerStore.setState({
    dimensionNodes: [
      { id: 'IL-NORTH', dimensionId: 'entity', description: 'Israel North Ltd', status: 'active' },
    ],
  });

  const initialCalls = stubFetchWithBodies(200, {
    status: 'success',
    series: [
      { type: 'invoice', prefix: 'INV-2026-', nextNumber: 1, padding: 4, next: 'INV-2026-0001', highestUsed: 0 },
    ],
  });
  render(<NumberingSettings />);
  await screen.findByText('INV-2026-0001');
  assert.equal(initialCalls[0].url, '/api/v1/workspaces/component-workspace/numbering/');

  const scopedCalls = stubFetchWithBodies(200, {
    status: 'success',
    series: [
      { type: 'invoice', entityId: 'IL-NORTH', language: 'he', prefix: 'חש-IL-NORTH-2026-', nextNumber: 1, padding: 4, next: 'חש-IL-NORTH-2026-0001', highestUsed: 0 },
    ],
  });
  fireEvent.change(screen.getByLabelText('Entity series'), { target: { value: 'IL-NORTH' } });
  fireEvent.change(screen.getByLabelText('Document language'), { target: { value: 'he' } });

  await screen.findByText('חש-IL-NORTH-2026-0001');
  assert.ok(scopedCalls.some(c => c.url.includes('entityId=IL-NORTH') && c.url.includes('language=he')));
  const prefixInput = screen.getByLabelText('Prefix') as HTMLInputElement;
  assert.equal(prefixInput.getAttribute('dir'), 'rtl');

  fireEvent.change(prefixInput, { target: { value: 'חש/צפון-' } });
  const saveCalls = stubFetchWithBodies(200, {
    status: 'success',
    series: {
      type: 'invoice',
      entityId: 'IL-NORTH',
      language: 'he',
      prefix: 'חש/צפון-',
      nextNumber: 1,
      padding: 4,
      next: 'חש/צפון-0001',
      highestUsed: 0,
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save invoices' }));

  await waitFor(() => assert.equal(saveCalls.length, 1));
  assert.deepEqual(saveCalls[0].body, {
    prefix: 'חש/צפון-',
    nextNumber: 1,
    padding: 4,
    entityId: 'IL-NORTH',
    language: 'he',
  });
});

test('A-131: sample company guest numbering supports Hebrew and entity series via nextDocumentNumber', async () => {
  startGuestDatabase();
  initializeGuestDatabase({
    workspaces: { [SAMPLE_WORKSPACE_ID]: { id: SAMPLE_WORKSPACE_ID } },
    invoices: {},
    sampleCounters: {},
  });
  const initialHe = readGuestNumbering(SAMPLE_WORKSPACE_ID, { entityId: 'IL-HQ', language: 'he' });
  const invHe = initialHe.find(s => s.type === 'invoice')!;
  assert.equal(invHe.prefix, 'חש-IL-HQ-');
  assert.equal(invHe.next, 'חש-IL-HQ-0001');

  saveGuestNumbering(
    SAMPLE_WORKSPACE_ID,
    'invoice',
    { prefix: 'חש/ראשי-', nextNumber: 10, padding: 4 },
    { entityId: 'IL-HQ', language: 'he' },
  );
  const allocated = await nextDocumentNumber(SAMPLE_WORKSPACE_ID, 'invoice', { entityId: 'IL-HQ', language: 'he' });
  const defaultAllocated = await nextDocumentNumber(SAMPLE_WORKSPACE_ID, 'invoice');
  assert.equal(allocated, 'חש/ראשי-0010');
  assert.match(defaultAllocated, /^SAMPLE-INVOICE-\d{4}$/);
});

test('OPEN-135: scoped numbering prefixes stay distinct and new series start above existing documents', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { members: [owner.uid] });
  // Punctuation-only entityId never collapses onto the unscoped INV-2026- prefix
  const unscoped = defaultPrefix('invoice', '2026-12-04');
  const punct = defaultPrefix('invoice', '2026-12-04', { entityId: '!!!' });
  const enOnly = defaultPrefix('invoice', '2026-12-04', { language: 'en' });
  const north = defaultPrefix('invoice', '2026-12-04', { entityId: 'warehouse-north' });
  const south = defaultPrefix('invoice', '2026-12-04', { entityId: 'warehouse-south' });
  assert.equal(new Set([unscoped, punct, enOnly, north, south]).size, 5, 'all five prefixes must be distinct');
  for (const p of [unscoped, punct, enOnly, north, south]) {
    assert.ok(p.length <= 20, `${p} exceeds 20 chars`);
    assert.ok(p.endsWith('-2026-'), `${p} should preserve year`);
  }

  // Pre-existing invoice with north's prefix: allocating north for the first time must skip past 0007
  db.seed(`invoices/${workspaceId}_old7`, { workspaceId, number: `${north}0007` });
  const firstNorth = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'warehouse-north' });
  const firstSouth = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'warehouse-south' });
  const firstUnscoped = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04');
  const firstEnOnly = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { language: 'en' });
  const firstEntityEn = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'EN' });
  const secondEnOnly = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { language: 'en' });
  const secondEntityEn = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'EN' });
  assert.equal(firstNorth, `${north}0008`);
  assert.equal(firstSouth, `${south}0001`);
  assert.equal(firstUnscoped, 'INV-2026-0001');
  assert.equal(firstEnOnly, 'EN-INV-2026-0001');
  assert.equal(firstEntityEn, 'INV-EN-2026-0001');
  assert.equal(secondEnOnly, 'EN-INV-2026-0002');
  assert.equal(secondEntityEn, 'INV-EN-2026-0002');
  assert.equal(new Set([firstNorth, firstSouth, firstUnscoped, firstEnOnly, firstEntityEn, secondEnOnly, secondEntityEn]).size, 7);

  // Scopes that resolve to the same prefix still coordinate on every allocation without issuing duplicates.
  const shared1 = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'FOO' });
  const shared2 = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'FOO', language: 'en' });
  const shared3 = await allocateNextNumber(db as never, workspaceId, 'invoice', '2026-12-04', { entityId: 'FOO' });
  assert.deepEqual([shared1, shared2, shared3], ['INV-FOO-2026-0001', 'INV-FOO-2026-0002', 'INV-FOO-2026-0003']);
});

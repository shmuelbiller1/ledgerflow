import type { Request } from 'express';
import type { CapturedResponse, TestResponseBody } from './helpers/mockTypes';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { requirePlanCapacity, PLAN_LIMITS } from '../server/middleware/planCapacity';
import { seatCountFor } from '../lib/plans';

function makeRes(): CapturedResponse {
  return {
    statusCode: 200,
    jsonBody: null as unknown as TestResponseBody,
    status(this: CapturedResponse, code: number) {
      this.statusCode = code;
      return this;
    },
    json(this: CapturedResponse, body: TestResponseBody) {
      this.jsonBody = body;
      return this;
    },
  } as unknown as CapturedResponse;
}

describe('Server Plan Capacity Middleware — Strategy 7 Value-Aligned Meters', () => {
  it('counts unique seats including an owner omitted from legacy member arrays', () => {
    assert.equal(seatCountFor(['owner', 'member', 'member'], 'owner'), 2);
    assert.equal(seatCountFor(['member'], 'owner'), 2);
    assert.equal(seatCountFor([], undefined), 1);
  });

  it('exports uncapped entries and value-aligned limits hierarchy', () => {
    assert.strictEqual(PLAN_LIMITS.free.transactions, null);
    assert.strictEqual(PLAN_LIMITS.growth.transactions, null);
    assert.strictEqual(PLAN_LIMITS.pro.transactions, null);
    assert.strictEqual(PLAN_LIMITS.enterprise.transactions, null);

    assert.deepEqual(
      [PLAN_LIMITS.free.entities, PLAN_LIMITS.growth.entities, PLAN_LIMITS.pro.entities, PLAN_LIMITS.enterprise.entities],
      [1, 1, 3, 50],
    );
    assert.deepEqual(
      [PLAN_LIMITS.free.firmClients, PLAN_LIMITS.growth.firmClients, PLAN_LIMITS.pro.firmClients, PLAN_LIMITS.enterprise.firmClients],
      [1, 5, 25, 250],
    );
    assert.deepEqual(
      [PLAN_LIMITS.free.rentalUnits, PLAN_LIMITS.growth.rentalUnits, PLAN_LIMITS.pro.rentalUnits, PLAN_LIMITS.enterprise.rentalUnits],
      [null, null, null, null],
    );
    assert.deepEqual(
      [PLAN_LIMITS.free.platformFeeBps, PLAN_LIMITS.growth.platformFeeBps, PLAN_LIMITS.pro.platformFeeBps, PLAN_LIMITS.enterprise.platformFeeBps],
      [50, 35, 20, 10],
    );
  });

  it('never penalizes or blocks standard workspaces on transaction count', async () => {
    const mockReq = { body: { workspaceId: 'ws-free-unlimited-tx' } } as unknown as Request;
    const mockRes = makeRes();
    let nextCalled = false;

    const fakeDb = {
      collection: (col: string) => ({
        doc: (id: string) => ({
          get: async () => ({
            exists: col === 'workspaces',
            data: () => ({ plan: 'free', workspaceId: id }),
          }),
        }),
      }),
    };

    await requirePlanCapacity('transactions', fakeDb)(mockReq, mockRes, () => {
      nextCalled = true;
    });
    assert.strictEqual(nextCalled, true);
    assert.strictEqual(mockRes.statusCode, 200);
  });

  it('enforces an explicit admin apiQuotaMonthlyLimitCents from the monthly counter, never by counting the ledger', async () => {
    // QT1: the quota used to be a count of every `transactions` row ever; it is now this month's meter, one
    // counter document per workspace per month. The middleware must read that counter and touch no ledger row.
    const mockReq = { body: { workspaceId: 'ws-api-quota-test' } } as unknown as Request;
    const mockRes = makeRes();
    let nextCalled = false;

    const fakeDbWithCounter = {
      collection: (col: string) => {
        if (col === 'workspaces') {
          return {
            doc: (id: string) => ({
              get: async () => ({ exists: true, data: () => ({ plan: 'free', workspaceId: id, apiQuotaMonthlyLimitCents: 10000 }) }),
            }),
          };
        }
        if (col === 'quotaMeters') {
          return { doc: (id: string) => ({ get: async () => ({ exists: true, data: () => ({ count: 100, month: id.split('_')[1] }) }) }) };
        }
        // any read of the ledger at all is a failure: the meter is not a count of rows
        throw new Error(`the quota gate must not read ${col}`);
      },
    };

    await requirePlanCapacity('transactions', fakeDbWithCounter)(mockReq, mockRes, () => {
      nextCalled = true;
    });
    assert.strictEqual(mockRes.statusCode, 402);
    assert.strictEqual(mockRes.jsonBody.code, 'PLAN_CAPACITY_EXCEEDED');
    assert.strictEqual(mockRes.jsonBody.current, 100, 'the figure is the counter\'s');
    assert.strictEqual(mockRes.jsonBody.cap, 100, '10,000 cents is 100 entries: one entry per dollar');
    assert.strictEqual(nextCalled, false);
  });

  it('lets a workspace through at admission when an active grant covers it, even with the counter spent (D5DHi)', async () => {
    // The pre-#1335 mirror is absent here: the workspace was created after the grant, or the mirror was never
    // written. Previously the early 402 fired and the in-transaction gate that resolves the grant never ran.
    // The middleware now resolves the same entitlement question the commit-boundary gate asks. Admission only
    // spares the caller the friendly refusal; what the commit does is decided in the save's own transaction.
    const mockReq = { body: { workspaceId: 'ws-grant-admit' } } as unknown as Request;
    const mockRes = makeRes();
    let nextCalled = false;
    const grants = [{ uid: 'owner-1', status: 'active', scope: 'all_owned_workspaces' }];
    const fakeDb = {
      collection: (col: string) => {
        if (col === 'workspaces') {
          return { doc: (id: string) => ({ get: async () => ({ exists: true, data: () => ({ plan: 'free', workspaceId: id, uid: 'owner-1', apiQuotaMonthlyLimitCents: 10000 }) }) }) };
        }
        if (col === 'quotaMeters') {
          return { doc: () => ({ get: async () => ({ exists: true, data: () => ({ count: 100, month: '2026-12' }) }) }) };
        }
        if (col === 'platformGrants') {
          // chainable like the real query: the grant service filters by uid, then by status
          const query = (rows: typeof grants): Record<string, unknown> => ({
            where: (field: string, _op: string, value: unknown) => query(rows.filter(g => (g as Record<string, unknown>)[field] === value)),
            get: async () => ({ docs: rows.map(g => ({ id: 'grant_1', data: () => g })) }),
          });
          return query(grants);
        }
        throw new Error(`the quota gate must not read ${col}`);
      },
    };
    await requirePlanCapacity('transactions', fakeDb)(mockReq, mockRes, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true, 'the active grant covers this workspace, so admission spares it the 402');
    assert.strictEqual(mockRes.statusCode, 200);
  });

  it('lets a request through while the counter still has room for it', async () => {
    const mockReq = { body: { workspaceId: 'ws-api-quota-room' } } as unknown as Request;
    const mockRes = makeRes();
    let nextCalled = false;
    const fakeDbWithCounter = {
      collection: (col: string) => {
        if (col === 'workspaces') {
          return { doc: (id: string) => ({ get: async () => ({ exists: true, data: () => ({ plan: 'free', workspaceId: id, apiQuotaMonthlyLimitCents: 10000 }) }) }) };
        }
        if (col === 'quotaMeters') return { doc: () => ({ get: async () => ({ data: () => ({ count: 97 }) }) }) };
        throw new Error(`the quota gate must not read ${col}`);
      },
    };
    await requirePlanCapacity('transactions', fakeDbWithCounter)(mockReq, mockRes, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true, '97 of 100 leaves room for the third-to-last and the two after it');
    assert.strictEqual(mockRes.statusCode, 200);
  });

  it('enforces existing entity, firmClient and seat limits but never rental limits', async () => {
    const entityRes = makeRes();
    let entityNext = false;
    await requirePlanCapacity('entities', {
      collection: () => ({
        doc: () => ({ get: async () => ({ exists: true, data: () => ({ plan: 'growth' }) }) }),
      }),
    })({ body: { workspaceId: 'ws-g', workspaceIds: ['ws-1', 'ws-2'] } } as unknown as Request, entityRes, () => {
      entityNext = true;
    });
    assert.strictEqual(entityRes.statusCode, 402);
    assert.strictEqual(entityRes.jsonBody.code, 'ENTITY_CAPACITY_EXCEEDED');
    assert.strictEqual(entityNext, false);

    // Extra entity add-on slot allows the 2nd entity on Growth
    const entityAddonRes = makeRes();
    let entityAddonNext = false;
    await requirePlanCapacity('entities', {
      collection: () => ({
        doc: () => ({ get: async () => ({ exists: true, data: () => ({ plan: 'growth', extraEntities: 1 }) }) }),
      }),
    })({ body: { workspaceId: 'ws-g', workspaceIds: ['ws-1', 'ws-2'] } } as unknown as Request, entityAddonRes, () => {
      entityAddonNext = true;
    });
    assert.strictEqual(entityAddonNext, true);

    const unitRes = makeRes();
    let unitNext = false;
    await requirePlanCapacity('rentalUnits', {
      collection: () => ({
        doc: () => ({ get: async () => ({ exists: true, data: () => ({ plan: 'free', rentalUnitCount: 2000, maxRentalUnits: 1, extraRentalUnits: 1 }) }) }),
      }),
    })({ body: { workspaceId: 'ws-f' } } as unknown as Request, unitRes, () => {
      unitNext = true;
    });
    assert.strictEqual(unitNext, true, 'legacy limits cannot refuse rental units');
    assert.notStrictEqual(unitRes.statusCode, 402);

    const clientRes = makeRes();
    let clientNext = false;
    await requirePlanCapacity('firmClients', {
      collection: () => ({
        doc: () => ({ get: async () => ({ exists: true, data: () => ({ plan: 'growth', firmClientCount: 5 }) }) }),
      }),
    })({ body: { workspaceId: 'ws-firm' } } as unknown as Request, clientRes, () => {
      clientNext = true;
    });
    assert.strictEqual(clientRes.statusCode, 402);
    assert.strictEqual(clientRes.jsonBody.code, 'FIRM_CLIENT_CAPACITY_EXCEEDED');
    assert.strictEqual(clientNext, false);

    const seatDb = (workspace: Record<string, unknown>) => ({
      collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => workspace }) }) }),
    });
    const freeSeatRes = makeRes();
    let freeSeatNext = false;
    await requirePlanCapacity('seats', seatDb({ plan: 'free', members: ['owner'] }))(
      { params: { workspaceId: 'ws-seat-cap-test' } } as unknown as Request,
      freeSeatRes,
      () => { freeSeatNext = true; },
    );
    assert.strictEqual(freeSeatNext, true, 'a one-member Free workspace is below the shared invitation resolver floor');

    const fullSeatRes = makeRes();
    let fullSeatNext = false;
    await requirePlanCapacity('seats', seatDb({ plan: 'free', members: ['owner', 'user-1', 'user-2', 'user-3', 'user-4'] }))(
      { params: { workspaceId: 'ws-seat-cap-full' } } as unknown as Request,
      fullSeatRes,
      () => { fullSeatNext = true; },
    );
    assert.strictEqual(fullSeatRes.statusCode, 402);
    assert.strictEqual(fullSeatRes.jsonBody.code, 'SEAT_CAPACITY_EXCEEDED');
    assert.strictEqual(fullSeatNext, false, 'the same resolver refuses the sixth person');
  });
});

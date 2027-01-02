/**
 * Phase 3: undeclared writes and outside calls are refused under enforce, and only recorded in
 * shadow/warn (the default stays shadow, so production behaviour does not change until an area is
 * flipped). Uses the route effects context directly with fictional data.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import type { ActionEffects } from '../areas/platform/domain/authz/definition';
import { refusal } from '../areas/platform/domain/authz/types';
import {
  guardEffectsDb, guardEffectsEmail, guardEffectsHttp, guardEffectsLlm, guardEffectsPlaid,
  routeEffectsMode, withRouteEffects,
} from '../areas/platform/server/authz/effects';
import { AuthzRefusal } from '../areas/platform/server/authz/errors';
import { authzMode } from '../areas/platform/server/authz/modes';
import { getDeclaredAction } from '../areas/platform/server/authz/declarations';
import { FakeAuthzDb } from './fakes/authzDb';

const NOW = 1_800_000_000_000;

const NO_EXTERNAL: ActionEffects = {
  reads: ['vendors'], writes: ['vendors'], ledger: 'none', external: [], moneyOut: false,
  emits: [], failures: [], invariants: [],
};

function declarationWith(effects: ActionEffects) {
  return { id: 'test.route.write', effects };
}

function context(db: FakeAuthzDb) {
  return {
    action: 'test.route.write', door: 'route:POST /test', workspaceId: 'ws_a',
    principalId: 'u_owner', db: db.asFirestore(), now: NOW,
  };
}

async function inRoutesMode<T>(mode: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.AUTHZ_MODE_ROUTES;
  process.env.AUTHZ_MODE_ROUTES = mode;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.AUTHZ_MODE_ROUTES;
    else process.env.AUTHZ_MODE_ROUTES = previous;
  }
}

const originalMode = process.env.AUTHZ_MODE_ROUTES;
afterEach(() => {
  if (originalMode === undefined) delete process.env.AUTHZ_MODE_ROUTES;
  else process.env.AUTHZ_MODE_ROUTES = originalMode;
});

const isEffectsRefusal = (error: unknown) => error instanceof AuthzRefusal && error.code === 'effects-exceeded';

describe('phase 3: undeclared writes and outside calls under enforce', () => {
  test('the production default stays shadow and refuses nothing', async () => {
    delete process.env.AUTHZ_MODE_ROUTES;
    assert.equal(authzMode('routes'), 'shadow');
    assert.equal(routeEffectsMode(), 'warn');
    const db = new FakeAuthzDb();
    const result = await withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
      const guarded = guardEffectsDb(db.asFirestore());
      await guarded.collection('secrets').doc('s1').set({ value: 'x' });
      await guardEffectsPlaid({ async accountsGet() { return { ok: true }; } }).accountsGet();
      return 'kept';
    });
    assert.equal(result, 'kept');
    assert.ok(db.added.some(entry => entry.collection === 'authorityEvents'));
  });

  test('an undeclared table write is refused under enforce before the row is written', async () => {
    const db = new FakeAuthzDb();
    await inRoutesMode('enforce', async () => {
      await assert.rejects(
        () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
          const guarded = guardEffectsDb(db.asFirestore());
          await guarded.collection('secrets').doc('s1').set({ value: 'x' });
        }),
        isEffectsRefusal,
      );
    });
    assert.equal(db.docs.get('secrets')?.size ?? 0, 0, 'no undeclared write lands');
    assert.ok(db.added.some(entry => entry.collection === 'authorityEvents' && entry.data.kind === 'effects_exceeded'));
  });

  test('Stripe, Plaid, email, LLM and HTTP calls with no declared external effect are refused under enforce', async () => {
    const db = new FakeAuthzDb();
    let providerCalls = 0;
    await inRoutesMode('enforce', async () => {
      const plaid = { async accountsGet() { providerCalls += 1; return { accounts: [] }; } };
      const llm = { models: { async generateContent() { providerCalls += 1; return { text: 'x' }; } } };
      const http = async () => { providerCalls += 1; return { status: 200 }; };
      await assert.rejects(
        () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
          await guardEffectsPlaid(plaid).accountsGet();
        }),
        isEffectsRefusal,
      );
      await assert.rejects(
        () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
          await guardEffectsLlm(llm).models.generateContent();
        }),
        isEffectsRefusal,
      );
      await assert.rejects(
        () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
          await guardEffectsHttp(http)();
        }),
        isEffectsRefusal,
      );
      await assert.rejects(
        () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
          await guardEffectsEmail(async () => ({ id: 'mail_1' }));
        }),
        isEffectsRefusal,
      );
      // guardEffectsStripe is wired by getStripe(); its transfer check uses money_out + external.
      const stripeLike = { transfers: { async create(_params: unknown) { providerCalls += 1; return { id: 'tr_1' }; } } };
      const { guardEffectsStripe } = await import('../areas/platform/server/authz/effects');
      await assert.rejects(
        () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
          await guardEffectsStripe(stripeLike).transfers.create({ amount: 100 });
        }),
        isEffectsRefusal,
      );
    });
    assert.equal(providerCalls, 0, 'no provider call is made for a refused outside call');
  });

  test('a declared external effect lets the call pass and shadow records without refusing', async () => {
    const db = new FakeAuthzDb();
    const plaidDecl = declarationWith({ ...NO_EXTERNAL, external: ['plaid'] });
    await inRoutesMode('enforce', async () => {
      const result = await withRouteEffects(plaidDecl, context(db), async () => {
        return await guardEffectsPlaid({ async accountsGet() { return { accounts: ['a'] }; } }).accountsGet();
      });
      assert.deepEqual(result, { accounts: ['a'] });
      const emailResult = await withRouteEffects(
        declarationWith({ ...NO_EXTERNAL, external: ['email'] }), context(db),
        async () => await guardEffectsEmail(async () => ({ id: 'mail_1' })),
      );
      assert.equal(emailResult.id, 'mail_1');
      // One declared external provider covers its HTTP transport (for example Resend under email).
      const httpResult = await withRouteEffects(
        declarationWith({ ...NO_EXTERNAL, external: ['email'] }), context(db),
        async () => await guardEffectsHttp(async () => ({ status: 200 }))(),
      );
      assert.equal((httpResult as { status: number }).status, 200);
    });

    let called = false;
    const shadow = await inRoutesMode('shadow', () => withRouteEffects(declarationWith(NO_EXTERNAL), context(db), async () => {
      await guardEffectsLlm({ models: { async generateContent() { called = true; return { text: 'ok' }; } } }).models.generateContent();
      return 'kept';
    }));
    assert.equal(shadow, 'kept');
    assert.equal(called, true, 'shadow records but never blocks the provider call');
  });

  test('the pinned declarations still declare the provider effects the real adapters need', () => {
    const declaration = getDeclaredAction('payments.payout.run');
    assert.ok(declaration?.effects?.external.includes('stripe'));
    assert.equal(declaration?.effects?.moneyOut, true);
    const vendor = getDeclaredAction('vendor.bank_details.set');
    assert.ok(vendor?.effects?.external.includes('email'));
    // A refusal helper still maps the effects code to 500 under enforce.
    assert.equal(refusal('test.route.write', 'effects-exceeded', 'effects-exceeded: write:secrets was not declared', 500).status, 500);
  });
});

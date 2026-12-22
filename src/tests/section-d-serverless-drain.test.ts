import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleBackgroundDrain } from '../server/services/agentRuns';

describe('Section D: serverless drain kick', () => {
  it('registers the drain task with waitUntil', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDisabled = process.env.LF_DISABLE_BACKGROUND_KICK;
    const ctxSymbol = Symbol.for('@vercel/request-context');
    const previousContext = (globalThis as Record<symbol, unknown>)[ctxSymbol];
    const captured: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[ctxSymbol] = {
      get: () => ({ waitUntil(promise: Promise<unknown>) { captured.push(promise); } }),
    };
    process.env.NODE_ENV = 'production';
    delete process.env.LF_DISABLE_BACKGROUND_KICK;
    const previousError = console.error;
    console.error = () => undefined;
    try {
      scheduleBackgroundDrain({} as never);
      assert.equal(captured.length, 1, 'the drain task is passed to waitUntil');
      await Promise.allSettled(captured);
    } finally {
      console.error = previousError;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevDisabled === undefined) delete process.env.LF_DISABLE_BACKGROUND_KICK;
      else process.env.LF_DISABLE_BACKGROUND_KICK = prevDisabled;
      if (previousContext === undefined) delete (globalThis as Record<symbol, unknown>)[ctxSymbol];
      else (globalThis as Record<symbol, unknown>)[ctxSymbol] = previousContext;
    }
  });
});

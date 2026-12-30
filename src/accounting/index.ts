/**
 * Pure accounting kernel entrypoint (`#1073 §7 ENG-1b`).
 *
 * Mechanically guarded by `src/tests/layers-guard.test.ts`: no React, Zustand, Express,
 * PostgreSQL, network `fetch()`, or ambient `new Date()` / `Date.now()` calls.
 */
export * as money from './money';
export * as posting from './posting';
export * as documents from './documents';
export * as allocations from './allocations';
export * as depreciation from '../areas/assets/domain/depreciationEngine';
export * as fx from './fx';
export * as tax from '../areas/tax/public';
export * as close from './close';
export * as inventory from '../areas/stock/domain/inventory';

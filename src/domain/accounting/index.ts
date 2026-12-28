/**
 * Pure zero-I/O accounting kernel barrel (ENG-1b, Issue #1073 §7).
 *
 * Guarded by `src/tests/layers-guard.test.ts`: nothing exported or imported here may depend on
 * React, Zustand, Express, `pg`, `@supabase/*`, Node I/O, `fetch`, or wall-clock `new Date()`.
 */
export * from './verticalSchedules';
export * from '../../lib/currencyMinorUnits';
export * from '../../lib/documentMath';
export * from '../../lib/documentTotals';
export * from '../../lib/postingCheck';
export * from '../../lib/periodLock';
export * from '../../lib/allocationRules';
export * from '../../areas/assets/domain/depreciationEngine';
export * from '../../lib/fxRevaluation';
export * from '../../areas/stock/domain/stockValuation';
export * from '../../lib/stockInvariants';

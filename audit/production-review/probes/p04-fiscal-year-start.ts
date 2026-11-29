import { fiscalYearStart } from '../../../src/server/commands/periods';
for (const d of ['2025-02-28','2024-02-29','2026-12-31','2029-02-28']) console.log(d, '->', fiscalYearStart(d));

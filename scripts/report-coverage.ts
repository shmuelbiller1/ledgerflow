/**
 * RCC-1: writes docs/REPORT_FILTER_COVERAGE.md from the report contracts (src/server/reports/reportCoverage.ts).
 * Run `npm run report:coverage` after changing a report's parameters or contract; the test fails until you do.
 */
import fs from 'node:fs';
import { renderReportFilterCoverage } from '../src/server/reports/reportCoverage';

fs.writeFileSync('docs/REPORT_FILTER_COVERAGE.md', renderReportFilterCoverage());
console.log('Wrote docs/REPORT_FILTER_COVERAGE.md');
process.exit(0);

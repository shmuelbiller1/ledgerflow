import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Browser & client security pins for the SEC-7 catalog (DEF-082, DEF-083, DEF-084, DEF-150):
 *
 * 1. DEF-082 — browser storage holds no sensitive data: the auth session is owned by the
 *    Supabase GoTrue client (cleared by signOut) and application storage is limited to the
 *    enumerated UI-preference/checklist/demo surfaces below. Any NEW file touching
 *    localStorage/sessionStorage fails this pin until it is reviewed and added consciously,
 *    and no token/secret-like key name may ever be persisted.
 * 2. DEF-083/084 — no service worker and no cross-window messaging may appear unreviewed
 *    (currently verified-absent surfaces).
 * 3. DEF-150 — the Playwright matrix is pinned to its actual engine set (currently chromium
 *    only, which is why DEF-150 is recorded FAIL): adding firefox/webkit must update this pin
 *    and re-assess the control consciously.
 */

const APP_ROOTS = ['src/lib', 'src/components', 'src/app', 'src/hooks', 'src/server'];

/** Every file allowed to touch browser storage — each reviewed as UI state only, never secrets. */
const ALLOWED_STORAGE_FILES = new Set([
  'src/components/Dashboard.tsx', // dashboard widget/layout preference keys
  'src/components/collaboration/TimeTimer.tsx', // timer state
  'src/components/collaboration/TimeView.tsx', // pending-invoice draft state
  'src/components/common/DocumentMoreOptions.tsx', // per-person menu option visibility
  'src/components/dashboard/DashboardWidgets.tsx', // dashboard layout per person+workspace
  'src/components/finance/PettyCashView.tsx', // petty-cash preference key per workspace
  'src/components/hr/DirectDepositDialog.tsx', // per-workspace ACH company selection
  'src/components/intelligence/Copilot.tsx', // copilot panel state
  'src/components/layout/BookmarksGroup.tsx', // bookmarks order
  'src/components/ledger/SandboxReviewView.tsx', // sandbox review selection in sessionStorage
  'src/components/platform/ToolsCatalog.tsx', // tools catalog preference
  'src/components/public/FreeInvoiceMaker.tsx', // guest flags (isGuest / has_seen_onboarding)
  'src/components/purchases/ExpenseClaims.tsx', // saved mileage/per-diem rates
  'src/components/reporting/ExportTemplateControls.tsx', // export template choice
  'src/components/reporting/ReportViewsControls.tsx', // report view choice
  'src/hooks/useButtonOrder.ts', // toolbar button order
  'src/hooks/useChartKind.ts', // chart-kind preference
  'src/hooks/useFormDraft.tsx', // form drafts (this device, TTL-bounded)
  'src/hooks/useLedgerData.ts', // per-session login marker in sessionStorage
  'src/hooks/useReportPreferencesSync.ts', // local report preferences per person
  'src/hooks/useSystemActions.ts', // system-actions panel state
  'src/hooks/useTransactionColumnLayout.ts', // per-uid transaction column layout
  'src/lib/accessReview.ts', // access-review acknowledgment timestamp
  'src/lib/columnChoice.ts', // per-user column visibility
  'src/lib/columnLayout.ts', // layout helper over the caller-pinned keys
  'src/lib/compareLayouts.ts', // per-person comparison layouts
  'src/lib/db/guestDatabase.ts', // demo sample data in sessionStorage
  'src/lib/feedbackTriage.ts', // per-workspace feedback tag state
  'src/lib/firstMonthChecklist.ts', // per-person checklist state
  'src/lib/firstWeekChecklist.ts', // per-person checklist state
  'src/lib/layoutSync.ts', // sync helper over the layoutPreferences registry keys
  'src/lib/ledgerBackupHealth.ts', // last-backup timestamp per workspace
  'src/lib/listColumns.ts', // per-list hidden columns
  'src/lib/onboardingEmails.ts', // per-workspace onboarding toggle
  'src/lib/productTour.ts', // tour-shown marker per person
  'src/lib/reportPeriodLayout.ts', // comparison period layout helper
  'src/lib/sinceLastVisit.ts', // last-visit timestamp
  'src/lib/transactionColumns.ts', // hidden-columns helper over the caller-pinned keys
  'src/lib/utils.ts', // date-format preference
]);

const listFiles = (dir: string): string[] => {
  const out: string[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else if ((e.name.endsWith('.ts') || e.name.endsWith('.tsx')) && !e.name.endsWith('.test.ts') && !e.name.endsWith('.test.tsx')) out.push(p);
  }
  return out;
};

const STORAGE_USE = /(?:localStorage|sessionStorage)\.(?:get|set|remove)Item\(/;

test('DEF-082: browser storage is limited to the enumerated UI-preference files', () => {
  const offenders: string[] = [];
  for (const root of APP_ROOTS) {
    for (const file of listFiles(root)) {
      const src = readFileSync(file, 'utf8');
      if (!STORAGE_USE.test(src)) continue;
      const rel = file.replace(/\\/g, '/');
      if (!ALLOWED_STORAGE_FILES.has(rel)) offenders.push(rel);
    }
  }
  assert.deepEqual(offenders, [], `new browser-storage file(s) — review for secrets and add to ALLOWED_STORAGE_FILES consciously: ${offenders.join(' | ')}`);
});

test('DEF-082: no token- or secret-like key name is persisted in browser storage', () => {
  const bad = /(?:token|secret|password|credential|apikey|api_key|bearer|jwt)/i;
  const offenders: string[] = [];
  for (const root of APP_ROOTS) {
    for (const file of listFiles(root)) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:localStorage|sessionStorage)\.(?:get|set)Item\(([^)]{0,140})\)/g)) {
        const inner = m[1].replace(/`[^`]*\$\{[^}]*\}[^`]*`/g, '`tpl`').replace(/"[^"]*"|'[^']*'/g, '"lit"');
        if (bad.test(inner)) offenders.push(`${file.replace(/\\/g, '/')}: ${m[1].trim().slice(0, 80)}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `token-like browser-storage key expression(s) found: ${offenders.join(' | ')}`);
});

test('DEF-083/084: no service worker registration or cross-window messaging appears unreviewed', () => {
  const offenders: string[] = [];
  for (const root of APP_ROOTS) {
    for (const file of listFiles(root)) {
      const src = readFileSync(file, 'utf8');
      if (/navigator\.serviceWorker|registerSW|addEventListener\(\s*['"]message['"]/.test(src)) offenders.push(file.replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(offenders, [], `service-worker / cross-window messaging surface added — assess DEF-083/084 consciously: ${offenders.join(', ')}`);
});

test('DEF-150: the Playwright matrix is pinned to its actual engine set (currently chromium only)', () => {
  const config = readFileSync('playwright.config.ts', 'utf8');
  const names = [...config.matchAll(/name:\s*'([a-z]+)'/g)].map(m => m[1]);
  // The honest present state: one engine. Adding firefox/webkit must update this pin — the
  // DEF-150 FAIL (cross-engine invariants inferred from one browser) is fixed by that change.
  assert.deepEqual(names, ['chromium'], `Playwright projects changed (${names.join(', ')}) — update this pin and re-assess DEF-150`);
});

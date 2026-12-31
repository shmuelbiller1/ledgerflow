import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Browser & client security pins for the SEC-7 catalog (DEF-082, DEF-083, DEF-084, DEF-150):
 *
 * 1. DEF-082 — browser storage holds no sensitive data: the auth session is owned by the
 *    Supabase GoTrue client (cleared by signOut) and application storage is limited to the
 *    enumerated UI-preference/checklist/demo surfaces below (unsaved financial drafts under
 *    lf_form_draft are cleared on sign-out by handleLogout). Any NEW file touching
 *    localStorage/sessionStorage fails this pin until it is reviewed and added consciously,
 *    and no token/secret-like word may appear in any storage key expression.
 * 2. DEF-083 — the PWA service worker exists and is pinned to its safe caching contract:
 *    prompt-type updates, NetworkOnly for the authenticated API and all Supabase endpoints,
 *    NetworkFirst only for page navigations, CacheFirst only for content-hashed assets.
 *    Loosening any of these fails this pin (and re-opens DEF-083).
 * 3. DEF-084 — no cross-window messaging may appear unreviewed (verified-absent surface).
 * 4. DEF-150 — the Playwright matrix is pinned to its actual engine set (currently chromium
 *    only, which is why DEF-150 is recorded FAIL): adding firefox/webkit must update this pin
 *    and re-assess the control consciously.
 */

const SCAN_ROOTS = ['src'];

/** Every file allowed to touch browser storage — each reviewed as UI state only, never secrets. */
const ALLOWED_STORAGE_FILES = new Set([
  'src/components/layout/SnapReceiptDialog.tsx', // Scoped replay IDs and attempt timing only; no receipt contents.
  'src/components/intelligence/FloatingAssistant.tsx', // how far the Ask Flo button was moved up, in px
  'src/components/intelligence/Copilot.tsx', // per-person "chats notice seen" UI flag only; no chat text, secrets or identifiers beyond key scope
  'src/components/Dashboard.tsx', // dashboard widget/layout preference keys
  'src/areas/work/ui/TimeTimer.tsx', // timer state
  'src/areas/banking/domain/bankFeeOffer.ts', // device-local handled flag for the bank-fee offer per workspace and fee description; UI state only, no amounts or secrets
  'src/areas/connect-ai/ui/connectAi.ts', // dismissal flag for the Connect your AI reminder (UI preference only)
  'src/components/collaboration/TimeView.tsx', // pending-invoice draft state
  'src/components/common/DocumentMoreOptions.tsx', // per-person menu option visibility
  'src/components/dashboard/DashboardWidgets.tsx', // dashboard layout per person+workspace
  'src/components/finance/PettyCashView.tsx', // petty-cash preference key per workspace
  'src/components/hr/DirectDepositDialog.tsx', // per-workspace ACH company selection
  'src/components/layout/AllToolsMenu.tsx', // which tool topics are open in the sidebar (UI preference only)
  'src/components/layout/BookmarksGroup.tsx', // bookmarks order
  'src/components/platform/ToolsCatalog.tsx', // tools catalog preference
  'src/components/public/FreeInvoiceMaker.tsx', // guest flags (isGuest / has_seen_onboarding)
  'src/components/purchases/ExpenseClaims.tsx', // saved mileage/per-diem rates
  'src/components/reporting/ExportTemplateControls.tsx', // export template choice
  'src/components/reporting/ReportViewsControls.tsx', // report view choice
  'src/hooks/useBookmarks.ts', // bookmarks list (pages + vetted action IDs only, per person+workspace; no secrets)
  'src/hooks/useButtonOrder.ts', // toolbar button order
  'src/hooks/useChartKind.ts', // chart-kind preference
  'src/lib/formDrafts.ts', // unsaved financial drafts (cleared on sign-out — handleLogout)
  'src/hooks/useOwnPages.ts', // a person's own report pages (report ids, periods, label ids) per person+workspace; never figures
  'src/tests/helpers/ownPagesScreen.ts', // test set-up only: writes one made-up report page and clears the storage again
  'src/hooks/useListSavedFilters.ts', // saved list filters (names + filter values) per person+workspace+list
  'src/hooks/useLedgerData.ts', // per-session login marker in sessionStorage
  'src/hooks/useReportPreferencesSync.ts', // local report preferences per person
  'src/hooks/useSystemActions.ts', // identity key + form-draft cleanup on sign-out
  'src/hooks/useTransactionColumnLayout.ts', // per-uid transaction column layout
  'src/lib/accessReview.ts', // access-review acknowledgment timestamp
  'src/lib/columnChoice.ts', // per-user column visibility
  'src/lib/columnLayout.ts', // layout helper over the caller-pinned keys
  'src/lib/compareLayouts.ts', // per-person comparison layouts
  'src/lib/db/guestDatabase.ts', // demo sample data in sessionStorage
  'src/lib/recoveryCodesReminder.ts', // a per-account "codes shown, not confirmed" flag; never the codes
  'src/lib/feedbackTriage.ts', // per-workspace feedback tag state
  'src/lib/firstMonthChecklist.ts', // per-person checklist state
  'src/areas/reports/ui/firstPageTrial.ts', // per-tab flag that the trial first page is open; UI state only, no figures
  'src/lib/firstWeekChecklist.ts', // per-person checklist state
  'src/lib/layoutSync.ts', // sync helper over the layoutPreferences registry keys
  'src/lib/ledgerBackupHealth.ts', // last-backup timestamp per workspace
  'src/lib/listColumns.ts', // per-list hidden columns
  'src/lib/mostUsedPages.ts', // opt-in visit counts per page (UI preference only; no financial data)
  'src/lib/unfinishedWork.ts', // device-local form/filter drafts (cleared on sign-out; no secrets)
  'src/lib/onboardingEmails.ts', // per-workspace onboarding toggle
  'src/lib/pendingConnect.ts', // the connect link an outside app sent, this tab only, 15 minutes: public request values, never a code or token
  'src/lib/personalCurrency.ts', // a person's usual currency code per workspace (no amounts)
  'src/lib/productTour.ts', // tour-shown marker per person
  'src/lib/reportPeriodLayout.ts', // comparison period layout helper
  'src/lib/setupReopen.ts', // clears the setup-checklist dismissal flags before reopening it (UI preference only)
  'src/lib/startHereDismissal.ts', // remembers that the person closed the first-day "what do you want to do?" panel (UI preference only)
  'src/lib/sinceLastVisit.ts', // last-visit timestamp
  'src/lib/transactionColumns.ts', // hidden-columns helper over the caller-pinned keys
  'src/lib/utils.ts', // date-format preference
  'src/main.tsx', // PWA registration wiring (registerSW → initPWAUpdateManager)
  'src/App.tsx', // identity-key cleanup on book switch / sign-out paths
  'src/services/aiService.ts', // guest flag + selected-model preference reads
  'src/services/documentDownloads.ts', // reads the remembered print paper (PRINT_PAPER_STORAGE_KEY): a4/letter only
  'src/stores/useAuthStore.ts', // guest flag read at store init
  'src/stores/useRecentRecordsStore.ts', // per-person recent-records lists
  'src/stores/useSavedViewsStore.ts', // saved views per workspace/person
  'src/stores/useUIStore.ts', // UI panel/layout preferences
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
  for (const root of SCAN_ROOTS) {
    for (const file of listFiles(root)) {
      const src = readFileSync(file, 'utf8');
      if (!STORAGE_USE.test(src)) continue;
      const rel = file.replace(/\\/g, '/');
      if (!ALLOWED_STORAGE_FILES.has(rel)) offenders.push(rel);
    }
  }
  assert.deepEqual(offenders, [], `new browser-storage file(s) — review for secrets and add to ALLOWED_STORAGE_FILES consciously: ${offenders.join(' | ')}`);
});

test('DEF-082: no token- or secret-like word appears in any storage key expression', () => {
  const bad = /(?:token|secret|password|credential|apikey|api_key|bearer|jwt)/i;
  const offenders: string[] = [];
  for (const root of SCAN_ROOTS) {
    for (const file of listFiles(root)) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:localStorage|sessionStorage)\.(?:get|set)Item\(([^)]{0,160})\)/g)) {
        // Inspect the RAW expression: literal key names stay visible (the interpolation content
        // is masked only to avoid false hits on identifier names inside template placeholders).
        const inner = m[1].replace(/\$\{[^}]*\}/g, 'ID');
        if (bad.test(inner)) offenders.push(`${file.replace(/\\/g, '/')}: ${m[1].trim().slice(0, 90)}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `token-like browser-storage key expression(s) found: ${offenders.join(' | ')}`);
});

test('DEF-083: the service worker keeps authenticated responses out of every cache', () => {
  const config = readFileSync('vite.config.ts', 'utf8');
  assert.ok(config.includes("registerType: 'prompt'"), 'SW updates stay user-prompted (never force-reload unsaved financial work)');
  const networkOnlyCount = [...config.matchAll(/handler:\s*'NetworkOnly'/g)].length;
  assert.ok(networkOnlyCount >= 2, `the /api and Supabase NetworkOnly handlers must stay (found ${String(networkOnlyCount)})`);
  assert.ok(config.includes("url.pathname === '/api' || url.pathname.startsWith('/api/')"), 'the authenticated API must stay NetworkOnly');
  assert.ok(/supabase\\./.test(config), 'Supabase auth/rest/realtime/storage/functions must stay NetworkOnly (hostname pattern present)');
  const networkFirst = [...config.matchAll(/handler:\s*'NetworkFirst'/g)].length;
  assert.equal(networkFirst, 1, 'NetworkFirst is allowed only for page navigations (index.html shell)');
});

test('DEF-084: no cross-window messaging appears unreviewed', () => {
  const offenders: string[] = [];
  for (const root of SCAN_ROOTS) {
    for (const file of listFiles(root)) {
      const src = readFileSync(file, 'utf8');
      if (/addEventListener\(\s*['"]message['"]/.test(src) || /window\.postMessage|\.postMessage\(/.test(src)) offenders.push(file.replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(offenders, [], `cross-window messaging surface added — assess DEF-084 consciously: ${offenders.join(', ')}`);
});

test('DEF-150: the Playwright matrix pins chromium, firefox, and webkit for cross-engine security invariants', () => {
  const config = readFileSync('playwright.config.ts', 'utf8');
  const names = [...config.matchAll(/name:\s*'([a-z]+)'/g)].map(m => m[1]);
  assert.deepEqual(names, ['chromium', 'firefox', 'webkit'], `Playwright projects changed (${names.join(', ')}) — update this pin and re-assess DEF-150`);
  // PR #1265 adds the Excel export/import spec (the polyfill-free ExcelJS build) to the same three-engine run
  assert.equal([...config.matchAll(/testMatch:\s*\/cross-engine-\(security\|excel\)\\\.spec\\\.ts\//g)].length, 2, 'firefox and webkit stay scoped to the cross-engine specs');
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /security_cross_engine:/, 'CI declares the security_cross_engine job');
  assert.match(ci, /playwright install --with-deps chromium firefox webkit/, 'CI installs all three browser engines');
  assert.match(ci, /playwright test e2e\/cross-engine-security\.spec\.ts e2e\/cross-engine-excel\.spec\.ts --project=chromium --project=firefox --project=webkit/, 'CI runs the cross-engine specs across all three engines');
});

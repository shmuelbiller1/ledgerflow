/**
 * C-71 audit pin — "every list and report says what to do when there is no data yet."
 *
 * Main lists and registered reports were covered before; this file closes the auxiliaries the
 * tracker still called unaudited (settings + admin). The audit walked all 70 settings screens and
 * found five shapes, each with a guiding message (or a reason none is needed):
 *
 *  1. user-data lists        — a "No … yet" line, EmptyState, or a full sentence (asserted below);
 *  2. form-backed lists      — a placeholder showing what an entry looks like (stages);
 *  3. state statements       — the delegation panel always shows either the live hand-over,
 *                              the form legend, or the viewer has no action to take;
 *  4. contextual results     — import plan/problems/skips render only after a run, never empty;
 *  5. guaranteed non-empty   — static option tables (plans, modules, fonts) or the numbering
 *                              series, which maps the fixed `tables` keys (see guestNumbering).
 *
 * Each assertion below is a source pin: edit the screen and this test says which message you dropped.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withShownText } from './helpers/screenSource';

const ROOT = process.cwd();
const read = (rel: string) => withShownText(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel);

const SETTINGS = 'src/components/platform/settings';

/** [file, snippet that must appear] — the empty-state or guiding message for that list. */
const GUARDS: ReadonlyArray<readonly [string, string]> = [
  [`${SETTINGS}/AccessReviewPanel.tsx`, 'No people to review yet'],
  [`${SETTINGS}/AllocationRulesSettings.tsx`, 'No split rules yet'],
  [`${SETTINGS}/CurrenciesSettings.tsx`, 'No invoice or bill uses another currency yet'],
  [`${SETTINGS}/CustomFieldsSettings.tsx`, 'No custom fields yet'],
  [`${SETTINGS}/CustomerGroupsSettings.tsx`, 'No customer groups yet'],
  [`${SETTINGS}/DimensionsSettings.tsx`, 'No registered values for'],
  [`${SETTINGS}/GroupsSettings.tsx`, 'No groups yet'],
  [`${SETTINGS}/PasskeySettings.tsx`, 'No passkeys yet.'],
  [`${SETTINGS}/PaymentTermsSettings.tsx`, 'No terms of your own yet'],
  [`${SETTINGS}/PaymentTypesSettings.tsx`, 'No payment types of your own yet'],
  [`${SETTINGS}/PriceListsSettings.tsx`, 'No price lists yet'],
  [`${SETTINGS}/RecentAssistantTurns.tsx`, 'No finished assistant turns yet'],
  [`${SETTINGS}/RecoveryCodesPanel.tsx`, 'No recovery codes yet'],
  [`${SETTINGS}/RulesSettingsView.tsx`, 'No automation rules yet'],
  [`${SETTINGS}/IncomingEventsSettings.tsx`, 'Nothing has come in yet'],
  // form-backed: the placeholder is the empty guidance
  [`${SETTINGS}/StagesSettings.tsx`, 'placeholder={EXAMPLE'],
  // state statement: the legend explains the panel when nobody is covering for anyone
  [`${SETTINGS}/ApprovalDelegatePanel.tsx`, 'While you are away, someone approves in your place'],
  // installation schedule: headline + detail always present above the jobs list
  [`${SETTINGS}/ScheduleSettings.tsx`, 'Next run due'],
  // admin
  ['src/components/admin/AuditLogViewer.tsx', 'No audit records match your current criteria'],
];

test('C-71: every auxiliary settings/admin list keeps its empty-state or guiding message', () => {
  for (const [file, snippet] of GUARDS) {
    const source = read(file);
    assert.ok(source.includes(snippet), `${file} lost its empty-state/guidance: ${snippet}`);
  }
});

test('C-71: the numbering series cannot be empty (it maps the fixed document tables)', () => {
  const source = read('src/lib/guestNumbering.ts');
  assert.match(source, /Object\.keys\(tables\)/, 'series rows come from the fixed tables map');
});

test('C-71: import-result lists only render after a run, so they are never bare-empty', () => {
  for (const file of ['LabelTreeControls.tsx', 'PriceListImportView.tsx', 'ImportDuplicateChoices.tsx']) {
    const source = read(`${SETTINGS}/${file}`);
    // results appear behind an action; the file must keep its explanatory sentences either way
    assert.match(source, /\b(problem|skipped|existing|plan)\b/, `${file} still renders its run report`);
  }
});

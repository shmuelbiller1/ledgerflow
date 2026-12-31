#!/usr/bin/env node
/** Static JSX control inventory. Findings are candidates, not rendered-state/accessibility proof. */
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import { hardcodedColorCandidates } from './hardcoded-color-candidates.mjs';
import { sourceFilesForLegacyRoots } from './source-sets.mjs';

const root = process.cwd();
const sourceRoot = path.join(root, 'src');
const ignored = new Set(['node_modules', 'dist', 'build', 'coverage', '.git']);
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(sourceRoot, full);
    // Test fixtures are not shipped UI. Keep their JSX from affecting production ratchets.
    if (ignored.has(entry.name) || (entry.isDirectory() && relative === 'tests')) continue;
    if (entry.isDirectory()) walk(full);
    else if (/\.[jt]sx?$/.test(entry.name) && !/\.d\.[jt]s$/.test(entry.name)) files.push(full);
  }
}
walk(sourceRoot);
// Shared-primitive adoption (source-level heuristic): files outside src/components/ui that import
// a shared primitive module. This counts direct imports only, not rendered instances.
const sharedPrimitiveNames = sourceFilesForLegacyRoots(root, ['src/components/ui'])
  .filter((file) => /\.[jt]sx?$/.test(file) && !/\.d\.[jt]s$/.test(file))
  .map((file) => path.basename(file).replace(/\.[jt]sx?$/, ''));
const sharedConsumers = new Set();
const sharedPrimitiveConsumers = {};
const rows = [];
const isJsx = (node) => ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
function prop(node, name) {
  return node.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name);
}
function hasExpr(node, name) {
  const attribute = prop(node, name);
  return Boolean(attribute?.initializer && ts.isJsxExpression(attribute.initializer) && attribute.initializer.expression);
}
function quotedValue(attribute) {
  const init = attribute?.initializer;
  if (!init || (!ts.isStringLiteral(init) && !ts.isJsxExpression(init))) return '';
  if (ts.isStringLiteral(init)) return init.text;
  if (!ts.isJsxExpression(init) || !init.expression) return '';
  return ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression)
    ? init.expression.text
    : init.expression.getText();
}
function expressionMayNameControl(expression) {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text.length > 0;
  if (ts.isJsxElement(expression)) return expression.children.some(hasVisibleText);
  if (ts.isConditionalExpression(expression)) return expressionMayNameControl(expression.whenTrue) || expressionMayNameControl(expression.whenFalse);
  if (ts.isBinaryExpression(expression) && (expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || expression.operatorToken.kind === ts.SyntaxKind.BarBarToken || expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) return expressionMayNameControl(expression.right);
  if (ts.isIdentifier(expression)) return /(?:label|title|name|text|caption|children|description|value)/i.test(expression.text);
  return true; // calls/arbitrary expressions are unknown and must be reviewed in a rendered tree
}
function hasVisibleText(node) {
  if (ts.isJsxText(node)) return node.text.trim().length > 0;
  if (ts.isJsxExpression(node)) return Boolean(node.expression && expressionMayNameControl(node.expression));
  if (ts.isJsxElement(node)) return node.children.some(hasVisibleText);
  return false;
}
function accessibleNameCandidate(node, tag, role) {
  const named = Boolean(prop(node, 'aria-label') || prop(node, 'aria-labelledby') || prop(node, 'title'));
  const interactive = ['button', 'a'].includes(tag) || ['button', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'tab'].includes(role)
    || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(quotedValue(prop(node, 'type'))));
  if (!interactive || named) return false;
  const element = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : null;
  return !element || !element.children.some(hasVisibleText);
}
function missingStateCandidate(node, role) {
  const required = ({ switch: 'aria-checked', checkbox: 'aria-checked', radio: 'aria-checked', option: 'aria-selected', tab: 'aria-selected', menuitemradio: 'aria-checked', menuitemcheckbox: 'aria-checked' })[role];
  return Boolean(required && !prop(node, required));
}
const BUSINESS_AREA_LABELS = [
  'Sales', 'Purchases', 'Banking', 'Journal and Accounts', 'Reports', 'Settings', 'Inbox', 'Documents',
  'Support', 'Payroll', 'Inventory', 'Assets', 'Projects', 'Other modules', 'Public pages',
];
// Repeatable source-path mapping. A new folder with controls must be added here (or deliberately
// mapped to Other modules); otherwise its rows get area null and the inventory guard test fails.
const SOURCE_AREA_LABELS = {
  'areas/accounting': 'Journal and Accounts', 'areas/sales': 'Sales', 'areas/crm': 'Sales', 'areas/purchases': 'Purchases',
  'areas/banking': 'Banking', 'areas/stock': 'Inventory', 'areas/assets': 'Assets', 'areas/payroll': 'Payroll',
  'areas/work': 'Projects', 'areas/tax': 'Journal and Accounts', 'areas/reports': 'Reports',
  'areas/assistant': 'Other modules', 'areas/platform': 'Other modules', 'areas/search': 'Other modules', 'areas/email': 'Inbox',
  'areas/connect-ai': 'Settings',
  'components/sales': 'Sales', 'components/purchases': 'Purchases', 'components/banking': 'Banking',
  'components/ledger': 'Journal and Accounts', 'components/finance': 'Journal and Accounts',
  'components/transactions': 'Journal and Accounts', 'components/reporting': 'Reports',
  'components/platform/settings': 'Settings', 'components/platform': 'Other modules',
  'components/hr': 'Payroll', 'components/inventory': 'Inventory', 'components/assets': 'Assets',
  'components/projects': 'Projects', 'components/support': 'Support', 'components/forensics': 'Other modules',
  'components/common': 'Other modules', 'components/collaboration': 'Other modules',
  'components/intelligence': 'Other modules', 'components/ui': 'Other modules', 'components/layout': 'Other modules',
  'components/dashboard': 'Other modules', 'components/admin': 'Other modules', 'components/system': 'Other modules',
  'components/dev': 'Other modules', 'components/planning': 'Other modules', 'components/charts': 'Other modules',
  'components/migration': 'Other modules', 'components/onboarding': 'Other modules',
  'components/commercial': 'Other modules', 'components/(root)': 'Other modules',
  'components/auth': 'Public pages', 'components/public': 'Public pages', 'components/legal': 'Public pages',
  'core': 'Other modules', 'hooks': 'Other modules', 'ui': 'Other modules',
};
function sourceAreaFor(file) {
  const rel = file.split(path.sep).join('/').replace(/^src\//, '');
  const parts = rel.split('/');
  if (parts[0] === 'areas') return parts[1] ? `areas/${parts[1]}` : 'areas';
  if (parts[0] === 'components') {
    if (parts.length === 2) return 'components/(root)';
    if (parts[1] === 'platform' && parts.length > 3) return `components/platform/${parts[2]}`;
    return `components/${parts[1]}`;
  }
  return parts[0];
}
function businessAreaFor(file) {
  const rel = file.split(path.sep).join('/').replace(/^src\//, '');
  const base = path.posix.basename(rel);
  if (rel.startsWith('core/auth/') || rel === 'components/OAuthAuthorizePage.tsx') return 'Public pages';
  if (rel.startsWith('areas/platform/ui/settings/')) return 'Settings';
  if (/inbox/i.test(base)) return 'Inbox';
  if (rel.startsWith('components/ledger/') && /^(?:Bank|Reconciliation|Statement|CreateFromBankLine|useReconciliationModel)/.test(base)) return 'Banking';
  if (
    (rel.startsWith('components/common/') && /^(?:AttachmentsPanel|Document|OpeningDocumentsDialog|StagedAttachmentsField)/.test(base))
    || rel === 'components/ui/DocumentBulkBar.tsx'
    || /^components\/forensics\/(?:DocumentEntanglement|EvidenceIntakePanel|Vault)\.tsx$/.test(rel)
  ) return 'Documents';
  return SOURCE_AREA_LABELS[sourceAreaFor(file)] ?? null;
}
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const relativeFromSrc = path.relative(sourceRoot, file).split(path.sep).join('/');
  if (!relativeFromSrc.startsWith('components/ui/') && !relativeFromSrc.startsWith('tests/')) {
    let usesShared = false;
    for (const name of sharedPrimitiveNames) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|['"/])ui/${escaped}(?:['"/]|$)`).test(text)) {
        sharedPrimitiveConsumers[name] = (sharedPrimitiveConsumers[name] || 0) + 1;
        usesShared = true;
      }
    }
    if (usesShared) sharedConsumers.add(relativeFromSrc);
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  function visit(node) {
    if (isJsx(node)) {
      const tag = node.tagName.getText(source);
      const role = quotedValue(prop(node, 'role'));
      const click = ['onClick', 'onDoubleClick', 'onAuxClick', 'onMouseDown', 'onMouseUp', 'onTouchStart', 'onTouchEnd', 'onPointerDown', 'onPointerUp', 'onKeyDown', 'onKeyUp'].some((name) => hasExpr(node, name));
      // Shared AsyncButton renders a native <button>; its usages are buttons, not custom clickables (#1333 P1.5).
      const nativeKind = tag === 'AsyncButton' ? 'button' : ({ button: 'button', a: 'link', input: 'input', select: 'select', textarea: 'textarea', summary: 'disclosure', label: 'label' })[tag];
      const roleKind = ({ button: 'role-button', tab: 'tab', option: 'option', switch: 'toggle', checkbox: 'checkbox', radio: 'radio', menuitem: 'menuitem', menuitemradio: 'menuitem', menuitemcheckbox: 'menuitem', menu: 'menu', menubar: 'menubar', tablist: 'tablist', combobox: 'combobox', listbox: 'listbox', treeitem: 'treeitem', gridcell: 'gridcell', slider: 'slider', spinbutton: 'spinbutton', searchbox: 'searchbox' })[role];
      const type = nativeKind || roleKind || (click ? 'custom-clickable' : '');
      if (type) {
        const location = source.getLineAndCharacterOfPosition(node.getStart(source));
        const line = location.line + 1;
        const statement = node.getText(source);
        const fileRelative = path.relative(root, file);
        const className = quotedValue(prop(node, 'className'));
        const classNameSource = prop(node, 'className')?.getText(source) ?? '';
        const inputType = tag === 'input' ? (quotedValue(prop(node, 'type')) || 'text/default') : null;
        const nonTextInputTypes = new Set(['checkbox', 'radio', 'file', 'hidden', 'range', 'button', 'submit', 'reset', 'image', 'color']);
        const fieldClassCandidate = tag === 'select' || tag === 'textarea' || (tag === 'input' && !nonTextInputTypes.has(inputType || 'text/default'));
        const style = prop(node, 'style')?.getText(source) ?? '';
        // Comments can mention issue numbers (#440) or old colors; only live attributes count.
        const liveStatement = statement.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
        const colors = hardcodedColorCandidates(liveStatement);
        const gatingAttributes = node.attributes.properties.filter((attribute) => ts.isJsxAttribute(attribute) && /^(?:hidden|disabled|aria-disabled|data-(?:permission|module|feature)|can[A-Z]|is[A-Z].*(?:Enabled|Allowed|Visible)|requires[A-Z])/.test(attribute.name.getText(source)));
        const gate = gatingAttributes.map((attribute) => `${attribute.name.getText(source)}=${quotedValue(attribute) || attribute.initializer?.getText(source) || 'present'}`);
        const previousText = text.slice(Math.max(0, node.getFullStart() - 240), node.getStart(source));
        const exception = previousText.match(/ui-control-exception:\s*([^\n*]+)/)?.[1]?.trim() ?? null;
        const isSharedDeclaration = /src[\\/](?:components[\\/]ui|ui)[\\/]/.test(file);
        const customInteractionCandidate = click && type === 'custom-clickable';
        rows.push({
          file: fileRelative, line, area: businessAreaFor(fileRelative), sourceArea: sourceAreaFor(fileRelative), type,
          sourceGroup: isSharedDeclaration ? 'shared-ui-declaration' : 'other-source',
          role: role || null,
          inputType,
          fieldClassCandidate,
          hasSharedFieldClass: /\binput-field\b/.test(classNameSource),
          namedByAria: Boolean(prop(node, 'aria-label') || prop(node, 'aria-labelledby')),
          accessibleNameCandidate: accessibleNameCandidate(node, tag, role),
          missingStateSemanticsCandidate: missingStateCandidate(node, role),
          hasClickHandler: click,
          selectedState: ['aria-selected', 'aria-pressed', 'aria-checked', 'aria-current'].some((name) => prop(node, name)),
          hasSharedOptionState: /\boption-state\b/.test(className),
          hasExpandedState: Boolean(prop(node, 'aria-expanded')),
          candidatePlainTextAffordance: type === 'custom-clickable' || (type === 'link' && !className),
          hardcodedColorCandidates: colors,
          customStateStyleCandidate: /(?:selected|active|pressed|checked|focus|hover)/i.test(`${className} ${style}`),
          visibilityGates: gate,
          documentedException: exception,
          customInteractionCandidate,
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
rows.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
const summary = rows.reduce((acc, row) => {
  acc.total++;
  acc.byType[row.type] = (acc.byType[row.type] || 0) + 1;
  acc.bySourceArea[row.sourceArea] = (acc.bySourceArea[row.sourceArea] || 0) + 1;
  acc.bySourceGroup[row.sourceGroup] = (acc.bySourceGroup[row.sourceGroup] || 0) + 1;
  if (row.customInteractionCandidate) acc.customClickable++;
  if (row.inputType === 'file') acc.nativeFileInputs++;
  if (row.selectedState) {
    acc.selectedStateCandidates++;
    // Documented exceptions are reviewed and excluded from the migration gap, not hidden from
    // the candidate count. Everything else must use the shared .option-state treatment.
    if (!row.hasSharedOptionState && !row.documentedException) acc.selectedWithoutSharedState++;
  }
  if (row.hasExpandedState) acc.menuExpandedStateCandidates++;
  if (row.fieldClassCandidate && !row.documentedException) {
    acc.fieldCandidates++;
    if (row.hasSharedFieldClass) acc.fieldsWithSharedClass++;
    else acc.fieldsWithoutSharedClass++;
  }
  if (row.accessibleNameCandidate) acc.accessibleNameCandidates++;
  if (row.missingStateSemanticsCandidate) acc.missingStateSemanticsCandidates++;
  if (row.documentedException) acc.documentedExceptions++;
  if (row.hardcodedColorCandidates.length) acc.nodesWithHardcodedColorCandidates++;
  if (row.visibilityGates.length) acc.nodesWithVisibilityGates++;
  if (row.candidatePlainTextAffordance) acc.plainTextAffordanceCandidates++;
  if (row.type === 'link' && row.candidatePlainTextAffordance) acc.plainTextLinkCandidates++;
  return acc;
}, { total: 0, byType: {}, bySourceArea: {}, bySourceGroup: {}, customClickable: 0, nativeFileInputs: 0, selectedStateCandidates: 0, selectedWithoutSharedState: 0, fieldCandidates: 0, fieldsWithSharedClass: 0, fieldsWithoutSharedClass: 0, menuExpandedStateCandidates: 0, accessibleNameCandidates: 0, missingStateSemanticsCandidates: 0, documentedExceptions: 0, nodesWithHardcodedColorCandidates: 0, nodesWithVisibilityGates: 0, plainTextAffordanceCandidates: 0, plainTextLinkCandidates: 0 });
const byBusinessArea = Object.fromEntries(BUSINESS_AREA_LABELS.map(area => [area, {
  total: 0, sharedUiDeclarations: 0, otherSource: 0, nativeFileInputs: 0, customClickable: 0,
  selectedControls: 0, approvedExceptions: 0, byType: {},
}]));
const unlabelledAreas = {};
for (const row of rows) {
  if (!row.area) {
    unlabelledAreas[row.sourceArea] = (unlabelledAreas[row.sourceArea] || 0) + 1;
    continue;
  }
  const metrics = byBusinessArea[row.area];
  metrics.total += 1;
  metrics.byType[row.type] = (metrics.byType[row.type] || 0) + 1;
  if (row.sourceGroup === 'shared-ui-declaration') metrics.sharedUiDeclarations += 1;
  else metrics.otherSource += 1;
  if (row.inputType === 'file') metrics.nativeFileInputs += 1;
  if (row.customInteractionCandidate) metrics.customClickable += 1;
  if (row.selectedState) metrics.selectedControls += 1;
  if (row.documentedException) metrics.approvedExceptions += 1;
}
summary.byArea = Object.fromEntries(BUSINESS_AREA_LABELS.map(area => [area, byBusinessArea[area].total]));
summary.byBusinessArea = byBusinessArea;
summary.unlabelledAreas = unlabelledAreas;
summary.sharedUiConsumers = sharedConsumers.size;
summary.sharedPrimitiveConsumers = Object.fromEntries(Object.entries(sharedPrimitiveConsumers).sort(([a], [b]) => a.localeCompare(b)));
const result = { generatedAt: new Date().toISOString(), scope: 'Static JSX source candidates under src; not rendered instances or proof of behavior/contrast. Each control carries a source-path business-area label; source counts are not rendered counts.', summary, controls: rows };
const requestedPath = process.argv[2] || 'artifacts/frontend-control-inventory.json';
const jsonPath = path.resolve(root, requestedPath);
if (jsonPath !== root && !jsonPath.startsWith(`${root}${path.sep}`)) {
  throw new Error('Inventory output must be inside the repository workspace.');
}
fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
fs.writeFileSync(jsonPath, `${JSON.stringify(result, null, 2)}\n`);
const mdPath = jsonPath.replace(/\.json$/i, '.md');
const counts = (title, values) => [`## ${title}`, ...Object.entries(values).sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => `- ${key}: ${count}`), ''];
const report = [
  '# Frontend control inventory', '',
  'Static source candidates only; dynamic styles and rendered states require browser verification.', '',
  `- Total candidates: ${summary.total}`,
  `- Custom interaction candidates: ${summary.customClickable}`,
  `- Native file inputs: ${summary.nativeFileInputs}`,
  `- Selected-state candidates: ${summary.selectedStateCandidates}`,
  `- Selected-state controls without shared .option-state (undocumented): ${summary.selectedWithoutSharedState}`,
  `- Menu-expanded-state candidates: ${summary.menuExpandedStateCandidates}`,
  `- Text-like fields (inputs/selects/textareas, excluding documented exceptions): ${summary.fieldCandidates}`,
  `- Fields using the shared .input-field class: ${summary.fieldsWithSharedClass}`,
  `- Fields without the shared .input-field class: ${summary.fieldsWithoutSharedClass}`,
  `- Potential accessible-name gaps (review candidates): ${summary.accessibleNameCandidates}`,
  `- Missing ARIA state semantics (review candidates): ${summary.missingStateSemanticsCandidates}`,
  `- Hardcoded color candidates: ${summary.nodesWithHardcodedColorCandidates}`,
  `- Visibility-gated candidates: ${summary.nodesWithVisibilityGates}`,
  `- Documented exceptions: ${summary.documentedExceptions} (no exceptions are inferred/approved automatically)`,
  `- Files outside src/components/ui importing a shared primitive (direct imports only, not rendered instances): ${summary.sharedUiConsumers}`, '',
  ...counts('Shared primitive direct-import consumers (files)', summary.sharedPrimitiveConsumers),
  ...counts('Counts by type', summary.byType),
  '## Counts by business area (source candidates, not rendered instances)', '',
  'Area labels come from the source-path rules in scripts/frontend-control-inventory.mjs',
  '(sourceAreaFor and businessAreaFor), including narrow file-name rules for Inbox, ledger bank/reconciliation',
  'files and shared document/attachment panels. Source counts are not rendered counts.', '',
  '| Area | Controls | Shared UI declarations | Other source | Custom clickable | Native file inputs | Selected controls | Approved exceptions |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...BUSINESS_AREA_LABELS.map(area => {
    const m = summary.byBusinessArea[area];
    return `| ${area} | ${m.total} | ${m.sharedUiDeclarations} | ${m.otherSource} | ${m.customClickable} | ${m.nativeFileInputs} | ${m.selectedControls} | ${m.approvedExceptions} |`;
  }), '',
  ...(Object.keys(summary.unlabelledAreas).length
    ? [`Unlabelled source areas with controls: ${JSON.stringify(summary.unlabelledAreas)}`, ''] : []),
  ...counts('Counts by source folder bucket', summary.bySourceArea),
  ...counts('Source declaration group (not runtime usage)', summary.bySourceGroup),
  `Full file/line detail: ${path.basename(jsonPath)}`, '',
].join('\n');
fs.writeFileSync(mdPath, report);
console.log(`Inventory: ${summary.total} JSX candidates across ${files.length} source files; wrote ${jsonPath} and ${mdPath}`);

/**
 * Area walk #8 guard: Inventory, Stock and Payroll real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

const stockFiles = [
  ...fs.readdirSync(path.join(root, 'src/areas/stock/ui')).filter(name => name.endsWith('.tsx')).map(name => `src/areas/stock/ui/${name}`),
  'src/components/inventory/Inventory.tsx',
  ...['AgedInventoryByLotReportView', 'ExpiringLotsReportView', 'InventoryDetailsReportView', 'InventoryTurnoverReportView', 'InventoryValuationReportView', 'InventoryWorkflowTabs', 'ItemRegisterReportView', 'KitAssemblyReportView', 'LandedCostPostPanel', 'LandedCostPreviewReportView', 'PickPackShipPanel', 'ReorderSuggestionsReportView', 'SerialLotLookupReportView', 'SlowMovingStockView', 'StandardCostReportView', 'StockAgingReportView', 'StockClosingPanel', 'StockSourcesUsesReportView', 'StockTransfersReportView', 'StockValueByLocationLotReportView', 'WarehouseBinLocationsPanel', 'WarehouseOperationsReportView', 'CycleCountReportView', 'ReportTableScroll', 'OneSidedTransfersReportView'].map(name => `src/components/reporting/${name}.tsx`),
  'src/components/sales/OrderDeliveryDialog.tsx',
  'src/components/sales/OrderInvoiceDialog.tsx',
];
const payrollFiles = [
  ...fs.readdirSync(path.join(root, 'src/components/hr')).filter(name => name.endsWith('.tsx')).map(name => `src/components/hr/${name}`),
  'src/components/reporting/ExpenseByEmployeeReportView.tsx',
  'src/areas/payroll/ui/EmployeeInlineDetails.tsx',
];
const areaFiles = [...stockFiles, ...payrollFiles].filter(file => fs.existsSync(path.join(root, file)));

/** Waiting controls in Inventory/Stock/Payroll that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {
  // AI #1 asked to leave these two files out of #1998; the #1997 merge in this stack brings the busyAction fix.
  'src/components/sales/OrderDeliveryDialog.tsx': 3,
  'src/components/sales/OrderInvoiceDialog.tsx': 1,
};

/** Scrollable lists without keyboard reach. Only shrinks. */
const SCROLL_LEFTOVERS: Record<string, number> = {
  // AI #1 asked to leave this file out of #1998; the #1997 merge brings the scroll region.
  'src/components/sales/OrderDeliveryDialog.tsx': 1,
};

/** Hard-coded 0.00 money placeholders. Only shrinks. */
const PLACEHOLDER_LEFTOVERS: string[] = [];

/** Stock quantities whose item unit is not available at the display. Owned by AI #4 (stock follow-up). Only shrinks. */
const QUANTITY_UNIT_LEFTOVERS: Record<string, number> = {
  'src/components/reporting/StockTransfersReportView.tsx': 1,
  'src/components/sales/OrderDeliveryDialog.tsx': 1,
  'src/components/sales/OrderInvoiceDialog.tsx': 1,
};

test('Inventory/Stock/Payroll waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending|sending|processing|reversing|approving|importing|posting|creating|deleting|exporting)/i.test(tag) && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Inventory/Stock/Payroll scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<[a-zA-Z][^>]*\boverflow-y-auto\b[^>]*>/g)) {
      if (!/tabIndex=\{?0\}?|tabIndex:\s*0/.test(match[0])) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Inventory/Stock/Payroll dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => file.endsWith('.tsx'))
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
  for (const file of [
    'src/areas/stock/ui/InventoryItemDialog.tsx',
    'src/areas/stock/ui/StockAdjustDialog.tsx',
    'src/areas/stock/ui/StockCountDialog.tsx',
    'src/areas/stock/ui/StockRevalueDialog.tsx',
    'src/areas/stock/ui/StockHistoryDialog.tsx',
    'src/components/hr/PayrollImportDialog.tsx',
    'src/components/hr/TimeOffCell.tsx',
    'src/components/hr/DeductionsCell.tsx',
    'src/components/hr/DirectDepositDialog.tsx',
    'src/components/hr/HourlyPayCell.tsx',
    'src/components/hr/EmployeeLabelsCell.tsx',
    'src/components/sales/OrderDeliveryDialog.tsx',
    'src/components/sales/OrderInvoiceDialog.tsx',
  ]) {
    assert.match(read(file), /useDialog\(/, `${file} uses the shared dialog focus owner`);
  }
  assert.match(read('src/components/hr/PayrollView.tsx'), /useDialog\(closeEmployeeModal, isAddingEmployee\)/);
  assert.match(read('src/components/hr/PayrollView.tsx'), /useDialog\(closePayRunModal, isGeneratingRun\)/);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
});

test('Inventory/Stock/Payroll hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles.filter(file => /placeholder="0\.00"/.test(read(file))).map(rel);
  assert.deepEqual(leftovers, PLACEHOLDER_LEFTOVERS);
});

test('Stock quantities without their item unit: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  const checks: Record<string, RegExp> = {
    'src/components/reporting/StockTransfersReportView.tsx': /cell: p => p\.quantity/g,
    'src/components/sales/OrderDeliveryDialog.tsx': /describe\(l\.position\)\} × \$\{l\.quantity\}|cell: \(line\) => line\.quantity/g,
    'src/components/sales/OrderInvoiceDialog.tsx': /cell: \(line\) => line\.quantity/g,
  };
  for (const [file, pattern] of Object.entries(checks)) {
    const count = (read(file).match(pattern) || []).length;
    if (count) leftovers[file] = count;
  }
  assert.deepEqual(leftovers, QUANTITY_UNIT_LEFTOVERS);
});

test('Inventory/Stock/Payroll write controls stay behind writer role gates', () => {
  const payroll = read('src/components/hr/PayrollView.tsx');
  assert.match(payroll, /<HourlyPayCell employee=\{emp\} canWrite=\{role === 'owner' \|\| role === 'accountant'\} \/>/);
  assert.match(payroll, /const canRunPayroll = role === 'owner' \|\| role === 'accountant'/);
  const orders = read('src/components/reporting/ReorderSuggestionsReportView.tsx');
  assert.match(orders, /disabled=\{!vendorGroups\.length \|\| busy \|\| !canCreate \|\| isGuest/);
  const pick = read('src/components/reporting/PickPackShipPanel.tsx');
  assert.match(pick, /disabled=\{!canEdit \|\| !mayUseCurrentRows \|\| !currentSource \|\| saving\}/);
  const history = read('src/areas/stock/ui/StockHistoryDialog.tsx');
  assert.match(history, /const canMove = \['owner', 'accountant', 'bookkeeper'\]\.includes\(useCurrentRole\(\)\)/);
  const consignor = read('src/areas/stock/ui/ConsignorSupplierSection.tsx');
  assert.match(consignor, /\{canEdit && locationNodes\.length > 0 && vendors\.length > 0 && \(/);
  const consignment = read('src/areas/stock/ui/ConsignmentStockPanel.tsx');
  assert.match(consignment, /const canEditLocations = propCanEdit \?\? Boolean\(workspaceId && hasRoleAtLeast\(role, 'bookkeeper'\)\)/);
});

test('An item or employee is not saved twice from one click', () => {
  const inventory = read('src/components/inventory/Inventory.tsx');
  assert.match(inventory, /const \[itemSaving, setItemSaving\] = useState\(false\)/);
  assert.match(inventory, /const handleUpdate = async[\s\S]*if \(itemSaving \|\| !editingItem\) return;/);
  assert.match(inventory, /const handleAdd = async[\s\S]*if \(itemSaving\) return;/);
  assert.match(inventory, /<InventoryItemDialog[^\n]*saving=\{itemSaving\}/);
  const itemDialog = read('src/areas/stock/ui/InventoryItemDialog.tsx');
  assert.match(itemDialog, /onSubmit=\{event => \{ if \(saving\) \{ event\.preventDefault\(\); return; \}/);
  assert.match(itemDialog, /loading=\{saving\}/);
  const hourly = read('src/components/hr/HourlyPayCell.tsx');
  assert.match(hourly, /const savePending = useRef\(false\)/);
  assert.match(hourly, /if \(savePending\.current \|\| busy\) return;/);
  const labels = read('src/components/hr/EmployeeLabelsCell.tsx');
  assert.match(labels, /const savePending = useRef\(false\)/);
  const deductions = read('src/components/hr/DeductionsCell.tsx');
  assert.match(deductions, /const store = async[\s\S]*if \(busy\) return false;/);
  const timeOff = read('src/components/hr/TimeOffCell.tsx');
  assert.match(timeOff, /const run = async[\s\S]*if \(busy\) return;/);
  const direct = read('src/components/hr/DirectDepositDialog.tsx');
  assert.match(direct, /const saveBank = async[\s\S]*if \(!editing \|\| busy\) return;/);
  const payroll = read('src/components/hr/PayrollView.tsx');
  assert.match(payroll, /const postingRef = useRef\(false\)/);
  assert.match(payroll, /if \(postingRef\.current \|\| calculatedPayRun\.items\.length === 0/);
  const importDialog = read('src/components/hr/PayrollImportDialog.tsx');
  assert.match(importDialog, /const submitBusy = useRef\(false\)/);
  assert.match(importDialog, /if \(saving \|\| submitBusy\.current \|\| problems\.length/);
  const history = read('src/components/hr/PayRunHistory.tsx');
  assert.match(history, /if \(!workspace\?\.id \|\| payslipBusy ===/);
  assert.match(history, /if \(undoingRun === run\.id \|\| !workspace\?\.id/);
});

test('Dialogs cannot close while saving and closing periods refuse clearly', () => {
  for (const [file, flag] of [
    ['src/areas/stock/ui/StockAdjustDialog.tsx', 'saving'],
    ['src/areas/stock/ui/StockCountDialog.tsx', 'saving'],
    ['src/areas/stock/ui/StockRevalueDialog.tsx', 'saving'],
    ['src/areas/stock/ui/CogsDialog.tsx', 'posting'],
    ['src/areas/stock/ui/CategoryManagerDialog.tsx', 'saving !== null'],
    ['src/areas/stock/ui/StockHistoryDialog.tsx', 'moving'],
  ] as const) {
    assert.match(read(file), new RegExp(`const requestClose = \\(\\) => \\{ if \\(${flag}\\) return;`), `${file} blocks close while saving`);
  }
  assert.match(read('src/areas/stock/ui/InventoryItemDialog.tsx'), /const requestClose = \(\) => \{ if \(saving\) return; guardedClose\(\); \}/);
  assert.match(read('src/components/hr/PayrollImportDialog.tsx'), /const requestClose = \(\) => \{ if \(saving\) return; guardedClose\(\); \}/);
  assert.match(read('src/components/hr/TimeOffCell.tsx'), /const closeDialog = \(\) => \{ if \(!busy\) guardedClose\(\); \}/);
  assert.match(read('src/components/hr/DeductionsCell.tsx'), /const closeDialog = \(\) => \{ if \(!busy\) guardedClose\(\); \}/);
  assert.match(read('src/components/hr/DirectDepositDialog.tsx'), /const requestClose = \(\) => \{ if \(!busy\) guardedClose\(\); \}/);
  assert.match(read('src/components/hr/HourlyPayCell.tsx'), /const closeDialog = \(\) => \{ if \(!busy\) guardedClose\(\); \}/);
  for (const file of ['src/areas/stock/ui/StockAdjustDialog.tsx', 'src/areas/stock/ui/StockCountDialog.tsx', 'src/areas/stock/ui/StockRevalueDialog.tsx']) {
    assert.match(read(file), /toast\.error\(\(err as Error\)\.message\)/);
  }
  assert.match(read('src/components/hr/PayrollView.tsx'), /setPostError\(commandErrorMessage\(err, uiLanguageNow\(\)\)\)/);
});

test('Amounts and quantities keep currency, minor units and item units', () => {
  assert.match(read('src/areas/stock/ui/inventoryColumns.tsx'), /\{item\.measurementUnit && <span/);
  assert.match(read('src/areas/stock/ui/StockCountDialog.tsx'), /row\.item\.measurementUnit/);
  assert.match(read('src/areas/stock/ui/StockHistoryDialog.tsx'), /withUnit\(signed\(m\.quantity\)\)/);
  assert.match(read('src/areas/stock/ui/InventoryItemDialog.tsx'), /editingItem\.quantityAtHand\}\{editingItem\.measurementUnit/);
  assert.match(read('src/components/reporting/PickPackShipPanel.tsx'), /displayRowQty\(row\)/);
  assert.match(read('src/lib/warehouseWorkflows.ts'), /measurementUnit: item\?\.measurementUnit/);
  assert.match(read('src/components/hr/DeductionsCell.tsx'), /how === 'amount' && <span className="block text-xs text-\[var\(--muted\)\]">\{currency\}<\/span>/);
  assert.match(read('src/components/hr/HourlyPayCell.tsx'), /\{t\('hourlyPayCell\.hourlyRate'\)\} \(\{currency\}\)/);
  assert.match(read('src/areas/stock/ui/StockAdjustDialog.tsx'), /\(\{currency \|\| openBooksCurrency\(\)\}\)<\/span>/);
  assert.match(read('src/components/hr/IsraelForm102Review.tsx'), /placeholder=\{formatDecimal\(0, 'ILS'\)\}/);
  assert.match(read('src/components/hr/UsW2Review.tsx'), /placeholder=\{formatDecimal\(0, 'USD'\)\}/);
});

test('Empty, error and loading states say something useful', () => {
  const payroll = read('src/components/hr/PayrollView.tsx');
  assert.match(payroll, /payrollLoading \? \(\s*<p role="status"/);
  assert.match(payroll, /payrollLoadError && <div role="alert"/);
  assert.match(payroll, /payableTimeError && <p role="alert"/);
  assert.match(payroll, /if \(payableTimeError\) \{ setPostError\(payableTimeError\); return; \}/);
  assert.match(read('src/areas/stock/ui/StockCountDialog.tsx'), /shown\.length === 0 && items\.length > 0/);
  assert.match(read('src/areas/stock/ui/ConsignmentStockPanel.tsx'), /loadError && <p role="alert"/);
  const consignment = read('src/areas/stock/ui/ConsignmentStockPanel.tsx');
  assert.match(consignment, /inventoryWords\.t\('consignmentStockPanel\.couldNotLoadStockMoves'\)/);
  assert.match(consignment, /\}, \[propMoves, workspaceId, consignmentNodeIdsKey, itemsQtySignature, reloadToken\]\);/);
  assert.match(read('src/areas/stock/ui/StockHistoryDialog.tsx'), /ordersError && <p role="alert"/);
  assert.match(read('src/components/reporting/AgedInventoryByLotReportView.tsx'), /ordersError && <p role="alert"/);
  assert.match(read('src/components/reporting/SerialLotLookupReportView.tsx'), /\|\| ordersError\)/);
});

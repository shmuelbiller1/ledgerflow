#!/usr/bin/env node
// Generators, so boilerplate never has to be written by hand (or by an AI):
//   npm run scaffold:plugin -- MyCustomView
//   npm run scaffold:algo -- my-new-math
//   npm run scaffold:report -- SalesByRegion
// LF_SCAFFOLD_ROOT points the output at another folder (used by the tests).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.LF_SCAFFOLD_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [type, name] = process.argv.slice(2);

function write(relPath, content) {
  const full = path.join(root, relPath);
  if (fs.existsSync(full)) {
    console.error(`✖ ${relPath} already exists; nothing was changed.`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  console.log(`✅ ${relPath}`);
}

function usage() {
  console.log('Usage: node scripts/scaffold.js <plugin|algo|report|command|extension> <Name>');
  console.log('  plugin MyCustomView        → src/plugins/MyCustomView.tsx');
  console.log('  algo my-new-math           → src/lib/algorithms/my-new-math.ts');
  console.log('  report SalesByRegion       → report math + screen + test, and the registry lines to add');
  console.log('  command invoice.remind     → typed CommandDefinition + unit test');
  console.log('  extension retainage-pack   → isolated src/extensions/<slug>/ module + unit test');
  process.exit(1);
}

if (!type || !name) usage();

if (type === 'plugin') {
  write(`src/plugins/${name}.tsx`, `import React from 'react';

export default function ${name}() {
  return (
    <div className="p-8">
      <h1 className="text-2xl font-bold">${name} Plugin</h1>
      <p className="mt-4 text-[var(--muted)]">This view was auto-generated. Edit src/plugins/${name}.tsx to customize.</p>
    </div>
  );
}
`);
  console.log('It will be discovered by the plugin engine and added to the sidebar.');
} else if (type === 'algo') {
  const algoId = Date.now().toString().slice(-4);
  write(`src/lib/algorithms/${name}.ts`, `import { AlgorithmDefinition, buildHelper } from './types';

export const ${name.replace(/-([a-z])/g, (g) => g[1].toUpperCase())}: AlgorithmDefinition = {
  id: 'algo_${algoId}',
  name: '${name.replace(/-/g, ' ')}',
  description: 'Auto-generated algorithm module.',
  inputs: [
    { key: 'threshold', label: 'Threshold', min: 0, max: 100, step: 1, defaultValue: 50 }
  ],
  compute: buildHelper((txs, accounts, inputs) => {
    return {
      metrics: [ { label: 'Result', value: inputs.threshold } ],
      charts: [],
      insights: ['Calculated successfully']
    };
  })
};
`);
  console.log('To use it, import it in src/lib/algorithms/index.ts and add it to FINANCIAL_ALGORITHMS.');
} else if (type === 'report') {
  if (!/^[A-Z][A-Za-z0-9]{2,59}$/.test(name)) {
    console.error('✖ Report names are PascalCase, e.g. SalesByRegion.');
    process.exit(1);
  }
  const camel = name[0].toLowerCase() + name.slice(1);
  const kebab = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  const title = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2');

  write(`src/server/reports/${camel}Report.ts`, `import type { ChartAccount, Transaction } from '../../types';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';

export interface ${name}Row {
  accountId: string;
  accountName: string;
  amountCents: number;
}

export interface ${name}Report {
  rows: ${name}Row[];
  totalCents: number;
}

/**
 * ${title}: posted amounts per account in the period (a starting point — change the grouping
 * and the measures). Money rules: isPostable() filters, lineAmount() gives home-currency minor units.
 */
export function compute${name}(transactions: Transaction[], accounts: ChartAccount[], homeCurrency: string, startDate?: string, endDate?: string): ${name}Report {
  const names = new Map(accounts.map(a => [a.id, a.name]));
  const totals = new Map<string, number>();
  for (const tx of transactions) {
    if (!isPostable(tx) || ((startDate || endDate) && !isTransactionInDateRange(tx, startDate, endDate))) continue;
    for (const line of tx.lines || []) {
      totals.set(line.accountId, (totals.get(line.accountId) || 0) + lineAmount(line, tx, homeCurrency));
    }
  }
  const rows = Array.from(totals, ([accountId, amountCents]) => ({ accountId, accountName: names.get(accountId) || accountId, amountCents }))
    .sort((a, b) => a.accountName.localeCompare(b.accountName));
  return { rows, totalCents: rows.reduce((sum, r) => sum + r.amountCents, 0) };
}
`);

  write(`src/components/reporting/${name}View.tsx`, `import React, { useMemo } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { formatCurrency } from '../../lib/utils';
import { csvMoneyForBook } from '../../lib/csvExport';
import { compute${name}, type ${name}Row } from '../../server/reports/${camel}Report';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';

interface Props {
  /** The Reports page passes the chosen period. */
  startDate?: string;
  endDate?: string;
}

export default function ${name}View({ startDate, endDate }: Props) {
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const currency = useBookCurrency();
  const report = useMemo(() => compute${name}(transactions || [], accounts || [], currency, startDate, endDate), [transactions, accounts, currency, startDate, endDate]);

  const columns = useMemo<ColumnDef<${name}Row, unknown>[]>(() => [
    { accessorKey: 'accountName', header: 'Account' },
    {
      accessorKey: 'amountCents',
      header: 'Amount',
      cell: ({ row }) => <span className="font-mono tabular-nums">{formatCurrency(row.original.amountCents, currency)}</span>,
    },
  ], [currency]);

  return (
    <div className="space-y-4 max-w-5xl mx-auto p-4 sm:p-6 text-[var(--text)]">
      <h2 className="text-lg font-bold">${title}</h2>
      <p className="text-xs text-[var(--muted)]">{startDate} to {endDate}</p>
      <TanStackDataGrid
        caption="${title}"
        data={report.rows}
        columns={columns}
        pageSize={25}
        searchPlaceholder="Search accounts..."
        exportConfig={{
          filename: '${kebab}.csv',
          headers: ['Account', 'Amount'],
          mapRow: r => [r.accountName, csvMoneyForBook(currency)(r.amountCents)],
        }}
        emptyState={(
          <EmptyState
            title="Nothing posted in this period"
            description="Posted entries within the selected dates will appear here."
          />
        )}
        footerContent={(
          <tfoot className="font-bold border-t border-[var(--line)]">
            <tr>
              <th scope="row" className="py-2 px-4 text-left text-xs">Total</th>
              <td className="py-2 px-4 text-right font-mono tabular-nums text-xs">{formatCurrency(report.totalCents, currency)}</td>
            </tr>
          </tfoot>
        )}
      />
    </div>
  );
}
`);

  write(`src/tests/${kebab}-report.test.ts`, `import test from 'node:test';
import assert from 'node:assert/strict';
import { compute${name} } from '../server/reports/${camel}Report';
import { makeChartAccount, makeTransaction } from './fixtures';

test('${title}: posted amounts per account, drafts and other periods left out', () => {
  const accounts = [makeChartAccount({ id: 'cash', name: 'Cash' }), makeChartAccount({ id: 'sales', name: 'Sales', type: 'revenue', category: 'Revenue' })];
  const sale = (id: string, date: string, cents: number, status: 'completed' | 'draft' = 'completed') => makeTransaction({
    id, date, status, lines: [{ accountId: 'cash', amountCents: cents }, { accountId: 'sales', amountCents: -cents }],
  });
  const report = compute${name}([sale('a', '2026-03-05', 1000), sale('b', '2026-03-20', 500, 'draft'), sale('c', '2026-04-01', 700)], accounts, 'USD', '2026-03-01', '2026-03-31');
  assert.deepEqual(report.rows.map(r => [r.accountName, r.amountCents]), [['Cash', 1000], ['Sales', -1000]]);
  assert.equal(report.totalCents, 0);
});
`);

  console.log('\nAdd these 2 lines to src/config/registry.tsx, then add the report ID to REPORT_TAB_IDS in src/config/routeIds.ts:');
  console.log(`  REPORT_COMPONENTS:     '${name}View': lazy(() => import('../components/reporting/${name}View')),`);
  console.log(`  REPORT_TABS_REGISTRY:  { id: '${kebab}', label: { en: '${title}', he: '${title}' }, componentName: '${name}View', icon: FileText },`);
  console.log(`  REPORT_TAB_IDS:        append '${kebab}' in src/config/routeIds.ts`);
} else if (type === 'command') {
  if (!/^[a-z][a-z0-9]*\.[a-z][a-z0-9]*$/.test(name)) {
    console.error('✖ Command names must match <area>.<action> in lowercase alphanumeric, e.g. invoice.remind.');
    process.exit(1);
  }
  const [area, action] = name.split('.');
  const pascalAction = action[0].toUpperCase() + action.slice(1);
  const symbolBase = `${area}${pascalAction}`;

  write(`src/areas/${area}/commands/${symbolBase}.ts`, `import { z } from 'zod';
import type { CommandDefinition } from '../../../server/commands/types';

export const ${symbolBase}Input = z.object({
  id: z.string().min(1),
});

export interface ${area[0].toUpperCase() + area.slice(1)}${pascalAction}Result {
  id: string;
}

export const ${symbolBase}Command: CommandDefinition<typeof ${symbolBase}Input, ${area[0].toUpperCase() + area.slice(1)}${pascalAction}Result> = {
  name: '${name}',
  input: ${symbolBase}Input,
  roles: ['owner', 'accountant', 'bookkeeper'],
  apiKeyScope: 'write:workspaces',
  risk: 'normal',
  describe: {
    sentence: 'Run ${name} on a record in the current workspace; do not use for cross-workspace changes.',
    example: { id: 'rec-1' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The target record does not exist in this workspace.', next: 'Check the record ID.' },
    ],
  },
  async preview(_ctx, input) {
    return {
      title: '${name}',
      lines: [\`Target: \${input.id}\`],
    };
  },
  async handler(ctx, tx, input) {
    const snap = await tx.get(ctx.db.collection('${area}s').doc(input.id));
    if (!snap.exists || snap.data()?.workspaceId !== ctx.workspaceId) {
      throw Object.assign(new Error('Record not found in workspace'), { status: 404, code: 'NOT_FOUND' });
    }
    return { id: input.id };
  },
  audit(input) {
    return {
      action: '${area.toUpperCase()}_${action.toUpperCase()}',
      entityType: '${area}',
      entityId: input.id,
      description: \`Executed ${name} for \${input.id}\`,
    };
  },
};
`);

  write(`src/tests/${area}-${action}-command.test.ts`, `import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../server/commands/registry';
import { requiredApiKeyScope } from '../server/auth/apiAuthenticate';
import { ${symbolBase}Command } from '../areas/${area}/commands/${symbolBase}';

test('${name}: registers cleanly and declares its API-key scope', () => {
  const registry = new CommandRegistry();
  registry.register(${symbolBase}Command);
  assert.equal(registry.get('${name}')?.name, '${name}');
  assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/${name}', registry), 'write:workspaces');
});
`);

  console.log('\nRegister the command in the matching barrel under src/server/commands/barrels/ and run: npm run commands:generate');
  console.log(`The command definition is in its final home: src/areas/${area}/commands/${symbolBase}.ts`);
} else if (type === 'extension') {
  if (!/^[a-z][a-z0-9-]{1,48}[a-z0-9]$/.test(name)) {
    console.error('✖ Extension slugs must be kebab-case, e.g. retainage-pack.');
    process.exit(1);
  }
  const camel = name.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
  const pascal = camel[0].toUpperCase() + camel.slice(1);
  const area = name.replace(/-/g, '');
  const title = name.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

  write(`src/extensions/${name}/index.ts`, `import { z } from 'zod';
import { defineExtension } from '../contract';
import { ${camel}PingCommand } from './${camel}Commands';

export const ${camel}SettingsSchema = z.object({
  enabled: z.boolean().default(false),
});

/**
 * Isolated vertical extension manifest (${title}).
 * Extensions must never import src/server/db/* or ledgerDoor directly (enforced by layers-guard).
 */
export const ${camel}Extension = defineExtension({
  id: '${name}',
  version: '1.0.0',
  meta: {
    label: { en: '${title}', he: '${title}' },
    description: {
      en: '${title} vertical domain pack.',
      he: '${title} — חבילת הרחבה אנכית.',
    },
    category: 'industry',
    defaultEnabled: true,
    defaultForNewWorkspace: false,
    recordCountCollection: 'extensionRecords',
  },
  settingsSchema: ${camel}SettingsSchema,
  customFields: [],
  commands: [${camel}PingCommand],
});

export type ${pascal}Settings = z.infer<typeof ${camel}SettingsSchema>;
`);

  write(`src/extensions/${name}/${camel}Commands.ts`, `import { z } from 'zod';
import type { CommandDefinition } from '../../server/commands/types';

export const ${camel}PingInput = z.object({
  note: z.string().trim().min(1).max(200),
});

export const ${camel}PingCommand: CommandDefinition<typeof ${camel}PingInput, { echoed: string }> = {
  name: '${area}.ping',
  input: ${camel}PingInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  apiKeyScope: 'write:workspaces',
  risk: 'normal',
  describe: {
    sentence: 'Verify the ${title} extension command boundary inside the current workspace; do not use for ledger postings.',
    example: { note: 'ready' },
    refusals: [
      { code: 'EXTENSION_DISABLED', when: 'The extension is not enabled for this workspace.', next: 'Enable ${title} in workspace settings.' },
    ],
  },
  async preview(_ctx, input) {
    return { title: '${title}', lines: [input.note] };
  },
  async handler(_ctx, _tx, input) {
    return { echoed: input.note };
  },
  audit(input) {
    return {
      action: '${area.toUpperCase()}_PING',
      entityType: '${area}',
      entityId: 'ping',
      description: \`${title}: \${input.note}\`,
    };
  },
};
`);

  write(`src/tests/${name}-extension.test.ts`, `import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandRegistry } from '../server/commands/registry';
import { ${camel}Extension } from '../extensions/${name}';

test('${name} extension registers its commands cleanly', () => {
  const registry = new CommandRegistry();
  for (const cmd of ${camel}Extension.commands || []) registry.register(cmd);
  assert.equal(${camel}Extension.meta.label.en, '${title}');
  assert.equal(registry.names('${area}').length, 1);
});
`);

  console.log(`\nExtension scaffolded under src/extensions/${name}/ (checked by layers-guard.test.ts).`);
} else {
  usage();
}

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { API_KEY_SCOPE_IDS } from '../lib/apiScopes';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { CommandRegistry } from '../server/commands/registry';
import { requiredApiKeyScope } from '../server/auth/apiAuthenticate';
import { layersViolationsForSource } from './layers-guard.test';
import { newHomeViolationsForSource } from '../../scripts/structure-baseline';

describe('#1073 extensibility guardrails', () => {
  test('every registered command explicitly declares a valid apiKeyScope and COMMAND_AREA_SCOPE is retired', () => {
    const allowedScopes = new Set<string>([...API_KEY_SCOPE_IDS, 'write:workspaces']);
    const registered = commandRegistry.list();
    assert.ok(registered.length >= 230, `expected >= 230 registered commands, saw ${registered.length}`);

    const missing: string[] = [];
    const invalid: string[] = [];
    for (const cmd of registered) {
      if (!cmd.apiKeyScope) {
        missing.push(cmd.name);
      } else if (!allowedScopes.has(cmd.apiKeyScope)) {
        invalid.push(`${cmd.name}:${cmd.apiKeyScope}`);
      } else {
        assert.equal(
          requiredApiKeyScope('POST', `/api/v1/commands/${cmd.name}`),
          cmd.apiKeyScope,
          `${cmd.name} must resolve to its own declared apiKeyScope`,
        );
      }
    }

    assert.deepEqual(missing, [], 'every registered command must declare explicit apiKeyScope metadata');
    assert.deepEqual(invalid, [], 'every command apiKeyScope must be an issued API-key scope or fail-closed write:workspaces');
    assert.equal(
      fs.readFileSync(path.join(process.cwd(), 'src/server/auth/apiAuthenticate.ts'), 'utf8').includes('COMMAND_AREA_SCOPE'),
      false,
      'hardcoded COMMAND_AREA_SCOPE map must not exist in apiAuthenticate.ts',
    );
  });

  test('CommandDefinition.apiKeyScope overrides area defaults and fails closed when omitted', () => {
    const registry = new CommandRegistry();
    registry.register({
      name: 'webhook.deliver',
      input: z.object({ id: z.string() }),
      roles: ['owner'],
      apiKeyScope: 'write:rules',
      risk: 'normal',
      describe: {
        sentence: 'Deliver a test webhook event for this workspace; do not use outside webhook setup.',
        example: { id: 'wh-1' },
        refusals: [{ code: 'NOT_FOUND', when: 'Subscription does not exist.', next: 'Check subscription ID.' }],
      },
      async preview() { return { title: 'Deliver webhook', lines: [] }; },
      async handler() { return { ok: true }; },
      audit(input) {
        return { action: 'WEBHOOK_DELIVER', entityType: 'webhook', entityId: input.id, description: 'Deliver webhook' };
      },
    });

    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/webhook.deliver', registry), 'write:rules');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/webhook.deliver/preview', registry), 'write:rules');
    assert.equal(requiredApiKeyScope('POST', '/api/v1/commands/webhook.unknown', registry), 'write:workspaces');
  });

  test('layers-guard enforces hooks, stores, services, and DA-04 extensions boundaries', () => {
    assert.deepEqual(
      layersViolationsForSource('src/hooks/useSample.ts', "import Modal from '../components/sales/InvoiceModal';\n"),
      ['src/hooks/useSample.ts:1 — hooks/ must not import components/ (../components/sales/InvoiceModal)'],
    );
    assert.deepEqual(
      layersViolationsForSource('src/stores/useSampleStore.ts', "import { getDb } from '../server/db/firestore';\n"),
      ['src/stores/useSampleStore.ts:1 — stores/ must not import server/ outside src/server/reports (../server/db/firestore)'],
    );
    assert.deepEqual(
      layersViolationsForSource('src/services/sampleService.ts', "import { createPaymentAtomic } from '../server/services/paymentService';\n"),
      ['src/services/sampleService.ts:1 — services/ must not import server/ outside src/server/reports (../server/services/paymentService)'],
    );
    assert.deepEqual(
      layersViolationsForSource('src/extensions/loans/index.ts', "import { getDb } from '../../server/db/firestore';\n"),
      ['src/extensions/loans/index.ts:1 — extensions/ must not import server/db or ledgerDoor directly (../../server/db/firestore)'],
    );
    assert.deepEqual(
      layersViolationsForSource('src/extensions/loans/index.ts', "import { ledgerCreate } from '../../server/services/ledgerDoor';\n"),
      ['src/extensions/loans/index.ts:1 — extensions/ must not import server/db or ledgerDoor directly (../../server/services/ledgerDoor)'],
    );
    // Type-only imports of CommandDefinition inside extensions are allowed:
    assert.deepEqual(
      layersViolationsForSource('src/extensions/loans/index.ts', "import type { CommandDefinition } from '../../server/commands/types';\n"),
      [],
    );
  });

  test('scripts/scaffold.js and npm run scaffold:command generate valid command and extension files that pass layer checks', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    assert.equal(pkg.scripts?.['scaffold:command'], 'node scripts/scaffold.js command');
    assert.equal(pkg.scripts?.['scaffold:extension'], 'node scripts/scaffold.js extension');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-scaffold-'));
    try {
      execFileSync('npm', ['run', 'scaffold:command', '--', 'invoice.remind'], {
        cwd: process.cwd(),
        env: { ...process.env, LF_SCAFFOLD_ROOT: tmp },
      });
      execFileSync('npm', ['run', 'scaffold:extension', '--', 'retainage-pack'], {
        cwd: process.cwd(),
        env: { ...process.env, LF_SCAFFOLD_ROOT: tmp },
      });

      const cmdPath = path.join(tmp, 'src/areas/invoice/commands/invoiceRemind.ts');
      const cmdTestPath = path.join(tmp, 'src/tests/invoice-remind-command.test.ts');
      const extIndexPath = path.join(tmp, 'src/extensions/retainage-pack/index.ts');
      const extCmdPath = path.join(tmp, 'src/extensions/retainage-pack/retainagePackCommands.ts');
      const extTestPath = path.join(tmp, 'src/tests/retainage-pack-extension.test.ts');

      for (const p of [cmdPath, cmdTestPath, extIndexPath, extCmdPath, extTestPath]) {
        assert.ok(fs.existsSync(p), `expected scaffolded file ${p}`);
      }
      assert.match(fs.readFileSync(cmdPath, 'utf8'), /name: 'invoice\.remind'/);
      assert.match(fs.readFileSync(cmdPath, 'utf8'), /apiKeyScope: 'write:workspaces'/);
      assert.deepEqual(
        newHomeViolationsForSource('src/areas/invoice/commands/invoiceRemind.ts', fs.readFileSync(cmdPath, 'utf8')),
        [],
        'a scaffolded command starts in a final-home commands folder and passes the new-home rules',
      );
      assert.deepEqual(
        layersViolationsForSource('src/extensions/retainage-pack/index.ts', fs.readFileSync(extIndexPath, 'utf8')),
        [],
      );
      assert.deepEqual(
        layersViolationsForSource('src/extensions/retainage-pack/retainagePackCommands.ts', fs.readFileSync(extCmdPath, 'utf8')),
        [],
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

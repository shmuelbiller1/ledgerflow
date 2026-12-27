import { expect, type Page } from '@playwright/test';
import { mountJourney, remountJourney } from './journeyFixture';
import {
  BROWSER_MODULES,
  ROLE_LABEL,
  WRITER_ROLES,
  type ControlRow,
  type ModuleControl,
  type WalkRole,
} from '../../src/tests/helpers/moduleRoleMatrix';

export interface ScreenExpectation {
  /** Text from the seeded company that must be visible when the module loads for this role. */
  record?: string;
  /** Text that must not leak to a reader who sees the "no access" state. */
  hiddenForReaders?: string;
  /** Button labels for this seed, added to the shared module controls. */
  controls?: ControlRow[];
}

export interface ModuleRoleWalkOptions {
  workspaceId: string;
  role: WalkRole;
  ledger: Record<string, unknown[]>;
  /** localStorage petty-cash preference seeded before the app loads. */
  pettyCashBox: string;
  /** Live REST collections the screens read instead of the seeded store. */
  rest?: Array<{ collection: string; rows: Array<Record<string, unknown> & { id: string }>; updatedAt: string }>;
  expectations?: Record<string, ScreenExpectation>;
}

function controlsFor(moduleControls: ModuleControl[], extra: ControlRow[] = []): ModuleControl[] {
  return [
    ...moduleControls,
    ...extra.map(([name, visibleFor = WRITER_ROLES]) => ({ name, visibleFor })),
  ];
}

/** Opens the fixture, checks the optional menu rule and module screens, and checks for page errors. */
export async function runModuleRoleWalk(
  page: Page,
  options: ModuleRoleWalkOptions & { checkMenu?: boolean },
): Promise<void> {
  const { errors } = await openModuleRoleWalk(page, options);
  if (options.checkMenu) await expectRoleMenu(page, options.role);
  await expectModuleRoleScreens(page, options.role, options.expectations);
  expect(errors, `page errors for ${ROLE_LABEL[options.role]}`).toEqual([]);
}

/** Opens the journey fixture as one role and stubs the live REST collections the walk needs. */
export async function openModuleRoleWalk(page: Page, options: ModuleRoleWalkOptions): Promise<{ errors: string[] }> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(({ workspaceId, pettyCashBox }) => {
    try {
      localStorage.setItem(`lf_petty_cash_${workspaceId}`, JSON.stringify({ boxAccountId: pettyCashBox }));
    } catch {
      // a blocked localStorage leaves the box unset; the test selects no box when the preference is lost
    }
  }, { workspaceId: options.workspaceId, pettyCashBox: options.pettyCashBox });

  const { errors } = await mountJourney(page, {
    workspaceId: options.workspaceId,
    role: options.role,
    ownerUid: 'owner-uid',
    ledger: options.ledger,
    mounts: [{ module: BROWSER_MODULES[0].screen }],
    api: () => ({ json: {} }),
  });

  for (const { collection, rows, updatedAt } of options.rest ?? []) {
    await page.route(`**/rest/v1/${collection}**`, route => route.fulfill({ json: rows.map(row => ({
      id: row.id, workspace_id: options.workspaceId, updated_at: updatedAt, data: row,
    })) }));
  }
  return { errors };
}

/** Checks the app's real menu rule for one role: tabs by module and no direct vertical-accounting screen. */
export async function expectRoleMenu(page: Page, role: WalkRole): Promise<void> {
  const menu = await page.evaluate(async ({ role: currentRole, moduleIds }) => {
    const registry = await import('/src/config/registry.tsx');
    const modules = await import('/src/lib/modules.ts');
    const visibility = { isOwner: currentRole === 'owner', isProMode: false, developerMode: false, modules: {}, showAll: true };
    const tabsByModule: Record<string, string[]> = {};
    for (const module of modules.MODULES) {
      tabsByModule[module.id] = module.tabs.filter(tabId => {
        const tab = registry.APP_TABS.find(candidate => candidate.id === tabId);
        return Boolean(tab && registry.isTabVisible(tab, visibility));
      });
    }
    return {
      tabsByModule,
      missingModules: moduleIds.filter(id => !(id in tabsByModule)),
      verticalAccountingHasView: Object.hasOwn(registry.VIEW_COMPONENTS, 'vertical-accounting'),
    };
  }, { role, moduleIds: BROWSER_MODULES.map(screen => screen.id) });

  expect(menu.missingModules, 'every walked screen belongs to a Settings -> Modules entry').toEqual([]);
  for (const screen of BROWSER_MODULES) {
    expect(menu.tabsByModule[screen.id]?.length, `${screen.id} has a menu tab for ${ROLE_LABEL[role]}`).toBeGreaterThan(0);
  }
  // Hidden from the menu and refused at the page address: vertical-accounting has neither a tab nor a screen.
  expect(menu.tabsByModule['vertical-accounting']).toEqual([]);
  expect(menu.verticalAccountingHasView, 'vertical-accounting must not expose a direct screen').toBe(false);
}

/** Walks every browser module for one role and checks its heading, data or no-access state, and controls. */
export async function expectModuleRoleScreens(
  page: Page,
  role: WalkRole,
  expectations: Record<string, ScreenExpectation> = {},
): Promise<void> {
  for (const [index, screen] of BROWSER_MODULES.entries()) {
    if (index > 0) await remountJourney(page, [{ module: screen.screen }]);
    const expectation = expectations[screen.id] ?? {};
    await expect(
      page.getByRole('heading', { name: screen.heading }).first(),
      `${screen.id} opens for ${ROLE_LABEL[role]}`,
    ).toBeVisible({ timeout: 15000 });

    const noAccess = Boolean(screen.blockedText) && (role === 'viewer' || role === 'none');
    if (noAccess) {
      await expect(page.getByText(screen.blockedText!, { exact: true })).toBeVisible();
      if (expectation.hiddenForReaders) {
        await expect(
          page.getByText(expectation.hiddenForReaders, { exact: true }),
          `${screen.id} must not leak records to ${ROLE_LABEL[role]}`,
        ).toHaveCount(0);
      }
    } else if (expectation.record) {
      // The seeded company's own record is visible, so the screen loaded real data rather than an empty state.
      await expect(
        page.getByText(expectation.record, { exact: true }).first(),
        `${screen.id} shows seeded record "${expectation.record}" for ${ROLE_LABEL[role]}`,
      ).toBeVisible({ timeout: 15000 });
    }

    for (const control of controlsFor(screen.controls, expectation.controls)) {
      const button = page.getByRole('button', { name: control.name, exact: true });
      if (control.visibleFor.includes(role)) {
        await expect(button.first(), `${screen.id}: ${ROLE_LABEL[role]} sees ${control.name}`).toBeVisible();
      } else {
        await expect(button, `${screen.id}: ${ROLE_LABEL[role]} must not see ${control.name}`).toHaveCount(0);
      }
    }

    if (screen.id === 'payroll' && role === 'bookkeeper') {
      // A bookkeeper keeps the roster but cannot post a pay run; opening the dialog shows the
      // inert post control with the server's own role reason.
      await page.getByRole('button', { name: 'Generate Pay Run', exact: true }).click();
      const post = page.getByRole('button', { name: 'Post the pay run to the ledger', exact: true });
      await expect(post).toBeDisabled();
      await expect(post).toHaveAttribute('title', 'Owners and accountants post pay runs');
    }
  }
}

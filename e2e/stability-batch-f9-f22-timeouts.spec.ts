import { test, expect } from "@playwright/test";
import { mountJourney, remountJourney } from "./support/journeyFixture";

for (const width of [390, 1280]) {
  for (const theme of ["light", "dark"] as const) {
    test(`F-9 & F-22: dirty standalone and view modals confirm discard, and 5xx surfaces requestId (${width}px ${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });

      const journey = await mountJourney(page, {
        workspaceId: "stability-books",
        ledger: {
          accounts: [
            {
              id: "bank-1",
              uid: "journey-user",
              workspaceId: "stability-books",
              name: "Operating Checking",
              code: "1010",
              type: "asset",
              category: "Cash",
              balanceCents: 500_000,
              createdAt: "2026-01-01",
            },
            {
              id: "wages-1",
              uid: "journey-user",
              workspaceId: "stability-books",
              name: "Salaries & Wages",
              code: "6010",
              type: "expense",
              category: "Payroll",
              balanceCents: 0,
              createdAt: "2026-01-01",
            },
            {
              id: "ptax-1",
              uid: "journey-user",
              workspaceId: "stability-books",
              name: "Employer Payroll Tax",
              code: "6020",
              type: "expense",
              category: "Payroll",
              balanceCents: 0,
              createdAt: "2026-01-01",
            },
            {
              id: "pliab-1",
              uid: "journey-user",
              workspaceId: "stability-books",
              name: "Payroll Liabilities",
              code: "2110",
              type: "liability",
              category: "Payroll",
              balanceCents: 0,
              createdAt: "2026-01-01",
            },
          ],
          employees: [
            {
              id: "emp-1",
              uid: "journey-user",
              workspaceId: "stability-books",
              name: "Dana Cohen",
              email: "dana@norden.example",
              role: "Engineer",
              salaryCents: 720_000,
              payFrequency: "Monthly",
              filingStatus: "Single",
              workerType: "employee",
              state: "CA",
              status: "Active",
              createdAt: "2026-01-01",
            },
          ],
          payRuns: [],
        },
        mounts: [{ module: "/src/components/inventory/Inventory.tsx" }],
        api: (req) => {
          if (req.method === "POST" && req.url.includes("/pay-runs")) {
            return {
              status: 503,
              json: {
                error: "Upstream ledger busy",
                requestId: "req-e2e-503",
              },
            };
          }
          return null;
        },
      });

      await page.evaluate(async (chosenTheme) => {
        document.documentElement.className = chosenTheme;
        const { useAuthStore } = await import("/src/stores/useAuthStore.ts");
        useAuthStore.setState((state) => ({
          workspaces: state.workspaces.map((ws) => ({
            ...ws,
            payrollPosting: true,
          })),
        }));
      }, theme);

      // 1. Standalone InventoryItemDialog: clean Escape closes without dialog; dirty Escape confirms
      await page.getByRole("button", { name: "Enlist Asset" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.getByRole("button", { name: "Enlist Asset" }).click();
      await page.getByLabel("Item Name").fill("Precision Valve");

      let itemPrompt = "";
      page.once("dialog", async (dialog) => {
        itemPrompt = dialog.message();
        await dialog.dismiss();
      });
      await page.keyboard.press("Escape");
      expect(itemPrompt).toMatch(/Discard your changes to this item\?/i);
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByLabel("Item Name")).toHaveValue("Precision Valve");

      page.once("dialog", async (dialog) => {
        await dialog.accept();
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // 2. PayrollView inline modals + F-22 5xx requestId reference in UI
      await remountJourney(page, [
        { module: "/src/components/hr/PayrollView.tsx" },
      ]);
      await expect(
        page.getByRole("heading", { name: "Payroll & Compensation Engine" }),
      ).toBeVisible();

      await page.locator("#add-employee-btn").click();
      await page.getByLabel("Full Name").fill("Noam Levi");

      let empPrompt = "";
      page.once("dialog", async (dialog) => {
        empPrompt = dialog.message();
        await dialog.dismiss();
      });
      await page.keyboard.press("Escape");
      expect(empPrompt).toMatch(/Discard your changes to this employee\?/i);
      await expect(page.getByLabel("Full Name")).toHaveValue("Noam Levi");

      page.once("dialog", async (dialog) => {
        await dialog.accept();
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // F-22: trigger 503 on pay run post and assert (Reference req-e2e-503) appears
      await page.locator("#create-pay-run-btn").click();
      await expect(
        page.getByRole("heading", { name: "Execute Pay Run" }),
      ).toBeVisible();
      await page.getByLabel("Disbursement Date").fill("2026-06-15");
      await page
        .getByRole("button", { name: "Post the pay run to the ledger" })
        .click();
      await expect(page.getByText(/\(Reference req-e2e-503\)/)).toBeVisible();

      // Dismiss dirty pay-run modal cleanly
      page.once("dialog", async (dialog) => {
        await dialog.accept();
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // 3. RulesSettings inline modal
      await remountJourney(page, [
        { module: "/src/components/platform/settings/RulesSettings.tsx" },
      ]);
      await page.getByRole("button", { name: "Create Rule" }).click();
      await page.getByLabel("Rule Name").fill("Cloud Hosting");

      let rulePrompt = "";
      page.once("dialog", async (dialog) => {
        rulePrompt = dialog.message();
        await dialog.dismiss();
      });
      await page.keyboard.press("Escape");
      expect(rulePrompt).toMatch(/Discard your changes to this rule\?/i);
      await expect(page.getByLabel("Rule Name")).toHaveValue("Cloud Hosting");

      page.once("dialog", async (dialog) => {
        await dialog.accept();
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      expect(journey.errors).toEqual([]);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          ),
        )
        .toBeLessThanOrEqual(1);
    });
  }
}

import "./helpers/dom";
import { moneyMatcher, expectedMoney } from './helpers/currencyExpectations';
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ProfitAndLossView from "../components/ledger/ProfitAndLossView";
import TrialBalanceView from "../components/ledger/TrialBalanceView";
import BalanceSheetView from "../components/ledger/BalanceSheetView";
import CashFlowView from "../components/ledger/CashFlowView";
import { formatCurrency } from "../lib/utils";
import { withReportHarness } from "./helpers/reportHarness";

test(
  "BUG-02: P&L success then next-period failure removes old figures and server badge",
  { timeout: 5000 },
  async () => {
    await withReportHarness(
      (url) =>
        url.searchParams.get("startDate") === "2026-05-01"
          ? Response.json({
              income: {
                total: 98765,
                accounts: {
                  sales: {
                    name: "May server sales",
                    code: "4000",
                    balance: 98765,
                  },
                },
              },
              cogs: { total: 0, accounts: {} },
              expense: { total: 0, accounts: {} },
              grossProfit: 98765,
              netIncome: 98765,
            })
          : new Response("{}", { status: 503 }),
      async (requests) => {
        const view = render(
          <ProfitAndLossView startDate="2026-05-01" endDate="2026-05-31" />,
        );
        await waitFor(() =>
          assert.ok(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length > 0),
        );
        // AUD-10: the server badge is now the provenance note
        assert.ok(screen.getByText(/Worked out by the server from every entry\./));
        view.rerender(
          <ProfitAndLossView startDate="2026-06-01" endDate="2026-06-30" />,
        );
        await waitFor(() => {
          assert.equal(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length, 0);
          assert.equal(
            screen.queryByText(/Worked out by the server/),
            null,
          );
        });
        assert.equal(
          requests.length,
          2,
          "one request per period; no fetch/render loop",
        );
        assert.equal(requests[1].searchParams.get("startDate"), "2026-06-01");
        assert.equal(requests[1].searchParams.get("endDate"), "2026-06-30");
        assert.ok(
          requests.every(
            (url) =>
              url.searchParams.get("workspaceId") === "component-workspace",
          ),
        );
      },
    );
  },
);

test(
  "BUG-02: trial balance success then next-date failure removes old figures and server badge",
  { timeout: 5000 },
  async (context) => {
    context.mock.timers.enable({
      apis: ["Date"],
      now: new Date("2026-05-31T12:00:00Z"),
    });
    await withReportHarness(
      (url) =>
        url.searchParams.get("asOfDate") === "2027-06-30"
          ? new Response("{}", { status: 503 })
          : Response.json({
              accounts: [
                {
                  id: "cash",
                  name: "Server cash",
                  type: "asset",
                  debit: 98765,
                  credit: 0,
                  netSigned: 98765,
                },
                {
                  id: "capital",
                  name: "Server capital",
                  type: "equity",
                  debit: 0,
                  credit: 98765,
                  netSigned: -98765,
                },
              ],
              totalDebit: 98765,
              totalCredit: 98765,
              isBalanced: true,
            }),
      async (requests) => {
        render(
          <TrialBalanceView
            accounts={[]}
            formatCurrency={formatCurrency}
            onDrillDown={() => {}}
          />,
        );
        await waitFor(() =>
          assert.ok(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length > 0),
        );
        // AUD-10: the server badge is now the provenance note
        assert.ok(screen.getByText(/Worked out by the server from every entry\./));
        fireEvent.change(screen.getByLabelText("As of date"), {
          target: { value: "2027-06-30" },
        });
        await waitFor(() => {
          assert.equal(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length, 0);
          assert.equal(
            screen.queryByText(/Worked out by the server/),
            null,
          );
        });
        assert.equal(
          requests.length,
          2,
          "one request per date; no fetch/render loop",
        );
        assert.equal(requests[1].searchParams.get("asOfDate"), "2027-06-30");
        assert.ok(
          requests.every(
            (url) =>
              url.searchParams.get("workspaceId") === "component-workspace",
          ),
        );
      },
    );
  },
);

test(
  "BUG-02: balance sheet success then next-date failure removes old figures and server badge",
  { timeout: 5000 },
  async () => {
    await withReportHarness(
      (url) =>
        url.searchParams.get("endDate") === "2026-05-31"
          ? Response.json({
              assets: { "Server cash": 98765 }, liabilities: {}, equity: { "Server capital": 98765 },
              totalAssets: 98765, totalLiabilities: 0, totalEquity: 98765, netIncome: 0, totalClaims: 98765, isBalanced: true,
            })
          : new Response("{}", { status: 503 }),
      async (requests) => {
        const view = render(<BalanceSheetView accounts={[]} formatCurrency={formatCurrency} asOfDate="2026-05-31" />);
        await waitFor(() => assert.ok(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length > 0));
        assert.ok(screen.getByText(/Worked out by the server from every entry\./));
        view.rerender(<BalanceSheetView accounts={[]} formatCurrency={formatCurrency} asOfDate="2026-06-30" />);
        await waitFor(() => {
          assert.equal(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length, 0);
          assert.equal(screen.queryByText(/Worked out by the server/), null);
        });
        const dates = requests.map((url) => url.searchParams.get("endDate"));
        assert.deepEqual(dates, ["2026-05-31", "2026-06-30"], "one request per date; no fetch/render loop");
        assert.ok(requests.every((url) => url.searchParams.get("workspaceId") === "component-workspace"));
      },
    );
  },
);

test(
  "BUG-02: cash flow success then next-period failure removes old figures and server badge",
  { timeout: 5000 },
  async () => {
    const section = (total: number) => ({ total, inflow: total, outflow: 0, items: total ? [{ name: "Server receipts", amount: total }] : [] });
    await withReportHarness(
      (url) =>
        url.searchParams.get("startDate") === "2026-05-01"
          ? Response.json({ operating: section(98765), investing: section(0), financing: section(0), netChange: 98765 })
          : new Response("{}", { status: 503 }),
      async (requests) => {
        const view = render(<CashFlowView startDate="2026-05-01" endDate="2026-05-31" />);
        await waitFor(() => assert.ok(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length > 0));
        assert.ok(screen.getByText(/Worked out by the server from every entry\./));
        view.rerender(<CashFlowView startDate="2026-06-01" endDate="2026-06-30" />);
        await waitFor(() => {
          assert.equal(screen.queryAllByText(moneyMatcher(expectedMoney(98765))).length, 0);
          assert.equal(screen.queryByText(/Worked out by the server/), null);
        });
        const periods = requests.map((url) => `${url.searchParams.get("startDate")}..${url.searchParams.get("endDate")}`);
        assert.deepEqual(periods, ["2026-05-01..2026-05-31", "2026-06-01..2026-06-30"], "one request per period; no fetch/render loop");
        assert.ok(requests.every((url) => url.searchParams.get("workspaceId") === "component-workspace"));
      },
    );
  },
);

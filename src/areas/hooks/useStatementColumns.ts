import { useEffect, useMemo, useState } from "react";
import type { ChartAccount, Transaction } from "../types";
import { useAuthStore } from "../stores/useAuthStore";
import { ReportLabelRefusal, useFinancialReporting } from "./useFinancialReporting";
import { computeReportColumns } from "../lib/reportColumns";
import type {
  ReportColumn,
  ReportPeriod,
  StatementKind,
} from "../lib/reportColumns";

interface RemoteColumns {
  base: ReportColumn[];
  key: string;
  columns: ReportColumn[];
  loading: boolean;
  incomplete: boolean;
  /** RCC-1: the server's reason for refusing the label filter on a column, if it did */
  refusal?: string;
}

/** Each column requests the same full-history endpoint as the existing Total view. */
export function useStatementColumns(
  kind: StatementKind,
  accounts: ChartAccount[],
  transactions: Transaction[],
  periods: ReportPeriod[],
  previousPeriods: ReportPeriod[],
  requestPeriods: boolean,
  /** the books' currency for the local figures shown while loading or when a request fails (Codex on #1170) */
  homeCurrency?: string,
  /**
   * RCC-1: the P&L's label filter as an expression (labels=…). The columns ask the server for the same filter as the
   * total; a column the server did not answer for that filter keeps the local labelled figure. Without it the
   * columns showed the whole company's figures beside a filtered total.
   */
  labels = '',
) {
  const workspaceId = useAuthStore((state) => state.currentWorkspaceId);
  const { fetchPL, fetchBalanceSheet } = useFinancialReporting();
  const localColumns = useMemo(
    () =>
      computeReportColumns(
        kind,
        accounts,
        transactions,
        periods,
        previousPeriods,
        homeCurrency,
      ),
    [kind, accounts, transactions, periods, previousPeriods, homeCurrency],
  );
  const key = JSON.stringify([workspaceId, kind, periods, previousPeriods, labels]);
  const [remote, setRemote] = useState<RemoteColumns | null>(null);
  useEffect(() => {
    if (!requestPeriods || !workspaceId || periods.length === 0) return;
    let cancelled = false;
    async function load() {
      // Publish loading after the effect starts; responses belong only to this selection/workspace.
      await Promise.resolve();
      if (cancelled) return;
      setRemote({
        base: localColumns,
        key,
        columns: [],
        loading: true,
        incomplete: false,
      });
      let incomplete = false;
      let refusal: string | undefined;
      // a refused label filter is the answer for the columns too: no column shows a local figure in its place
      const fetchRefusable = (period: ReportPeriod) =>
        fetchPL(period.startDate, period.endDate, undefined, labels || undefined).catch((error: unknown) => {
          if (!(error instanceof ReportLabelRefusal)) throw error;
          refusal = error.message;
          return null;
        });
      const fetchPeriod = async (period: ReportPeriod) => {
        const result =
          kind === "pl"
            ? await fetchRefusable(period)
            // the balance sheet's columns take no label filter (its screen has none); never a whole-company column under one
            : labels ? null : await fetchBalanceSheet(period.endDate);
        // a labelled request must come back labelled (and an unlabelled one not): an answer that dropped the filter is
        // not this column's figure. The server names the filter canonically (department=Operations comes back as
        // department=OPS), so its text is not compared with the request's; stale answers are dropped by `key` below.
        const scope = result && typeof result === "object" ? (result as { labelScope?: { expression?: unknown } }).labelScope : undefined;
        const valid =
          result &&
          typeof result === "object" &&
          (labels ? typeof scope?.expression === "string" && scope.expression !== "" : !scope) &&
          (kind === "pl"
            ? "income" in result && "cogs" in result && "expense" in result
            : "assets" in result &&
              "liabilities" in result &&
              "equity" in result);
        if (!valid) {
          incomplete = true;
          return null;
        }
        return result;
      };
      const columns = await Promise.all(
        localColumns.map(async (column) => {
          const [data, previousData] = await Promise.all([
            fetchPeriod(column.period),
            column.previousPeriod
              ? fetchPeriod(column.previousPeriod)
              : Promise.resolve(undefined),
          ]);
          return {
            ...column,
            data: data || column.data,
            previousData:
              previousData === undefined
                ? undefined
                : previousData || column.previousData,
          };
        }),
      );
      if (!cancelled)
        setRemote({
          base: localColumns,
          key,
          columns,
          loading: false,
          incomplete,
          refusal,
        });
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [
    requestPeriods,
    workspaceId,
    kind,
    key,
    periods,
    localColumns,
    fetchPL,
    fetchBalanceSheet,
    labels,
  ]);
  const selection =
    remote?.key === key && remote.base === localColumns ? remote : null;
  return {
    columns:
      requestPeriods && selection && !selection.loading
        ? selection.columns
        : localColumns,
    loading: Boolean(
      requestPeriods && workspaceId && (!selection || selection.loading),
    ),
    authoritative: Boolean(
      requestPeriods &&
      selection &&
      !selection.loading &&
      !selection.incomplete,
    ),
    incomplete: Boolean(requestPeriods && selection?.incomplete),
    refusal: requestPeriods && selection && !selection.loading ? selection.refusal : undefined,
  };
}

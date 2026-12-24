import type { AlgorithmDefinition, AlgoResultRow } from "./types";
import { validCustomReportPeriod } from "../reportCustomPeriod";
import { isOpeningBalanceDocument } from "../partyOpeningBalance";
import { guardedPreview, integer, numberInput } from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
const MONTH_INDEX = (date: string) =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
export const CUSTOMER_COHORTS: AlgorithmDefinition = {
  id: "customer-cohorts-preview",
  get name() { return insightWords.t('customerCohorts.customerInvoiceCohorts'); },
  domain: "operations",
  requires: ["invoices"],
  tags: ["Customers", "Retention", "Cohorts"],
  get description() { return insightWords.t('customerCohorts.groupCustomersMonthTheirFirst'); },
  help: {
    get scope() { return insightWords.t('customerCohorts.suppliedInvoiceHistoryThroughContext'); },
    get method() { return insightWords.t('customerCohorts.eachCustomerBelongsEarliestObserved'); },
    get example() { return insightWords.t('customerCohorts.twoCustomersFirstInvoicedJanuary'); },
    get limits() { return insightWords.t('customerCohorts.firstObservedNotNecessarilyFirst'); },
  },
  inputs: [
    numberInput("months", () => insightWords.t('customerCohorts.monthsAfterFirstInvoiceToShow'), 12, 24, 1),
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const months = integer(inputs, "months", 12, 1, 24);
      if (
        !validCustomReportPeriod({
          startDate: ctx.asOfDate,
          endDate: ctx.asOfDate,
        })
      )
        throw new Error(insightWords.t('customerCohorts.chooseValidAsDate'));
      const activity = new Map<
        string,
        { first: string; months: Set<number> }
      >();
      let ignored = 0;
      for (const invoice of ctx.entities?.invoices || []) {
        if (
          invoice.deletedAt ||
          ["draft", "void", "cancelled", "rejected"].includes(invoice.status) ||
          isOpeningBalanceDocument(invoice)
        )
          continue;
        const date = invoice.date?.slice(0, 10) || "";
        if (
          !invoice.customerId ||
          !validCustomReportPeriod({ startDate: date, endDate: date })
        ) {
          ignored++;
          continue;
        }
        if (date > ctx.asOfDate) continue;
        const month = date.slice(0, 7),
          customer = activity.get(invoice.customerId) || {
            first: month,
            months: new Set<number>(),
          };
        if (month < customer.first) customer.first = month;
        customer.months.add(MONTH_INDEX(date));
        activity.set(invoice.customerId, customer);
      }
      const cohorts = new Map<string, string[]>();
      for (const [id, customer] of activity)
        cohorts.set(customer.first, [
          ...(cohorts.get(customer.first) || []),
          id,
        ]);
      const rows: AlgoResultRow[] = [...cohorts]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, ids]) => {
          const row: AlgoResultRow = { cohort: month, customers: ids.length };
          for (let age = 0; age <= months; age++) {
            const index = MONTH_INDEX(month) + age,
              observed = index <= MONTH_INDEX(ctx.asOfDate),
              count = ids.filter((id) =>
                activity.get(id)?.months.has(index),
              ).length;
            row[`Month ${age} active`] = observed ? count : null;
            row[`Month ${age} (%)`] = observed
              ? Math.round((count * 10000) / ids.length) / 100
              : null;
          }
          return row;
        });
      return {
        metrics: [
          { label: insightWords.t('customerCohorts.observedCustomers'), value: activity.size },
          { label: insightWords.t('customerCohorts.firstInvoiceCohorts'), value: cohorts.size },
        ],
        charts: [],
        rows,
        insights: [
          insightWords.t('customerCohorts.issuedInvoicesLackUsableDate', { ignored }),
          insightWords.t('customerCohorts.blankCellsFutureMonthsCurrent'),
        ],
      };
    }),
};

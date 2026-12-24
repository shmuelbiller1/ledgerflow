import type { Customer } from '../types';
import { computeSalesByItem, type SalesByItemInput } from '../server/reports/itemReports';
import { tradeShared } from '../locales/areas/trade-shared';
/** Group the existing item-margin calculation by invoice customer, retaining cost provenance. */
export function customerGrossProfit(input: SalesByItemInput & {customers:Customer[]}) {
  const ids=new Set([
    ...input.invoices.map(invoice=>invoice.customerId||''),
    ...(input.creditNotes||[]).map(note=>note.customerId||''),
  ]);
  const names=new Map(input.customers.map(customer=>[customer.id,customer.name]));
  const costCache=input.costCache??{};
  return [...ids].map(id=>{
    const report=computeSalesByItem({
      ...input,
      costCache,
      invoices:input.invoices.filter(invoice=>(invoice.customerId||'')===id),
      creditNotes:(input.creditNotes||[]).filter(note=>(note.customerId||'')===id),
    });
    return {id,name:names.get(id)||(id?tradeShared.t('customerGrossProfit.unknownCustomer', { id }):tradeShared.t('customerGrossProfit.noCustomer')),...report.totals};
  }).filter(row=>row.salesCents!==0||row.costCents!==0||row.quantity!==0);
}

import type {Payment,Customer} from '../types';
import {computeTransactionsByCustomer} from '../server/reports/partyReports';
import {validCustomReportPeriod,type CustomReportPeriod} from './reportCustomPeriod';
import { appShared } from '../locales/areas/app-shared';
export function paymentMethodSummary(customers:Customer[],payments:Payment[],period:CustomReportPeriod,baseCurrency: string){
 if(!validCustomReportPeriod(period))throw new Error(appShared.t('paymentMethodSummary.chooseValidReportPeriod'));
 const groups=new Map<string,Payment[]>();
 for(const payment of payments){const method=payment.method||'Unspecified';groups.set(method,[...(groups.get(method)||[]),payment]);}
 return [...groups].map(([method,docs])=>{
  const rows=computeTransactionsByCustomer(customers,[],docs,[],baseCurrency,period.startDate,period.endDate).filter(row=>row.type==='Payment');
  return {id:method,name:method,count:rows.length,cents:-rows.reduce((total,row)=>total+row.amountCents,0),undated:rows.filter(row=>!row.date).length};
 }).filter(row=>row.count>0);
}

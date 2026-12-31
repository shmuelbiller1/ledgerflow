/** The words of the month's VAT return, for the Israeli month journey (israelMonthJourney.ts). */
import type { IlMonthReturn } from './israelMonthJourney';
import { formatMoneyCode } from './moneyFormat';
import { monthTitle } from './monthTitle';
import { formatDate } from './utils';
import { taxWords } from '../locales/areas/tax-words';

/** One registration's return for the month in words: its figures, then whether and when it is due. */
export function vatReturnText(r: IlMonthReturn, on: { month: string; currency: string; today?: string; registrations: number }): string {
  const name = r.registration.replace(/^vat:/, '');
  const registration = r.startMonth !== r.endMonth ? taxWords.t('israelMonthJourney.bimonthlyReport', { name, startMonth: monthTitle(r.startMonth), endMonth: monthTitle(r.endMonth) }) : name;
  const sales = formatMoneyCode(r.taxableSalesCents, on.currency), output = formatMoneyCode(r.outputVatCents, on.currency), zeroRated = formatMoneyCode(r.zeroRatedSalesCents, on.currency);
  const input = formatMoneyCode(r.fixedAssetInputVatCents + r.otherInputVatCents, on.currency), equipment = formatMoneyCode(r.fixedAssetInputVatCents, on.currency);
  const amount = formatMoneyCode(Math.abs(r.toPayCents), on.currency);
  const figures = r.toPayCents >= 0
    ? taxWords.t('israelMonthJourney.taxableSalesOutputVatZero', { registration, sales, output, zeroRated, input, equipment, amount })
    : taxWords.t('israelMonthJourney.taxableSalesOutputVatZero2', { registration, sales, output, zeroRated, input, equipment, amount });
  if (r.filed) return taxWords.t('israelMonthJourney.recordedAsFiled', { figures });
  if (r.pending && !r.recordedForDates) return taxWords.t('israelMonthJourney.twoMonthReportPreparedAfter', { figures, endMonth: monthTitle(r.endMonth), dueDate: formatDate(r.dueDate), month: monthTitle(on.month) });
  const due = r.recordedForDates
    ? taxWords.t('israelMonthJourney.returnRecordedWorkspaceButRegistrations', { figures, startDate: formatDate(r.startDate), endDate: formatDate(r.endDate), registrations: on.registrations })
    : !r.dueDate
      ? taxWords.t('israelMonthJourney.registrationRecordsNoMonthlyBimonthly', { figures })
      : on.today && r.dueDate < on.today ? taxWords.t('israelMonthJourney.planningDueDateAlreadyPast', { figures, dueDate: formatDate(r.dueDate) }) : taxWords.t('israelMonthJourney.planningDueDate', { figures, dueDate: formatDate(r.dueDate) });
  return r.pending ? due : `${due} ${taxWords.t('israelMonthJourney.returnScreenChoose', { startDate: formatDate(r.startDate), endDate: formatDate(r.endDate) })}`;
}

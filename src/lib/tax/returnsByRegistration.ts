/**
 * C-44 & C-59: One return row and box breakdown per tax registration in force for the period.
 * Uses `israelVatReturnWithBoxes` for Israeli VAT registrations and `usSalesTaxReturn` +
 * `usSalesTaxReturnBoxes` for US state sales-tax permits, and compares against any filed copy via
 * `filedRegistrationChanges`. Pure and read-only.
 */
import type { TaxReturnBox } from '../taxCodes';
import { filedRegistrationChanges, type FiledReturnChange } from './filedReturns';
import { israelVatReturnWithBoxes, type IlVatDocument, type IlVatReturn } from './ilVatReturn';
import {
  placeState,
  registrationKey,
  type FilingFrequency,
  type RegistrationKind,
  type TaxPlace,
  type TaxProfiles,
  type TaxRegistration,
} from './profile';
import {
  usSalesTaxReturn,
  usSalesTaxReturnBoxes,
  type UsSalesDocument,
  type UsSalesTaxReturn,
} from './usSalesTaxReturn';

export type RegistrationReturnStatus = 'open' | 'ready' | 'filed';
export type RegistrationReturnEngine = 'il_vat' | 'us_sales_tax' | 'schedule_only';

export interface FiledTaxReturnRecord {
  id?: string;
  startDate: string;
  endDate: string;
  registration?: string;
  filedAt?: string;
  reference?: string;
  boxes?: TaxReturnBox[];
}

export interface RegistrationReturnRow {
  key: string;
  holderLabel: string;
  kind: RegistrationKind;
  number: string;
  place: TaxPlace;
  filing?: FilingFrequency;
  engine: RegistrationReturnEngine;
  status: RegistrationReturnStatus;
  documentCount: number;
  netPayableCents: number | null;
  boxes: TaxReturnBox[];
  ilVat?: IlVatReturn;
  usSales?: UsSalesTaxReturn;
  filedCopy?: FiledTaxReturnRecord;
  changesSinceFiling: FiledReturnChange[] | null;
}

export interface BuildRegistrationReturnsInput {
  profiles: TaxProfiles | null | undefined;
  order: string[];
  startDate: string;
  endDate: string;
  baseCurrency: string;
  invoices: IlVatDocument[];
  creditNotes: IlVatDocument[];
  bills: IlVatDocument[];
  vendorCredits: IlVatDocument[];
  usInvoices: UsSalesDocument[];
  usCreditNotes: UsSalesDocument[];
  customers: Array<{ id: string; metadata?: unknown }>;
  filedReturns?: FiledTaxReturnRecord[] | null;
  /** True when required collections are capped/failed or filed-return status could not be loaded. */
  provisional?: boolean;
}

function inForceInPeriod(reg: TaxRegistration, startDate: string, endDate: string): boolean {
  return (!reg.validFrom || reg.validFrom <= endDate) && (!reg.validTo || startDate <= reg.validTo);
}

export function listActiveRegistrations(
  profiles: TaxProfiles | null | undefined,
  startDate: string,
  endDate: string,
): Array<{ key: string; holderLabel: string; registration: TaxRegistration }> {
  if (!profiles) return [];
  const seen = new Set<string>();
  const out: Array<{ key: string; holderLabel: string; registration: TaxRegistration }> = [];

  const visit = (holderLabel: string, regs: TaxRegistration[] | undefined) => {
    for (const reg of regs || []) {
      if (!inForceInPeriod(reg, startDate, endDate)) continue;
      const key = registrationKey(reg);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, holderLabel, registration: reg });
    }
  };

  if (profiles.books) visit(profiles.books.name || 'Books', profiles.books.registrations);
  for (const [label, profile] of Object.entries(profiles.labels || {}).sort(([a], [b]) => a.localeCompare(b))) {
    visit(profile.name || label, profile.registrations);
  }
  return out;
}

export function buildReturnsByRegistration(input: BuildRegistrationReturnsInput): RegistrationReturnRow[] {
  const active = listActiveRegistrations(input.profiles, input.startDate, input.endDate);
  const filedList = input.filedReturns || [];

  return active.map(({ key, holderLabel, registration }) => {
    const filedCopy = filedList.find(
      r => r.registration === key && r.startDate === input.startDate && r.endDate === input.endDate,
    );
    const country = String(registration.place?.country || '').toUpperCase();
    const state = placeState(registration.place);

    if (registration.kind === 'vat' && country === 'IL') {
      const computed = israelVatReturnWithBoxes({
        registration: key,
        profiles: input.profiles,
        order: input.order,
        invoices: input.invoices,
        creditNotes: input.creditNotes,
        bills: input.bills,
        vendorCredits: input.vendorCredits,
        startDate: input.startDate,
        endDate: input.endDate,
        baseCurrency: input.baseCurrency,
      });
      const changesSinceFiling = input.provisional
        ? null
        : filedRegistrationChanges(filedList, input.startDate, input.endDate, key, computed.boxes);
      const status: RegistrationReturnStatus = filedCopy ? 'filed' : input.provisional ? 'open' : 'ready';
      return {
        key,
        holderLabel,
        kind: registration.kind,
        number: registration.number,
        place: registration.place,
        filing: registration.filing,
        engine: 'il_vat',
        status,
        documentCount: computed.return.documentCount,
        netPayableCents: computed.return.toPayCents,
        boxes: computed.boxes,
        ilVat: computed.return,
        filedCopy,
        changesSinceFiling,
      };
    }

    if (registration.kind === 'sales_tax' && country === 'US' && Boolean(state)) {
      const usSales = usSalesTaxReturn({
        registration: key,
        profiles: input.profiles,
        order: input.order,
        invoices: input.usInvoices,
        creditNotes: input.usCreditNotes,
        customers: input.customers,
        startDate: input.startDate,
        endDate: input.endDate,
      });
      const boxes = usSalesTaxReturnBoxes(usSales);
      const changesSinceFiling = input.provisional
        ? null
        : filedRegistrationChanges(filedList, input.startDate, input.endDate, key, boxes);
      const hasUnplaced = usSales.unplaced.documentCount > 0;
      const status: RegistrationReturnStatus = filedCopy
        ? 'filed'
        : input.provisional || hasUnplaced
          ? 'open'
          : 'ready';
      return {
        key,
        holderLabel,
        kind: registration.kind,
        number: registration.number,
        place: registration.place,
        filing: registration.filing,
        engine: 'us_sales_tax',
        status,
        documentCount: usSales.documentCount,
        netPayableCents: usSales.taxCollectedCents,
        boxes,
        usSales,
        filedCopy,
        changesSinceFiling,
      };
    }

    return {
      key,
      holderLabel,
      kind: registration.kind,
      number: registration.number,
      place: registration.place,
      filing: registration.filing,
      engine: 'schedule_only',
      status: filedCopy ? 'filed' : 'open',
      documentCount: 0,
      netPayableCents: null,
      boxes: [],
      filedCopy,
      changesSinceFiling: null,
    };
  });
}

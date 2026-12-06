import { Employee, TemporalValidity } from '../types';
import { TruthEngine } from '../modules/integrity/TruthEngine';
import { getLocalDateISO } from './calendarDate';
import { afterTaxLines, preTaxLines, type DeductionLine } from './payrollDeductions';
import { calculateFederalIncomeTaxWithholding, calculateFicaTax, calculateFutaTax, type UsPayFrequency, type UsPayrollFilingStatus } from './tax/usFederalPayroll';
import { calculateUsStateWithholding } from './tax/usStatePayrollWithholding';
import { calculateUsStateSuta } from './tax/usStateUnemployment';

export const PAYROLL_DISCLAIMER = 'Estimations for financial forecasting, budgeting, and enterprise liability planning only. Not a certified tax calculation for official IRS/state tax returns.';

export interface PayPeriodBreakdown {
  grossPayCents: number;
  preTaxDeductionsCents: number;
  taxableGrossCents: number;
  employeeFicaSocialSecurityCents: number;
  employeeFicaMedicareCents: number;
  employeeAdditionalMedicareCents: number;
  employeeFederalTaxCents: number;
  employeeStateTaxCents: number;
  employeeCityTaxCents: number;
  employeeCountyTaxCents: number;
  netPayCents: number;
  employerFicaSocialSecurityCents: number;
  employerFicaMedicareCents: number;
  employerFutaCents: number;
  employerSutaCents: number;
  totalWithholdingCents: number;
  totalEmployerTaxCents: number;
  totalPeriodLiabilityCents: number;
  /** U-05, U-06: taken after taxes (garnishments first, then after-tax deductions) */
  postTaxDeductionsCents: number;
  garnishmentsCents: number;
  /** every deduction taken this period, by name (the one pre-tax amount kept before is "Pre-tax deductions") */
  deductionLines: DeductionLine[];
  /** PY-01: wages subject to Social Security, Medicare and FUTA this period (kept on the run for the next YTD) */
  ficaWagesCents: number;
  /** PY-01: the year whose federal tables were used, and whether that is the pay year itself */
  taxYear: number;
  /** review #1062: the date every dated rate was read on (the pay date; a bare year reads 1 July) */
  rateDate: string;
  /**
   * review #1062: local taxes the region has but this employee's records cannot place, so they are not in
   * the figures (a city fact says nothing about a county). Empty when every local tax is known.
   */
  localTaxNotCalculated: string[];
  /** A-293: reason when a state imposes zero wage income tax or wages sit below the low-income threshold */
  stateWithholdingNote?: string;
  /** A-294: effective employer SUTA percentage rate and annual state SUTA wage base in cents */
  sutaRatePercent?: number;
  sutaWageBaseCents?: number;
  taxTablesVerified: boolean;
  disclaimer: string;
}

export function getPeriodsPerYear(frequency: Employee['payFrequency']): number {
  switch (frequency) {
    case 'Weekly': return 52;
    case 'Bi-Weekly': return 26;
    case 'Monthly': return 12;
    default: return 12;
  }
}

/**
 * PY-01 (audit #1002): the federal figures come from the dated, source-verified helper
 * (src/lib/tax/usFederalPayroll.ts: IRS Pub 15-T percentage tables, the SSA wage base, the $200,000
 * Additional Medicare withholding threshold, FUTA), worked on the actual year-to-date wages rather than
 * an even twelfth of an assumed year. Years without verified tables are never extrapolated (the old
 * engine inflated 2026 by 3% a year): they borrow the nearest verified year and say so, and such a
 * run cannot be posted. State and local amounts stay flat estimates (see PAYROLL_DISCLAIMER).
 */
export const VERIFIED_PAYROLL_YEARS = [2025, 2026] as const;
export const isVerifiedPayrollYear = (year: number) => (VERIFIED_PAYROLL_YEARS as readonly number[]).includes(year);
const tablesYear = (year: number) => Math.min(Math.max(year, VERIFIED_PAYROLL_YEARS[0]), VERIFIED_PAYROLL_YEARS[VERIFIED_PAYROLL_YEARS.length - 1]);

const FILING_STATUS: Record<NonNullable<Employee['filingStatus']>, UsPayrollFilingStatus> = {
  Single: 'single', Married: 'married_filing_jointly', 'Head of Household': 'head_of_household',
};
const FREQUENCY: Record<Employee['payFrequency'], UsPayFrequency> = { Weekly: 'weekly', 'Bi-Weekly': 'biweekly', Monthly: 'monthly' };

export interface TemporalRegionalTaxRates {
  stateCode: string;
  stateName: string;
  stateRateSeries: TemporalValidity[];
  sutaRate?: number;
  sutaWageBaseCents?: number;
  cityCode?: string;
  cityName?: string;
  cityRateSeries?: TemporalValidity[];
  countyCode?: string;
  countyName?: string;
  countyRateSeries?: TemporalValidity[];
}

export interface RegionalTaxRates {
  stateCode: string;
  stateName: string;
  stateRate: number; 
  sutaRate: number;
  sutaWageBaseCents: number;
  cityCode?: string;
  cityName?: string;
  cityRate?: number; 
  countyCode?: string;
  countyName?: string;
  countyRate?: number; 
}

export const REGIONAL_TAX_LOOKUPS: Record<string, TemporalRegionalTaxRates> = {
  'NY': { stateCode: 'NY', stateName: 'New York', sutaRate: 0.027, sutaWageBaseCents: 1280000, stateRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.065 }], cityCode: 'NYC', cityName: 'New York City', cityRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.03876 }], countyCode: 'KC', countyName: 'Kings County', countyRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.01 }] },
  'CA': { stateCode: 'CA', stateName: 'California', sutaRate: 0.034, sutaWageBaseCents: 700000, stateRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.080 }], cityCode: 'SF', cityName: 'San Francisco', cityRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.015 }], countyCode: 'SFC', countyName: 'SF County', countyRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.005 }] },
  'TX': { stateCode: 'TX', stateName: 'Texas', sutaRate: 0.027, sutaWageBaseCents: 900000, stateRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.00 }] },
  'FL': { stateCode: 'FL', stateName: 'Florida', sutaRate: 0.027, sutaWageBaseCents: 700000, stateRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.00 }] },
  'IL': { stateCode: 'IL', stateName: 'Illinois', sutaRate: 0.031, sutaWageBaseCents: 1359000, stateRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.0495 }] },
  'OH': { stateCode: 'OH', stateName: 'Ohio', sutaRate: 0.027, sutaWageBaseCents: 900000, stateRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.035 }], cityCode: 'CLE', cityName: 'Cleveland', cityRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.02 }], countyCode: 'CC', countyName: 'Cuyahoga County', countyRateSeries: [{ validFrom: '0000-01-01', validTo: '9999-12-31', value: 0.0075 }] },
};

export function getRegionalTaxConfig(stateCode: string = 'NY', targetDateStr: string = getLocalDateISO()): RegionalTaxRates {
  const code = (stateCode || 'NY').toUpperCase();
  const config = REGIONAL_TAX_LOOKUPS[code];
  
  if (!config) {
    return {
      stateCode: code,
      stateName: `${code} (Default Bracket)`,
      stateRate: 0.045, 
      sutaRate: 0.027,
      sutaWageBaseCents: 1000000, // $10,000 default state wage base
      cityCode: 'GEN_CITY',
      cityName: 'Local City',
      cityRate: 0.01,  
      countyCode: 'GEN_COUNTY',
      countyName: 'Local County',
      countyRate: 0.005  
    };
  }

  return {
    stateCode: config.stateCode,
    stateName: config.stateName,
    stateRate: TruthEngine.resolveEffectiveValue(config.stateRateSeries, targetDateStr),
    sutaRate: config.sutaRate ?? 0.027,
    sutaWageBaseCents: config.sutaWageBaseCents ?? 1000000,
    cityCode: config.cityCode,
    cityName: config.cityName,
    cityRate: config.cityRateSeries ? TruthEngine.resolveEffectiveValue(config.cityRateSeries, targetDateStr) : undefined,
    countyCode: config.countyCode,
    countyName: config.countyName,
    countyRate: config.countyRateSeries ? TruthEngine.resolveEffectiveValue(config.countyRateSeries, targetDateStr) : undefined
  };
}

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * Review #1062: the date the period's rates are read on. A pay date reads the rates in force that day (a
 * rate that changes on 1 July applies from that pay date on); in a year without verified tables the same
 * day of the nearest verified year is read. A bare year (forecasts) reads 1 July of it.
 */
export function payrollRateDate(payDateOrYear: string | number): { year: number; taxYear: number; date: string } {
  const payDate = typeof payDateOrYear === 'string' && DAY.test(payDateOrYear) ? payDateOrYear : undefined;
  const year = payDate ? Number(payDate.slice(0, 4)) : Number(payDateOrYear) || 2026;
  const taxYear = tablesYear(year);
  const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const monthDay = payDate ? payDate.slice(4) : '-07-01';
  return { year, taxYear, date: `${taxYear}${monthDay === '-02-29' && !leap(taxYear) ? '-02-28' : monthDay}` };
}

/**
 * One pay period of an employee, on its pay date (a bare year is accepted for forecasts). `ytdFicaWagesCents` is what this employer already paid them this
 * calendar year in wages subject to Social Security/Medicare/FUTA (0 for the first run of the year):
 * the Social Security wage base, the $7,000 FUTA and the state SUTA bases, and the $200,000 Additional
 * Medicare threshold are all applied to the running total, as the IRS requires, not spread evenly.
 */
export function computePeriodPayroll(
  employee: Employee,
  payDateOrYear: string | number = 2026,
  ytdFicaWagesCents = 0,
  assignedSutaRatePercent?: number | null,
): PayPeriodBreakdown {
  const payPeriods = getPeriodsPerYear(employee.payFrequency);
  const grossPayCents = Math.round(employee.salaryCents / payPeriods);
  const { year, taxYear, date } = payrollRateDate(payDateOrYear);
  const taxTablesVerified = isVerifiedPayrollYear(year);
  // U-08: a contractor is paid the agreed amount in full: nothing withheld, no employer taxes
  if (employee.workerType === 'contractor') {
    return {
      grossPayCents, preTaxDeductionsCents: 0, taxableGrossCents: grossPayCents, ficaWagesCents: 0,
      employeeFicaSocialSecurityCents: 0, employeeFicaMedicareCents: 0, employeeAdditionalMedicareCents: 0,
      employeeFederalTaxCents: 0, employeeStateTaxCents: 0, employeeCityTaxCents: 0, employeeCountyTaxCents: 0,
      netPayCents: grossPayCents, employerFicaSocialSecurityCents: 0, employerFicaMedicareCents: 0, employerFutaCents: 0, employerSutaCents: 0,
      totalWithholdingCents: 0, totalEmployerTaxCents: 0, totalPeriodLiabilityCents: grossPayCents,
      postTaxDeductionsCents: 0, garnishmentsCents: 0, deductionLines: [], taxYear, rateDate: date, localTaxNotCalculated: [], taxTablesVerified, disclaimer: PAYROLL_DISCLAIMER,
    };
  }
  const ytd = Math.max(0, ytdFicaWagesCents);

  // Pre-tax deductions (401k, health, HSA): the one amount kept before, plus the named ones (U-05)
  const legacyPreTaxCents = employee.preTaxDeductionsCents || 0;
  const named = employee.deductions || [];
  // Codex #1062: a deferral stays in FICA wages, so the employee's Social Security and Medicare on the FICA
  // wages are kept back before deductions (a 100% deferral cannot leave net pay below zero). Those wages are
  // the gross less the section 125 deductions taken, so a health deduction is not cut to make room for tax
  // it removes itself.
  const ficaReserveFor = (ficaExemptCents: number) => {
    const f = calculateFicaTax(Math.max(0, grossPayCents - ficaExemptCents), ytd, 'single', date);
    return f.socialSecurityEmployeeCents + f.medicareEmployeeCents + f.additionalMedicareEmployeeCents;
  };
  const preTaxNamed = preTaxLines(named, grossPayCents, legacyPreTaxCents, ficaReserveFor);
  const preTaxPeriodCents = legacyPreTaxCents + preTaxNamed.reduce((s, l) => s + l.cents, 0);
  const taxableGrossCents = Math.max(0, grossPayCents - preTaxPeriodCents);
  // PY-01: every pre-tax deduction lowers income-tax wages, but a 401(k)-type elective deferral stays in
  // Social Security, Medicare and FUTA wages (IRS Topic 424); only one marked as a section 125
  // (cafeteria plan) deduction leaves them. The legacy single amount is treated as a deferral.
  const ficaExemptCents = preTaxNamed.filter(l => named.find(d => d.id === l.id)?.ficaExempt === true).reduce((s, l) => s + l.cents, 0);
  const ficaWagesCents = Math.max(0, grossPayCents - ficaExemptCents);

  // 1–2. Social Security (wage base on the running total) and Medicare (+0.9% above $200,000 YTD,
  // whatever the filing status: IRC § 3102(f)); the employer matches all but the additional 0.9%
  const fica = calculateFicaTax(ficaWagesCents, ytd, 'single', date);
  const employeeFicaSocialSecurityCents = fica.socialSecurityEmployeeCents;
  const employerFicaSocialSecurityCents = fica.socialSecurityEmployerCents;
  const employeeAdditionalMedicareCents = fica.additionalMedicareEmployeeCents;
  const employeeFicaMedicareCents = fica.medicareEmployeeCents + employeeAdditionalMedicareCents;
  const employerFicaMedicareCents = fica.medicareEmployerCents;

  // 3. Federal income tax: Pub 15-T Worksheet 1A on the period's income-tax wages (W-4 Step 2 unchecked)
  const employeeFederalTaxCents = calculateFederalIncomeTaxWithholding(
    taxableGrossCents, FILING_STATUS[employee.filingStatus || 'Single'], false, FREQUENCY[employee.payFrequency] || 'monthly', date,
  );

  // 4. State (A-293 dated state withholding tables for the 10 largest income-tax states + 9 no-income-tax states,
  // falling back to REGIONAL_TAX_LOOKUPS for custom/other entries), and a city only where the employee's own
  // locality says so (PY-01 / review #1062).
  const stateCode = employee.state || 'NY';
  const regionalConfig = getRegionalTaxConfig(stateCode, date);
  const stateWithholding = calculateUsStateWithholding(
    taxableGrossCents,
    stateCode,
    FILING_STATUS[employee.filingStatus || 'Single'],
    FREQUENCY[employee.payFrequency] || 'monthly',
    date,
  );
  const cityApplies = Boolean(employee.localTaxCode && regionalConfig.cityCode && employee.localTaxCode === regionalConfig.cityCode);
  const employeeStateTaxCents = stateWithholding.supported
    ? stateWithholding.taxCents
    : Math.round(taxableGrossCents * regionalConfig.stateRate);
  const employeeCityTaxCents = cityApplies ? Math.round(taxableGrossCents * (regionalConfig.cityRate || 0)) : 0;
  const employeeCountyTaxCents = 0;
  const localTaxNotCalculated = cityApplies && (regionalConfig.countyRate || 0) > 0 && regionalConfig.countyName
    ? [`${regionalConfig.countyName}: the county is not recorded for this employee, so no county tax is included`] : [];

  // 5. FUTA: 0.6% on the first $7,000 of the year's wages
  const employerFutaCents = calculateFutaTax(ficaWagesCents, ytd, date).futaTaxCents;

  // 6. SUTA (A-294): dated state unemployment wage base & new-employer rate, overridden when the employer enters their assigned rate
  const sutaCalc = calculateUsStateSuta(ficaWagesCents, ytd, stateCode, date, assignedSutaRatePercent);
  const employerSutaCents = sutaCalc
    ? sutaCalc.sutaTaxCents
    : Math.round(Math.min(ficaWagesCents, Math.max(0, regionalConfig.sutaWageBaseCents - ytd)) * regionalConfig.sutaRate);

  const totalWithholdingCents = 
    employeeFicaSocialSecurityCents + 
    employeeFicaMedicareCents + 
    employeeFederalTaxCents + 
    employeeStateTaxCents + 
    employeeCityTaxCents + 
    employeeCountyTaxCents;

  // U-06 garnishments, then U-05 after-tax deductions, from what is left (disposable earnings: gross less taxes)
  const afterTaxesCents = grossPayCents - preTaxPeriodCents - totalWithholdingCents;
  const afterTax = afterTaxLines(named, afterTaxesCents, grossPayCents, Math.max(0, grossPayCents - totalWithholdingCents));
  const garnishmentsCents = afterTax.filter(l => l.kind === 'garnishment').reduce((s, l) => s + l.cents, 0);
  const postTaxDeductionsCents = afterTax.filter(l => l.kind === 'post_tax').reduce((s, l) => s + l.cents, 0);
  const netPayCents = afterTaxesCents - garnishmentsCents - postTaxDeductionsCents;
  const deductionLines: DeductionLine[] = [
    ...(legacyPreTaxCents ? [{ id: 'pre-tax', name: 'Pre-tax deductions', kind: 'pre_tax' as const, cents: legacyPreTaxCents, requestedCents: legacyPreTaxCents }] : []),
    ...preTaxNamed, ...afterTax,
  ].filter(l => l.requestedCents > 0);

  const totalEmployerTaxCents = 
    employerFicaSocialSecurityCents + 
    employerFicaMedicareCents + 
    employerFutaCents + 
    employerSutaCents;

  // Total cash outflow expected from the enterprise: Gross wages + Employer taxes
  const totalPeriodLiabilityCents = grossPayCents + totalEmployerTaxCents;

  return {
    grossPayCents,
    preTaxDeductionsCents: preTaxPeriodCents,
    taxableGrossCents,
    employeeFicaSocialSecurityCents,
    employeeFicaMedicareCents,
    employeeAdditionalMedicareCents,
    employeeFederalTaxCents,
    employeeStateTaxCents,
    employeeCityTaxCents,
    employeeCountyTaxCents,
    netPayCents,
    employerFicaSocialSecurityCents,
    employerFicaMedicareCents,
    employerFutaCents,
    employerSutaCents,
    totalWithholdingCents,
    totalEmployerTaxCents,
    totalPeriodLiabilityCents,
    postTaxDeductionsCents,
    garnishmentsCents,
    deductionLines,
    ficaWagesCents,
    taxYear,
    rateDate: date,
    localTaxNotCalculated,
    ...(stateWithholding.reason ? { stateWithholdingNote: stateWithholding.reason } : {}),
    ...(sutaCalc ? { sutaRatePercent: sutaCalc.ratePercent, sutaWageBaseCents: sutaCalc.wageBaseCents } : {}),
    taxTablesVerified,
    disclaimer: PAYROLL_DISCLAIMER
  };
}


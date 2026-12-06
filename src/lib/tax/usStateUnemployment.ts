/** A-294: US State Unemployment (SUTA) Wage Bases, New-Employer Rates & Assigned-Rate Override. */
export interface SutaSource { authority: string; url: string; title: string; retrieved: string }
export interface SutaRateRow { state: string; stateName: string; validFrom: string; validTo?: string; wageBaseCents: number; newEmployerRatePercent: number; constructionNewEmployerRatePercent?: number; source: SutaSource }
export interface SutaCalculationResult { state: string; stateName: string; wageBaseCents: number; subjectWagesCents: number; ratePercent: number; usedAssignedRate: boolean; sutaTaxCents: number; source: SutaSource }

type SutaTuple = [s: string, n: string, wbDollars: number, rate: number, auth: string, url: string, cRate?: number];
const RETRIEVED = '2026-11-29';

const SUTA_TUPLES: readonly SutaTuple[] = [
  ['AL', 'Alabama', 8_000, 2.7, 'Alabama Dept. of Labor', 'https://labor.alabama.gov/uc/employers/tax-rates.aspx'],
  ['AK', 'Alaska', 51_700, 1.54, 'Alaska Dept. of Labor & Workforce Dev.', 'https://labor.alaska.gov/estax/home.htm'],
  ['AZ', 'Arizona', 8_000, 2.0, 'Arizona Dept. of Economic Security', 'https://des.az.gov/services/employment/unemployment-employer/tax-rates'],
  ['AR', 'Arkansas', 7_000, 2.1, 'Arkansas Division of Workforce Services', 'https://dws.arkansas.gov/employers/employer-tax-rates/'],
  ['CA', 'California', 7_000, 3.4, 'California EDD', 'https://edd.ca.gov/en/payroll_taxes/rates_and_withholding/'],
  ['CO', 'Colorado', 27_200, 1.7, 'Colorado Dept. of Labor & Employment', 'https://cdle.colorado.gov/employers/unemployment-insurance-premiums/rates', 5.21],
  ['CT', 'Connecticut', 26_100, 2.2, 'Connecticut Dept. of Labor', 'https://portal.ct.gov/dol/divisions/employer-tax'],
  ['DE', 'Delaware', 12_500, 1.0, 'Delaware Dept. of Labor', 'https://labor.delaware.gov/divisions/unemployment-insurance/employer-handbook/'],
  ['DC', 'District of Columbia', 9_000, 2.7, 'DC Dept. of Employment Services', 'https://does.dc.gov/service/unemployment-compensation-employer-information'],
  ['FL', 'Florida', 7_000, 2.7, 'Florida Dept. of Revenue', 'https://floridarevenue.com/taxes/taxesfees/Pages/rt_rate.aspx'],
  ['GA', 'Georgia', 9_500, 2.64, 'Georgia Dept. of Labor', 'https://dol.georgia.gov/employers/unemployment-tax-rates'],
  ['HI', 'Hawaii', 62_000, 3.0, 'Hawaii Dept. of Labor & Industrial Relations', 'https://labor.hawaii.gov/ui/main/tax-rate-schedule/'],
  ['ID', 'Idaho', 55_300, 1.0, 'Idaho Dept. of Labor', 'https://www.labor.idaho.gov/businesses/unemployment-insurance-tax/'],
  ['IL', 'Illinois', 13_960, 3.95, 'Illinois Dept. of Employment Security', 'https://ides.illinois.gov/employers/uitax/tax-rates.html'],
  ['IN', 'Indiana', 9_500, 2.5, 'Indiana Dept. of Workforce Development', 'https://www.in.gov/dwd/business-services/unemployment-insurance-employer-handbook/'],
  ['IA', 'Iowa', 39_500, 1.0, 'Iowa Workforce Development', 'https://workforce.iowa.gov/employers/unemployment-insurance/tax-information', 7.0],
  ['KS', 'Kansas', 14_000, 2.7, 'Kansas Dept. of Labor', 'https://www.dol.ks.gov/employers/uitax/tax-rates', 6.0],
  ['KY', 'Kentucky', 11_700, 2.7, 'Kentucky Career Center Office of UI', 'https://kcc.ky.gov/employer/Pages/UI-Tax-Information.aspx', 9.0],
  ['LA', 'Louisiana', 7_700, 1.16, 'Louisiana Workforce Commission', 'https://www.laworks.net/UnemploymentInsurance/UI_Employers.asp'],
  ['ME', 'Maine', 12_000, 2.41, 'Maine Dept. of Labor', 'https://www.maine.gov/labor/unemployment/tax/index.shtml'],
  ['MD', 'Maryland', 8_500, 2.6, 'Maryland Dept. of Labor', 'https://www.dllr.state.md.us/employment/uitaxrates.shtml'],
  ['MA', 'Massachusetts', 15_000, 2.13, 'Massachusetts Dept. of Unemployment Assistance', 'https://www.mass.gov/info-details/employer-unemployment-insurance-contribution-rates'],
  ['MI', 'Michigan', 9_500, 2.7, 'Michigan UIA', 'https://www.michigan.gov/leo/bureaus-agencies/uia/employers/tax-rates', 5.3],
  ['MN', 'Minnesota', 43_000, 1.0, 'Minnesota UI Program', 'https://uimn.org/employers/employer-account/tax-rates/index.jsp', 8.9],
  ['MS', 'Mississippi', 14_000, 1.2, 'Mississippi Dept. of Employment Security', 'https://mdes.ms.gov/employers/unemployment-tax/tax-rate-information/'],
  ['MO', 'Missouri', 9_500, 2.376, 'Missouri Dept. of Labor & Industrial Relations', 'https://labor.mo.gov/des/employers/tax_rates'],
  ['MT', 'Montana', 45_100, 1.18, 'Montana Dept. of Labor & Industry', 'https://uid.dli.mt.gov/employers/tax-rates'],
  ['NE', 'Nebraska', 9_000, 1.25, 'Nebraska Dept. of Labor', 'https://dol.nebraska.gov/UITax/TaxRates', 5.4],
  ['NV', 'Nevada', 41_800, 2.95, 'Nevada Employment Security Division', 'https://ui.nv.gov/ESSHTML/tax_rates.htm'],
  ['NH', 'New Hampshire', 14_000, 1.7, 'NH Employment Security', 'https://www.nhes.nh.gov/services/employers/tax-rates.htm'],
  ['NJ', 'New Jersey', 43_300, 2.8, 'NJ Dept. of Labor & Workforce Dev.', 'https://www.nj.gov/labor/ea/employer-services/rate-info/'],
  ['NM', 'New Mexico', 33_200, 1.0, 'New Mexico Dept. of Workforce Solutions', 'https://www.dws.state.nm.us/en-us/Employers/Unemployment-Insurance-Tax-Information'],
  ['NY', 'New York', 12_800, 4.1, 'New York State Dept. of Labor', 'https://dol.ny.gov/unemployment-insurance-rate-information'],
  ['NC', 'North Carolina', 32_600, 1.0, 'NC Division of Employment Security', 'https://www.des.nc.gov/employers/unemployment-tax-rate'],
  ['ND', 'North Dakota', 45_100, 1.09, 'Job Service North Dakota', 'https://www.jobsnd.com/unemployment-business-tax/tax-rates', 9.69],
  ['OH', 'Ohio', 9_000, 2.7, 'Ohio Dept. of Job and Family Services', 'https://jfs.ohio.gov/job-services-and-unemployment/unemployment/for-employers/contribution-rates', 5.6],
  ['OK', 'Oklahoma', 28_200, 1.5, 'Oklahoma Employment Security Commission', 'https://oklahoma.gov/oesc/employers/tax-rates.html'],
  ['OR', 'Oregon', 54_300, 2.4, 'Oregon Employment Department', 'https://unemployment.oregon.gov/employers/tax-rates'],
  ['PA', 'Pennsylvania', 10_000, 3.822, 'PA Dept. of Labor & Industry', 'https://www.pa.gov/agencies/dli/programs-services/unemployment/uc-tax/uc-tax-rates.html', 10.5924],
  ['RI', 'Rhode Island', 29_800, 1.19, 'RI Dept. of Labor and Training', 'https://dlt.ri.gov/employers/employer-tax-unit'],
  ['SC', 'South Carolina', 14_000, 0.44, 'SC Dept. of Employment and Workforce', 'https://dew.sc.gov/employers/tax-information/tax-rates'],
  ['SD', 'South Dakota', 15_000, 1.2, 'SD Dept. of Labor and Regulation', 'https://dlr.sd.gov/ra/businesses/tax_rates.aspx', 6.0],
  ['TN', 'Tennessee', 7_000, 2.7, 'TN Dept. of Labor & Workforce Dev.', 'https://www.tn.gov/workforce/employers/tax-and-insurance-redirect/unemployment-insurance-tax/employer-tax-rates.html'],
  ['TX', 'Texas', 9_000, 2.7, 'Texas Workforce Commission', 'https://www.twc.texas.gov/programs/unemployment-tax/your-tax-rates'],
  ['UT', 'Utah', 48_900, 1.2, 'Utah Dept. of Workforce Services', 'https://jobs.utah.gov/ui/employer/public/taxrates.aspx'],
  ['VT', 'Vermont', 14_800, 1.0, 'Vermont Dept. of Labor', 'https://labor.vermont.gov/unemployment-insurance/employers/tax-rates'],
  ['VA', 'Virginia', 8_000, 2.52, 'Virginia Employment Commission', 'https://www.vec.virginia.gov/employers/Employer-UI-Tax'],
  ['WA', 'Washington', 72_800, 1.2, 'Washington Employment Security Dept.', 'https://esd.wa.gov/employer-requirements/unemployment-taxes/calculating-your-tax-rate'],
  ['WV', 'West Virginia', 9_520, 2.7, 'WorkForce West Virginia', 'https://workforcewv.org/employers/unemployment-compensation-tax', 7.5],
  ['WI', 'Wisconsin', 14_000, 3.05, 'Wisconsin Dept. of Workforce Dev.', 'https://dwd.wisconsin.gov/uitax/rates/', 4.4],
  ['WY', 'Wyoming', 32_400, 1.85, 'Wyoming Dept. of Workforce Services', 'https://dws.wyo.gov/dws-division/unemployment-insurance/employer-resources/'],
];

export const US_SUTA_RATES: SutaRateRow[] = SUTA_TUPLES.map(([s, n, wb, r, auth, url, cr]) => ({
  state: s, stateName: n, validFrom: '2025-01-01', validTo: '2026-12-31',
  wageBaseCents: wb * 100, newEmployerRatePercent: r,
  ...(cr != null ? { constructionNewEmployerRatePercent: cr } : {}),
  source: { authority: auth, url, title: `${n} SUTA Wage Base & New-Employer Rate`, retrieved: RETRIEVED },
}));

export const US_SUTA_STATES: readonly string[] = US_SUTA_RATES.map(r => r.state);

export function getUsSutaRowOn(stateCode: string, date: string): SutaRateRow | undefined {
  const code = (stateCode || '').trim().toUpperCase();
  return US_SUTA_RATES.find(r => r.state === code && r.validFrom <= date && (!r.validTo || date <= r.validTo));
}

export function calculateUsStateSuta(
  periodWagesCents: number, ytdWagesPriorCents: number, stateCode: string,
  date: string = '2026-07-01', assignedRatePercent?: number | null,
): SutaCalculationResult | undefined {
  const entry = getUsSutaRowOn(stateCode, date);
  if (!entry) return undefined;
  const usedAssignedRate = typeof assignedRatePercent === 'number' && Number.isFinite(assignedRatePercent) && assignedRatePercent >= 0;
  const ratePercent = usedAssignedRate ? assignedRatePercent : entry.newEmployerRatePercent;
  const remainingBaseCents = Math.max(0, entry.wageBaseCents - Math.max(0, ytdWagesPriorCents));
  const subjectWagesCents = Math.min(Math.max(0, periodWagesCents), remainingBaseCents);
  return {
    state: entry.state, stateName: entry.stateName, wageBaseCents: entry.wageBaseCents, subjectWagesCents,
    ratePercent, usedAssignedRate, sutaTaxCents: Math.round((subjectWagesCents * ratePercent) / 100),
    source: entry.source,
  };
}

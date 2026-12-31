import { BRAND_NAME } from '../config/brand';
import { BASE_LANGUAGE, isRtl, isLanguage, type Language } from '../locales/config';
import { emailsWords } from '../locales/both/emails';
import { emailFrame } from './emailFrame';
import { csvMoneyForBook, toCsv } from './csvExport';
import type { ReportPeriod } from './scheduledReports';

/** The email of a scheduled report (scheduledReports.ts): its tables, its page and the spreadsheets beside it, in the language of the books. The server's. */
const wordsIn = (language: Language = 'en'): typeof emailsWords.t => (id, values) => emailsWords.t(id, values, language);

export interface ReportEmailMeta { workspaceName: string; currency: string; format: (cents: number) => string; language?: Language }

/** The aging's columns, named in `language`. */
export const agingLabels = (language: Language): { key: string; label: string }[] =>
  (['current', 'd1_30', 'd31_60', 'd61_90', 'd90plus'] as const).map(key => ({ key, label: emailsWords.t(`reportEmail.aging.${key}`, undefined, language) }));
/** What the email of several reports is called. */
export const packTitle = (period: ReportPeriod, language: Language): string => wordsIn(language)('reportEmail.packTitle', { startDate: period.startDate, endDate: period.endDate });
export const yourBooks = (language: Language): string => wordsIn(language)('reportEmail.yourBooks');

/** The table a report is sent as: rows of text and cents; `strong` rows are totals. */
export interface ReportTable {
  title: string;
  headers: string[];
  rows: Array<{ cells: Array<string | number>; strong?: boolean }>;
}

type AccountLines = Record<string, { name: string; code?: string; balance: number }>;
const byCode = (a: { code?: string; name: string }, b: { code?: string; name: string }) => (a.code || '').localeCompare(b.code || '', undefined, { numeric: true }) || a.name.localeCompare(b.name);
const lines = (accounts: AccountLines) => Object.values(accounts).filter(a => a.balance !== 0).sort(byCode).map(a => ({ cells: [[a.code, a.name].filter(Boolean).join(' '), a.balance] }));

export function profitAndLossTable(pl: { income: { total: number; accounts: AccountLines }; cogs: { total: number; accounts: AccountLines }; expense: { total: number; accounts: AccountLines }; grossProfit: number; netIncome: number }, period: ReportPeriod, language: Language = 'en'): ReportTable {
  const t = wordsIn(language);
  return {
    title: t('reportEmail.profitAndLossTitle', { period: period.label }),
    headers: [t('reportEmail.account'), t('reportEmail.amount')],
    rows: [
      { cells: [t('reportEmail.income'), ''], strong: true }, ...lines(pl.income.accounts), { cells: [t('reportEmail.totalIncome'), pl.income.total], strong: true },
      { cells: [t('reportEmail.costOfGoodsSold'), ''], strong: true }, ...lines(pl.cogs.accounts), { cells: [t('reportEmail.totalCostOfGoodsSold'), pl.cogs.total], strong: true },
      { cells: [t('reportEmail.grossProfit'), pl.grossProfit], strong: true },
      { cells: [t('reportEmail.operatingExpenses'), ''], strong: true }, ...lines(pl.expense.accounts), { cells: [t('reportEmail.totalOperatingExpenses'), pl.expense.total], strong: true },
      { cells: [t('reportEmail.netProfit'), pl.netIncome], strong: true },
    ],
  };
}

export function balanceSheetTable(bs: { assets: Record<string, number>; liabilities: Record<string, number>; equity: Record<string, number>; totalAssets: number; totalLiabilities: number; totalEquity: number; netIncome: number; totalClaims: number }, accounts: Array<{ id: string; name: string; code?: string }>, period: ReportPeriod, language: Language = 'en'): ReportTable {
  const t = wordsIn(language);
  const named = (values: Record<string, number>) => Object.entries(values).filter(([, v]) => v !== 0)
    .map(([id, v]) => { const a = accounts.find(x => x.id === id); return { code: a?.code, name: a?.name || id, v }; })
    .sort(byCode).map(a => ({ cells: [[a.code, a.name].filter(Boolean).join(' '), a.v] }));
  return {
    title: t('reportEmail.balanceSheetTitle', { date: period.endDate }),
    headers: [t('reportEmail.account'), t('reportEmail.amount')],
    rows: [
      { cells: [t('reportEmail.assets'), ''], strong: true }, ...named(bs.assets), { cells: [t('reportEmail.totalAssets'), bs.totalAssets], strong: true },
      { cells: [t('reportEmail.liabilities'), ''], strong: true }, ...named(bs.liabilities), { cells: [t('reportEmail.totalLiabilities'), bs.totalLiabilities], strong: true },
      { cells: [t('reportEmail.equity'), ''], strong: true }, ...named(bs.equity), { cells: [t('reportEmail.profitToDate'), bs.netIncome] }, { cells: [t('reportEmail.totalEquity'), bs.totalEquity + bs.netIncome], strong: true },
      { cells: [t('reportEmail.totalLiabilitiesAndEquity'), bs.totalClaims], strong: true },
    ],
  };
}

export function agingTable(rows: Array<{ partyName: string; buckets: Record<string, number>; total: number }>, bucketLabels: Array<{ key: string; label: string }>, period: ReportPeriod, language: Language = 'en'): ReportTable {
  const t = wordsIn(language);
  const totals = bucketLabels.map(b => rows.reduce((s, r) => s + (r.buckets[b.key] || 0), 0));
  return {
    title: t('reportEmail.agingTitle', { date: period.endDate }),
    headers: [t('reportEmail.customer'), ...bucketLabels.map(b => b.label), t('reportEmail.total')],
    rows: [
      ...rows.map(r => ({ cells: [r.partyName, ...bucketLabels.map(b => r.buckets[b.key] || 0), r.total] })),
      { cells: [t('reportEmail.total'), ...totals, rows.reduce((s, r) => s + r.total, 0)], strong: true },
    ],
  };
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The email: a plain table (amounts in the workspace currency) and where it came from. */
export function reportEmailHtml(table: ReportTable | ReportTable[], meta: ReportEmailMeta): string {
  const tables = Array.isArray(table) ? table : [table];
  const t = wordsIn(meta.language);
  const said = t(tables.length > 1 ? 'reportEmail.footerSeveral' : 'reportEmail.footerOne', { product: BRAND_NAME });
  const footerHtml = `<p style="font-size:12px;color:#64748b;margin:0">${escape(said)}</p>`;
  const body = tables.map(one => reportSection(one, meta)).join('<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">');
  const language = isLanguage(meta.language) ? meta.language : BASE_LANGUAGE;
  return emailFrame({ language, bodyHtml: body, footerHtml });
}

function reportSection(table: ReportTable, meta: ReportEmailMeta): string {
  const [start, end] = isRtl(isLanguage(meta.language) ? meta.language : BASE_LANGUAGE) ? ['right', 'left'] : ['left', 'right'];
  const cell = (v: string | number, i: number) => `<td style="padding:4px 10px;${i > 0 ? `text-align:${end};` : ''}">${typeof v === 'number' ? escape(meta.format(v)) : escape(v)}</td>`;
  const body = table.rows.map(r => `<tr${r.strong ? ' style="font-weight:bold;border-top:1px solid #ddd"' : ''}>${r.cells.map((v, i) => cell(v, i)).join('')}</tr>`).join('');
  return `<h2 style="font-family:sans-serif">${escape(table.title)}</h2>`
    + `<p style="font-family:sans-serif;color:#555">${escape(wordsIn(meta.language)('reportEmail.amountsIn', { workspaceName: meta.workspaceName, currency: meta.currency }))}</p>`
    + `<table style="border-collapse:collapse;font-family:sans-serif;font-size:14px"><thead><tr>${table.headers.map((h, i) => `<th style="padding:4px 10px;text-align:${i > 0 ? end : start};">${escape(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`;
}

/**
 * The report table as CSV text. A report's figures are in the book's currency (#910): when
 * `currency` is given, money cells use that currency's minor-unit scale (JPY writes whole yen,
 * KWD three decimals); without it the two-decimal writer is used.
 */
export function reportCsv(table: ReportTable, currency?: string | null): string {
  const money = csvMoneyForBook(currency);
  return toCsv(table.headers, table.rows.map(r => r.cells.map(v => (typeof v === 'number' ? money(v) : v))));
}

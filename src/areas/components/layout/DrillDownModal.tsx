import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Table, Search } from 'lucide-react';
import { Transaction } from '../../types';

import { cn, formatDate } from '../../lib/utils';
import { baseAbsoluteTotal, lineAmount } from '../../lib/txFilters';
import { useDialog } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import { useScreenText } from '../../lib/i18n/screenText';
import { DRILL_DOWN_TEXT } from '../../lib/i18n/screens/drillDownText';
import { buildExplainBody, parseExplanation, type ExplainRequest, type Explanation } from '../../lib/reportExplain';
import { useEntryWho } from '../../areas/reports/ui/useEntryParties';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/** N-12: the request and the answer's shape live in src/lib/reportExplain.ts, shared with R-7's panel. */
export type { ExplainRequest } from '../../lib/reportExplain';

/** The lines behind a figure, from the full history on the server (src/server/reports/explain.ts). */
function Explained({ request, formatCurrency, onOpen, onFail }: { request: ExplainRequest; formatCurrency: (val: number, currency: string) => string; onOpen: () => void; onFail: () => void }) {
  const bookCurrency = useBookCurrency();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const openRecord = useUIStore(s => s.openRecord);
  const drillText = useScreenText(DRILL_DOWN_TEXT);
  const [data, setData] = React.useState<Explanation | null>(null);
  const sign = request.sign || 1;
  // sent in the body: a total over a large chart of accounts is too long for a link
  const query = workspaceId ? buildExplainBody(workspaceId, request) : '';
  React.useEffect(() => {
    if (!query) return;
    let live = true;
    (async () => {
      // `query` is already the request text (it is also the effect's key), so it goes on the wire as-is —
      // passing it as `body` would JSON-encode the string and wrap the whole request in quotes
      const body = await runCommand<Partial<Explanation> | null>({ path: '/api/v1/reports/explain', method: 'POST', rawBody: query });
      return parseExplanation(body);
    })().then(d => { if (live) setData(d); }).catch(() => { if (live) onFail(); });
    return () => { live = false; };
  }, [query, onFail]);

  if (!data) return <p className="text-sm text-[var(--muted)]">{drillText('drill.loading', 'Loading the entries behind this figure…')}</p>;
  const total = sign * data.totalCents;
  const differs = request.expectedCents !== undefined && Math.round(request.expectedCents) !== total;
  return (
    <div className="space-y-3">
      <p className="text-xs text-[var(--muted)]">
        {(() => {
          const range = request.label || (request.startDate ? `${formatDate(request.startDate)} – ${formatDate(request.endDate || '')}` : drillText('drill.asOf', 'As of {date}', { date: request.endDate ? formatDate(request.endDate) : drillText('drill.today', 'today') }));
          return data.entries === 1
            ? drillText('drill.summaryOne', '{range} · posted entries only · {count} entry, from the full history', { range, count: data.entries })
            : drillText('drill.summaryMany', '{range} · posted entries only · {count} entries, from the full history', { range, count: data.entries });
        })()}
      </p>
      {differs && <p role="alert" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{drillText('drill.differs', 'These lines add up to {total}, not the {shown} shown: the report on screen may be from a partial list. Refresh the report.', { total: formatCurrency(total, bookCurrency), shown: formatCurrency(request.expectedCents!, bookCurrency) })}</p>}
      <RowTable
        rowHeaderColumn={false}
        rowClassName="border-b border-[var(--line)]/50"
        caption={drillText('drill.caption', 'Entries behind this amount')}
        rows={data.lines}
        rowKey={l => l.key}
        tableClassName="w-full text-sm"
        headRowClassName="text-xs text-[var(--muted)] border-b border-[var(--line)]"
        bodyClassName=""
        footer={<tr className="font-semibold">
            <th scope="row" colSpan={3} className="text-left py-2">{drillText('drill.total', 'Total')}</th>
            <td className="py-2 text-right font-mono">{formatCurrency(total, bookCurrency)}</td>
          </tr>}
        columns={[
          { header: drillText('drill.col.date', 'Date'), className: "py-1 font-mono text-xs", headClassName: "text-left font-semibold py-1", cell: (l) => l.date ? formatDate(l.date) : '' },
          { header: drillText('drill.col.entry', 'Entry'), className: "py-1", headClassName: "text-left font-semibold py-1", cell: (l) => (<>{l.document ? (
                  <button type="button" className="text-left text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance"
                    onClick={() => { onOpen(); openRecord({ type: l.document!.type, id: l.document!.id }); }}>
                    <bdi>{l.description || l.payee || drillText('drill.entry', 'Entry')}</bdi>
                    <span className="sr-only">{l.document.type === 'transaction' ? drillText('drill.openEntry', ' (open the entry)') : drillText('drill.openRecord', ' (open the {type})', { type: l.document.type })}</span>
                  </button>
                ) : <span><bdi>{l.description}</bdi></span>}
                <span className="block text-xs text-[var(--muted)]"><bdi>{l.accountName}</bdi>{l.attachments > 0 ? (l.attachments === 1 ? drillText('drill.filesOne', ' · {count} file', { count: l.attachments }) : drillText('drill.filesMany', ' · {count} files', { count: l.attachments })) : ''}</span></>) },
          { header: drillText('drill.col.bank', 'Bank'), className: "py-1 text-xs", headClassName: "text-left font-semibold py-1", cell: (l) => l.bankMatched ? drillText('drill.matched', 'Matched') : '' },
          { header: drillText('drill.col.amount', 'Amount'), align: 'right', className: "py-1 font-mono", headClassName: "font-semibold py-1", cell: (l) => formatCurrency(sign * l.amountCents, bookCurrency) },
        ]}
      />
    </div>
  );
}

interface DrillDownModalProps {
  isOpen: boolean;
  onClose: () => void;
  accountName: string;
  transactions: Transaction[];
  formatCurrency: (val: number, currency: string) => string;
  /** where the drill-down came from, shown as a breadcrumb: e.g. 'Profit & Loss' (I-16) */
  from?: string;
  /** N-12: the figure's filter; the lines then come from the server and add up to the figure */
  explain?: ExplainRequest;
  /** what each entry put into the figure, by entry id: the list then adds up to the figure and says its total */
  amounts?: ReadonlyMap<string, number>;
}

export default function DrillDownModal({ isOpen, onClose, accountName, transactions, formatCurrency, from, explain, amounts }: DrillDownModalProps) {
  const bookCurrency = useBookCurrency();
  const [displayLimit, setDisplayLimit] = React.useState(50);
  // the server could not explain it (offline, a guest workspace): the list this screen loaded, said to be partial
  const [explainFailed, setExplainFailed] = React.useState(false);
  const failExplain = React.useCallback(() => setExplainFailed(true), []);
  const explained = explain && !explainFailed ? explain : undefined;
  const { dialogProps, titleId } = useDialog(onClose, isOpen);
  const drillText = useScreenText(DRILL_DOWN_TEXT);
  const whoOf = useEntryWho(transactions, isOpen && !explained);
  return (
    <AnimatePresence>
      {isOpen && (
        <div {...dialogProps} className="fixed inset-0 z-[600] flex items-center justify-center p-4">
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-[var(--surface)]/60 backdrop-blur-md"
          />
          <motion.div
            initial={{ scale: 0.95, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 20 }}
            className="relative w-full max-w-4xl max-h-[85dvh] bg-[var(--surface)] rounded-[40px] shadow-2xl flex flex-col overflow-hidden border border-[var(--line)]"
          >
            <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]/50">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center shadow-lg shadow-ledger-ink/20">
                  <Table size={24} />
                </div>
                <div>
                  {from && (
                    <nav aria-label={drillText('drill.breadcrumb', 'Breadcrumb')} className="text-xs text-[var(--muted)] mb-1">
                      <button type="button" onClick={onClose} className="link-affordance">{from}</button>
                      <span aria-hidden="true"> › </span>
                      <span aria-current="page">{accountName}</span>
                    </nav>
                  )}
                  <h2 id={titleId} className="text-2xl font-black text-[var(--text)] tracking-tight">{accountName}</h2>
                  <p className="micro-label">{explained ? drillText('drill.where', 'Where this number comes from') : (explainFailed
                    ? drillText('drill.loadedPartial', 'Transaction Drill-Down • {count} matched events (from what this screen loaded; the full history could not be read, so this may be partial)', { count: transactions.length })
                    : drillText('drill.loaded', 'Transaction Drill-Down • {count} matched events (from what this screen loaded)', { count: transactions.length }))}</p>
                </div>
              </div>
              <button aria-label={drillText('drill.close', 'Close')} 
                onClick={onClose}
                className="p-3 hover:bg-[var(--surface)] rounded-xl transition-all shadow-sm border border-transparent hover:border-[var(--line)]"
              ><X size={24} /></button>
            </div>

            <div className="flex-1 overflow-auto p-4 md:p-8 custom-scrollbar">
              {explained ? <Explained request={explained} formatCurrency={formatCurrency} onOpen={onClose} onFail={failExplain} /> : <>
              <>{explain?.accountIds?.length ? (
                  <p className="text-xs text-[var(--muted)] pb-2">
                    {explain.label ? `${explain.label} · ` : ''}{explain.accountIds.length === 1
                      ? drillText('drill.linesOne', 'the lines of the account this figure is made of, from the entries this screen loaded.')
                      : drillText('drill.linesMany', 'the lines of the {count} accounts this figure is made of, from the entries this screen loaded.', { count: explain.accountIds.length })}
                  </p>
                ) : null}<RowTable
caption={drillText('drill.caption', 'Entries behind this amount')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left border-separate border-spacing-y-2"}
headRowClassName={''}
headerRowClassName={"micro-label text-[var(--muted)]"}
bodyClassName={''}
rows={transactions.slice(0, displayLimit).map((tx) => { // A statement total is made of several accounts, so the fallback list adds up the
                    // lines of those accounts (the caller passes them); a single account's drill-down
                    // keeps matching by its name or id.
                    const amount = amounts ? amounts.get(tx.id) ?? 0 : explain?.accountIds?.length
                      ? (explain.sign || 1) * (tx.lines || []).filter(l => explain.accountIds.includes(l.accountId)).reduce((sum, l) => sum + lineAmount(l, tx, bookCurrency), 0)
                      : (() => {
                        const matchedLine = tx.lines?.find(l => l.accountName === accountName || l.accountId === accountName);
                        return matchedLine ? lineAmount(matchedLine, tx, bookCurrency) : baseAbsoluteTotal(tx, bookCurrency);
                      })();
return { tx, amount }; })}
rowKey={({ tx }) => tx.id}
footer={amounts && transactions.length > 0 ? <tr className="font-semibold">
                    <th scope="row" colSpan={2} className="ps-4 py-2 text-start">{drillText('drill.total', 'Total')}</th>
                    <td className="py-2 pe-4 text-end font-mono tabular-nums">{formatCurrency([...amounts.values()].reduce((sum, cents) => sum + cents, 0), bookCurrency)}</td>
                  </tr> : undefined}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"group hover:bg-[var(--ink)] transition-all rounded-xl overflow-hidden"}
bodyEnd={transactions.length > displayLimit && (
                    <tr>
                      <td colSpan={3} className="py-6 text-center border border-dashed border-[var(--line)] rounded-xl">
                        <button 
                          onClick={() => setDisplayLimit(prev => prev + 50)}
                          className="px-6 py-2 bg-[var(--surface)] hover:bg-[var(--ink)] text-[var(--brass-text)] font-bold text-xs uppercase tracking-widest rounded-xl transition-all cursor-pointer"
                        >
                          {drillText('drill.more', 'Load Next 50 (Showing {shown} of {total})', { shown: displayLimit, total: transactions.length })}
                        </button>
                      </td>
                    </tr>
                  )}
columns={[
{ header: drillText('drill.col.date', 'Date'), headClassName: "pb-4 pl-4 font-black", className: "py-4 pl-4 text-xs font-black text-[var(--muted)] font-mono rounded-l-2xl border-y border-l border-[var(--line)] group-hover:border-[var(--line)]", cell: ({ tx }) => (tx.date ? formatDate(tx.date) : drillText('drill.noDate', 'N/A')) },
{ header: drillText('drill.col.description', 'Description'), rowHeader: true, headClassName: "pb-4 font-black", className: "py-4 text-sm font-bold text-[var(--text)] border-y border-[var(--line)] group-hover:border-[var(--line)]", cell: ({ tx }) => (<div className="flex flex-col">
                             <span>{tx.description}</span>
                             {whoOf(tx) && <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{whoOf(tx)}</span>}
                           </div>) },
{ header: drillText('drill.col.impact', 'Impact'), headClassName: "pb-4 text-right pr-4 font-black", cellProps: ({ amount }) => ({ "className": cn(
                          "py-4 text-right pr-4 font-black font-mono border-y border-r border-[var(--line)] group-hover:border-[var(--line)] rounded-r-2xl tabular-nums",
                          amount >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
                        ) }), cell: ({ amount }) => (<>{amount >= 0 ? '+' : ''}{formatCurrency(amount, bookCurrency)}</>) }
]}
/></>

              {transactions.length === 0 && (
                <div className="py-20 text-center space-y-4">
                  <div className="w-16 h-16 bg-[var(--surface)] rounded-xl flex items-center justify-center text-[var(--faint)] mx-auto">
                    <Search size={32} />
                  </div>
                  <p className="text-sm text-[var(--muted)] font-medium italic">{drillText('drill.none', 'No underlying transactions found for this period.')}</p>
                </div>
              )}
              </>}
            </div>

            <div className="p-4 md:p-8 border-t border-[var(--line)] bg-[var(--surface)]/30">
               <div className="flex items-center justify-between">
                  <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em]">{drillText('drill.end', 'End of Drill-Down View')}</p>
                  <button onClick={onClose} className="btn-tonal" aria-label={drillText('drill.closeReport', 'Close Report')}>{drillText('drill.closeReport', 'Close Report')}</button>
               </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

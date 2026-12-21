import React, { useMemo } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { suggestTaxCode, unusualTaxCode, type TaxHistoryRow } from '../../lib/tax/taxSuggestions';
import { historyFromDocuments } from '../reporting/taxCodeSuggestionHistory';
import { getLocalDateISO } from '../../lib/utils';
import { useSharedReportText, fill } from '../reporting/reportTextShared';

/**
 * C-46: the side panel on the invoice and bill forms that shows what the saved documents
 * suggest for the tax code — the code, why (the match that won), how often (share of the
 * matching documents and how many there were), plus a warning when the chosen code differs
 * from what the same customer/vendor and item usually get (`unusualTaxCode`).
 * Never applied silently: the person presses Accept, and Accept is the only writer.
 *
 * C-51: every visible string goes through `reportText` (EN/HE, checked by the reports
 * translation guard), so the panel reads in Hebrew like the rest of the tax screens.
 */
type ReportText = (key: string, fallback: string) => string;

/** The match that won, in the reader's language — literal keys so the translation guard can check each. */
function whyText(match: string, reportText: ReportText): string {
  if (match === 'contact+item+entity') return reportText('r.tsp.why.contact-item-entity', 'the same customer or vendor, item and entity');
  if (match === 'contact+item') return reportText('r.tsp.why.contact-item', 'the same customer or vendor and item');
  if (match === 'contact') return reportText('r.tsp.why.contact', 'the same customer or vendor');
  if (match === 'item') return reportText('r.tsp.why.item', 'the same item');
  if (match === 'entity') return reportText('r.tsp.why.entity', 'the same entity');
  return match;
}

export interface TaxCodeSuggestionPanelProps {
  /** customerId on an invoice, vendorId on a bill */
  contactId?: string;
  /** first line's item, the same item the history rows carry */
  itemId?: string;
  currentTaxCodeId?: string;
  /** the form's own codes, so the suggested id shows its name */
  codes: ReadonlyArray<{ id: string; name: string }>;
  onAccept: (taxCodeId: string) => void;
}

export function TaxCodeSuggestionPanel({ contactId, itemId, currentTaxCodeId, codes, onAccept }: TaxCodeSuggestionPanelProps) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const reportText = useSharedReportText();
  // the history is read from both lists, which load on demand
  useLedgerCollections('bills', 'invoices');
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);

  const { suggestion, unusual } = useMemo<{ suggestion: ReturnType<typeof suggestTaxCode> | null; unusual: ReturnType<typeof unusualTaxCode> | null }>(() => {
    if (!contactId && !itemId) return { suggestion: null, unusual: null };
    // Codex P2 on #1160: the history mixes invoices and bills, so an item seen only on purchases
    // could suggest a purchase-only code this form cannot offer. Score only the codes the form has.
    const allowed = new Set(codes.map(c => c.id));
    const history = historyFromDocuments(invoices, bills, workspaceId || null).filter(row => Boolean(row.taxCodeId) && allowed.has(row.taxCodeId as string));
    if (!history.length) return { suggestion: null, unusual: null };
    const today = getLocalDateISO();
    const query: Partial<Pick<TaxHistoryRow, 'contactId' | 'itemId'>> = {};
    if (contactId) query.contactId = contactId;
    if (itemId) query.itemId = itemId;
    try {
      const found = suggestTaxCode(history, query, today);
      if (!found) return { suggestion: null, unusual: null };
      // The unusual check reads the current choice against the same history — only worth
      // running when a code is already chosen and it is not the suggested one.
      const flagged = currentTaxCodeId && currentTaxCodeId !== found.taxCodeId
        ? unusualTaxCode(history, { date: today, taxCodeId: currentTaxCodeId, contactId, itemId })
        : null;
      return { suggestion: found, unusual: flagged };
    } catch {
      // A broken history must read as "no suggestion", never as a crash on the invoice form.
      return { suggestion: null, unusual: null };
    }
  }, [invoices, bills, workspaceId, contactId, itemId, currentTaxCodeId, codes]);

  if (!suggestion) return null;
  const name = codes.find(c => c.id === suggestion.taxCodeId)?.name || suggestion.taxCodeId;
  const why = whyText(suggestion.match, reportText);
  const howOften = fill(
    suggestion.basedOn === 1
      ? reportText('r.tsp.how.one', '{share}% of {n} matching document')
      : reportText('r.tsp.how.many', '{share}% of {n} matching documents'),
    { share: Math.round(suggestion.share * 100), n: suggestion.basedOn },
  );
  const already = Boolean(currentTaxCodeId && currentTaxCodeId === suggestion.taxCodeId);

  return (
    <aside aria-label={reportText('r.tsp.aria', 'Tax code suggestion')} data-testid="tax-code-suggestion-panel" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 space-y-2 text-sm">
      <p className="micro-label">{reportText('r.tsp.title', 'Suggested tax code')}</p>
      <p data-testid="tax-code-suggestion-body">
        <b>{name}</b> — {fill(reportText('r.tsp.body', 'learned from documents that used it for {why}: {howOften}'), { why, howOften })}.
      </p>
      {unusual && (
        <p role="status" data-testid="tax-code-unusual" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">
          {fill(reportText('r.tsp.unusual', 'The chosen code differs from what {why} usually get.'), { why })}
        </p>
      )}
      <button
        type="button"
        onClick={() => onAccept(suggestion.taxCodeId)}
        disabled={already}
        className="min-h-11 px-4 rounded-lg border border-[var(--line)] font-semibold disabled:opacity-60"
      >
        {already
          ? fill(reportText('r.tsp.using', 'Using {name}'), { name })
          : fill(reportText('r.tsp.accept', 'Accept {name}'), { name })}
      </button>
    </aside>
  );
}

export default TaxCodeSuggestionPanel;

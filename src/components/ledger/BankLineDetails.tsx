import type { BankStatementLine, Transaction } from '../../types';
import { useUIStore } from '../../stores/useUIStore';

/** Only facts saved on the bank line: a suggestion is not proof that a rule was accepted. */
export default function BankLineDetails({ line, transactions }: { line: BankStatementLine; transactions: readonly Transaction[] }) {
  const openRecord = useUIStore(s => s.openRecord);
  const matched = line.matchedTransactionId && transactions.find(tx => tx.id === line.matchedTransactionId);
  const ruleIds = Array.isArray(line.suggestion?.ruleIds) ? line.suggestion.ruleIds.filter(id => typeof id === 'string' && id.trim()) : [];
  return <section aria-label={`Details of ${line.description}`} className="mt-2 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--text)] space-y-2">
    <h3 className="font-semibold">Bank line details</h3>
    <p><strong>Source:</strong> {line.source === 'plaid' ? 'Bank feed (Plaid)' : line.source === 'statement_import' ? 'Statement import' : line.source?.trim() || 'Not recorded'}</p>
    {line.importBatchId && <p><strong>Import batch:</strong> <bdi>{line.importBatchId}</bdi></p>}
    <p><strong>Import file and row (reported by the import, not verified):</strong> {line.importFile || 'File not recorded'}{line.importRow != null ? `, row ${line.importRow}` : ', row not recorded'}</p>
    {line.status === 'pending' && <p><strong>Rules that suggested this line:</strong> {ruleIds.length ? ruleIds.join(', ') : 'None recorded'}</p>}
    <p><strong>Matched entry:</strong> {line.matchedTransactionId ? <button type="button" className="min-h-11 underline text-start" onClick={() => openRecord({ type: 'transaction', id: line.matchedTransactionId! })}>
      {matched ? matched.description || line.matchedTransactionId : `${line.matchedTransactionId} (not in loaded entries)`}
    </button> : 'None recorded'}</p>
  </section>;
}

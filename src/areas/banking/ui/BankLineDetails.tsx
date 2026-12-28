import type { BankStatementLine, Transaction } from '../../../types';
import { translateScreenString } from '../../../lib/i18n/screenTranslations';
import { useUIStore } from '../../../stores/useUIStore';

/** Only facts saved on the bank line: a suggestion is not proof that a rule was accepted. */
export default function BankLineDetails({ line, transactions }: { line: BankStatementLine; transactions: readonly Transaction[] }) {
  const openRecord = useUIStore(s => s.openRecord);
  const language = useUIStore(s => s.language);
  const text = (key: string, fallback: string) => translateScreenString('reconciliation', `details.${key}`, language, fallback);
  const matched = line.matchedTransactionId && transactions.find(tx => tx.id === line.matchedTransactionId);
  const ruleIds = Array.isArray(line.suggestion?.ruleIds) ? line.suggestion.ruleIds.filter(id => typeof id === 'string' && id.trim()) : [];
  const source = line.source === 'plaid' ? text('plaid', 'Bank feed (Plaid)') : line.source === 'statement_import' ? text('statement', 'Statement import') : line.source?.trim() || text('notRecorded', 'Not recorded');
  const row = line.importRow != null ? text('row', 'row {number}').replace('{number}', String(line.importRow)) : text('rowMissing', 'row not recorded');
  const matchedName = matched ? matched.description || line.matchedTransactionId : text('unloaded', '{id} (not in loaded entries)').replace('{id}', () => line.matchedTransactionId || '');
  return <section aria-label={text('region', 'Details of {name}').replace('{name}', () => line.description)} className="mt-2 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--text)] space-y-2">
    <h3 className="font-semibold">{text('title', 'Bank line details')}</h3>
    <p><strong>{text('source', 'Source:')}</strong> {source}</p>
    {line.importBatchId && <p><strong>{text('batch', 'Import batch:')}</strong> <bdi>{line.importBatchId}</bdi></p>}
    <p><strong>{text('fileRow', 'Import file and row (reported by the import, not verified):')}</strong> <bdi>{line.importFile || text('fileMissing', 'File not recorded')}</bdi>, {row}</p>
    {line.status === 'pending' && <p><strong>{text('suggestedRules', 'Rules that suggested this line:')}</strong> <bdi>{ruleIds.length ? ruleIds.join(', ') : text('none', 'None recorded')}</bdi></p>}
    <p><strong>{text('matched', 'Matched entry:')}</strong> {line.matchedTransactionId ? <button type="button" className="min-h-11 underline text-start" onClick={() => openRecord({ type: 'transaction', id: line.matchedTransactionId! })}>
      <bdi>{matchedName}</bdi>
    </button> : text('none', 'None recorded')}</p>
  </section>;
}

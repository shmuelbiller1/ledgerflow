import { MoneyInput } from '../../../components/ui/MoneyInput';
import { commonWords } from '../../../locales/areas/common';
import { useArea } from '../../../locales/useArea';
import { isLineTaxMarked } from '../domain/lineTax';
import { effectiveRate, taxPercentShown, taxPercentStored, type TaxCode, type TaxTreatment } from '../domain/taxCodes';

/** The line tax fields shared with the bill editor; the line keeps the extra fields it already has. */
export interface BillTaxLineFields {
  id: string;
  taxRate?: number;
  taxAmountCents?: number;
  /** True only when the user typed the tax amount, so calculated tax is not treated as an override. */
  taxAmountManual?: boolean;
  taxCodeId?: string;
  taxTreatment?: TaxTreatment;
}

interface BillLineTaxFieldsProps {
  idx: number;
  line: BillTaxLineFields;
  currency: string;
  taxCodes: TaxCode[];
  onFieldEdit?: (lineId: string, field: string) => void;
  updateLine: (update: (line: BillTaxLineFields) => BillTaxLineFields) => void;
}

/** Purchase tax on one bill line: a tax code, a custom rate, or a tax amount. */
export function BillLineTaxFields({ idx, line, currency, taxCodes, onFieldEdit, updateLine }: BillLineTaxFieldsProps) {
  const t = useArea(commonWords);
  const update = (mutate: (next: Record<string, unknown>) => void) => updateLine(current => {
    const next: Record<string, unknown> = { ...current };
    mutate(next);
    return next as unknown as BillTaxLineFields;
  });
  const marked = isLineTaxMarked(line);
  const codeId = line.taxCodeId ? line.taxCodeId : '';
  const value = !marked ? '' : codeId || line.taxTreatment === 'out_of_scope' ? codeId || '__none__' : '__custom__';
  return (
    <div className="col-span-12 grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-dashed border-[var(--line)] p-3">
      <div className="min-w-0 space-y-1">
        <label htmlFor={`bill-split-tax-code-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.lineTaxCode')}</label>
        <select
          id={`bill-split-tax-code-${idx}`}
          value={value}
          onChange={event => {
            const nextValue = event.target.value;
            onFieldEdit?.(line.id, 'tax');
            if (nextValue === '' || nextValue === '__custom__') {
              update(next => {
                delete next.taxCodeId; delete next.taxRate; delete next.taxAmountCents; delete next.taxTreatment; delete next.taxAmountManual;
              });
              return;
            }
            if (nextValue === '__none__') {
              update(next => {
                next.taxCodeId = undefined;
                next.taxRate = 0;
                next.taxAmountCents = 0;
                next.taxTreatment = 'out_of_scope';
                delete next.taxAmountManual;
              });
              return;
            }
            const code = taxCodes.find(candidate => candidate.id === nextValue);
            update(next => {
              delete next.taxAmountCents; delete next.taxRate; delete next.taxAmountManual;
              next.taxCodeId = nextValue;
              next.taxTreatment = code?.treatment || 'standard';
            });
          }}
          className="input-field w-full"
        >
          <option value="">{t('documentLineEditor.useBillTax')}</option>
          <option value="__none__">{t('documentLineEditor.noTaxLine')}</option>
          {value === '__custom__' && <option value="__custom__">{t('documentLineEditor.customTaxRate')}</option>}
          {taxCodes.map(code => <option key={code.id} value={code.id}>{code.name}</option>)}
        </select>
      </div>
      <div className="min-w-0 space-y-1">
        <label htmlFor={`bill-split-tax-rate-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.lineTaxRate')}</label>
        <input
          id={`bill-split-tax-rate-${idx}`}
          type="number"
          step="0.001"
          min="0"
          max="100"
          value={line.taxRate !== undefined
            ? taxPercentShown(line.taxRate)
            : (() => {
              const code = taxCodes.find(candidate => candidate.id === line.taxCodeId);
              return code ? taxPercentShown(effectiveRate(code.components)) : '';
            })()}
          onChange={event => {
            const pct = Number.parseFloat(event.target.value || '0');
            onFieldEdit?.(line.id, 'tax');
            update(next => {
              next.taxRate = pct > 0 ? taxPercentStored(pct) : 0;
              delete next.taxAmountCents; delete next.taxAmountManual;
            });
          }}
          placeholder={t('documentLineEditor.auto')}
          className="input-field w-full font-mono"
        />
      </div>
      <div className="min-w-0 space-y-1">
        <label htmlFor={`bill-split-tax-amount-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.lineTaxAmount', { currency })}</label>
        <MoneyInput
          id={`bill-split-tax-amount-${idx}`}
          currency={currency}
          value={line.taxAmountCents !== undefined ? line.taxAmountCents : 0}
          min={0}
          className="input-field w-full font-mono tabular-nums"
          onChange={taxAmountCents => { onFieldEdit?.(line.id, 'tax'); update(next => { next.taxAmountCents = taxAmountCents; next.taxAmountManual = true; }); }}
        />
      </div>
    </div>
  );
}

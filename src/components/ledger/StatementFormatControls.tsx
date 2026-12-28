/**
 * E-26/E-43: the bank-format controls of the statement importer, kept in their own file so the
 * importer stays readable (it was over the project's 800-line limit). Each choice is deliberate:
 * a file is only read by a parser the user picked, and the date order is never inferred.
 */
import type { QIFDateOrder } from '../../lib/qifParser';
import type { UsBankCsvFormat } from '../../areas/banking/domain/usBankCsv';
import type { IsraeliBankDateOrder } from '../../areas/banking/domain/israeliBankCsv';
import { Labelled } from '../ui/Labelled';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';

const selectClass = 'min-h-11 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm text-[var(--text)]';

export interface StatementFormatControlsProps {
  disabled: boolean;
  qifDateOrder: QIFDateOrder | '';
  onQifDateOrder: (value: QIFDateOrder | '') => void;
  usBankCsvFormat: UsBankCsvFormat | '';
  onUsBankCsvFormat: (value: UsBankCsvFormat | '') => void;
  israeliBankCsv: boolean;
  onIsraeliBankCsv: (value: boolean) => void;
  israeliDateOrder: IsraeliBankDateOrder | '';
  onIsraeliDateOrder: (value: IsraeliBankDateOrder | '') => void;
}

export default function StatementFormatControls({
  disabled, qifDateOrder, onQifDateOrder, usBankCsvFormat, onUsBankCsvFormat,
  israeliBankCsv, onIsraeliBankCsv, israeliDateOrder, onIsraeliDateOrder,
}: StatementFormatControlsProps) {
  const t = useArea(statementsWords);
  return (
    <>
      <Labelled label={t('statementFormatControls.qifDateOrder')}>
        <select aria-label={t('statementFormatControls.qifDateOrder')} value={qifDateOrder} onChange={e => onQifDateOrder(e.target.value as QIFDateOrder | '')} disabled={disabled} className={['input-field', selectClass].filter(Boolean).join(' ')}>
          <option value="">{t('statementFormatControls.chooseQifFiles')}</option>
          <option value="mdy">{t('statementFormatControls.monthDayYear')}</option>
          <option value="dmy">{t('statementFormatControls.dayMonthYear')}</option>
        </select>
      </Labelled>
      <Labelled label={t('statementFormatControls.usBankCsvLayout')}>
        <select aria-label={t('statementFormatControls.usBankCsvLayout')} value={usBankCsvFormat} onChange={e => onUsBankCsvFormat(e.target.value as UsBankCsvFormat | '')} disabled={disabled} className={['input-field', selectClass].filter(Boolean).join(' ')}>
          <option value="">{t('statementFormatControls.otherCsvReviewColumnMapping')}</option>
          <option value="chase-checking">{t('statementFormatControls.chaseCheckingSavings')}</option>
          <option value="chase-card">{t('statementFormatControls.chaseCreditCard')}</option>
          <option value="boa-checking">{t('statementFormatControls.bankAmericaCheckingSavings')}</option>
          <option value="boa-card">{t('statementFormatControls.bankAmericaCreditCard')}</option>
          <option value="wells-fargo-checking">{t('statementFormatControls.wellsFargoCheckingSavingsNo')}</option>
        </select>
      </Labelled>
      <Labelled label={t('statementFormatControls.israeliBankCsv')}>
        <select aria-label={t('statementFormatControls.israeliBankCsv')} value={israeliBankCsv ? 'israeli' : ''} onChange={e => onIsraeliBankCsv(e.target.value === 'israeli')} disabled={disabled} className={['input-field', selectClass].filter(Boolean).join(' ')}>
          <option value="">{t('statementFormatControls.notIsraeliBankFile')}</option>
          <option value="israeli">{t('statementFormatControls.israeliBankActivityCsvHebrew')}</option>
        </select>
      </Labelled>
      {israeliBankCsv && (
        <Labelled label={t('statementFormatControls.statementDateOrder')}>
          <select aria-label={t('statementFormatControls.statementDateOrder')} value={israeliDateOrder} onChange={e => onIsraeliDateOrder(e.target.value as IsraeliBankDateOrder | '')} disabled={disabled} className={['input-field', selectClass].filter(Boolean).join(' ')}>
            <option value="">{t('statementFormatControls.chooseBeforeUploading')}</option>
            <option value="dmy">{t('statementFormatControls.dayMonthYear3112')}</option>
            <option value="mdy">{t('statementFormatControls.monthDayYear1231')}</option>
          </select>
        </Labelled>
      )}
      <p className="text-xs text-[var(--muted)]">
        Israeli bank files are read by their column names (תאריך, תיאור, אסמכתא, חובה, זכות or a single סכום), never by column
        position or bank name; the date order is yours to choose and is never guessed. A total or opening/closing-balance line
        is refused rather than imported. Choose a US bank layout only for its matching CSV export; Wells Fargo CSV has no
        header, so the first row is a transaction. Unknown layouts should use manual mapping, not guesswork. QIF, BAI2,
        OFX/QFX and CAMT.053 use separate parsers; XML uploads must be a single-account CAMT.053 statement. Bank-specific
        imports need a two-decimal workspace currency. All entries go to review before import.
      </p>
    </>
  );
}

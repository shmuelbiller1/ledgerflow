import InlineEdit from '../../../components/ui/InlineEdit';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { calculateAmountDue } from '../../../lib/documentMath';
import { formatMoney } from '../../../lib/moneyFormat';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';
import type { Invoice } from '../../../types';
import { ASKED_UNTIL, askedCents, askedUntilFor } from '../domain/paymentRequest';

/** On an open invoice: ask the customer for a part of it now. The pay link then asks for that part first. */
export function AskForPart({ invoice, invLabel, currency, canEdit }: { invoice: Invoice; invLabel: string; currency: string; canEdit: boolean }) {
  const words = useArea(salesWords);
  const { updateEntity } = useEntityOperations();
  const asked = askedCents(invoice);
  const due = calculateAmountDue(invoice);
  const refuse = (cents: number) => (cents < 0 || cents > due ? words('askForPart.tooMuch', { amount: formatMoney(due, currency) }) : null);
  return (
    <div>
      <p className="text-xs text-[var(--muted)] mb-1">{words('askForPart.label')}</p>
      <InlineEdit
        kind="money"
        currency={currency}
        value={asked || ''}
        display={asked ? formatMoney(asked, currency) : words('askForPart.all')}
        label={words('askForPart.of', { invLabel })}
        canEdit={canEdit}
        validate={value => refuse(Number(value) || 0)}
        onSave={value => updateEntity('invoices', invoice.id, { metadata: { ...invoice.metadata, [ASKED_UNTIL]: askedUntilFor(invoice, Number(value) || 0) } }, words('askForPart.saved'))}
        className="font-semibold text-[var(--text)]"
      />
      <p className="text-xs text-[var(--muted)] mt-1">{words('askForPart.help')}</p>
    </div>
  );
}

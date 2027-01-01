import { registerErrorRemedy, type DescribedError } from '../../../lib/errorRemedies';
import type { Language } from '../../../locales/config';

/** The refusal when an edit tries to change a paid, partially paid or written-off document. */
const paidDocumentEdit = /cannot change the (total|deposit) of a paid or partially paid|total cannot be less than the .*already paid, credited|credite?d or written off|cannot change a settled or written-off/;

const copy: Record<Language, DescribedError> = {
  en: {
    title: 'This invoice has payments or a write-off recorded',
    remedy: 'Once money is applied, the total, deposit, lines and status stay as they are. To change them, void or unapply the payment, credit or write-off first, then try again.',
  },
  he: {
    title: 'בחשבונית הזו נרשמו תשלומים או מחיקת חוב',
    remedy: 'אחרי שנרשם כסף, הסכום הכולל, הפיקדון, השורות והסטטוס נשארים כפי שהם. כדי לשנות אותם, בטלו או הסירו קודם את התשלום, הזיכוי או מחיקת החוב, ואז נסו שוב.',
  },
  es: {
    title: 'Esta factura tiene pagos o una baja por insolvencia registrados',
    remedy: 'Una vez aplicado dinero, el total, el depósito, las líneas y el estado se mantienen igual. Para cambiarlos, anula o desaplica primero el pago, el crédito o la baja por insolvencia y vuelve a intentarlo.',
  },
};

registerErrorRemedy({ id: 'paidDocumentEdit', test: paidDocumentEdit, copy });

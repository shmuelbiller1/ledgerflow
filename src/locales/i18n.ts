import { BRAND, BRAND_NAME } from '../config/brand';
import { appWordsRows, appWordsWords } from './both/app-words';

export type SupportedLocale = 'en' | 'es' | 'fr' | 'de' | 'he';

/**
 * The first words the app had, before the one text table. English and Hebrew are rows of
 * `src/locales/{en,he}/app-words.json`; the other three are languages the table does not have a column for yet.
 */
export const DICTIONARY: Record<SupportedLocale, Record<string, string>> = {
  en: {
    ...Object.fromEntries(Object.entries(appWordsRows).map(([key, row]) => [key, row.en])),
    'app.title': appWordsWords.t('app.title', { product: BRAND_NAME, tagline: BRAND.tagline }, 'en'),
  },
  es: {
    'app.title': `${BRAND_NAME} — Contabilidad para tu negocio`,
    'common.transactions': 'Transacciones',
    'common.accounts': 'Plan de Cuentas',
    'common.reports': 'Informes y Analítica',
    'common.save': 'Guardar Cambios',
    'common.cancel': 'Cancelar',
    'common.amount': 'Monto',
    'common.status': 'Estado',
    'common.date': 'Fecha',
    'common.description': 'Descripción',
    'common.balance': 'Saldo'
  },
  fr: {
    'app.title': `${BRAND_NAME} — La comptabilité de votre entreprise`,
    'common.transactions': 'Transactions',
    'common.accounts': 'Plan Comptable',
    'common.reports': 'Rapports et Analyses',
    'common.save': 'Enregistrer',
    'common.cancel': 'Annuler',
    'common.amount': 'Montant',
    'common.status': 'Statut',
    'common.date': 'Date',
    'common.description': 'Description',
    'common.balance': 'Solde'
  },
  de: {
    'app.title': `${BRAND_NAME} — Buchhaltung für Ihr Unternehmen`,
    'common.transactions': 'Transaktionen',
    'common.accounts': 'Kontenrahmen',
    'common.reports': 'Berichte & Analysen',
    'common.save': 'Speichern',
    'common.cancel': 'Abbrechen',
    'common.amount': 'Betrag',
    'common.status': 'Status',
    'common.date': 'Datum',
    'common.description': 'Beschreibung',
    'common.balance': 'Saldo'
  },
  he: {
    ...Object.fromEntries(Object.entries(appWordsRows).map(([key, row]) => [key, row.he])),
    'app.title': appWordsWords.t('app.title', { product: BRAND.nameHe, tagline: BRAND.taglineHe }, 'he'),
  },
};

export function t(key: string, locale: SupportedLocale = 'en'): string {
  const locDict = DICTIONARY[locale] || DICTIONARY['en'];
  return locDict[key] || DICTIONARY['en'][key] || key;
}

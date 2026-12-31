import { directionOf } from '../../lib/i18n/uiLanguage';
import { localized, type Language } from '../../locales/config';
import { supportCopyRows, supportCopyWords } from '../../locales/both/support-copy';
import { guestSession } from '../../lib/db/guestDatabase';
import { replaceGuestCompany } from '../../lib/guestCompany';
import { loadGuestSampleBook, type GuestSampleBook } from '../../areas/reports/domain/personalPages/guestSampleBooks';
import React, { useState } from 'react';
import { Globe2, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore, summarizeLedger } from '../../stores/useLedgerStore';
import {
  buildResetDemoWorkspace,
  canUseDemoSandbox,
  type DemoCountry,
  seedCountryDemoWorkspace,
} from '../../lib/countryDemoWorkspace';
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import HelpLanguagePicker from './HelpLanguagePicker';

const COUNTRY_META: Record<
  DemoCountry,
  { nameEn: string; nameHe: string; taglineEn: string; taglineHe: string; currency: 'ILS' | 'USD' }
> = {
  IL: {
    nameEn: supportCopyRows['guestCountrySamplePicker.IL.nameEn'].en,
    nameHe: supportCopyRows['guestCountrySamplePicker.IL.nameEn'].he,
    taglineEn: supportCopyRows['guestCountrySamplePicker.IL.taglineEn'].en,
    taglineHe: supportCopyRows['guestCountrySamplePicker.IL.taglineEn'].he,
    currency: 'ILS',
  },
  US: {
    nameEn: supportCopyRows['guestCountrySamplePicker.US.nameEn'].en,
    nameHe: supportCopyRows['guestCountrySamplePicker.US.nameEn'].he,
    taglineEn: supportCopyRows['guestCountrySamplePicker.US.taglineEn'].en,
    taglineHe: supportCopyRows['guestCountrySamplePicker.US.taglineEn'].he,
    currency: 'USD',
  },
};

export default function GuestCountrySamplePicker() {
  const t = useArea(supportWords);
  useLedgerCollections('invoices', 'bills', 'customers', 'vendors');
  const user = useAuthStore(s => s.user);
  const isGuest = useAuthStore(s => s.isGuest);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);

  const accountsCount = useLedgerStore(s => s.accounts.length);
  const entriesCount = useLedgerStore(s => s.transactions.length);
  const invoicesCount = useLedgerStore(s => s.invoices.length);
  const billsCount = useLedgerStore(s => s.bills.length);
  const baseCurrency = useLedgerStore(s => s.baseCurrency);

  const [language, setLanguage] = useState<Language>('en');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const sandboxAllowed = canUseDemoSandbox({ isGuest: Boolean(isGuest || !user), user });
  const workspaceId = currentWorkspace?.id || 'ws-guest';

  const applyPayload = (
    payload: {
      currency: 'ILS' | 'USD';
      accounts: ReturnType<typeof useLedgerStore.getState>['accounts'];
      transactions: ReturnType<typeof useLedgerStore.getState>['transactions'];
      invoices: ReturnType<typeof useLedgerStore.getState>['invoices'];
      bills: ReturnType<typeof useLedgerStore.getState>['bills'];
      customers: ReturnType<typeof useLedgerStore.getState>['customers'];
      vendors: ReturnType<typeof useLedgerStore.getState>['vendors'];
    },
    displayName: string,
  ) => {
    if (guestSession() && isGuest && !user) {
      replaceGuestCompany(payload, displayName);
      return;
    }
    useLedgerStore.setState({
      accounts: payload.accounts,
      computedAccounts: payload.accounts,
      transactions: payload.transactions,
      invoices: payload.invoices,
      bills: payload.bills,
      customers: payload.customers,
      vendors: payload.vendors,
      baseCurrency: payload.currency,
      runningBalances: summarizeLedger(payload.transactions, payload.accounts),
    });
    const existing = useAuthStore.getState().workspaces;
    if (currentWorkspace && existing.length > 0) {
      setWorkspaces(
        existing.map(ws =>
          ws.id === currentWorkspace.id
            ? { ...ws, name: displayName, defaultCurrency: payload.currency }
            : ws,
        ),
      );
    }
  };

  const handleLoadCountry = (country: DemoCountry) => {
    if (!sandboxAllowed) return;
    try {
    const seeded = seedCountryDemoWorkspace(workspaceId, country);
    const meta = COUNTRY_META[country];
    applyPayload(seeded, localized({ en: meta.nameEn, he: meta.nameHe }, language));
    setStatusNote(
      supportCopyWords.t('guestCountrySamplePicker.loadedSample', { name: localized({ en: meta.nameEn, he: meta.nameHe }, language), accounts: seeded.accounts.length, entries: seeded.transactions.length }, language),
    );
    } catch (error) { setStatusNote(t('guestCountrySamplePicker.couldNotLoadSample', { reason: error instanceof Error ? error.message : String(error) })); }
  };

  const handleLoadBook = (kind: GuestSampleBook) => {
    if (!sandboxAllowed) return;
    try {
      const book = loadGuestSampleBook(kind);
      setStatusNote(supportCopyWords.t('guestCountrySamplePicker.loadedBook', { name: book.name, entries: book.tables.transactions?.length ?? 0 }, language));
    } catch (error) { setStatusNote(t('guestCountrySamplePicker.couldNotLoadSample', { reason: error instanceof Error ? error.message : String(error) })); }
  };

  const handleReset = (mode: 'starter' | 'empty') => {
    if (!sandboxAllowed) return;
    try {
    const reset = buildResetDemoWorkspace(workspaceId, mode);
    applyPayload(
      reset,
      mode === 'starter' ? 'Starter Demo Workspace' : 'Guest Sandbox (Empty)',
    );
    setStatusNote(
      mode === 'starter'
        ? supportCopyWords.t('guestCountrySamplePicker.resetGuestSandboxCleanStarter', undefined, language)
        : supportCopyWords.t('guestCountrySamplePicker.clearedGuestSandboxEmptyBooks', undefined, language),
    );
    } catch (error) { setStatusNote(t('guestCountrySamplePicker.couldNotResetSample', { reason: error instanceof Error ? error.message : String(error) })); }
  };

  return (
    <section
      aria-labelledby="demo-company-heading"
      dir={directionOf(language)}
      className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="demo-company-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
            <Globe2 className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
            {supportCopyWords.t('guestCountrySamplePicker.1YearCountrySampleBooks', undefined, language)}
          </h3>
          <p className="text-sm text-[var(--muted)] mt-1">
            {supportCopyWords.t('guestCountrySamplePicker.browserOnlySynthetic12Month', undefined, language)}
          </p>
        </div>

        <HelpLanguagePicker language={language} onChange={setLanguage} ariaLabel={t('guestCountrySamplePicker.samplePickerLanguage')} className="rounded-lg" />
      </div>

      {!sandboxAllowed ? (
        <div
          role="status"
          className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 flex items-start gap-3 text-sm text-[var(--text)]"
        >
          <ShieldCheck className="w-5 h-5 text-[var(--pos)] shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">
              {supportCopyWords.t('guestCountrySamplePicker.realWorkspaceProtectedSampleBook', undefined, language)}
            </p>
            <p className="text-xs text-[var(--muted)] mt-1">
              {supportCopyWords.t('guestCountrySamplePicker.signOutBrowseAsGuest', undefined, language)}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(['IL', 'US'] as const).map(country => {
              const info = COUNTRY_META[country];
              const active = (currentWorkspace?.currency || baseCurrency) === info.currency;
              return (
                <div
                  key={country}
                  className={`rounded-lg border p-4 space-y-3 ${active ? 'border-[var(--brass)] bg-[var(--surface)]' : 'border-[var(--line)] bg-[var(--panel)]'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded bg-[var(--panel)] border border-[var(--line)] text-[var(--text)]">
                      {country} · {info.currency}
                    </span>
                    <span className="text-xs text-[var(--muted)]">{t('guestCountrySamplePicker.202512Months')}</span>
                  </div>
                  <div>
                    <div className="font-semibold text-sm text-[var(--text)]">
                      <bdi>{localized({ en: info.nameEn, he: info.nameHe }, language)}</bdi>
                    </div>
                    <p className="text-xs text-[var(--muted)] mt-1">
                      {localized({ en: info.taglineEn, he: info.taglineHe }, language)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleLoadCountry(country)}
                    className="btn-tonal min-h-11 w-full px-3 rounded-lg text-xs font-semibold"
                  >
                    {supportCopyWords.t(country === 'IL' ? 'guestCountrySamplePicker.loadIsrael' : 'guestCountrySamplePicker.loadUnitedStates', { currency: info.currency }, language)}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3">
            <p className="text-xs font-semibold text-[var(--text)]">{supportCopyWords.t('guestCountrySamplePicker.sampleBooksTitle', undefined, language)}</p>
            <div className="flex flex-wrap gap-2">
              {(['simple', 'five-shops', 'complex', 'empty'] as const).map(kind => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => handleLoadBook(kind)}
                  className="btn-tonal min-h-11 px-3 rounded-lg text-xs font-semibold"
                >
                  {supportCopyWords.t(`guestCountrySamplePicker.book.${kind}`, undefined, language)}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--line)]">
            <div className="text-xs text-[var(--muted)] tabular-nums">
              {fillNodes(t('guestCountrySamplePicker.accountsEntriesInvoicesBills'), { name: <bdi>{currentWorkspace?.name || t('guestCountrySamplePicker.guestWorkspace')}</bdi>, currency: currentWorkspace?.currency || baseCurrency, accountsCount, entriesCount, invoicesCount, billsCount })}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleReset('starter')}
                className="btn-tonal min-h-11 px-3 rounded-lg text-xs inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                {supportCopyWords.t('guestCountrySamplePicker.resetStarterDemo', undefined, language)}
              </button>
              <button
                type="button"
                onClick={() => handleReset('empty')}
                className="btn-tonal min-h-11 px-3 rounded-lg text-xs inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                {supportCopyWords.t('guestCountrySamplePicker.clearEmptyBooks', undefined, language)}
              </button>
            </div>
          </div>
        </>
      )}

      {statusNote && (
        <p role="status" aria-live="polite" className="text-xs font-medium text-[var(--pos)]">
          {statusNote}
        </p>
      )}
    </section>
  );
}

/**
 * E-37: conservative cleanup suggestions for contact email and phone text.
 * Suggestions are shown but never applied unless the user explicitly accepts them. Email validation
 * and all-or-nothing import remain in recordImport.ts/the server; phone values that cannot be parsed
 * as a valid E.164 number are kept as entered.
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';
import type { CountryCode } from 'libphonenumber-js';
import type { ImportKind, ImportRow } from './recordImport';
import { getIsoCountry } from './isoCountryReference';
import { isEmailShape } from './textShape';
import { isPhoneText } from './textShape';
import { importWords } from '../locales/areas/import-words';

export interface ContactImportCleanupWarning {
  readonly row: number;
  readonly field: 'Email' | 'Phone';
  readonly original: string;
  readonly normalized?: string;
  readonly message: string;
}

export interface ContactImportCleanupResult {
  /** Import rows, unchanged by default; accepted suggestions are applied only for this call. */
  readonly rows: ImportRow[];
  readonly warnings: ContactImportCleanupWarning[];
  /** Number of accepted email suggestions actually applied. */
  readonly normalizedEmails: number;
  /** Number of accepted phone suggestions actually applied. */
  readonly normalizedPhones: number;
}

export interface ContactImportCleanupOptions {
  /** Apply safe email trim/lowercase suggestions after the user explicitly opts in. */
  acceptEmailSuggestions?: boolean;
  /** Apply safe E.164 phone suggestions after the user explicitly opts in. */
  acceptPhoneSuggestions?: boolean;
}

const PHONE_EXTENSION = /(?:\bext(?:ension)?\.?|x|#)\s*\d+\s*$/i;
const E164 = /^\+[1-9]\d{1,14}$/;

/**
 * Generate contact cleanup suggestions without changing source rows unless accepted in `options`.
 * `defaultCountry` is an explicit user choice used only for national-format numbers; no region is
 * inferred from the workspace.
 */
export function cleanupContactImportRows(
  kind: ImportKind,
  rows: readonly ImportRow[],
  defaultCountry?: string | null,
  options: ContactImportCleanupOptions = {},
): ContactImportCleanupResult {
  if (kind !== 'customers' && kind !== 'vendors') {
    return { rows: rows.map(row => ({ ...row })), warnings: [], normalizedEmails: 0, normalizedPhones: 0 };
  }
  const country = getIsoCountry(defaultCountry)?.alpha2 as CountryCode | undefined;
  const warnings: ContactImportCleanupWarning[] = [];
  let normalizedEmails = 0;
  let normalizedPhones = 0;
  const cleaned = rows.map((row, index) => {
    const next = { ...row };
    const email = String(row.email ?? '');
    if (email.trim()) {
      const candidate = email.trim().toLowerCase();
      if (isEmailShape(email.trim()) && email.trim().length <= 200) {
        if (candidate !== email) {
          if (options.acceptEmailSuggestions) {
            next.email = candidate;
            normalizedEmails += 1;
          }
          warnings.push({
            row: index + 2,
            field: 'Email',
            original: email,
            normalized: candidate,
            message: importWords.t('contactImportCleanup.suggestedTrimLowercaseEmailOwnership'),
          });
        }
      } else {
        warnings.push({
          row: index + 2,
          field: 'Email',
          original: email,
          message: importWords.t('contactImportCleanup.noSafeCleanupSuggestionExisting'),
        });
      }
    }

    const phone = String(row.phone ?? '');
    const trimmedPhone = phone.trim();
    if (trimmedPhone) {
      if (!isPhoneText(trimmedPhone)) {
        warnings.push({ row: index + 2, field: 'Phone', original: phone, message: importWords.t('contactImportCleanup.couldNotParseAsOne') });
      } else if (PHONE_EXTENSION.test(trimmedPhone)) {
        warnings.push({ row: index + 2, field: 'Phone', original: phone, message: importWords.t('contactImportCleanup.extensionPresentWillBeKept') });
      } else if (!trimmedPhone.startsWith('+') && !country) {
        warnings.push({ row: index + 2, field: 'Phone', original: phone, message: importWords.t('contactImportCleanup.chooseCountryParseLocalNumber') });
      } else {
        try {
          const parsed = parsePhoneNumberFromString(trimmedPhone, country);
          const normalized = parsed?.number;
          if (parsed?.isValid() && normalized && E164.test(normalized)) {
            if (normalized !== phone) {
              if (options.acceptPhoneSuggestions) {
                next.phone = normalized;
                normalizedPhones += 1;
              }
              warnings.push({
                row: index + 2,
                field: 'Phone',
                original: phone,
                normalized,
                message: importWords.t('contactImportCleanup.suggestedE164FormatDoes'),
              });
            }
          } else {
            warnings.push({ row: index + 2, field: 'Phone', original: phone, message: importWords.t('contactImportCleanup.couldNotValidateSafeE') });
          }
        } catch {
          warnings.push({ row: index + 2, field: 'Phone', original: phone, message: importWords.t('contactImportCleanup.couldNotParseNumberWill') });
        }
      }
    }
    return next;
  });
  return { rows: cleaned, warnings, normalizedEmails, normalizedPhones };
}

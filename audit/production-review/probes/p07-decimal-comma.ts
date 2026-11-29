// P-07-1: TruthEngine.parseAmountToCents (src/modules/integrity/TruthEngine.ts) deletes every comma before parsing.
// The app offers decimal-comma money locales (MONEY_LOCALES: de-DE, fr-FR, es-ES, it-IT, nl-NL, de-CH) and the other
// parser, moneyFormat.parseAmountToCents, reads "12,50" as 12.50 (AF-011). Free-text amount fields that use TruthEngine:
// CashMovementDialog (inputMode=decimal), CreditActionDialog, BankLineActionDialog, TransferModal, OpeningBalancesSetup,
// ReconciliationWizard (statement balance). Run: npx tsx audit/production-review/probes/p07-decimal-comma.ts
import { TruthEngine } from '../../../src/modules/integrity/TruthEngine';
import { parseAmountToCents } from '../../../src/lib/moneyFormat';
for (const typed of ['12,50', '1.234,56', '1 234,56', '0,99', '12.50']) {
  let te: string; try { te = String(TruthEngine.parseAmountToCents(typed, 'EUR')); } catch (e) { te = `throws (${(e as Error).message})`; }
  let mf: string; try { mf = String(parseAmountToCents(typed, { currency: 'EUR', locale: 'de-DE' })); } catch (e) { mf = `throws (${(e as Error).message})`; }
  console.log(`typed ${JSON.stringify(typed).padEnd(12)} TruthEngine (cash movement, credit, bank line, transfer): ${te.padEnd(10)} moneyFormat (de-DE): ${mf}`);
}

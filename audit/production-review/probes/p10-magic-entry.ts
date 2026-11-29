// P-10-1: Quick entry ("Magic entry", components/ledger/MagicEntry.tsx, opened from CommandPortal). It parses without the
// books' currency (lines 89, 99: parseNaturalLanguageEntry(text)), shows the amount as (minor / 100).toFixed(2) and reads an
// edit back as Math.round(parseFloat(text) * 100) (226-227), then posts with currency = the books' (162).
// Run: npx tsx audit/production-review/probes/p10-magic-entry.ts
import { parseNaturalLanguageEntry } from '../../../src/lib/algorithms/nl-parser';
const text = 'Paid 5000 for lunch with client';
const asMagicEntry = parseNaturalLanguageEntry(text).amountCents;            // MagicEntry.tsx:89/99
const asCommandPalette = parseNaturalLanguageEntry(text, 'JPY').amountCents; // CommandPalette.tsx:70
console.log(`JPY books, typed "${text}" (¥5,000):`);
console.log(`  CommandPalette parse: ${asCommandPalette} minor units = ¥${asCommandPalette.toLocaleString('en-US')}`);
console.log(`  MagicEntry parse:     ${asMagicEntry} minor units = ¥${asMagicEntry.toLocaleString('en-US')} -> posted with currency JPY`);
const shown = (5000 / 100).toFixed(2); const back = Math.round(Number.parseFloat(shown) * 100);
console.log(`  edit box for a correct ¥5,000 (5000 minor): shows "${shown}"; typing 5000 over it saves ${Math.round(Number.parseFloat('5000') * 100)} minor (¥${(500000).toLocaleString('en-US')}); leaving it saves ${back}`);
const kwd = parseNaturalLanguageEntry('Paid 1.250 for taxi').amountCents;
console.log(`KWD books, typed "Paid 1.250 for taxi" (KWD 1.250 = 1250 fils): MagicEntry parse ${kwd} fils (KWD ${(kwd / 1000).toFixed(3)})`);

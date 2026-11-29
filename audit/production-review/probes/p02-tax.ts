import { certificateAcceptance } from '../../../src/lib/tax/usExemptionCertificates';
import { nexusWatch } from '../../../src/lib/tax/usNexus';
import { checkVatNumber } from '../../../src/lib/tax/vatNumberFormat';
import { suggestedWithholdingRate } from '../../../src/lib/tax/ilWithholdingDefaults';
console.log('SST', ['GA','UT','LA','MS','TN'].map(s => s + '=' + certificateAcceptance(s)).join(' '));
for (const st of ['WY','LA','ME','AK']) { const r = nexusWatch({ state: st, salesCents: 5_000_000, orders: 250 }, '2026-11-22'); console.log('nexus', st, 'crossed=' + r?.crossed, 'tx=' + r?.transactions); }
console.log('VAT FR key AT', JSON.stringify(checkVatNumber('AT123456789', 'FR')));
console.log('VAT GB branch', JSON.stringify(checkVatNumber('GB123456789001', 'GB')));
console.log('WHT 2025', JSON.stringify(suggestedWithholdingRate({ paymentType: 'services-or-assets', residence: 'israel', date: '2025-06-01' })?.ratePercent));
import { caFilingBandFor } from '../../../src/lib/tax/caFilingCalendar';
import { resolveSellerProfile } from '../../../src/lib/tax/profile';
const qst = caFilingBandFor('QST', 130_000_000);
console.log('QST $1.3M', qst?.frequency, '|', qst?.due);
console.log('QST $1.0M due', caFilingBandFor('QST', 100_000_000)?.due);
const seller = resolveSellerProfile({ books: { place: { country: 'US', state: 'CA', city: 'Los Angeles', postalCode: '90012' } }, labels: { 'branch:tx': { place: { country: 'US', state: 'TX' } } } }, { branch: 'tx' }, ['branch']);
console.log('profile merge', JSON.stringify(seller.place));

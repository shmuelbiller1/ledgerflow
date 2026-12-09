/**
 * Current ISO 4217 List One reference, compiled from SIX Group's official list
 * (retrieved 2026-10-23). The 2024-06-25 published currency-codes dataset is used as the
 * baseline with the official List One changes applied: XCG (532), XAD (396) and ZWG (924) included;
 * ANG and BGN omitted because they are now historical. This static table has no runtime data
 * dependency. Currency symbols are display data from currency-symbol-map@5.1.0; symbols are
 * not defined by ISO 4217 and can vary by locale. A null symbol means display the code instead.
 * Codes with an ISO minor-unit value of N.A. use null; they are not zero-decimal currencies.
 */
export interface IsoCurrencyReference {
  readonly code: string;
  /** Three-digit ISO 4217 numeric code, kept as text to preserve leading zeroes. */
  readonly numeric: string;
  readonly name: string;
  /** ISO 4217 minor-unit digits; null means the standard says N.A. */
  readonly minorUnitDigits: number | null;
  /** Informational display symbol when one is available; null means use the alphabetic code. */
  readonly symbol: string | null;
}

export const ISO_CURRENCY_REFERENCE_AS_OF = '2026-10-23';
export const ISO_CURRENCY_REFERENCE_SOURCE = 'SIX Group ISO 4217 List One';

// Pipe-delimited static rows avoid repeated tuple syntax in every bundle. Empty digits/symbol
// mean null; numeric codes remain strings so leading zeroes are preserved.
export const ISO_CURRENCY_REFERENCE: readonly IsoCurrencyReference[] = `AED|784|UAE Dirham|2|د.إ
AFN|971|Afghani|2|؋
ALL|008|Lek|2|L
AMD|051|Armenian Dram|2|֏
AOA|973|Kwanza|2|Kz
ARS|032|Argentine Peso|2|$
AUD|036|Australian Dollar|2|$
AWG|533|Aruban Florin|2|ƒ
AZN|944|Azerbaijan Manat|2|₼
BAM|977|Convertible Mark|2|KM
BBD|052|Barbados Dollar|2|$
BDT|050|Taka|2|৳
BHD|048|Bahraini Dinar|3|.د.ب
BIF|108|Burundi Franc|0|FBu
BMD|060|Bermudian Dollar|2|$
BND|096|Brunei Dollar|2|$
BOB|068|Boliviano|2|$b
BOV|984|Mvdol|2|
BRL|986|Brazilian Real|2|R$
BSD|044|Bahamian Dollar|2|$
BTN|064|Ngultrum|2|Nu.
BWP|072|Pula|2|P
BYN|933|Belarusian Ruble|2|Br
BZD|084|Belize Dollar|2|BZ$
CAD|124|Canadian Dollar|2|$
CDF|976|Congolese Franc|2|FC
CHE|947|WIR Euro|2|
CHF|756|Swiss Franc|2|
CHW|948|WIR Franc|2|
CLF|990|Unidad de Fomento|4|
CLP|152|Chilean Peso|0|$
CNY|156|Yuan Renminbi|2|¥
COP|170|Colombian Peso|2|$
COU|970|Unidad de Valor Real|2|
CRC|188|Costa Rican Colon|2|₡
CUC|931|Peso Convertible|2|$
CUP|192|Cuban Peso|2|₱
CVE|132|Cabo Verde Escudo|2|$
CZK|203|Czech Koruna|2|Kč
DJF|262|Djibouti Franc|0|Fdj
DKK|208|Danish Krone|2|kr
DOP|214|Dominican Peso|2|RD$
DZD|012|Algerian Dinar|2|دج
EGP|818|Egyptian Pound|2|£
ERN|232|Nakfa|2|Nfk
ETB|230|Ethiopian Birr|2|Br
EUR|978|Euro|2|€
FJD|242|Fiji Dollar|2|$
FKP|238|Falkland Islands Pound|2|£
GBP|826|Pound Sterling|2|£
GEL|981|Lari|2|₾
GHS|936|Ghana Cedi|2|GH₵
GIP|292|Gibraltar Pound|2|£
GMD|270|Dalasi|2|D
GNF|324|Guinean Franc|0|FG
GTQ|320|Quetzal|2|Q
GYD|328|Guyana Dollar|2|$
HKD|344|Hong Kong Dollar|2|$
HNL|340|Lempira|2|L
HTG|332|Gourde|2|G
HUF|348|Forint|2|Ft
IDR|360|Rupiah|2|Rp
ILS|376|New Israeli Sheqel|2|₪
INR|356|Indian Rupee|2|₹
IQD|368|Iraqi Dinar|3|ع.د
IRR|364|Iranian Rial|2|﷼
ISK|352|Iceland Krona|0|kr
JMD|388|Jamaican Dollar|2|J$
JOD|400|Jordanian Dinar|3|JD
JPY|392|Yen|0|¥
KES|404|Kenyan Shilling|2|KSh
KGS|417|Som|2|лв
KHR|116|Riel|2|៛
KMF|174|Comorian Franc |0|CF
KPW|408|North Korean Won|2|₩
KRW|410|Won|0|₩
KWD|414|Kuwaiti Dinar|3|KD
KYD|136|Cayman Islands Dollar|2|$
KZT|398|Tenge|2|₸
LAK|418|Lao Kip|2|₭
LBP|422|Lebanese Pound|2|£
LKR|144|Sri Lanka Rupee|2|₨
LRD|430|Liberian Dollar|2|$
LSL|426|Loti|2|M
LYD|434|Libyan Dinar|3|LD
MAD|504|Moroccan Dirham|2|
MDL|498|Moldovan Leu|2|lei
MGA|969|Malagasy Ariary|2|Ar
MKD|807|Denar|2|ден
MMK|104|Kyat|2|K
MNT|496|Tugrik|2|₮
MOP|446|Pataca|2|MOP$
MRU|929|Ouguiya|2|UM
MUR|480|Mauritius Rupee|2|₨
MVR|462|Rufiyaa|2|Rf
MWK|454|Malawi Kwacha|2|MK
MXN|484|Mexican Peso|2|$
MXV|979|Mexican Unidad de Inversion (UDI)|2|
MYR|458|Malaysian Ringgit|2|RM
MZN|943|Mozambique Metical|2|MT
NAD|516|Namibia Dollar|2|$
NGN|566|Naira|2|₦
NIO|558|Cordoba Oro|2|C$
NOK|578|Norwegian Krone|2|kr
NPR|524|Nepalese Rupee|2|₨
NZD|554|New Zealand Dollar|2|$
OMR|512|Rial Omani|3|﷼
PAB|590|Balboa|2|B/.
PEN|604|Sol|2|S/.
PGK|598|Kina|2|K
PHP|608|Philippine Peso|2|₱
PKR|586|Pakistan Rupee|2|₨
PLN|985|Zloty|2|zł
PYG|600|Guarani|0|Gs
QAR|634|Qatari Rial|2|﷼
RON|946|Romanian Leu|2|lei
RSD|941|Serbian Dinar|2|Дин.
RUB|643|Russian Ruble|2|₽
RWF|646|Rwanda Franc|0|R₣
SAR|682|Saudi Riyal|2|﷼
SBD|090|Solomon Islands Dollar|2|$
SCR|690|Seychelles Rupee|2|₨
SDG|938|Sudanese Pound|2|ج.س.
SEK|752|Swedish Krona|2|kr
SGD|702|Singapore Dollar|2|S$
SHP|654|Saint Helena Pound|2|£
SLE|925|Leone|2|
SOS|706|Somali Shilling|2|S
SRD|968|Surinam Dollar|2|$
SSP|728|South Sudanese Pound|2|£
STN|930|Dobra|2|Db
SVC|222|El Salvador Colon|2|$
SYP|760|Syrian Pound|2|£
SZL|748|Lilangeni|2|E
THB|764|Baht|2|฿
TJS|972|Somoni|2|SM
TMT|934|Turkmenistan New Manat|2|T
TND|788|Tunisian Dinar|3|د.ت
TOP|776|Pa’anga|2|T$
TRY|949|Turkish Lira|2|₺
TTD|780|Trinidad and Tobago Dollar|2|TT$
TWD|901|New Taiwan Dollar|2|NT$
TZS|834|Tanzanian Shilling|2|TSh
UAH|980|Hryvnia|2|₴
UGX|800|Uganda Shilling|0|USh
USD|840|US Dollar|2|$
USN|997|US Dollar (Next day)|2|
UYI|940|Uruguay Peso en Unidades Indexadas (UI)|0|
UYU|858|Peso Uruguayo|2|$U
UYW|927|Unidad Previsional|4|
UZS|860|Uzbekistan Sum|2|лв
VED|926|Bolívar Soberano|2|
VES|928|Bolívar Soberano|2|Bs.S
VND|704|Dong|0|₫
VUV|548|Vatu|0|VT
WST|882|Tala|2|WS$
XAD|396|Arab Accounting Dinar|2|
XAF|950|CFA Franc BEAC|0|FCFA
XAG|961|Silver||
XAU|959|Gold||
XBA|955|Bond Markets Unit European Composite Unit (EURCO)||
XBB|956|Bond Markets Unit European Monetary Unit (E.M.U.-6)||
XBC|957|Bond Markets Unit European Unit of Account 9 (E.U.A.-9)||
XBD|958|Bond Markets Unit European Unit of Account 17 (E.U.A.-17)||
XCD|951|East Caribbean Dollar|2|$
XCG|532|Caribbean Guilder|2|
XDR|960|SDR (Special Drawing Right)||
XOF|952|CFA Franc BCEAO|0|CFA
XPD|964|Palladium||
XPF|953|CFP Franc|0|₣
XPT|962|Platinum||
XSU|994|Sucre||Sucre
XTS|963|Codes specifically reserved for testing purposes||
XUA|965|ADB Unit of Account||
XXX|999|The codes assigned for transactions where no currency is involved||
YER|886|Yemeni Rial|2|﷼
ZAR|710|Rand|2|R
ZMW|967|Zambian Kwacha|2|ZK
ZWG|924|Zimbabwe Gold|2|`.split('\n').map(row => {
  const [code, numeric, name, digits, symbol] = row.split('|');
  return { code, numeric, name, minorUnitDigits: digits === '' ? null : Number(digits), symbol: symbol || null };
});

const CURRENCY_BY_CODE = new Map(ISO_CURRENCY_REFERENCE.map(currency => [currency.code, currency]));

export function getIsoCurrency(code: string | null | undefined): IsoCurrencyReference | null {
  return CURRENCY_BY_CODE.get(String(code ?? '').trim().toUpperCase()) ?? null;
}

/** Search by alphabetic code, official currency name or the stored display symbol. */
export function searchIsoCurrencyReference(query: string | null | undefined): IsoCurrencyReference[] {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return [...ISO_CURRENCY_REFERENCE];
  return ISO_CURRENCY_REFERENCE.filter(currency =>
    currency.code.toLowerCase().includes(needle) ||
    currency.name.toLowerCase().includes(needle) ||
    (currency.symbol ?? '').toLowerCase().includes(needle),
  );
}

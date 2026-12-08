/**
 * B-5: small statement files whose record lines were counted by hand (1-based, the header line counted).
 * Each has the same two transactions: Books -$12.30 on 5 Oct 2026, Deposit +$100.05 on 6 Oct 2026 (BAI2 dates
 * both by its group header, 5 Oct).
 */

/** Records start on lines 3 and 9 (blank lines and the split lines counted). */
export const QIF_FILE = [
  '!Type:Bank', //                      1
  '', //                                2
  'D10/05/2026', //                     3  first record
  'T-12.30', //                         4
  'PBooks', //                          5
  '^', //                               6
  '', //                                7
  '', //                                8
  'D10/06/2026', //                     9  second record
  'T100.05', //                        10
  'PDeposit', //                       11
  'SConsulting', //                    12
  '$100.05', //                        13
  '^', //                              14
].join('\n');

/** <STMTTRN> opens on lines 8 and 15. */
export const OFX_FILE = [
  'OFXHEADER:100', //                   1
  'DATA:OFXSGML', //                    2
  'VERSION:102', //                     3
  '', //                                4
  '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>', // 5
  '<CURDEF>USD<BANKACCTFROM><BANKID>000001<ACCTID>000012345</BANKACCTFROM>', // 6
  '<BANKTRANLIST><DTSTART>20261001<DTEND>20261031', // 7
  '<STMTTRN>', //                       8  first transaction
  '<TRNTYPE>DEBIT', //                  9
  '<DTPOSTED>20261005', //             10
  '<TRNAMT>-12.30', //                 11
  '<FITID>statement-1', //             12
  '<NAME>Books', //                    13
  '</STMTTRN>', //                     14
  '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261006<TRNAMT>100.05<FITID>statement-2<NAME>Deposit</STMTTRN>', // 15
  '</BANKTRANLIST><LEDGERBAL><BALAMT>1500.00</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>', // 16
].join('\n');

/** <Ntry> opens on lines 4 and 8. */
export const CAMT_FILE = [
  '<?xml version="1.0" encoding="UTF-8"?>', // 1
  '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>', // 2
  '<Stmt><Id>S-2026-10</Id><Acct><Id><IBAN>DE44500105175407324931</IBAN></Id><Ccy>USD</Ccy></Acct>', // 3
  '<Ntry>', //                          4  first entry
  '<NtryRef>ref-1</NtryRef><Amt Ccy="USD">12.30</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>', // 5
  '<BookgDt><Dt>2026-10-05</Dt></BookgDt><NtryDtls><TxDtls><RmtInf><Ustrd>Books</Ustrd></RmtInf></TxDtls></NtryDtls>', // 6
  '</Ntry>', //                         7
  '<Ntry><NtryRef>ref-2</NtryRef><Amt Ccy="USD">100.05</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-10-06</Dt></BookgDt><NtryDtls><TxDtls><RmtInf><Ustrd>Deposit</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>', // 8
  '</Stmt></BkToCstmrStmt></Document>', // 9
].join('\n');

/**
 * The 16 records are on lines 5 and 6: the second shares line 6 with the 88 continuation of the first.
 * Control totals: account 1,000 + 1,230 + 10,005 = 12,235 cents; records: account 5 (03, 16 with its 88, 16, 49),
 * group 7 (02, the account's 5, 98), file 9 (01, the group's 7, 99).
 */
export const BAI2_FILE = [
  '01,BANK123,COMPANY45,261005,1200,1,80,1,2/', // 1
  '02,COMPANY45,BANK123,1,261005,1200,USD,2/', //  2
  '03,123456789,USD,010,1000,,,/', //              3
  '', //                                           4
  '16,475,1230,0,BANKREF1,REF1,Books/', //        5  first transaction
  '88, and paper/16,195,10005,0,BANKREF2,REF2,Deposit/', // 6  second transaction
  '49,12235,5/', //                                7
  '98,12235,1,7/', //                              8
  '99,12235,1,9/', //                              9
].join('\n');

/** The same text with every line ending changed (`\r\n` or a lone `\r`). */
export const withEndings = (text: string, ending: '\r\n' | '\r') => text.split('\n').join(ending);

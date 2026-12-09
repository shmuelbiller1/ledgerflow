// @generated
import { I as c114 } from '../commandSchemas.generated/lease_capitalize';
import { S, P } from '../commandSchemas.generated/shared';

export const LEASE_COMMAND_MANIFEST = [
P({"name":"lease.capitalize","area":"lease","roles":S.p78,"allowPlatformAdmin":true,"risk":"normal","description":{"sentence":"Capitalise a lease under ASC 842, putting the present value of its payments on the balance sheet as an asset against a liability; do not use it to record the monthly lease payment — that is a bill or a journal entry.","example":{"pvAmountCents":1200000,"rouAssetAccountId":"acc_rou","leaseLiabilityAccountId":"acc_lease","leaseName":"Office 12B","date":"2026-01-01"},"refusals":[{"code":"INVALID_INPUT","when":"The amount is not a positive whole number of cents, or an account or the date is missing.","next":"Send the present value in whole cents, both accounts and a YYYY-MM-DD date."},S.p255,S.p252,S.p262]},inputSchema:c114}),
] as const;

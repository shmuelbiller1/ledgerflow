// @generated
import { I as c112 } from '../commandSchemas.generated/loan_payment';
import { S, P } from '../commandSchemas.generated/shared';

export const LOAN_COMMAND_MANIFEST = [
P({"name":"loan.payment","area":"loan","roles":S.p78,"risk":"normal","description":{"sentence":"Record that one instalment of a loan was paid, against the entry that posted it; do not use it to post the payment, which is a journal entry.","example":{"loanId":"loan_1","installment":3,"date":"2026-11-01","transactionId":"tx_9"},"refusals":[{"code":"CONFLICT","when":"That instalment of this loan is already recorded.","next":"Open the loan and check which instalments are still due."},{"code":"NOT_FOUND","when":"The loan is not in the selected workspace.","next":"Reload the loans and choose one in this workspace."},{"code":"ROLE_REQUIRED","when":"The caller is a viewer.","next":"Ask an owner, accountant or bookkeeper to record the payment."},{"code":"EXTENSION_DISABLED","when":"The Loans module is turned off for this workspace.","next":"Enable Loans in Settings → Modules."}]},inputSchema:c112}),
] as const;

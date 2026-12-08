// @generated
import { I as c43 } from '../commandSchemas.generated/consolidation_verify';
import { S, P } from '../commandSchemas.generated/shared';

export const CONSOLIDATION_COMMAND_MANIFEST = [
P({"name":"consolidation.verify","area":"consolidation","roles":S.p78,"allowPlatformAdmin":true,"risk":"normal","description":{"sentence":"Verify and audit intercompany eliminations and close status across authorized entity books; use it to check the figures, not to post elimination entries or close a period.","example":{"entityWorkspaceIds":["ws_subsidiary"],"asOfDate":"2026-10-31","reportingCurrency":"USD"},"refusals":[{"code":"ROLE_REQUIRED","when":"The caller cannot write in one of the requested books.","next":"Ask for an appropriate role there or leave that book out."},{"code":"WORKSPACE_SCOPE","when":"A scoped key asks for more than its own book.","next":"Use a person with access to all the books."},{"code":"INVALID_INPUT","when":"No entities were supplied or a date or exchange rate is invalid.","next":"Supply the entities and check the date and exchange rates."}]},inputSchema:c43}),
] as const;

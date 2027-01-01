import { UNNAMED_BOOKS_CURRENCY } from '../../lib/currencyMinorUnits';
import { isForbidden } from '../http/serverKit';
import { errorMessage, requestUser } from "../auth/requestUser";
import { apiLogsForWorkspace } from "../http/apiRequestLog";
import { sendError, authorizeWorkspace, authenticate, upload, uploadedFilePath, responseRequestId } from "../http/serverKit";
import type { AuthenticatedRequest, ServerContext } from "../http/serverKit";
import { apiAuthenticate } from "../auth/apiAuthenticate";
import express from "express";
import { assertWorkspaceAccess, getDb } from "../db/firestore";
import fs from "fs";
import { parse as parseCsv } from 'csv-parse/sync';
import crypto from "crypto";
import { parseImportedAmount } from '../../lib/importAmount';
import { civilDateParts } from '../../lib/calendarDate';
import { validateUploadedFile } from "../utils/fileValidation";
import { isWorkspaceNotFoundError } from "../reports/readScope";

/** Routes moved out of server.ts (F-01), registered in the same place and order. */
export function registerLogsUploadRoutes(app: express.Express, ctx: ServerContext): void {
  const { apiLogs } = ctx;
  app.get("/api/v1/logs", apiAuthenticate, async (req: express.Request, res: express.Response) => {
    try {
      const workspaceId = (req.query.workspaceId as string) || requestUser(req).developerWorkspaceId;
      if (!workspaceId) return sendError(res, "Missing workspaceId parameters", 400);

      const authReq = req as AuthenticatedRequest;
      await authorizeWorkspace(authReq, workspaceId);

      // A scoped API key must never receive the global process log.
      const filtered = apiLogsForWorkspace(apiLogs, workspaceId);

      res.json(filtered);
    } catch (err) {
      const message = errorMessage(err);
      if (isWorkspaceNotFoundError(message) || /^(?:Unauthorized: (?:You are not a member of this workspace|API key is scoped strictly to workspace)|Workspace not found\.?$)/i.test(message.trim())) {
        return sendError(res, "Workspace not found", 404);
      }
      if (isForbidden(message)) return sendError(res, "Forbidden workspace access", 403);
      console.error("[Logs] could not be read:", err);
      sendError(res, "Could not read the logs", 500);
    }
  });

  app.post("/api/upload-bank-csv", authenticate, upload.single("file"), async (req: express.Request, res: express.Response) => {
    const authReq = req as AuthenticatedRequest;
    if (!req.file) return sendError(res, "No file uploaded", 400);
    let filePath: string;
    try {
      filePath = uploadedFilePath(req.file);
    } catch {
      return sendError(res, "Invalid upload", 400);
    }

    const validation = await validateUploadedFile(filePath);
    if (!validation.valid) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return sendError(res, validation.error || "Invalid file content", 400);
    }

    try {
      const csvData = fs.readFileSync(filePath, "utf8");
      const records: Array<Record<string, string>> = parseCsv(csvData, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        relax_column_count: true
      });

      if (!records || records.length === 0) {
        fs.unlinkSync(filePath);
        return res.json([]);
      }

      const sampleKeys = Object.keys(records[0] || {});
      
      // Score-based column detector
      const findBestCol = (patterns: RegExp[], excludePatterns: RegExp[] = []): string | undefined => {
        let bestKey: string | undefined;
        let bestScore = -1;
        for (const key of sampleKeys) {
          const lower = key.toLowerCase().trim();
          if (excludePatterns.some(p => p.test(lower))) continue;
          for (let i = 0; i < patterns.length; i++) {
            if (patterns[i].test(lower)) {
              const score = 100 - i * 10;
              if (score > bestScore) {
                bestScore = score;
                bestKey = key;
              }
            }
          }
        }
        return bestKey;
      };

      const dateKey = findBestCol([/^date$/i, /^trans(action)?[_\s]?date$/i, /^posted[_\s]?date$/i, /date/i]);
      const descKey = findBestCol([/^description$/i, /^memo$/i, /^payee$/i, /^narrative$/i, /^details$/i, /desc/i, /name/i]);
      const debitKey = findBestCol([/^debit$/i, /^withdrawal$/i, /^outflow$/i, /^charge$/i, /^debit[_\s]?amount$/i], [/balance/i]);
      const creditKey = findBestCol([/^credit$/i, /^deposit$/i, /^inflow$/i, /^payment$/i, /^credit[_\s]?amount$/i], [/balance/i]);
      const amountKey = findBestCol([/^amount$/i, /^total$/i, /^net$/i, /^sum$/i, /amount/i], [/balance/i, /account[_\s]?num/i, /debit/i, /credit/i]);
      const categoryKey = findBestCol([/^category$/i, /^account[_\s]?category$/i, /^class$/i, /^label$/i, /category/i]);

      const uploadWorkspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : '';
      // Amounts imported into a book must use that book's minor-unit scale (for example JPY has no
      // fractional minor units, while KWD has three). Dates are read as written, so its time zone is
      // not needed here. Keep the historical USD interpretation only for legacy callers that do not
      // provide a workspace; those callers receive parsed data but cannot persist it to a book here.
      let uploadCurrency: string = UNNAMED_BOOKS_CURRENCY;
      if (uploadWorkspaceId) {
        const db = getDb();
        authReq.user = (await assertWorkspaceAccess(db, uploadWorkspaceId, authReq.user)).user;
        const workspace = await db.collection('workspaces').doc(uploadWorkspaceId).get();
        const storedCurrency = workspace.data()?.currency;
        if (typeof storedCurrency === 'string' && storedCurrency.trim()) uploadCurrency = storedCurrency.trim().toUpperCase();
      }

      // PR-033: the date order for `d/m/yyyy`-style dates. `us` (month-first) is the default for
      // backward compatibility. `day` forces day-first. `auto` scans the whole file: a first part
      // above 12 means day-first; a file whose first parts are all ≤ 12 is ambiguous and is refused
      // with 422 rather than guessed.
      const rawDateOrder = typeof req.body?.dateOrder === 'string' ? req.body.dateOrder.toLowerCase() : 'us';
      const dateOrder: 'us' | 'day' | 'auto' = (rawDateOrder === 'day' || rawDateOrder === 'auto') ? rawDateOrder : 'us';

      // For `auto`, pre-scan every date cell to decide the order before parsing any row.
      let resolvedDateOrder: 'us' | 'day' = 'us';
      if (dateOrder === 'auto') {
        const found = detectDateOrder(dateKey ? records.map(r => r[dateKey] || '') : []);
        if (found === 'ambiguous') {
          // every d/m date could be read either way: refuse the whole file, with a code the screen can recognise
          // (#1316 M2) so it asks for the order instead of mistaking this for a row error
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          const requestId = responseRequestId(res);
          return res.status(422).json({
            status: 'error',
            code: 'DATE_ORDER_AMBIGUOUS',
            message: 'Ambiguous date order: every date in this file could be read as month-first or day-first. Pass dateOrder="us" or dateOrder="day" to choose.',
            ...(requestId ? { requestId } : {}),
          });
        }
        // no d/m dates at all (ISO dates don't need an order) reads with `us`, which never comes into play
        resolvedDateOrder = found === 'day' ? 'day' : 'us';
      } else {
        resolvedDateOrder = dateOrder;
      }

      // AUP-30: a date that cannot be read is an error for that row, never today's date
      const normalizeDate = (rawDate: string): string => {
        const s = (rawDate || '').trim();
        if (!s) throw new Error('The date is empty');
        let ymd: string | null = null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) ymd = s;
        const dmyMatch = s.match(/^(\d{1,2})[/|-](\d{1,2})[/|-](\d{2,4})$/);
        if (!ymd && dmyMatch) {
          const [, first, second, yRaw] = dmyMatch;
          const y = yRaw.length === 2 ? (Number.parseInt(yRaw, 10) > 50 ? '19' : '20') + yRaw : yRaw;
          const [a, b] = resolvedDateOrder === 'day' ? [second, first] : [first, second];
          ymd = `${y.padStart(4, '0')}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`;
        }
        // a timestamp keeps the day written in it; YYYY/MM/DD is read as written
        const isoPrefix = !ymd ? /^(\d{4})-(\d{2})-(\d{2})[T ]/.exec(s) || /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s) : null;
        if (isoPrefix) ymd = `${isoPrefix[1]}-${isoPrefix[2].padStart(2, '0')}-${isoPrefix[3].padStart(2, '0')}`;
        if (!ymd) {
          const parsed = new Date(s);
          if (Number.isNaN(parsed.getTime())) throw new Error(`The date "${s.slice(0, 40)}" could not be read`);
          // text such as "Mar 1, 2026" is read as server-local midnight: keep that civil day, never re-zone it
          ymd = `${String(parsed.getFullYear()).padStart(4, '0')}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
        }
        if (!civilDateParts(ymd)) throw new Error(`The date "${s.slice(0, 40)}" is not a real calendar date`);
        return ymd;
      };
      // a filled-in debit or credit cell that is not a number is an error, not zero
      const cellCents = (value: string | undefined): number => (value === undefined || value.trim() === '' ? 0 : parseImportedAmount(value, uploadCurrency));

      const batchId = crypto.randomUUID().split('-')[0];
      const transactions: Array<{ id: string; date: string; description: string; amountCents: number; category?: string }> = [];
      const rejected: Array<{ row: number; reason: string; raw: Record<string, string> }> = [];

      records.forEach((r, idx) => {
        try {
          let amountCents = 0;
          if (debitKey && creditKey && (r[debitKey] !== undefined || r[creditKey] !== undefined)) {
            const deb = cellCents(r[debitKey]);
            const cred = cellCents(r[creditKey]);
            amountCents = cred - deb;
          } else if (amountKey && r[amountKey] !== undefined) {
            amountCents = parseImportedAmount(r[amountKey], uploadCurrency);
          } else {
            throw new Error("No amount column found for row");
          }

          const rawDate = dateKey ? r[dateKey] : '';
          const date = normalizeDate(rawDate);
          const description = (descKey ? r[descKey] : '') || "Bank Transaction";
          const categoryVal = categoryKey ? r[categoryKey] : null;

          transactions.push({
            id: `csv-${batchId}-${idx}`,
            date,
            description: description.trim(),
            amountCents,
            category: categoryVal ? categoryVal.trim() : undefined
          });
        } catch (rowErr) {
          rejected.push({
            row: idx + 1,
            reason: errorMessage(rowErr) || "Invalid row format",
            raw: r
          });
        }
      });

      fs.unlinkSync(filePath);
      // AUP-30: nothing is imported from a file with rows that could not be read; the answer names each one
      if (rejected.length > 0) {
        const listed = rejected.slice(0, 20).map(r => `row ${r.row}: ${r.reason}`).join('; ');
        const message = `${rejected.length} ${rejected.length === 1 ? 'row' : 'rows'} could not be read, so nothing was imported. Fix ${rejected.length === 1 ? 'it' : 'them'} in the file and upload it again (${listed}${rejected.length > 20 ? '; …' : ''}).`;
        return res.status(422).json({ status: 'error', message, rejected: rejected.map(({ row, reason }) => ({ row, reason })) });
      }
      res.json(transactions);
    } catch (error) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      if (/not a member|API key is scoped/i.test(errorMessage(error))) return sendError(res, "Forbidden workspace access", 403);
      sendError(res, "Failed to parse CSV", 500, error);
    }
  });
}

/**
 * PR-033 / #1316 M2: the order of `d/m/yyyy`-style dates, worked out from the file itself.
 * A first part above 12 can only be a day (day-first); a second part above 12 can only be a day (month-first,
 * e.g. 03/14/2026). When both appear, day-first wins, as before, and the month-first rows are then refused by name
 * as unreadable dates. A file whose d/m dates all have both parts at or below 12 is `ambiguous`; one with no d/m
 * dates is `none`.
 */
export function detectDateOrder(cells: readonly string[]): 'day' | 'us' | 'ambiguous' | 'none' {
  const dmy = /^(\d{1,2})[/|-](\d{1,2})[/|-](\d{2,4})$/;
  let sawAny = false;
  let sawMonthFirst = false;
  for (const cell of cells) {
    const m = cell.trim().match(dmy);
    if (!m) continue;
    sawAny = true;
    if (Number.parseInt(m[1], 10) > 12) return 'day';
    if (Number.parseInt(m[2], 10) > 12) sawMonthFirst = true;
  }
  if (sawMonthFirst) return 'us';
  return sawAny ? 'ambiguous' : 'none';
}

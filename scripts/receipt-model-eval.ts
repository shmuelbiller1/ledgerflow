/**
 * Reads the 20 fixture receipts through the app's own reader with a model on an OpenAI-compatible endpoint.
 *
 *   OCR_EVAL_MODELS=gpt-6-luna,hy4-flash npx tsx scripts/receipt-model-eval.ts
 *
 * OCR_EVAL_PARALLEL is how many are read at once (5; 1 for a provider with a low limit). OCR_EVAL_DIR reads other pictures of the same receipts (same file names, .jpg), such as phone photos. A field left empty is
 * counted apart from a wrong one: an empty field is asked of the person, a wrong one may be saved.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { RECEIPT_FIXTURES } from '../src/lib/receiptFixtures';
import { openAiCompatibleClient } from '../src/server/services/openAiCompatibleClient';
import { readDocumentDraft } from '../src/server/services/receiptOcr';

const base = process.env.ASSISTANT_EVAL_BASE_URL || 'https://api.arena.ai/v1', dir = process.env.OCR_EVAL_DIR;
const models = (process.env.OCR_EVAL_MODELS ?? '').split(',').filter(Boolean), repeats = Number(process.env.OCR_EVAL_REPEATS ?? 1), parallel = Number(process.env.OCR_EVAL_PARALLEL ?? 5);
const key = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').sort((a, b) => a.localeCompare(b)).join(' ');
const FIELDS = ['store', 'date', 'total', 'tax', 'currency'] as const;
const all: Record<string, unknown[]> = {};

console.log('| model | ' + FIELDS.map(f => `${f}: right / empty / wrong`).join(' | ') + ' | all five right | no answer | cents, all | seconds, middle / longest |\n|' + '---|'.repeat(FIELDS.length + 5));
await Promise.all(models.map(async setup => {
  const [model, effort] = setup.split(':');
  const tally = Object.fromEntries(FIELDS.map(f => [f, [0, 0, 0]])) as Record<typeof FIELDS[number], number[]>;
  let cents = 0, perfect = 0, silent = 0; const times: number[] = [], rows: unknown[] = [];
  const metered: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)); if (effort) body.reasoning_effort = effort;
    const res = await fetch(url, { ...init, body: JSON.stringify(body) });
    cents += (((await res.clone().json().catch(() => ({}))) as { usage?: { cost?: number } }).usage?.cost ?? 0) * 100;
    return res;
  };
  const jobs = Array.from({ length: repeats }, () => RECEIPT_FIXTURES).flat();
  const work = async () => {
    for (let f = jobs.shift(); f; f = jobs.shift()) {
      const photo = dir && `${dir}/${f.id}.jpg`, path = photo && existsSync(photo) ? photo : `src/tests/fixtures/receipts/${f.id}.png`;
      const began = performance.now();
      let got: Awaited<ReturnType<typeof readDocumentDraft>> | null = null, error = '';
      try {
        got = await readDocumentDraft(openAiCompatibleClient({ baseUrl: base, fetchImpl: metered }), { base64Data: readFileSync(path).toString('base64'), mimeType: path.endsWith('.jpg') ? 'image/jpeg' : 'image/png' }, [], { simple: '', strong: '', ocr: model });
      } catch (e) { silent++; error = e instanceof Error ? e.message : String(e); }
      times.push((performance.now() - began) / 1000);
      const pairs: Record<typeof FIELDS[number], [unknown, unknown]> = {
        store: [key(got?.vendorName) || null, key(f.merchant)], date: [got?.date ?? null, f.dateISO], total: [got?.totalMinor ?? null, f.totalCents],
        tax: [got?.taxMinor ?? null, f.taxCents ?? null], currency: [got?.currency ?? null, f.currency],
      };
      let right = 0;
      for (const field of FIELDS) { const [read, want] = pairs[field], i = read === want || (field === 'tax' && !want && !read) ? 0 : read === null ? 1 : 2; tally[field][i]++; if (!i) right++; }
      if (right === FIELDS.length) perfect++;
      rows.push({ id: f.id, pairs, needsReview: got?.needsReview, error });
    }
  };
  await Promise.all(Array.from({ length: parallel }, work));
  times.sort((a, b) => a - b); all[setup] = rows;
  console.log(`| ${setup} | ${FIELDS.map(f => tally[f].join(' / ')).join(' | ')} | ${perfect} of ${rows.length} | ${silent} | ${cents.toFixed(2)} | ${times[times.length >> 1].toFixed(0)} / ${times.at(-1)!.toFixed(0)} |`);
}));
if (process.env.OCR_EVAL_OUT) writeFileSync(process.env.OCR_EVAL_OUT, JSON.stringify(all, null, 1));

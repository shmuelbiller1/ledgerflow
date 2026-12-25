import type express from 'express';
import { BASE_LANGUAGE, isLanguage, type Language } from '../../locales/config';
import { serverAnswerIn } from '../services/serverAnswers';

/** The language an API request asks for: `?locale=` or `?lang=`. The browser's `Accept-Language` is not read. */
export function requestedApiLanguage(req: express.Request): Language | null {
  for (const value of [req.query?.locale, req.query?.lang]) {
    if (typeof value === 'string' && isLanguage(value) && value !== BASE_LANGUAGE) return value;
  }
  return null;
}

function localized(value: unknown, language: Language): unknown {
  return typeof value === 'string' ? serverAnswerIn(value, language) : value;
}

/** Translates the top-level `message`/`error` strings of an API JSON answer, leaving codes and data as they are. */
export function localizeApiJson(body: unknown, language: Language): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const input = body as Record<string, unknown>;
  if (typeof input.message !== 'string' && typeof input.error !== 'string') return body;
  return {
    ...input,
    ...(typeof input.message === 'string' ? { message: localized(input.message, language) } : {}),
    ...(typeof input.error === 'string' ? { error: localized(input.error, language) } : {}),
  };
}

/** Opt-in Spanish API answers: only a request naming Spanish gets translated refusal/answer text. */
export function localizeApiResponses(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const language = requestedApiLanguage(req);
  if (!language) return next();
  const json = res.json.bind(res);
  res.json = ((body?: unknown) => json(localizeApiJson(body, language))) as express.Response['json'];
  next();
}

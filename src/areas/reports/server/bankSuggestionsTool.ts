/**
 * Tool `bank-line-suggestions`: the waiting bank lines against the open documents of the books,
 * from the same read the bank page runs (`findBankLineMatches`), so a "clear" here means the same
 * thing as on the bank page. Nothing is recorded — this tool only reads.
 */
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { findBankLineMatches } from '../../../server/services/bankLineMatchService';
import type { BankLineMatch, AskReason } from '../../../lib/bankLineMatches';
import type { BooksToolsContext } from './booksTools';
import { textFor } from './booksTools';

export const bankLineSuggestionsInput = z.object({
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type BankLineSuggestionsInput = z.infer<typeof bankLineSuggestionsInput>;

export interface BankSuggestion {
  lineId: string;
  date: string;
  description: string;
  amountCents: number;
  currency: string;
  homeCents: number | null;
  verdict: 'clear' | 'ask';
  reasons: Array<{ key: AskReason; note: string }>;
  documents: Array<{
    kind: 'invoice' | 'bill';
    id: string;
    number?: string;
    partyName?: string;
    amountDueCents: number;
    date: string;
  }>;
}

export interface BankSuggestionsAnswer {
  tool: 'bank-line-suggestions';
  currency: string;
  /** the waiting lines the books already know about (the same count the bank page shows) */
  waiting: number;
  incomplete: boolean;
  suggestions: BankSuggestion[];
  note: string;
}

/** What each reason means, in the asked language; the key is the machine answer. */
const REASON_WORDS: Record<AskReason, { en: string; he: string; es: string }> = {
  severalDocuments: { en: 'More than one open document has the same amount and currency.', he: 'יותר מאשר מסמך פתוח אחד יש באותו סכום ומטבע.', es: 'Hay más de un documento abierto con el mismo importe y moneda.' },
  severalLines: { en: 'More than one waiting line fits the same open document.', he: 'יותר מאשר שורת בנק אחת מתאימה לאותו מסמך פתוח.', es: 'Hay más de una línea de espera que encaja con el mismo documento abierto.' },
  notNamed: { en: 'The bank line does not name the document, its party or its number.', he: 'שורת הבנק לא מזמנת את המסמך, את הצד שלו או את המספר שלו.', es: 'La línea del banco no nombra el documento, su parte ni su número.' },
  namesAnother: { en: 'The line names another party that the document is not with.', he: 'השורה מזמנת צד אחר שאינו המסמך.', es: 'La línea nombra a otra parte que no es la del documento.' },
  alreadyRecorded: { en: 'The same amount is already recorded near the same date.', he: 'הסכום זהה כבר נרשם קרוב לאותו תאריך.', es: 'El mismo importe ya está registrado cerca de la misma fecha.' },
  beforeDocument: { en: 'The line is dated before the document it would pay.', he: 'השורה בתאריך לפני המסמך שהיא תשלם אותו.', es: 'La línea está fechada antes del documento que pagaría.' },
  noRate: { en: 'No day rate for this currency on the day the line moved.', he: 'אין שער יומי למטבע זה ביום שבו השורה עברה.', es: 'No hay tasa diaria para esta moneda el día en que la línea se movió.' },
  rateApart: { en: 'The document’s rate is far apart from the day rate.', he: 'שיעור המסמך שונה מאוד משער היום.', es: 'La tasa del documento está muy alejada de la tasa del día.' },
  ruleSaysOther: { en: 'An approved bank rule records this line somewhere else.', he: 'כלל בנק מאושר רושם את השורה במקום אחר.', es: 'Una regla de banco aprobada registra esta línea en otro lugar.' },
  bankChanged: { en: 'The bank line was changed since it was recorded.', he: 'שורת הבנק שונתה מאז שנרשמה.', es: 'La línea del banco ha cambiado desde que se registró.' },
  stillReading: { en: 'The bank is still sending this history; the line may yet change.', he: 'הבנק עדיין שולח את ההיסטוריה; השורה עדיין עלולה להשתנות.', es: 'El banco aún está enviando este historial; la línea aún puede cambiar.' },
  otherSplit: { en: 'The same amount could also be a share of another document of the same party.', he: 'הסכום זהה יכול גם להיות חלק ממסמך אחר של אותו צד.', es: 'El mismo importe también podría ser una parte de otro documento de la misma parte.' },
  undone: { en: 'The line was recorded alone before and taken back.', he: 'השורה נרשמה לבד קודם ונבטלה.', es: 'La línea se registró sola antes y se deshizo.' },
  notApproved: { en: 'The bill waits for approval that nobody has given.', he: 'החשבונית מחכה לאישור שאיש לא נתן.', es: 'La cuenta pendiente espera una aprobación que nadie ha dado.' },
  tooMany: { en: 'Some rows were not read; "nothing else fits" cannot be said.', he: 'חלק מהשורות לא נקראו; אין לומר ששום דבר אחר לא מתאים.', es: 'Algunas filas no se leyeron; no se puede decir que nada más encaje.' },
};

export async function runBankLineSuggestions(db: Firestore, ctx: BooksToolsContext, input: BankLineSuggestionsInput = {}): Promise<BankSuggestionsAnswer> {
  const { workspaceId } = ctx;
  const { matches, waiting, incomplete } = await findBankLineMatches(db, workspaceId, ctx.workspace);
  const suggestions = matches.map((match: BankLineMatch) => ({
    lineId: match.line.id,
    date: match.line.date,
    description: match.line.description,
    amountCents: match.line.amountCents,
    currency: match.line.currency,
    homeCents: match.homeCents,
    verdict: match.verdict,
    reasons: match.reasons.map(reason => ({ key: reason, note: textFor(REASON_WORDS[reason], input.locale ?? 'en') })),
    documents: match.documents.map(doc => ({
      kind: doc.kind,
      id: doc.id,
      ...(doc.number ? { number: doc.number } : {}),
      ...(doc.partyName ? { partyName: doc.partyName } : {}),
      amountDueCents: doc.dueCents,
      date: doc.date ?? '',
    })),
  }));
  return { tool: 'bank-line-suggestions', currency: ctx.currency, waiting, incomplete, suggestions, note: textFor({ en: 'A “clear” suggestion is the same answer the bank page gives; nothing is recorded.', he: 'המלצה “ברורה” היא אותה תשובה שמציע עמוד הבנק; אף דבר לא נרשם.', es: 'Una sugerencia “clara” es la misma respuesta que da la página del banco; nada se registra.' }, input.locale ?? 'en') } as BankSuggestionsAnswer;
}

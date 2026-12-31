/** Flo's optional `offer_daily_round` tool: the card and the cost are shown before anything runs. */
import type { FunctionDeclaration } from '@google/genai';
import { RESERVED_TURN_CREDITS } from '../../../lib/aiCredits';

const DAILY_ROUND_QUESTION = /\bdaily\s+round\b|\bdaily\s+job\b|\bround\s+now\b|\bnext\s+round\b/i;

/** Shown only when the person asks to run the daily round right now; the card says the price before the round runs. */
export const offerDailyRoundTool: FunctionDeclaration = {
  name: 'offer_daily_round',
  description: `Offer the person the daily round now, without running it. Use this when the person asks to run the daily round right now. It shows a card that says a round run by Flo uses up to ${RESERVED_TURN_CREDITS} AI credits and has a button the person presses to run it. Never say the round ran or is running yet. Tell the person the cost shown on the card and that they must press the button to run it.`,
  parametersJsonSchema: { type: 'object', properties: {}, additionalProperties: false },
};

export function dailyRoundToolSet(
  baseTools: FunctionDeclaration[],
  input: { question: string; recent?: ReadonlyArray<{ text: string }>; worldScope: boolean; isWriter: boolean },
): { offered: boolean; tools: FunctionDeclaration[] } {
  const offered = !input.worldScope && input.isWriter
    && DAILY_ROUND_QUESTION.test(`${input.question}\n${(input.recent ?? []).map(message => message.text).join('\n')}`);
  return { offered, tools: offered ? [...baseTools.slice(0, 24), offerDailyRoundTool] : baseTools };
}

export const dailyRoundOfferUnavailable = 'The daily round can only be offered to a person who can change these books.';
export const dailyRoundOfferResult = {
  offered: true, costCredits: RESERVED_TURN_CREDITS, ran: false,
  note: `A round run by Flo uses up to ${RESERVED_TURN_CREDITS} AI credits. Nothing has run yet. Tell the person the cost shown on the card and that they must press the Run now button to run it.`,
};
export const dailyRoundOfferReply = { costCredits: RESERVED_TURN_CREDITS };

/**
 * The farmer's two requests, as a conversation the assistant can actually finish.
 *
 * The shop's contract is explicit: a request is created by one call, with no
 * idempotency key, and the shop answers it later as a chat message. A model given
 * that freedom will happily send twice, or send a total the farmer never said. So
 * the request half of the assistant is not the model at all — it is this small,
 * legible machine:
 *
 *   sentence → what kind of request → what is still missing → read it back →
 *   "yes" → one call
 *
 * The wording stays the farmer's: the note and the purpose are his own sentence,
 * and the card in the shop's thread shows them verbatim. This module never
 * invents a price, a total or a time.
 *
 * Both languages are matched, including Roman Urdu, because that is how a farmer
 * types. Detection is deliberately narrow: "how much urea should I order" is a
 * question, not a request, and it must reach the model instead of opening a
 * request flow.
 */

export type RequestKind = 'credit' | 'visit';

export type RequestDraft = {
  kind: RequestKind;
  /** The total the farmer named, in rupees. `null` until he says one. */
  amount: number | null;
  /** The farmer's own words, carried into the shop's note. */
  note: string;
  /** What the visit is for, in the farmer's own words. */
  purpose: string;
  /** The time the farmer asked for, in his own words ("tomorrow morning"). */
  window: string | null;
  /** Which field the next sentence is expected to fill. */
  awaiting: 'amount' | 'purpose' | null;
};

const VISIT = new RegExp(
  [
    String.raw`(request|book|schedule|arrange|send)\b.{0,40}\b(visit|someone|a person|a man|inspector)`,
    String.raw`\bvisit\b.{0,30}\b(my|the)\b.{0,20}\b(farm|field|crop|land)`,
    String.raw`\b(inspect|inspection)\b.{0,30}\b(farm|field|crop)`,
    String.raw`دورہ`,
    String.raw`معائنہ`,
    String.raw`دیکھنے\s*(آ|بھیج)`,
  ].join('|'),
  'i',
);

const CREDIT = new RegExp(
  [
    String.raw`\b(i|we)\b.{0,20}\b(want|need|would like)\b.{0,20}\b(to order|to buy|credit|udhaar|udhar)`,
    String.raw`\b(order|buy|purchase|get)\b.{0,40}\b(for me|from (the )?shop|on credit|now)`,
    String.raw`\bcredit\b.{0,20}\b(chahiye|chahiyay|chaiye|please)`,
    String.raw`\b(book|place)\b.{0,20}\border\b`,
    String.raw`(ادھار|خرید|منگوا|آرڈر)`,
  ].join('|'),
  'i',
);

/* `\b` cannot be used after Urdu letters: they are not word characters, so a
   boundary never exists there and "ہاں بھیج دیں" was read as not-an-answer. The
   Latin half keeps the boundary, because "not working" must not read as "no". */
const YES =
  /^\s*(?:yes|yeah|yep|ok|okay|sure|send it|send|haan|han|ji|jee|theek)(?=[\s,.!]|$)|^\s*(?:ٹھیک|جی|ہاں|بھیج)/i;
const NO = /^\s*(?:no|not now|cancel|stop|nahi|nai)(?=[\s,.!]|$)|^\s*(?:نہیں|نہ|منسوخ|رک)/i;

/** Which request the sentence is asking for, if any. */
export function detectKind(text: string): RequestKind | null {
  if (VISIT.test(text)) return 'visit';
  if (CREDIT.test(text)) return 'credit';
  return null;
}

/** Does this sentence agree, disagree, or neither? */
export function answerOf(text: string): 'yes' | 'no' | null {
  if (YES.test(text)) return 'yes';
  if (NO.test(text)) return 'no';
  return null;
}

/** Numbers as a farmer writes them: 25000, 25,000, 25k, 2 lakh, 5 ہزار. */
export function amountIn(text: string): number | null {
  const pattern = /(\d[\d,]*(?:\.\d+)?)\s*(k|lakh|lac|hazar|hazaar|thousand|ہزار|لاکھ)?/gi;
  let best: number | null = null;
  for (const match of text.matchAll(pattern)) {
    const raw = Number((match[1] ?? '').replace(/,/g, ''));
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const unit = (match[2] ?? '').toLowerCase();
    const value =
      unit === 'k' || unit === 'thousand' || unit === 'hazar' || unit === 'hazaar' || unit === 'ہزار'
        ? raw * 1000
        : unit === 'lakh' || unit === 'lac' || unit === 'لاکھ'
          ? raw * 100000
          : raw;
    if (best === null || value > best) best = value;
  }
  return best;
}

/** The time phrase, when the farmer gave one ("tomorrow morning", "کل صبح"). */
export function windowIn(text: string): string | null {
  const match = text.match(
    /(tomorrow[^.,;?]*|today[^.,;?]*|this (?:morning|afternoon|evening)[^.,;?]*|next week[^.,;?]*|کل[^.,;?]*|آج[^.,;?]*|اگلے ہفتے[^.,;?]*)/i,
  );
  return match?.[1] ? match[1].trim() : null;
}

/** A draft from the sentence that opened the request. */
export function draftFromText(text: string, kind: RequestKind): RequestDraft {
  const sentence = text.trim();
  if (kind === 'credit') {
    return {
      kind,
      amount: amountIn(sentence),
      note: sentence,
      purpose: '',
      window: null,
      awaiting: amountIn(sentence) === null ? 'amount' : null,
    };
  }
  return {
    kind,
    amount: null,
    note: sentence,
    purpose: sentence,
    window: windowIn(sentence),
    awaiting: sentence.length === 0 ? 'purpose' : null,
  };
}

/**
 * The sentence that answers the question the assistant just asked.
 *
 * "How much?" is answered with "25000" or "پچیس ہزار" — the second one is not a
 * digit and stays the farmer's words in the note; only the number is read from it
 * when the text has one.
 */
export function fillSlot(draft: RequestDraft, text: string): RequestDraft {
  const answer = text.trim();
  if (draft.awaiting === 'amount') {
    const amount = amountIn(answer);
    return {
      ...draft,
      amount,
      note: draft.note.length > 0 ? draft.note : answer,
      awaiting: amount === null ? 'amount' : null,
    };
  }
  if (draft.awaiting === 'purpose') {
    return { ...draft, purpose: answer, note: answer, awaiting: answer.length === 0 ? 'purpose' : null };
  }
  return draft;
}

/** Everything the one call needs is present. */
export function isReady(draft: RequestDraft): boolean {
  if (draft.kind === 'credit') return draft.amount !== null && draft.amount > 0;
  return draft.purpose.trim().length > 0;
}

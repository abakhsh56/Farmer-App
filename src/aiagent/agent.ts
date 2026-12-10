/**
 * What the assistant does with a farmer's sentence.
 *
 * The PRD draws a hard line: AI may explain and converse, but canonical weather,
 * prices, dealer verification and stock come from system sources. A general
 * model answering "what is the weather like today?" is the failure case, not the
 * feature. So a question is first routed:
 *
 *   weather  → the same weather service the Home card reads
 *   dealers  → the same dealer search the Shop tab runs, with the radius parsed
 *              out of the sentence ("within 10 km")
 *   market   → the same market provider the mandi screen uses
 *   anything else → the knowledge-grounded assistant, which has its own
 *              agriculture gate, confidence, citations and escalation
 *
 * Two consequences worth stating, because they are the reason this file is not
 * just a prompt:
 *
 *  · The assistant cannot invent a temperature or a price, because it never holds
 *    one — the reply carries the provider's own reading, its observation time and
 *    its source label, and the screen prints them.
 *  · An empty result is a real answer. "No shop within 10 km has listed this" is
 *    what the dealer service said, and saying it is better than a model guessing
 *    that somewhere nearby probably has stock.
 *
 * Routing is deliberately keyword-based and small. It is not a language model
 * pretending to be a router: a wrong route here means the farmer is shown a
 * correct answer to a slightly different question, and keeping the rules legible
 * is what makes that inspectable.
 */

import type {
  AiAnswer,
  AiAppData,
  AiContext,
  AiScanResult,
  DealerSummary,
  MarketRate,
  Sourced,
  WeatherNow,
} from '@/services/types';

/** Everything the router is allowed to read. */
export type AgentDeps = {
  ask: (question: string, context: AiContext) => Promise<AiAnswer>;
  diagnose: (imageRef: string, context: AiContext) => Promise<AiScanResult>;
  weather: () => Promise<Sourced<WeatherNow>>;
  dealers: (radiusKm: number) => Promise<Sourced<DealerSummary[]>>;
  market: () => Promise<Sourced<MarketRate[]>>;
  /** The radius in play, used when the farmer did not name one. */
  radiusKm: number;
  /** The farmer's language, passed to the knowledge assistant. */
  language: string;
  cropCode?: string;
  /** Recent turns, so "what about after that?" has something to refer to. */
  history?: Array<{ role: 'farmer' | 'assistant'; text: string }>;
  /**
   * The live readings the screens are showing right now.
   *
   * The assistant is not a router: weather, prices, shops and advisories travel
   * with every question so the model can answer any wording from the same data.
   * Optional because a caller without services (a test, a photo diagnosis) has
   * nothing to attach.
   */
  appData?: (question: string) => Promise<AiAppData | undefined>;
};

export type AgentReply =
  | { kind: 'weather'; reading: Sourced<WeatherNow> }
  /*
   * `failed` is what keeps a broken service from reading as an empty one. A
   * provider that could not be reached returns no rows, and "no shop within
   * 10 km has that" and "the shop list could not be loaded" are different
   * statements — the second one is true, and the farmer can act on it.
   */
  | {
      kind: 'dealers';
      radiusKm: number;
      dealers: DealerSummary[];
      source: string;
      observedAt: number;
      failed: boolean;
    }
  | { kind: 'market'; rates: MarketRate[]; source: string; observedAt: number; failed: boolean }
  | { kind: 'answer'; answer: AiAnswer }
  | { kind: 'scan'; result: AiScanResult }
  /** `signInRequired` is set when the gateway refused for want of a session. */
  | { kind: 'failed'; message: string; signInRequired?: boolean };

/*
 * Latin-script Urdu is how a farmer actually types: "aaj mausam kaisa hai" is
 * a weather question, and routing only the Urdu script for mausam sent it to
 * the general assistant instead of the weather service. The transliterations
 * are kept here for the same reason the Urdu ones are — the sentence decides
 * the source, not the keyboard layout.
 */
/**
 * One conversation, one model.
 *
 * The keyword router that used to live here is gone on purpose. It sent any
 * sentence containing "rain" to the weather card and anything it did not
 * recognise to "not covered", so a real question like "barish ke baad bimari
 * kyun lagti hai" was answered with today's temperature and "thrips q lagti h"
 * was refused. The farmer's wording is not a schema.
 *
 * Every message now goes to our own gateway. The live readings the screens hold
 * are attached to the question, so the model can answer any wording from the
 * same data — and this app still owns the data, the prompt and the key.
 */
/**
 * The one failure a farmer can fix in two taps.
 *
 * Exported so a screen can produce it without a round trip. A guest's photo used
 * to travel to the gateway, be refused, and come back as "That could not be
 * answered / Sign in to use the assistant." — a status message instead of the
 * sign-in card that carries the button.
 */
export const SIGN_IN_FAILURE = {
  kind: 'failed',
  message: 'Sign in to use the assistant.',
  signInRequired: true,
} satisfies AgentReply;

/** Any thrown failure, as the `failed` reply the screen renders. */
function failedReply(failure: unknown): AgentReply {
  return {
    kind: 'failed',
    message: failure instanceof Error ? failure.message : 'The service could not be reached.',
    ...(signInRequired(failure) ? { signInRequired: true } : {}),
  };
}

export async function respond(question: string, deps: AgentDeps): Promise<AgentReply> {
  try {
    /* A failed reading must not fail the conversation: the model is told what is
       missing and answers around it, which is better than a broken assistant.

       The sentence is passed too, because one reading depends on it: which
       products the shops near this farmer have listed that match what they asked.
       Attaching every shelf to every question would bury the answer; searching
       with the farmer's own words is what makes "urea kahan milega" answerable. */
    const appData = deps.appData ? await deps.appData(question) : undefined;
    const answer = await deps.ask(question, {
      ...(deps.cropCode ? { cropCode: deps.cropCode } : {}),
      ...(deps.history && deps.history.length > 0 ? { history: deps.history } : {}),
      ...(appData ? { appData } : {}),
      language: deps.language,
    });
    return { kind: 'answer', answer };
  } catch (failure) {
    return failedReply(failure);
  }
}

/**
 * Was this failure "you are not signed in" rather than "the service is down"?
 *
 * Read from the error's own `reason` instead of importing the provider's class,
 * so the conversation does not depend on which transport produced the failure.
 */
function signInRequired(failure: unknown): boolean {
  return (
    typeof failure === 'object' &&
    failure !== null &&
    (failure as { reason?: unknown }).reason === 'sign_in_required'
  );
}

/** A photo sent to the assistant is a diagnosis, not a chat turn. */
export async function diagnosePhoto(
  imageRef: string,
  deps: AgentDeps,
): Promise<AgentReply> {
  try {
    const result = await deps.diagnose(imageRef, {
      ...(deps.cropCode ? { cropCode: deps.cropCode } : {}),
      language: deps.language,
    });
    return { kind: 'scan', result };
  } catch (failure) {
    /*
     * The same mapping as a question, because it is the same gateway: a photo
     * used to lose `signInRequired` here, and a refused guest was told "That
     * could not be answered" with a 401 sentence under it instead of being
     * offered the sign-in button.
     */
    return failedReply(failure);
  }
}

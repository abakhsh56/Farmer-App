import { describe, expect, it } from 'vitest';
import { diagnosePhoto, respond, type AgentDeps } from './agent';
import type { AiAnswer, AiAppData, AiContext, Sourced } from '@/services/types';

/**
 * The conversation contract, after the keyword router was removed.
 *
 * The old tests asserted which service a sentence was routed to. That router is
 * exactly what made the assistant feel broken: any wording it did not recognise
 * became "not covered", and a farming question containing "rain" became a
 * weather card. The contract now is simpler and stronger — every question goes
 * to the model, with the app's live readings attached, and a failure is reported
 * as a failure rather than as a refusal.
 */

const NOW = new Date(2026, 10, 21, 12).getTime();

const sourced = <T>(data: T, overrides: Partial<Sourced<T>> = {}): Sourced<T> => ({
  data,
  sourceLabel: 'Test provider',
  observedAt: NOW,
  fetchedAt: NOW,
  freshness: 'fresh',
  status: 'live',
  ...overrides,
});

const answer: AiAnswer = {
  text: 'اردو: جواب\n\nEnglish: Answer',
  confidence: 70,
  caveats: [],
  citations: [],
  escalate: false,
  gate: 'agriculture',
  generation: 'model',
};

function deps(overrides: Partial<AgentDeps> = {}): AgentDeps {
  return {
    ask: async () => answer,
    diagnose: async () => {
      throw new Error('not used');
    },
    weather: async () => sourced({} as never),
    dealers: async () => sourced([]),
    market: async () => sourced([]),
    radiusKm: 10,
    language: 'ur',
    ...overrides,
  };
}

describe('asking the assistant', () => {
  it('sends every wording to the model instead of guessing an intent', async () => {
    const asked: string[] = [];
    const reply = deps({
      ask: async (question) => {
        asked.push(question);
        return answer;
      },
    });
    for (const question of [
      'aaj mausam kaisa hai',
      'barish ke baad bimari kyun lagti hai',
      'thrips q lagti h',
      'kia hall h',
      'کپاس کا بھاؤ کیا ہے',
    ]) {
      const result = await respond(question, reply);
      expect(result.kind).toBe('answer');
    }
    expect(asked).toHaveLength(5);
  });

  it('attaches the same live readings the screens show', async () => {
    const seen: { context?: AiContext } = {};
    const appData: AiAppData = {
      weather: { tempC: 15, humidityPct: 73, windKph: 9, condition: 'Clear sky', observedAt: NOW, source: 'Open-Meteo' },
      dealers: [{ name: 'Ali Traders', distanceKm: 4.2, openNow: true, verified: true }],
      market: [{ name: 'Cotton', min: 8500, max: 9100, market: 'Multan', observedAt: NOW }],
      crop: 'Cotton',
      stage: 'Flowering',
    };
    const reply = await respond(
      'should I spray today?',
      deps({
        appData: async () => appData,
        ask: async (_question, ctx) => {
          seen.context = ctx;
          return answer;
        },
      }),
    );
    expect(reply.kind).toBe('answer');
    expect(seen.context?.appData).toEqual(appData);
    expect(seen.context?.language).toBe('ur');
  });

  it('reports a service that failed as a failure, not as a content refusal', async () => {
    const reply = await respond(
      'thrips q lagti h',
      deps({
        ask: async () => {
          throw new Error('offline');
        },
      }),
    );
    expect(reply.kind).toBe('failed');
    if (reply.kind !== 'failed') return;
    expect(reply.message).toBe('offline');
  });

  it('marks a refusal for want of a session as a sign-in, not a service failure', async () => {
    const refusal = Object.assign(new Error('AI request failed (401).'), {
      reason: 'sign_in_required',
    });
    const reply = await respond(
      'kia hall h',
      deps({
        ask: async () => {
          throw refusal;
        },
      }),
    );
    expect(reply.kind).toBe('failed');
    if (reply.kind !== 'failed') return;
    expect(reply.signInRequired).toBe(true);
  });

  it('keeps the sign-in signal on a photo, not only on a question', async () => {
    const refusal = Object.assign(new Error('Sign in to use the assistant.'), {
      reason: 'sign_in_required',
    });
    const reply = await diagnosePhoto(
      'data:image/jpeg;base64,AAAA',
      deps({
        diagnose: async () => {
          throw refusal;
        },
      }),
    );
    expect(reply.kind).toBe('failed');
    if (reply.kind !== 'failed') return;
    expect(reply.signInRequired).toBe(true);
  });
});

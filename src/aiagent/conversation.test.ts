import { describe, expect, it } from 'vitest';
import { DevelopmentAiProvider } from '@/services/providers/develop';
import { respond, type AgentDeps } from './agent';

/**
 * The conversation a farmer actually has, end to end through the assistant.
 *
 * The questions are the ones from the field report: a greeting, a pest asked
 * about in Roman Urdu, why disease appears, and what is spreading nearby. The
 * development provider is deterministic, so these assert the *shape* — an answer
 * in both languages from the model route — not the wording of one fixture.
 */
const ai = new DevelopmentAiProvider();

const deps: AgentDeps = {
  ask: (question, context) => ai.ask(question, context),
  diagnose: async () => {
    throw new Error('not used');
  },
  weather: async () => {
    throw new Error('not used');
  },
  dealers: async () => {
    throw new Error('not used');
  },
  market: async () => {
    throw new Error('not used');
  },
  radiusKm: 10,
  language: 'ur',
  cropCode: 'cotton',
};

async function answerTo(question: string) {
  const reply = await respond(question, deps);
  expect(reply.kind).toBe('answer');
  if (reply.kind !== 'answer') throw new Error('expected an answer');
  return reply.answer;
}

describe('a farmer talking to the assistant', () => {
  it('greets back instead of refusing', async () => {
    const answer = await answerTo('Assalam o alaikum');
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).toContain('English:');
    expect(answer.text).toMatch(/[\u0600-\u06FF]/);
  });

  it('answers "thrips q lagti h" with Urdu and English', async () => {
    const answer = await answerTo('thrips q lagti h');
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).toContain('تھرپس');
    expect(answer.text).toContain('Thrips');
  });

  it('explains why disease appears', async () => {
    const answer = await answerTo('bimari q lagti h');
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).toContain('بیماری');
  });

  it('answers an area question without inventing a local outbreak', async () => {
    const answer = await answerTo('mere ird gird kaun si bimari zyada lag rahi hai');
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).not.toMatch(/outbreak|پھیل رہی/i);
  });
});

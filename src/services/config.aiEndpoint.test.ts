import { describe, expect, it } from 'vitest';
import { derivedAiEndpoint } from './config';

/**
 * The assistant must reach the gateway deployed beside the sign-in.
 *
 * `VITE_AI_ENDPOINT` was never set in a build, so every app ran the scripted
 * development assistant. The address is now derived from the project the build
 * already talks to — hosted projects get the Edge Function, and the local stack
 * gets nothing, so `dev` keeps the local provider instead of posting to a
 * function that does not exist there.
 */
describe('AI endpoint derivation', () => {
  it('points a hosted project at its own gateway', () => {
    expect(derivedAiEndpoint('https://zmyvkwijloqylvftvhvq.supabase.co')).toBe(
      'https://zmyvkwijloqylvftvhvq.supabase.co/functions/v1/ai',
    );
    expect(derivedAiEndpoint('https://swmbmtvwgksicfnfsehg.supabase.co/')).toBe(
      'https://swmbmtvwgksicfnfsehg.supabase.co/functions/v1/ai',
    );
  });

  it('leaves the local stack on the local provider', () => {
    expect(derivedAiEndpoint('http://127.0.0.1:54421')).toBeNull();
    expect(derivedAiEndpoint('http://localhost:54421')).toBeNull();
  });

  it('says nothing when there is no project at all', () => {
    expect(derivedAiEndpoint(null)).toBeNull();
    expect(derivedAiEndpoint('not a url')).toBeNull();
  });
});

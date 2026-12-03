import { describe, expect, it, vi } from 'vitest';
import { loadAppKnowledge } from '../../supabase/functions/_shared/appKnowledge';
import {
  conversationQuery,
  retrieveKnowledgeConversation,
} from '../../supabase/functions/_shared/knowledge';

const INTEL = [
  {
    id: 'r1',
    kind: 'advisory',
    title: 'Whitefly pressure high',
    summary: 'Scout cotton twice this week and avoid late sprays.',
    evidence: 'official_advisory',
    area_label: 'Multan',
    observed_at: '2026-11-24T06:00:00Z',
  },
  {
    id: 'r2',
    kind: 'report',
    title: 'Thrips seen',
    summary: 'Several farmers reported thrips on young leaves.',
    evidence: 'community_reported',
    area_label: 'Shujabad',
    observed_at: '2026-11-23T06:00:00Z',
  },
];

const SOIL = [
  {
    depth_top_cm: 0,
    depth_bottom_cm: 30,
    ph: 8.1,
    clay_pct: 31,
    sand_pct: 45,
    silt_pct: 24,
    soc_g_kg: 5.2,
    cec_cmol_kg: 14,
    source_name: 'SoilGrids',
  },
];

function client(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    const handler = handlers[fn];
    return handler
      ? { data: handler(args), error: null }
      : { data: null, error: { message: `unknown ${fn}` } };
  });
  return { rpc } satisfies { rpc: typeof rpc };
}

describe('app knowledge for the assistant', () => {
  it('reads the area feed and the soil layer for a supplied point', async () => {
    const fake = client({
      intel_feed: () => INTEL,
      soil_context: () => SOIL,
    });

    const result = await loadAppKnowledge(fake, {
      point: { lat: 30.2, lon: 71.4 },
      cropCode: 'cotton',
      radiusKm: 50,
    });

    expect(result.sections).toEqual(['local reports and advisories', 'soil']);
    expect(result.block).toContain('Whitefly pressure high');
    expect(result.block).toContain('official advisory');
    expect(result.block).toContain('community reported');
    expect(result.block).toContain('pH 8.1');
    expect(result.block).toContain('SoilGrids');
    // Crop and radius are applied by the RPC, not by the prompt text.
    const intelArgs = fake.rpc.mock.calls.find((call) => call[0] === 'intel_feed')?.[1];
    expect(intelArgs).toMatchObject({ p_crop_code: 'cotton', p_radius_m: 50_000 });
    expect(fake.rpc.mock.calls.some((call) => call[0] === 'farmer_location_get')).toBe(false);
  });

  it('falls back to the saved location when the device sent none', async () => {
    const fake = client({
      farmer_location_get: () => [{ label: 'Multan', lat: 30.2, lon: 71.4, radius_km: 25 }],
      intel_feed: () => INTEL,
      soil_context: () => [],
    });

    const result = await loadAppKnowledge(fake, {});
    expect(result.sections).toEqual(['local reports and advisories']);
    const intelArgs = fake.rpc.mock.calls.find((call) => call[0] === 'intel_feed')?.[1];
    expect(intelArgs).toMatchObject({ p_lat: 30.2, p_lon: 71.4, p_radius_m: 25_000 });
  });

  it('says nothing when no location is known or every module fails', async () => {
    await expect(loadAppKnowledge(null, {})).resolves.toEqual({ block: '', sections: [] });

    const nowhere = client({});
    await expect(loadAppKnowledge(nowhere, {})).resolves.toEqual({ block: '', sections: [] });
  });

  it('rejects an impossible coordinate instead of querying with it', async () => {
    const fake = client({});
    await loadAppKnowledge(fake, { point: { lat: 120, lon: 71.4 } });
    expect(fake.rpc.mock.calls.some((call) => call[0] === 'intel_feed')).toBe(false);
  });
});

describe('conversation-aware retrieval', () => {
  it('carries the previous question into a follow-up search', () => {
    const query = conversationQuery('acha iss ka ilaj kya hai', [
      { role: 'farmer', text: 'mere kapas ke patte peele ho rahe hain' },
      { role: 'assistant', text: 'Nitrogen ki kami ho sakti hai.' },
    ]);

    expect(query).toContain('mere kapas ke patte peele ho rahe hain');
    expect(query).toContain('acha iss ka ilaj kya hai');
  });

  it('leaves a new topic alone', () => {
    expect(
      conversationQuery('What is the wheat support price this season in Punjab?', [
        { role: 'farmer', text: 'mere kapas ke patte peele ho rahe hain' },
      ]),
    ).toBe('');
  });

  it('has nothing to carry when there is no previous farmer turn', () => {
    expect(conversationQuery('aur pani kab dena chahiye', [])).toBe('');
  });

  it('merges the two searches into one ranked evidence set', async () => {
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => {
      const query = String(args.p_query);
      const rows = query.includes('peele')
        ? [
            { id: '1', slug: 'nitrogen-deficiency', title_en: 'Nitrogen deficiency', body_en: 'Apply nitrogen.', score: 0.62 },
            { id: '2', slug: 'cotton-yellowing', title_en: 'Cotton yellowing', body_en: 'Check nitrogen.', score: 0.55 },
          ]
        : [{ id: '1', slug: 'nitrogen-deficiency', title_en: 'Nitrogen deficiency', body_en: 'Apply nitrogen.', score: 0.8 }];
      return { data: rows, error: null };
    });

    const result = await retrieveKnowledgeConversation(
      { rpc: rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }> },
      'acha iss ka ilaj kya hai',
      [{ role: 'farmer', text: 'mere kapas ke patte peele ho rahe hain' }],
      { limit: 4 },
    );

    expect(rpc).toHaveBeenCalledTimes(2);
    expect(result.hits.map((hit) => hit.slug)).toEqual([
      'nitrogen-deficiency',
      'cotton-yellowing',
    ]);
    // The same entry found twice is one citation, with the stronger score.
    expect(result.hits[0]?.score).toBe(0.8);
  });
});

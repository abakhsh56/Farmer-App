/**
 * The diagnose path, as contracts a farmer can rely on.
 *
 * Two layers live here, and they are deliberately separate:
 *
 * 1. **The structured result contract (§1).** The Crop Scan spec requires a
 *    result with crop, disease, category, confidence, severity, symptoms,
 *    causes, treatment, prevention and observations — and the rule that an
 *    unclear image is reported as "cannot tell" instead of an invented
 *    diagnosis. The validator below pins that shape. It is test-local on
 *    purpose: the edge function and the Scan UI do not return the extended
 *    fields yet, so these tests validate sample payloads against the shape
 *    the build must produce, and the implementation agents adopt the same
 *    validator when they extend `AiScanResult`.
 *
 * 2. **The behaviour the current code already owes (§2–§5).** The 70%
 *    threshold, the `not_covered` refusal on unclear input, the non-crop
 *    (`off_domain`) refusal, and exactly one model call per scan. These run
 *    against the real providers and the real router, with `fetch` stubbed.
 *
 * Nothing here calls a live model. Live verification lives in the report
 * that accompanies this branch (see `docs/crop-scan-live-verification.md`
 * in the parent task); these tests are the repeatable half of the proof.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { diagnosePhoto, type AgentDeps } from '@/aiagent/agent';
import { CONFIDENCE_THRESHOLD, shouldEscalate } from '@/scan/analyze';
import { DevelopmentAiProvider } from '@/services/providers/develop';
import { RemoteAiProvider } from '@/services/providers/remote';
import { AI_CONFIDENCE_THRESHOLD, type AiScanResult } from '@/services/types';

const AI = 'https://project.supabase.co/functions/v1/ai';

type Call = { url: string; body: Record<string, unknown>; method: string };

function stubFetch(reply: unknown, status = 200): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    async (url: string, init: RequestInit = {}) => {
      calls.push({
        url: String(url),
        method: init.method ?? 'GET',
        body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
      });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => reply,
      } as Response;
    },
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/* -------------------------------------------------------------------------- */
/* §1. The structured result contract                                        */
/* -------------------------------------------------------------------------- */

/**
 * The result shape the Crop Scan spec requires. `AiScanResult` today carries
 * only gate/diagnosis/confidence/uncertaintyKey/product/citations/escalate —
 * the fields below are the target contract for the edge-function and UI
 * agents. A result is valid only when every rule in the spec holds at once.
 */
type StructuredDiagnoseResult = {
  crop: string | null;
  disease: string | null;
  category: 'disease' | 'pest' | 'nutrient' | 'other' | null;
  confidence: number;
  severity: 'low' | 'moderate' | 'severe' | null;
  symptoms: string[];
  causes: string[];
  treatment: string | null;
  prevention: string[];
  observations: string[];
  gate: 'agriculture' | 'off_domain' | 'not_covered';
  escalate: boolean;
};

function validateStructuredResult(value: unknown): string[] {
  const problems: string[] = [];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return ['result must be a JSON object'];
  }
  const r = value as Record<string, unknown>;
  const isStringOrNull = (v: unknown) => v === null || typeof v === 'string';
  const isStringArray = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');

  if (!isStringOrNull(r.crop)) problems.push('crop must be a string or null');
  if (!isStringOrNull(r.disease)) problems.push('disease must be a string or null');
  if (!(r.category === null || ['disease', 'pest', 'nutrient', 'other'].includes(r.category as string))) {
    problems.push('category must be disease, pest, nutrient, other, or null');
  }
  if (typeof r.confidence !== 'number' || !Number.isFinite(r.confidence) || r.confidence < 0 || r.confidence > 100) {
    problems.push('confidence must be a number between 0 and 100');
  }
  if (!(r.severity === null || ['low', 'moderate', 'severe'].includes(r.severity as string))) {
    problems.push('severity must be low, moderate, severe, or null');
  }
  if (!isStringArray(r.symptoms)) problems.push('symptoms must be an array of strings');
  if (!isStringArray(r.causes)) problems.push('causes must be an array of strings');
  if (!isStringOrNull(r.treatment)) problems.push('treatment must be a string or null');
  if (!isStringArray(r.prevention)) problems.push('prevention must be an array of strings');
  if (!isStringArray(r.observations)) problems.push('observations must be an array of strings');
  if (!['agriculture', 'off_domain', 'not_covered'].includes(r.gate as string)) {
    problems.push('gate must be agriculture, off_domain, or not_covered');
  }
  if (typeof r.escalate !== 'boolean') problems.push('escalate must be a boolean');

  // The spec's hard rules, not just the types.
  const confidence = r.confidence as number;
  if (typeof confidence === 'number' && confidence < CONFIDENCE_THRESHOLD && r.treatment) {
    problems.push('a result below the 70% threshold must not carry a treatment recommendation');
  }
  if (r.gate === 'off_domain' && r.disease !== null) {
    problems.push('an off-domain image must not name a disease');
  }
  if (r.gate === 'not_covered' && r.disease !== null) {
    problems.push('an unclear image must not name a disease — report "cannot tell" instead');
  }
  if (r.gate === 'not_covered' && r.escalate !== true) {
    problems.push('an unclear image must escalate to a human expert');
  }
  return problems;
}

const VALID_DISEASED: StructuredDiagnoseResult = {
  crop: 'tomato',
  disease: 'Early blight',
  category: 'disease',
  confidence: 82,
  severity: 'moderate',
  symptoms: ['dark concentric spots on older leaves', 'yellowing around the spots'],
  causes: ['fungus Alternaria solani', 'warm wet weather'],
  treatment: 'Remove affected leaves. Apply a registered fungicide as per the label.',
  prevention: ['Rotate crops', 'Avoid overhead watering', 'Use certified seed'],
  observations: ['Spots are concentrated on the lower leaves.'],
  gate: 'agriculture',
  escalate: false,
};

describe('the structured diagnose result contract', () => {
  it('accepts a complete diseased-leaf result', () => {
    expect(validateStructuredResult(VALID_DISEASED)).toEqual([]);
  });

  it('accepts a healthy leaf: no disease, no treatment, prevention only', () => {
    expect(
      validateStructuredResult({
        ...VALID_DISEASED,
        disease: null,
        category: null,
        severity: null,
        symptoms: [],
        causes: [],
        treatment: null,
        prevention: ['Scout weekly', 'Keep leaves dry'],
        observations: ['No spots or discoloration visible.'],
        confidence: 88,
      }),
    ).toEqual([]);
  });

  it('accepts an unclear photo as "cannot tell": no disease, escalated', () => {
    expect(
      validateStructuredResult({
        crop: null,
        disease: null,
        category: null,
        confidence: 25,
        severity: null,
        symptoms: [],
        causes: [],
        treatment: null,
        prevention: [],
        observations: ['The photo is too dark to see the leaf.'],
        gate: 'not_covered',
        escalate: true,
      }),
    ).toEqual([]);
  });

  it('accepts a non-crop photo as off-domain with no disease and no treatment', () => {
    expect(
      validateStructuredResult({
        crop: null,
        disease: null,
        category: null,
        confidence: 0,
        severity: null,
        symptoms: [],
        causes: [],
        treatment: null,
        prevention: [],
        observations: ['The photo shows a building, not a plant.'],
        gate: 'off_domain',
        escalate: false,
      }),
    ).toEqual([]);
  });

  it('rejects a result with no confidence score', () => {
    const { confidence: _confidence, ...withoutConfidence } = VALID_DISEASED;
    expect(validateStructuredResult(withoutConfidence)).toContain(
      'confidence must be a number between 0 and 100',
    );
  });

  it('rejects a confidence outside 0–100', () => {
    expect(validateStructuredResult({ ...VALID_DISEASED, confidence: 140 })).toContain(
      'confidence must be a number between 0 and 100',
    );
  });

  it('rejects a treatment carried below the 70% threshold', () => {
    expect(validateStructuredResult({ ...VALID_DISEASED, confidence: 55 })).toContain(
      'a result below the 70% threshold must not carry a treatment recommendation',
    );
  });

  it('rejects a disease name on an unclear photo', () => {
    expect(
      validateStructuredResult({
        ...VALID_DISEASED,
        gate: 'not_covered',
        escalate: true,
        confidence: 25,
      }),
    ).toContain('an unclear image must not name a disease — report "cannot tell" instead');
  });

  it('rejects a disease name on a non-crop photo', () => {
    expect(
      validateStructuredResult({
        ...VALID_DISEASED,
        gate: 'off_domain',
        escalate: false,
        confidence: 0,
      }),
    ).toContain('an off-domain image must not name a disease');
  });

  it('rejects an unclear photo that does not escalate', () => {
    expect(
      validateStructuredResult({
        ...VALID_DISEASED,
        disease: null,
        gate: 'not_covered',
        escalate: false,
        confidence: 25,
        treatment: null,
      }),
    ).toContain('an unclear image must escalate to a human expert');
  });

  it('rejects an unknown category', () => {
    expect(validateStructuredResult({ ...VALID_DISEASED, category: 'magic' })).toContain(
      'category must be disease, pest, nutrient, other, or null',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* §2. The 70% confidence threshold                                           */
/* -------------------------------------------------------------------------- */

describe('the 70% confidence threshold', () => {
  it('is 70 in both places that state it', () => {
    expect(CONFIDENCE_THRESHOLD).toBe(70);
    expect(AI_CONFIDENCE_THRESHOLD).toBe(70);
  });

  it('escalates anything below 70, never at or above it', () => {
    expect(shouldEscalate(0)).toBe(true);
    expect(shouldEscalate(25)).toBe(true);
    expect(shouldEscalate(69)).toBe(true);
    expect(shouldEscalate(70)).toBe(false);
    expect(shouldEscalate(78)).toBe(false);
    expect(shouldEscalate(100)).toBe(false);
  });

  it('escalates a high-risk case even at high confidence', () => {
    expect(shouldEscalate(95, 'high')).toBe(true);
    expect(shouldEscalate(95, 'normal')).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* §3. not_covered on unclear input (development provider)                    */
/* -------------------------------------------------------------------------- */

describe('the development provider as a scan stand-in', () => {
  const ai = new DevelopmentAiProvider();

  it('reports cotton deterministically, above the threshold, without escalating', async () => {
    const result = await ai.diagnose('data:image/jpeg;base64,AAAA', {
      language: 'ur',
      cropCode: 'cotton',
    });
    expect(result.gate).toBe('agriculture');
    expect(result.diagnosis).toBe('Pink bollworm (گلابی سنڈی)');
    expect(result.confidence).toBe(78);
    expect(result.confidence).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
    expect(result.escalate).toBe(false);
    expect(result.uncertaintyKey).toBeNull();
  });

  it('refuses an uncovered crop as not_covered, low confidence, escalated', async () => {
    const result = await ai.diagnose('data:image/jpeg;base64,AAAA', {
      language: 'ur',
      cropCode: 'wheat',
    });
    expect(result.gate).toBe('not_covered');
    expect(result.diagnosis).toBeNull();
    expect(result.confidence).toBe(25);
    expect(result.confidence).toBeLessThan(CONFIDENCE_THRESHOLD);
    expect(result.escalate).toBe(true);
    expect(result.uncertaintyKey).not.toBeNull();
    expect(result.product).toBeUndefined();
  });

  it('never reaches the network: the stub is local by design', async () => {
    const calls = stubFetch({});
    await ai.diagnose('data:image/jpeg;base64,AAAA', { language: 'ur', cropCode: 'cotton' });
    expect(calls).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */
/* §4. Non-crop image handling (remote provider passthrough)                  */
/* -------------------------------------------------------------------------- */

describe('the remote provider on refusal results', () => {
  it('passes an off-domain result through unchanged: no diagnosis, no product', async () => {
    stubFetch({
      gate: 'off_domain',
      diagnosis: null,
      confidence: 0,
      uncertaintyKey: 'scan.offDomain.title',
      citations: [],
      escalate: false,
    });
    const result = await new RemoteAiProvider(AI).diagnose('data:image/jpeg;base64,AAAA', {
      language: 'ur',
    });
    expect(result.gate).toBe('off_domain');
    expect(result.diagnosis).toBeNull();
    expect(result.confidence).toBe(0);
    expect(result.product).toBeUndefined();
  });

  it('passes a not_covered result through unchanged: escalated, no treatment', async () => {
    stubFetch({
      gate: 'not_covered',
      diagnosis: null,
      confidence: 25,
      uncertaintyKey: 'scan.notCovered.title',
      citations: [],
      escalate: true,
    });
    const result = await new RemoteAiProvider(AI).diagnose('data:image/jpeg;base64,AAAA', {
      language: 'ur',
      cropCode: 'cotton',
    });
    expect(result.gate).toBe('not_covered');
    expect(result.diagnosis).toBeNull();
    expect(result.confidence).toBeLessThan(CONFIDENCE_THRESHOLD);
    expect(result.escalate).toBe(true);
    expect(result.product).toBeUndefined();
  });

  it('surfaces a 503 from the diagnose route as an error, never a fake result', async () => {
    stubFetch({ error: 'The model is not configured on the server.' }, 503);
    await expect(
      new RemoteAiProvider(AI).diagnose('data:image/jpeg;base64,AAAA', { language: 'ur' }),
    ).rejects.toThrow(/503/);
  });
});

/* -------------------------------------------------------------------------- */
/* §5. One call per scan                                                       */
/* -------------------------------------------------------------------------- */

describe('one call per scan', () => {
  it('posts the full image reference unchanged, exactly once', async () => {
    const imageRef = `data:image/jpeg;base64,${'A'.repeat(5000)}`;
    const calls = stubFetch({
      gate: 'agriculture',
      diagnosis: 'Early blight',
      confidence: 82,
      uncertaintyKey: null,
      citations: [],
      escalate: false,
    });
    const result = await new RemoteAiProvider(AI).diagnose(imageRef, {
      language: 'ur',
      cropCode: 'tomato',
      cropStage: 'flowering',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${AI}/diagnose`);
    expect(calls[0]?.method).toBe('POST');
    // The client must not truncate the image: the server's 6 MB cap is the
    // only limit, and a shortened data URL arrives corrupted.
    expect(calls[0]?.body.imageRef).toBe(imageRef);
    expect((calls[0]?.body.context as Record<string, unknown>).cropCode).toBe('tomato');
    expect(result.diagnosis).toBe('Early blight');
  });

  it('the assistant router calls diagnose exactly once per photo', async () => {
    let diagnoseCalls = 0;
    const scanResult: AiScanResult = {
      gate: 'agriculture',
      diagnosis: 'Early blight',
      confidence: 82,
      uncertaintyKey: null,
      citations: [],
      escalate: false,
    };
    const deps = {
      diagnose: async () => {
        diagnoseCalls += 1;
        return scanResult;
      },
      language: 'ur',
      cropCode: 'tomato',
    } as unknown as AgentDeps;

    const reply = await diagnosePhoto('data:image/jpeg;base64,AAAA', deps);
    expect(diagnoseCalls).toBe(1);
    expect(reply.kind).toBe('scan');
    if (reply.kind === 'scan') {
      expect(reply.result.diagnosis).toBe('Early blight');
    }
  });

  it('a failed diagnose call is a failure reply, not a thrown error and not a result', async () => {
    const deps = {
      diagnose: async () => {
        throw new Error('AI request failed (503).');
      },
      language: 'ur',
    } as unknown as AgentDeps;
    const reply = await diagnosePhoto('data:image/jpeg;base64,AAAA', deps);
    expect(reply.kind).toBe('failed');
    if (reply.kind === 'failed') {
      expect(reply.message).toMatch(/503/);
    }
  });
});

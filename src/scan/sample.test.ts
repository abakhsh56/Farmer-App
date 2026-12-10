import { describe, expect, it } from 'vitest';
import type { AiScanResult } from '@/services/types';
import { toScanSample } from './sample';

const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });

function verdict(overrides: Partial<AiScanResult> = {}): AiScanResult {
  return {
    gate: 'agriculture',
    diagnosis: 'Late blight',
    diagnosisKey: 'Maize___Northern_Leaf_Blight',
    confidence: 72,
    uncertaintyKey: null,
    citations: [],
    escalate: false,
    requestId: 'req-12345678',
    ...overrides,
  };
}

describe('toScanSample', () => {
  it('keeps the crop, the verdict and the entry that was shown', () => {
    const sample = toScanSample({
      photo,
      cropCode: 'maize',
      verdict: 'not_this',
      result: verdict(),
    });

    expect(sample).not.toBeNull();
    expect(sample).toMatchObject({
      cropCode: 'maize',
      verdict: 'not_this',
      predictedKey: 'Maize___Northern_Leaf_Blight',
      confidence: 72,
      requestId: 'req-12345678',
    });
  });

  it('refuses a verdict with no request id, because it cannot be joined to the rating', () => {
    expect(
      toScanSample({
        photo,
        cropCode: 'maize',
        verdict: 'not_this',
        result: verdict({ requestId: undefined }),
      }),
    ).toBeNull();
  });

  it('refuses a photo it does not have', () => {
    expect(
      toScanSample({ photo: null, cropCode: 'wheat', verdict: 'helpful', result: verdict() }),
    ).toBeNull();
  });

  it('refuses a crop the gateway has no approved guidance for', () => {
    expect(
      toScanSample({ photo, cropCode: 'sugarcane', verdict: 'not_this', result: verdict() }),
    ).toBeNull();
  });

  it('carries no predicted entry when the verdict named none', () => {
    const sample = toScanSample({
      photo,
      cropCode: 'rice',
      verdict: 'not_this',
      result: verdict({ diagnosisKey: undefined }),
    });
    expect(sample?.predictedKey).toBeNull();
  });
});

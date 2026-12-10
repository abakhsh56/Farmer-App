/**
 * The one place a scan verdict becomes something a model can learn from.
 *
 * A farmer cannot name a disease and should not be asked to. What he can do is
 * say whether the diagnosis in front of him is right for the plant in front of
 * him, which is the "Not this" button the result screen already has. That single
 * press is a usable label:
 *
 *   · "Not this" says the shown diagnosis is wrong for this photo. It is a
 *     *negative* for one class, not a claim about which class is right, and the
 *     row says exactly that (`predictedKey` plus `verdict`).
 *   · "Yes, helpful" says the shown diagnosis is right. That is a weak positive:
 *     his agreement, not an expert's confirmation, which is why a sample starts
 *     `unreviewed` in the database.
 *
 * The photo is only kept when he agreed to it, so this builder is called after
 * the consent answer, never before.
 */

import type { AiScanResult, ScanSample } from '@/services/types';

/** The two answers the result screen can send. */
export type ScanVerdict = 'helpful' | 'not_this';

/** Crops the gateway has approved guidance for; a sample outside this set is not useful. */
const SUPPORTED_CROPS: ReadonlySet<string> = new Set(['cotton', 'wheat', 'maize', 'rice']);

/**
 * A sample, or `null` when there is nothing worth keeping.
 *
 * A verdict with no `requestId` cannot be joined to the rating that was recorded,
 * and a sample with no photo is a label with nothing to train on, so both are
 * refused here rather than stored as a half-row the database would reject.
 */
export function toScanSample(input: {
  photo: Blob | null;
  cropCode: string;
  verdict: ScanVerdict;
  result: AiScanResult | null;
}): ScanSample | null {
  const { photo, cropCode, verdict, result } = input;
  if (!photo || !result?.requestId) return null;
  if (!SUPPORTED_CROPS.has(cropCode)) return null;

  return {
    photo,
    cropCode,
    verdict,
    predictedKey: result.diagnosisKey ?? null,
    confidence: Math.max(0, Math.min(100, Math.round(result.confidence))),
    requestId: result.requestId,
  };
}

/**
 * The rule that matters most on the scan screen: a treatment is never sent for
 * a diagnosis the gateway is not prepared to stand behind.
 *
 * Every case here is one of the failure modes observed against the deployed
 * gateway, or the arithmetic that can reintroduce it: a confident reading of the
 * wrong crop, two readings that disagree, a specialist that cannot separate its
 * top two classes, and a plausible-but-unconfirmed match.
 */

import { describe, expect, it } from 'vitest';
import {
  CLEAR_MARGIN,
  CONFIRM_CONFIDENCE,
  decideDiagnosis,
  type GateInput,
} from '../../supabase/functions/ai/_shared/diagnosis';

function input(over: Partial<GateInput> = {}): GateInput {
  return {
    curatedKey: 'rice_bacterial_leaf_blight',
    visionConfidence: 88,
    specialist: null,
    detectedCrop: 'rice',
    crop: 'rice',
    hasTreatment: true,
    backedByKnowledge: true,
    ...over,
  };
}

describe('decideDiagnosis', () => {
  it('confirms a diagnosis both readings agree on, and allows the treatment', () => {
    const verdict = decideDiagnosis(
      input({
        specialist: { resolvedKey: 'rice_bacterial_leaf_blight', confidence: 0.93, runnerUp: 0.03 },
      }),
    );
    expect(verdict.tier).toBe('confirmed');
    expect(verdict.confidence).toBeGreaterThanOrEqual(CONFIRM_CONFIDENCE);
    expect(verdict.treatmentAllowed).toBe(true);
    expect(verdict.productAllowed).toBe(true);
    expect(verdict.uncertaintyKey).toBeNull();
  });

  it('never lets an agreeing specialist push the score into a treatment', () => {
    /*
     * The measured failure this guards: the leaf model was right 33% of the time
     * on field photos but confident on nearly all of them. If its probability
     * led the blend, a wrong class plus an agreeing vision guess would print a
     * spray. It may only confirm or hold back, never raise.
     */
    const verdict = decideDiagnosis(
      input({
        visionConfidence: 60,
        specialist: { resolvedKey: 'rice_bacterial_leaf_blight', confidence: 0.99, runnerUp: 0.005 },
      }),
    );
    expect(verdict.tier).toBe('likely');
    expect(verdict.confidence).toBe(60);
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.productAllowed).toBe(false);
  });

  it('never treats a diagnosis the two readings disagree on', () => {
    const verdict = decideDiagnosis(
      input({
        curatedKey: 'cotton_pink_bollworm',
        crop: 'cotton',
        detectedCrop: 'cotton',
        specialist: { resolvedKey: 'cotton_leaf_curl_virus', confidence: 0.81, runnerUp: 0.1 },
      }),
    );
    expect(verdict.tier).toBe('uncertain');
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.productAllowed).toBe(false);
    expect(verdict.reason).toBe('sources_disagree');
    /* The reason, not the withholding sentence: the sentence is shown above, in
       the treatment slot, and repeating it here is the duplicate this asserts
       against. */
    expect(verdict.uncertaintyKey).toBe('scan.reason.disagree');
  });

  it('treats a specialist that cannot separate its top two classes as uncertain', () => {
    const verdict = decideDiagnosis(
      input({
        specialist: {
          resolvedKey: 'rice_bacterial_leaf_blight',
          confidence: 0.55,
          runnerUp: 0.55 - (CLEAR_MARGIN / 2),
        },
      }),
    );
    expect(verdict.tier).toBe('uncertain');
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.reason).toBe('specialist_ambiguous');
    expect(verdict.uncertaintyKey).toBe('scan.reason.close');
  });

  it('refuses a photo of a different crop, however confident the reading', () => {
    const verdict = decideDiagnosis(
      input({ crop: 'cotton', detectedCrop: 'rice', visionConfidence: 97 }),
    );
    expect(verdict.tier).toBe('refused');
    expect(verdict.confidence).toBe(0);
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.reason).toBe('crop_mismatch');
    expect(verdict.uncertaintyKey).toBe('scan.reason.crop');
  });

  it('does not accept a specialist class the app has no entry for', () => {
    const verdict = decideDiagnosis(
      input({ specialist: { resolvedKey: null, confidence: 0.9, runnerUp: 0.05 } }),
    );
    expect(verdict.tier).toBe('uncertain');
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.reason).toBe('out_of_set');
    expect(verdict.uncertaintyKey).toBe('scan.reason.outOfSet');
  });

  it('caps an unbacked match below the confirmation line, with no treatment', () => {
    const verdict = decideDiagnosis(input({ backedByKnowledge: false, visionConfidence: 95 }));
    expect(verdict.confidence).toBeLessThanOrEqual(60);
    expect(verdict.tier).toBe('likely');
    expect(verdict.treatmentAllowed).toBe(false);
    // A plain low score adds nothing beyond the escalation card below.
    expect(verdict.uncertaintyKey).toBeNull();
  });

  it('shows a 60% match as likely and withholds its treatment', () => {
    const verdict = decideDiagnosis(input({ visionConfidence: 60 }));
    expect(verdict.tier).toBe('likely');
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.productAllowed).toBe(false);
  });

  it('still confirms a clear vision-only reading above the line', () => {
    const verdict = decideDiagnosis(input({ visionConfidence: 84 }));
    expect(verdict.tier).toBe('confirmed');
    expect(verdict.treatmentAllowed).toBe(true);
  });

  it('never allows a treatment an entry does not carry', () => {
    const verdict = decideDiagnosis(input({ hasTreatment: false }));
    expect(verdict.tier).toBe('confirmed');
    expect(verdict.treatmentAllowed).toBe(false);
    expect(verdict.productAllowed).toBe(false);
  });
});

/**
 * The one place where a photo reading becomes a diagnosis.
 *
 * This file exists because of a specific, repeated failure: the gateway used to
 * return a diagnosis *and* a treatment whenever it could match an approved
 * entry, regardless of how unsure the reading was. A rice leaf sent as cotton
 * came back as "Cotton pink bollworm" at 88% with a stockist link. Even after
 * confidence was capped, the treatment text still travelled to the phone at 60%
 * — the escalation banner said "not confident enough to name a treatment" while
 * the treatment was printed directly above it.
 *
 * So the rule is not a threshold on the screen, it is a decision made here, once:
 *
 *   · Only a `confirmed` verdict may carry a treatment or a product.
 *   · A `likely` verdict names the problem and its symptoms so the farmer can
 *     check it against the plant, and stops there.
 *   · Two independent readings that disagree are never `confirmed`, however
 *     confident either one is on its own.
 *   · A tick of the reading's own margin (top class barely ahead of the second)
 *     is not a diagnosis either.
 *
 * Nothing in this module touches the network or the disease table, so every rule
 * above is testable without a model key. `index.ts` supplies the readings;
 * `specialist.ts` supplies the second opinion.
 */

/** The confidence at which a diagnosis may carry a treatment. */
export const CONFIRM_CONFIDENCE = 70;

/** Below this a diagnosis is shown as "needs confirmation" and nothing more. */
export const LIKELY_CONFIDENCE = 55;

/**
 * The smallest gap between the specialist's best and second class that counts
 * as a decision. A 0.51 vs 0.49 split is a coin toss wearing a number.
 */
export const CLEAR_MARGIN = 0.12;

/** The specialist's own floor: below this it is not offering an opinion. */
export const SPECIALIST_MIN = 0.4;

export type ConfidenceTier = 'confirmed' | 'likely' | 'uncertain' | 'refused';

export type VerdictReason =
  | 'ok'
  | 'crop_mismatch'
  | 'out_of_set'
  | 'sources_disagree'
  | 'specialist_ambiguous'
  | 'low_confidence';

export type GateVerdict = {
  tier: ConfidenceTier;
  confidence: number;
  /** True only for a confirmed verdict. A treatment is never sent without it. */
  treatmentAllowed: boolean;
  /** A product is an order button; it needs a confirmed verdict and a source row. */
  productAllowed: boolean;
  reason: VerdictReason;
  /**
   * Why this verdict was not confirmed, for the line under the answer.
   *
   * Deliberately *not* the withholding sentence: that one belongs beside the
   * problem, where a farmer looks for the treatment, and printing it in both
   * places made the screen say the same thing twice. This slot carries the
   * reason instead — a farmer needs to know whether the check disagreed, the
   * match was too close, or the photo looked like another crop.
   *
   * Null when there is nothing more to add (a plain low score, or a confirmed
   * verdict): the escalation card below already covers what to do next.
   */
  uncertaintyKey:
    | 'scan.reason.disagree'
    | 'scan.reason.close'
    | 'scan.reason.outOfSet'
    | 'scan.reason.crop'
    | null;
};

export type SpecialistOpinion = {
  /** The approved entry the specialist's class resolves to, or null. */
  resolvedKey: string | null;
  /** 0–1 probability of its best class. */
  confidence: number;
  /** 0–1 probability of its second class, when it returned one. */
  runnerUp: number | null;
};

export type GateInput = {
  /** The approved entry the vision model chose, already resolved and crop-checked. */
  curatedKey: string;
  /** The vision model's own probability, 0–100, already normalised. */
  visionConfidence: number;
  /** The second opinion, or null when no specialist is configured/answered. */
  specialist: SpecialistOpinion | null;
  /** The crop really in the photo, when it could be identified. */
  detectedCrop: string | null;
  /** The crop the farmer chose, in the table's spelling (`corn`, `cotton`…). */
  crop: string | null;
  /** Whether the approved entry actually carries a treatment line. */
  hasTreatment: boolean;
  /** Whether a published knowledge row stands behind the entry. */
  backedByKnowledge: boolean;
};

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function tierFor(confidence: number): ConfidenceTier {
  if (confidence >= CONFIRM_CONFIDENCE) return 'confirmed';
  if (confidence >= LIKELY_CONFIDENCE) return 'likely';
  return 'uncertain';
}

/**
 * The verdict for one photograph.
 *
 * Order matters. A wrong crop and an out-of-set class are refused before any
 * confidence arithmetic: a very confident answer about the wrong crop is the
 * most dangerous output this screen can produce, not the most trustworthy one.
 */
/** The reason key for a verdict that was held back. */
function reasonKey(reason: VerdictReason): GateVerdict['uncertaintyKey'] {
  switch (reason) {
    case 'crop_mismatch':
      return 'scan.reason.crop';
    case 'out_of_set':
      return 'scan.reason.outOfSet';
    case 'sources_disagree':
      return 'scan.reason.disagree';
    case 'specialist_ambiguous':
      return 'scan.reason.close';
    default:
      return null;
  }
}

export function decideDiagnosis(input: GateInput): GateVerdict {
  const vision = clampConfidence(input.visionConfidence);
  const specialist = input.specialist;
  const specialistConfident = specialist !== null && specialist.confidence >= SPECIALIST_MIN;

  // ── 1. The photo is of a different crop than the farmer chose ──────────────
  const crop = input.crop;
  const detected = input.detectedCrop;
  if (crop && detected && detected !== crop) {
    return {
      tier: 'refused',
      confidence: 0,
      treatmentAllowed: false,
      productAllowed: false,
      reason: 'crop_mismatch',
      uncertaintyKey: 'scan.reason.crop',
    };
  }

  // ── 2. Two readings that name different problems ──────────────────────────
  if (specialistConfident) {
    if (specialist.resolvedKey === null) {
      /* The specialist is sure about something this app has no entry for. That
         is not a reason to accept the vision model's guess instead. */
      return {
        tier: 'uncertain',
        confidence: Math.min(vision, LIKELY_CONFIDENCE - 1),
        treatmentAllowed: false,
        productAllowed: false,
        reason: 'out_of_set',
        uncertaintyKey: 'scan.reason.outOfSet',
      };
    }
    if (specialist.resolvedKey !== input.curatedKey) {
      return {
        tier: 'uncertain',
        confidence: Math.min(vision, LIKELY_CONFIDENCE - 1),
        treatmentAllowed: false,
        productAllowed: false,
        reason: 'sources_disagree',
        uncertaintyKey: 'scan.reason.disagree',
      };
    }
  }

  // ── 3. The specialist's own best class is barely ahead of the next ─────────
  const margin =
    specialistConfident && specialist.runnerUp !== null
      ? specialist.confidence - specialist.runnerUp
      : null;
  const ambiguous = margin !== null && margin < CLEAR_MARGIN;

  /*
   * The score comes from the vision model. The specialist may hold it back, and
   * may refuse the photo — it may not push it up.
   *
   * It used to add five points and lead a 60/40 blend when the two agreed, on
   * the reasoning that a leaf-trained model knows leaves best. Measured, that
   * was wrong: on 24 real field maize photos the leaf model was right 33% of the
   * time, and 15 of its 22 answers were wrong while above its own confidence
   * floor. Blending it in meant a confident wrong reading plus an agreeing
   * vision guess could cross the confirmation line and print a spray — which is
   * the one outcome this whole gate exists to prevent.
   *
   * So the specialist votes: agreement keeps the score, disagreement and
   * ambiguity end it, an unbacked class ends it. Until a model scores better
   * than the vision model on field photographs, that is its whole job.
   */
  const base = vision;

  const confidence = clampConfidence(
    ambiguous
      ? Math.min(base, LIKELY_CONFIDENCE - 1)
      : input.backedByKnowledge
        ? Math.min(base, 92)
        : Math.min(base, 60),
  );

  const tier = ambiguous ? 'uncertain' : tierFor(confidence);

  const confirmed = tier === 'confirmed' && !ambiguous;

  return {
    tier,
    confidence,
    treatmentAllowed: confirmed && input.hasTreatment,
    productAllowed: confirmed && input.hasTreatment && input.backedByKnowledge,
    reason: ambiguous ? 'specialist_ambiguous' : confirmed ? 'ok' : 'low_confidence',
    /*
     * The withholding sentence is shown once, in the treatment slot above; this
     * slot answers "why?", and stays empty when the answer is only "the match
     * was weak", which the escalation card already says.
     */
    uncertaintyKey: confirmed
      ? null
      : reasonKey(ambiguous ? 'specialist_ambiguous' : 'low_confidence'),
  };
}

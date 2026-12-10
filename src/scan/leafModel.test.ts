/**
 * The two things that go wrong in an on-device classifier, and neither needs a
 * phone to check:
 *
 *  · a shifted class list — the labels and the model's 38 outputs must stay in
 *    the model's order, or every answer is its neighbour's;
 *  · a reading from another crop — a rice leaf must never be reported as a
 *    tomato disease, because the gateway would then compare it with the wrong
 *    table and could confirm a treatment for a plant that is not in the photo.
 */

import { describe, expect, it } from 'vitest';
import { LEAF_CLASSES, cropIsModelled, rankForCrop } from '@/scan/leafModel';

/** A score vector with one class highest, by index. */
function scoresFor(index: number, others = -10): number[] {
  return LEAF_CLASSES.map((_, i) => (i === index ? 10 : others));
}

describe('the on-device leaf model', () => {
  it('keeps the model’s own class order', () => {
    expect(LEAF_CLASSES).toHaveLength(38);
    // The three that matter for the app's crops, at the indexes the model uses.
    expect(LEAF_CLASSES[8]).toBe('Corn___Common_rust');
    expect(LEAF_CLASSES[9]).toBe('Corn___Northern_Leaf_Blight');
    expect(LEAF_CLASSES[10]).toBe('Corn___healthy');
  });

  it('reads a maize photo as a maize class', () => {
    const reading = rankForCrop(scoresFor(8), 'maize');
    expect(reading?.className).toBe('Corn___Common_rust');
    expect(reading?.confidence).toBeGreaterThan(0.99);
  });

  it('gives no reading for a crop the model was never trained on', () => {
    // A cotton photo scores highest on a tomato class; the filter must refuse it.
    expect(rankForCrop(scoresFor(29), 'cotton')).toBeNull();
    expect(rankForCrop(scoresFor(29), 'rice')).toBeNull();
    expect(rankForCrop(scoresFor(29), 'wheat')).toBeNull();
    expect(cropIsModelled('cotton')).toBe(false);
    expect(cropIsModelled('maize')).toBe(true);
  });

  it('normalises the probabilities it reports', () => {
    const scores = LEAF_CLASSES.map((_, i) => (i === 8 ? 3 : i === 9 ? 1 : -20));
    const reading = rankForCrop(scores, 'maize');
    expect(reading).not.toBeNull();
    const total = scores.reduce((sum, value) => sum + Math.exp(value - 3), 0);
    expect(reading!.confidence).toBeCloseTo(Math.exp(0) / total, 6);
    expect(reading!.runnerUp).toBeCloseTo(Math.exp(1 - 3) / total, 6);
  });

  it('refuses a score vector that is not 38 long', () => {
    expect(rankForCrop([1, 2, 3], 'maize')).toBeNull();
  });
});

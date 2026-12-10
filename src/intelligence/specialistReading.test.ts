/**
 * A reading that arrives from the phone is checked, not believed.
 *
 * The app runs the PlantVillage classifier itself, so the gateway can receive a
 * class and a confidence it did not compute. These cases are the ones that would
 * turn that into a safety problem: a class nobody authored, a class from another
 * crop, and a number that is not a probability.
 */

import { describe, expect, it } from 'vitest';
import { readingFromClient } from '../../supabase/functions/ai/_shared/specialist';

const cotton = { className: 'Cotton___Leaf_curl_virus', confidence: 0.88 };

/** The approved rows the gateway passes in, reduced to what validation reads. */
const approved = [
  { className: 'Corn___Common_rust', crop: 'maize' },
  { className: 'Corn___Northern_Leaf_Blight', crop: 'maize' },
  { className: 'Corn___healthy', crop: 'maize' },
  { className: 'Tomato___Early_blight', crop: 'tomato' },
  { className: 'Cotton___Leaf_curl_virus', crop: 'cotton' },
];

describe('a specialist reading sent by the device', () => {
  it('accepts an approved class for the chosen crop', () => {
    const reading = readingFromClient(
      { className: 'Corn___Common_rust', confidence: 0.93 },
      'corn',
      approved,
    );
    expect(reading).not.toBeNull();
    expect(reading?.className).toBe('Corn___Common_rust');
    expect(reading?.confidence).toBeCloseTo(0.93, 6);
    expect(reading?.provider).toBe('device-model');
  });

  it('refuses a class for a different crop', () => {
    // The measured failure: a rice leaf scored as a corn disease at 60%.
    expect(
      readingFromClient({ className: 'Corn___Northern_Leaf_Blight', confidence: 0.6 }, 'rice', approved),
    ).toBeNull();
    expect(readingFromClient(cotton, 'corn', approved)).toBeNull();
  });

  it('refuses a class the knowledge table does not publish', () => {
    expect(
      readingFromClient({ className: 'Tomato___Invented', confidence: 0.9 }, null, approved),
    ).toBeNull();
    expect(readingFromClient({ className: '', confidence: 0.9 }, null, approved)).toBeNull();
    expect(readingFromClient(null, null, approved)).toBeNull();
  });

  it('refuses a confidence that is not a probability', () => {
    expect(readingFromClient({ className: 'Corn___healthy', confidence: 0 }, 'corn', approved)).toBeNull();
    expect(readingFromClient({ className: 'Corn___healthy', confidence: -1 }, 'corn', approved)).toBeNull();
    expect(
      readingFromClient({ className: 'Corn___healthy', confidence: 'high' }, 'corn', approved),
    ).toBeNull();
  });

  it('reads a 0–100 confidence on the same scale as a 0–1 one', () => {
    const reading = readingFromClient(
      { className: 'Corn___healthy', confidence: 93 },
      'corn',
      approved,
    );
    expect(reading?.confidence).toBeCloseTo(0.93, 6);
  });
});

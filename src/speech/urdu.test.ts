import { describe, expect, it } from 'vitest';
import { urduHalf } from './urdu';

describe('what the speaker icon reads', () => {
  it('reads only the Urdu section of a bilingual answer', () => {
    const text = 'اردو: تھرپس پتوں کا رس چوستے ہیں۔\n\nEnglish: Thrips suck the sap from leaves.';
    expect(urduHalf(text)).toBe('تھرپس پتوں کا رس چوستے ہیں۔');
  });

  it('keeps the whole sentence when the answer is monolingual', () => {
    expect(urduHalf('آج موسم صاف ہے۔')).toBe('آج موسم صاف ہے۔');
    expect(urduHalf('Spray when the wind is light.')).toBe('Spray when the wind is light.');
  });

  it('does not cut an Urdu word that happens to contain "english"', () => {
    const text = 'اردو: یہ انگلش لفظ نہیں ہے۔\nEnglish: This is not an English word.';
    expect(urduHalf(text)).toBe('یہ انگلش لفظ نہیں ہے۔');
  });
});

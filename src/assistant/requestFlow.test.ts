import { describe, expect, it } from 'vitest';
import { amountIn, answerOf, detectKind, draftFromText, fillSlot, isReady, windowIn } from './requestFlow';

describe('request intent', () => {
  it('reads a visit request in English and Urdu', () => {
    expect(detectKind('I want to request a visit to my field')).toBe('visit');
    expect(detectKind('کل صبح دورہ چاہیے، گندم کا معائنہ کرنا ہے')).toBe('visit');
  });

  it('reads an order request, and leaves questions to the model', () => {
    expect(detectKind('I want to order 2 bags of DAP on credit')).toBe('credit');
    expect(detectKind('ادھار پر ڈی اے پی منگوا دیں')).toBe('credit');
    /* A question is not a request: this one must reach the assistant. */
    expect(detectKind('how much urea should I order for one acre?')).toBeNull();
  });

  it('only treats a short reply as an answer', () => {
    expect(answerOf('yes send it')).toBe('yes');
    expect(answerOf('ہاں بھیج دیں')).toBe('yes');
    expect(answerOf('not now')).toBe('no');
    expect(answerOf('what is the price of DAP?')).toBeNull();
  });
});

describe('slots', () => {
  it('reads a total the way a farmer writes one', () => {
    expect(amountIn('I need 25,000 credit')).toBe(25000);
    expect(amountIn('25k chahiye')).toBe(25000);
    expect(amountIn('2 lakh ka udhaar')).toBe(200000);
    expect(amountIn('پچیس ہزار')).toBeNull();
  });

  it('asks for the amount when the sentence has none', () => {
    const draft = draftFromText('I want to order DAP on credit', 'credit');
    expect(draft.awaiting).toBe('amount');
    expect(isReady(draft)).toBe(false);
    expect(fillSlot(draft, '25000').amount).toBe(25000);
    expect(isReady(fillSlot(draft, '25000'))).toBe(true);
  });

  it('keeps the time phrase the farmer used', () => {
    expect(windowIn('please come tomorrow morning after 10')).toBe('tomorrow morning after 10');
    const draft = draftFromText('request a visit to my field tomorrow morning', 'visit');
    expect(draft.window).toBe('tomorrow morning');
    expect(isReady(draft)).toBe(true);
  });
});

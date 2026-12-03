import { describe, expect, it } from 'vitest';
import { formatDealerPhone } from './phone';

describe('formatDealerPhone', () => {
  it('writes the shop platform’s international number the way a farmer dials it', () => {
    expect(formatDealerPhone('923007788990')).toBe('0300 7788990');
    expect(formatDealerPhone('+923004444444')).toBe('0300 4444444');
  });

  it('leaves a national number in the same shape', () => {
    expect(formatDealerPhone('03004444444')).toBe('0300 4444444');
  });

  it('shows nothing rather than something invented', () => {
    expect(formatDealerPhone(null)).toBeNull();
    expect(formatDealerPhone('')).toBeNull();
    expect(formatDealerPhone('   ')).toBeNull();
  });

  it('keeps a number it does not recognise exactly as the shop wrote it', () => {
    expect(formatDealerPhone('042 3512 3456')).toBe('042 3512 3456');
  });
});

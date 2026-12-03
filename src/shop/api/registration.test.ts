import { describe, expect, it } from 'vitest';
import {
  clearReauthorize,
  decideStart,
  markRegistered,
  markReauthorize,
  readRegistered,
  readReauthorize,
  startGate,
} from './registration';

/** A `Storage` this suite owns, so nothing here depends on the runner's jsdom. */
function memory(): Storage {
  const rows = new Map<string, string>();
  return {
    get length() {
      return rows.size;
    },
    clear: () => rows.clear(),
    getItem: (key: string) => rows.get(key) ?? null,
    key: (index: number) => Array.from(rows.keys())[index] ?? null,
    removeItem: (key: string) => void rows.delete(key),
    setItem: (key: string, value: string) => void rows.set(key, value),
  } as Storage;
}

describe('decideStart', () => {
  it('allows the first registration of a phone number', () => {
    expect(decideStart({ phone: '923001234567', registered: [], reauthorize: null })).toBe(
      'first-registration',
    );
  });

  it('refuses a second start, which would retire the live token', () => {
    expect(
      decideStart({ phone: '923001234567', registered: ['923001234567'], reauthorize: null }),
    ).toBe('blocked');
  });

  it('allows one more start after NOT_AUTHORIZED', () => {
    expect(
      decideStart({
        phone: '923001234567',
        registered: ['923001234567'],
        reauthorize: '923001234567',
      }),
    ).toBe('after-unauthorized');
  });

  it('matches the same number written three ways', () => {
    expect(
      decideStart({ phone: '+92 300 1234567', registered: ['03001234567'], reauthorize: null }),
    ).toBe('blocked');
  });

  it('refuses an empty phone number', () => {
    expect(decideStart({ phone: '', registered: [], reauthorize: null })).toBe('blocked');
  });
});

describe('the device record', () => {
  it('remembers a registered number and collapses duplicates', () => {
    const store = memory();
    markRegistered('923001234567', store);
    markRegistered('+923001234567', store);

    expect(readRegistered(store)).toEqual(['923001234567']);
    expect(startGate('923001234567', store)).toBe('blocked');
  });

  it('opens exactly one more start after a revocation, then closes again', () => {
    const store = memory();
    markRegistered('923001234567', store);
    markReauthorize('923001234567', store);

    expect(readReauthorize(store)).toBe('923001234567');
    expect(startGate('923001234567', store)).toBe('after-unauthorized');

    clearReauthorize(store);
    expect(startGate('923001234567', store)).toBe('blocked');
  });

  it('treats an unreadable record as “never registered” rather than throwing', () => {
    const store = memory();
    store.setItem('farmer.shop.registered.phones', '{not json');
    expect(readRegistered(store)).toEqual([]);
    expect(startGate('923001234567', store)).toBe('first-registration');
  });
});

import { describe, expect, it } from 'vitest';
import { buildAdvisories, dewPointC, sprayBlocker, SPRAY_LIMITS } from './advisory';
import type { WeatherDay, WeatherHour, WeatherNow } from '@/services/types';

const AT = new Date(2026, 10, 29, 4, 0, 0).getTime();

function hour(at: number, overrides: Partial<WeatherHour> = {}): WeatherHour {
  return {
    at,
    tempC: 15,
    humidityPct: 70,
    windKph: 8,
    precipMm: 0,
    precipChancePct: 0,
    dewPointC: 11,
    conditionText: 'Clear sky',
    conditionKey: 'weather.condition.clear',
    ...overrides,
  };
}

function atHour(hourOfDay: number): number {
  const date = new Date(2026, 10, 29, hourOfDay, 0, 0);
  return date.getTime();
}

const NOW: WeatherNow = {
  tempC: 15,
  feelsLikeC: 15,
  humidityPct: 70,
  precipMm: 0,
  windKph: 8,
  windDir: 'N',
  conditionText: 'Clear sky',
  conditionKey: 'weather.condition.clear',
  dewPointC: 11,
};

const DAY: WeatherDay = {
  date: '2026-11-29',
  minC: 12,
  maxC: 26,
  feelsMinC: 12,
  feelsMaxC: 26,
  precipMm: 0,
  precipChancePct: 0,
  windMaxKph: 12,
  conditionText: 'Clear sky',
  conditionKey: 'weather.condition.clear',
};

const base = {
  now: AT,
  current: NOW,
  days: [DAY],
  source: 'Open-Meteo',
  observedAt: AT,
  weatherPaused: false,
};

describe('spray rules', () => {
  it('accepts an hour inside every limit', () => {
    expect(sprayBlocker(hour(atHour(6)))).toBeNull();
  });

  it('blocks calm air, drift, heat, dryness, rain and both Delta T edges', () => {
    expect(sprayBlocker(hour(atHour(6), { windKph: SPRAY_LIMITS.windMin - 1 }))).toBe(
      'advisory.reason.calm',
    );
    expect(sprayBlocker(hour(atHour(6), { windKph: SPRAY_LIMITS.windMax + 1 }))).toBe(
      'advisory.reason.windy',
    );
    expect(sprayBlocker(hour(atHour(6), { tempC: SPRAY_LIMITS.tempMax + 1 }))).toBe(
      'advisory.reason.hot',
    );
    expect(sprayBlocker(hour(atHour(6), { humidityPct: SPRAY_LIMITS.humidityMin - 1 }))).toBe(
      'advisory.reason.dry',
    );
    expect(
      sprayBlocker(hour(atHour(6), { precipChancePct: SPRAY_LIMITS.rainChanceMax })),
    ).toBe('advisory.reason.rain');
    expect(sprayBlocker(hour(atHour(6), { dewPointC: 14.5 }))).toBe('advisory.reason.deltaLow');
    expect(sprayBlocker(hour(atHour(6), { tempC: 25, dewPointC: 15 }))).toBe(
      'advisory.reason.deltaHigh',
    );
  });

  it('derives the dew point with Magnus when the reading has none', () => {
    // At 25°C and 60% RH the dew point is ~16.7°C.
    expect(dewPointC(25, 60)).toBeCloseTo(16.7, 0);
  });
});

describe('buildAdvisories', () => {
  /* Safe from 5, calm from 8 — the dawn window the card should report. */
  const hours = [4, 5, 6, 7, 8, 9, 10].map((h) =>
    hour(atHour(h), h >= 8 ? { windKph: 3 } : {}),
  );

  it('turns the safe run into a daylight window', () => {
    const items = buildAdvisories({ ...base, hours });
    const spray = items.find((item) => item.kind === 'spray');
    expect(spray).toBeDefined();
    expect(spray?.values.start).toBe('05:00');
    expect(spray?.values.end).toBe('08:00');
    expect(spray?.source).toBe('Open-Meteo');
  });

  it('says why there is no window instead of inventing one', () => {
    const calm = hours.map((h) => ({ ...h, windKph: 3 }));
    const items = buildAdvisories({ ...base, hours: calm });
    expect(items.some((item) => item.kind === 'spray')).toBe(false);
    expect(items[0]?.bodyKey).toBe('advisory.reason.calm');
  });

  it('lets a thunderstorm outrank a safe window', () => {
    const stormy = hours.map((h) =>
      new Date(h.at).getHours() === 6
        ? { ...h, conditionKey: 'weather.condition.thunderstorm' as const }
        : h,
    );
    const items = buildAdvisories({ ...base, hours: stormy });
    expect(items[0]?.kind).toBe('storm');
  });

  it('warns when rain starts and keeps the evidence time', () => {
    const rainy = hours.map((h) =>
      new Date(h.at).getHours() === 9
        ? { ...h, precipMm: 1.2, precipChancePct: 80, conditionKey: 'weather.condition.rain' as const }
        : h,
    );
    const items = buildAdvisories({ ...base, hours: rainy });
    const rain = items.find((item) => item.kind === 'rain');
    expect(rain?.values.time).toBe('09:00');
    expect(rain?.observedAt).toBe(AT);
  });

  it('withholds weather advice when the reading is stale', () => {
    const items = buildAdvisories({ ...base, hours, weatherPaused: true });
    expect(items.some((item) => item.kind === 'spray' || item.kind === 'rain')).toBe(false);
  });

  it('falls back to the day’s own numbers when there is nothing to advise', () => {
    const items = buildAdvisories({ ...base, hours: [] });
    expect(items[0]?.kind).toBe('summary');
    expect(items[0]?.values.max).toBe(26);
  });
});

import { describe, expect, it } from 'vitest';
import { ChainedWeatherProvider } from './weatherChain';
import type { GeoPoint, Sourced, WeatherDay, WeatherHour, WeatherNow, WeatherProvider } from '../types';

/**
 * The chain's rule, stated as tests.
 *
 * These are the failures that kept coming back: a stored table with no row for
 * the farmer's cell, a stored reading too old to spray on, and a forecast feed
 * that was never deployed. Each of them used to end at "weather is not
 * available"; each of them must now end at a live Open-Meteo reading.
 */

const point: GeoPoint = { lat: 32.93, lon: 72.86 };

const now = (tempC: number | null, over: Partial<Sourced<WeatherNow>> = {}): Sourced<WeatherNow> => ({
  data: {
    tempC,
    feelsLikeC: null,
    humidityPct: 40,
    precipMm: 0,
    windKph: 8,
    windDir: 'SW',
    conditionText: 'Clear sky',
  },
  sourceLabel: 'Supabase normalised weather',
  observedAt: Date.now(),
  fetchedAt: Date.now(),
  freshness: 'fresh',
  status: 'live',
  ...over,
});

const failedNow = (error: string): Sourced<WeatherNow> =>
  now(null, { status: 'failing', freshness: 'unavailable', error });

const day = (date: string): WeatherDay => ({
  date,
  minC: 18,
  maxC: 31,
  precipMm: 0,
  conditionText: 'Clear sky',
});

const label = (name: string, over: Partial<Sourced<WeatherNow>> = {}): Sourced<WeatherNow> => ({
  ...now(28),
  sourceLabel: name,
  ...over,
});

/** A provider whose three answers are scripted, and which counts its calls. */
function provider(
  name: string,
  answers: {
    current?: Sourced<WeatherNow>;
    forecast?: Sourced<WeatherDay[]>;
    hourly?: Sourced<WeatherHour[]>;
  },
): WeatherProvider & { calls: number } {
  const used = { calls: 0 };
  return {
    name,
    get calls() {
      return used.calls;
    },
    async current() {
      used.calls += 1;
      return answers.current ?? failedNow('nothing');
    },
    async forecast() {
      used.calls += 1;
      return (
        answers.forecast ?? {
          data: [],
          sourceLabel: name,
          observedAt: 0,
          fetchedAt: Date.now(),
          freshness: 'unavailable' as const,
          status: 'failing' as const,
          error: 'nothing',
        }
      );
    },
    ...(answers.hourly
      ? {
          async hourly() {
            used.calls += 1;
            return answers.hourly as Sourced<WeatherHour[]>;
          },
        }
      : {}),
  };
}

describe('chained weather', () => {
  it('prefers the normalised table when it has a usable reading', async () => {
    const table = provider('table', { current: label('Supabase normalised weather') });
    const vendor = provider('vendor', { current: label('Open-Meteo') });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const reading = await weather.current(point);

    expect(reading.sourceLabel).toBe('Supabase normalised weather');
    expect(vendor.calls).toBe(0);
  });

  it('asks Open-Meteo when the table holds no row for this place', async () => {
    const table = provider('table', { current: failedNow('No weather has been observed for this location yet.') });
    const vendor = provider('vendor', { current: label('Open-Meteo') });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const reading = await weather.current(point);

    expect(reading.sourceLabel).toBe('Open-Meteo');
    expect(reading.status).toBe('live');
    expect(reading.data.tempC).toBe(28);
  });

  it('prefers a fresh reading from the next source over an old stored one', async () => {
    const table = provider('table', { current: now(20, { freshness: 'stale' }) });
    const vendor = provider('vendor', { current: label('Open-Meteo') });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const reading = await weather.current(point);

    expect(reading.sourceLabel).toBe('Open-Meteo');
    expect(reading.freshness).toBe('fresh');
  });

  it('keeps an old reading rather than claiming there is none, when nothing fresher answers', async () => {
    const table = provider('table', { current: now(20, { freshness: 'stale' }) });
    const vendor = provider('vendor', { current: failedNow('offline') });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const reading = await weather.current(point);

    expect(reading.data.tempC).toBe(20);
    expect(reading.freshness).toBe('stale');
  });

  it('fills the forecast from Open-Meteo when the table has no forecast feed', async () => {
    const table = provider('table', {
      forecast: {
        data: [],
        sourceLabel: 'Supabase normalised weather',
        observedAt: 0,
        fetchedAt: Date.now(),
        freshness: 'unavailable',
        status: 'failing',
        error: 'Forecast ingestion is not deployed yet.',
      },
    });
    const vendor = provider('vendor', {
      forecast: {
        data: [day('2026-11-30'), day('2026-12-01')],
        sourceLabel: 'Open-Meteo',
        observedAt: Date.now(),
        fetchedAt: Date.now(),
        freshness: 'fresh',
        status: 'live',
      },
    });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const forecast = await weather.forecast(point, 7);

    expect(forecast.data).toHaveLength(2);
    expect(forecast.sourceLabel).toBe('Open-Meteo');
  });

  it('skips a source without an hourly feed instead of treating it as broken', async () => {
    const table = provider('table', { current: label('table') });
    const vendor = provider('vendor', {
      hourly: {
        data: [
          {
            at: Date.now(),
            tempC: 27,
            humidityPct: 45,
            precipMm: 0,
            precipChancePct: 10,
            windKph: 6,
            dewPointC: 14,
            conditionText: 'Clear',
          },
        ],
        sourceLabel: 'Open-Meteo',
        observedAt: Date.now(),
        fetchedAt: Date.now(),
        freshness: 'fresh',
        status: 'live',
      },
    });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const hourly = await weather.hourly?.(point, 6);

    expect(hourly?.data).toHaveLength(1);
  });

  it('reports the first failure, and does not throw, when every source is down', async () => {
    const table = provider('table', { current: failedNow('table is down') });
    const vendor = provider('vendor', { current: failedNow('vendor is down') });
    const weather = new ChainedWeatherProvider([table, vendor]);

    const reading = await weather.current(point);

    expect(reading.status).toBe('failing');
    expect(reading.error).toBe('table is down');
    expect(reading.data.tempC).toBeNull();
  });
});

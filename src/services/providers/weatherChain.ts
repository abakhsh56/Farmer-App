import type { GeoPoint, Sourced, WeatherDay, WeatherHour, WeatherNow, WeatherProvider } from '../types';
import { isWeatherUsable } from '../types';

/**
 * Weather that cannot be "not available" because one source is quiet.
 *
 * The app has two weather sources and, until now, a build picked one at boot:
 * the normalised `weather_readings` table whenever a backend was configured,
 * otherwise Open-Meteo, otherwise the fixture. That choice is why "weather is not
 * working" kept coming back, on every environment, for reasons that had nothing
 * to do with the phone:
 *
 *   · `weather_readings` is filled by a server-side ingest. The app was reading
 *     a table that something else has to keep warm. On a fresh environment, a
 *     new village, a reset database, or an ingest job that stopped, the RPC
 *     answers with no rows and the card says the weather service is down —
 *     while Open-Meteo is one keyless request away.
 *   · `SupabaseWeatherProvider.forecast()` is a stub. It answers "forecast
 *     ingestion is not deployed yet", always, so the day tabs on the Weather
 *     screen were empty in every real build no matter what the ingest did.
 *
 * So the sources are asked in order and the first one that actually has a
 * reading wins — the same rule the dealer list already uses for its two shop
 * systems, for the same reason: a quiet source is not a negative answer.
 *
 *   · a *usable* reading (live, no error, fresh) wins immediately and keeps its
 *     own `sourceLabel`, so the screen and the assistant still say where the
 *     number came from;
 *   · a stale reading is kept as a last resort — better to say "this reading is
 *     out of date" than to claim no weather exists — but a fresh reading from
 *     the next source beats it, because advice may be sprayed on;
 *   · a failed or empty answer does not win, and a provider without an hourly
 *     feed is skipped rather than treated as broken;
 *   · if every source fails, the first failure is returned with its own error,
 *     so a truly offline phone still reads "not available" and pauses advice.
 *
 * The normalised table stays first: it is the shared fact the UI and the
 * assistant are supposed to agree on. Open-Meteo is the floor under it, not a
 * replacement, and it needs no credential.
 */
export class ChainedWeatherProvider implements WeatherProvider {
  /** Names every source it consulted, so a report can say what was tried. */
  readonly name: string;

  constructor(private readonly sources: readonly WeatherProvider[]) {
    if (sources.length === 0) throw new Error('A weather chain needs at least one source.');
    this.name = sources.map((source) => source.name).join(' or ');
  }

  async current(point: GeoPoint): Promise<Sourced<WeatherNow>> {
    const answered: Sourced<WeatherNow>[] = [];
    for (const source of this.sources) {
      const result = await attempt(() => source.current(point));
      if (!result) continue;
      if (isWeatherUsable(result)) return result;
      answered.push(result);
    }

    /* A real number that is merely old still beats "no reading at all": the
       screen has a distinct, honest state for it ("out of date"). */
    const stale = answered.find((result) => result.status !== 'failing' && result.data.tempC !== null);
    return stale ?? answered[0] ?? offline('current');
  }

  async forecast(point: GeoPoint, days: number): Promise<Sourced<WeatherDay[]>> {
    const answered: Sourced<WeatherDay[]>[] = [];
    for (const source of this.sources) {
      const result = await attempt(() => source.forecast(point, days));
      if (!result) continue;
      if (result.status !== 'failing' && result.data.length > 0) return result;
      answered.push(result);
    }
    /* Every source is empty: return the empty answer as one of them reported it,
       so the screen says "no reading" instead of inventing days. */
    return answered.find((result) => result.status !== 'failing') ?? answered[0] ?? offline('forecast');
  }

  async hourly(point: GeoPoint, hours?: number): Promise<Sourced<WeatherHour[]>> {
    const answered: Sourced<WeatherHour[]>[] = [];
    for (const source of this.sources) {
      const readHourly = source.hourly;
      if (!readHourly) continue;
      const result = await attempt(() => readHourly.call(source, point, hours));
      if (!result) continue;
      if (result.status !== 'failing' && result.data.length > 0) return result;
      answered.push(result);
    }
    return answered.find((result) => result.status !== 'failing') ?? answered[0] ?? offline('hourly');
  }
}

/** A source that throws is a source that did not answer — never a crash. */
async function attempt<T>(read: () => Promise<Sourced<T>>): Promise<Sourced<T> | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

function offline(what: 'current' | 'forecast' | 'hourly'): Sourced<never> {
  const data =
    what === 'current'
      ? {
          tempC: null,
          feelsLikeC: null,
          humidityPct: null,
          precipMm: null,
          windKph: null,
          windDir: null,
          conditionText: null,
        }
      : [];
  return {
    data: data as never,
    sourceLabel: 'Weather',
    observedAt: 0,
    fetchedAt: Date.now(),
    freshness: 'unavailable',
    status: 'failing',
    error: 'No weather source could be reached.',
  };
}

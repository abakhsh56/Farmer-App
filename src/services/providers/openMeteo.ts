/**
 * Live weather, from Open-Meteo.
 *
 * This is the first provider in the app that talks to a real vendor, and it is
 * the one that needs no credential: Open-Meteo is keyless, which makes "live
 * weather" reachable before any account exists. The key belongs to the *other*
 * path — the normalised `weather_readings` table, which is where the server-side
 * ingest will put the same numbers when an API key exists.
 *
 * · Three rules are enforced here rather than left to the screen:
 *
 *   · a failure is reported, never thrown. The contract says a weather service
 *     that cannot be reached is a state the UI renders, not an exception it
 *     catches — the advice pauses and says why.
 *   · a missing number is `null`, never zero. Zero humidity is a fact; "the
 *     source did not report it" is not, and the UI renders them differently.
 *   · the provider's own vocabulary is translated at the boundary. Open-Meteo
 *     answers in WMO codes, so the code becomes both a catalogue key (when the
 *     app has a word for it) and the vendor's own text as a fallback.
 *
 * Times are requested in GMT and parsed as UTC on purpose. The farmer's clock and
 * the server's clock are different clocks, and a reading that arrives "five hours
 * old" because of an offset is how a stale reading gets presented as current.
 */

import type {
  GeoPoint,
  Sourced,
  WeatherDay,
  WeatherHour,
  WeatherNow,
  WeatherProvider,
} from '../types';
import type { MessageKey } from '../../i18n/catalog';

const ENDPOINT = 'https://api.open-meteo.com/v1/forecast';

/** How old a reading may be before the app stops letting advice depend on it. */
const USABLE_AGE_MS = 2 * 60 * 60 * 1000;

/** How long a successful reading is reused before the vendor is asked again. */
const WEATHER_CACHE_MS = 10 * 60 * 1000;

/**
 * How long one vendor call may take before it is abandoned.
 *
 * `fetch` has no timeout of its own, and a phone on a weak cell signal can open a
 * connection that stalls instead of failing — which is what left the weather card
 * on its skeleton for as long as the transport felt like waiting. Eight seconds is
 * longer than this API needs when it is answering at all (about a second) and short
 * enough that a farmer on 2G reaches the "not available" state instead of a spinner
 * that never ends.
 */
const REQUEST_TIMEOUT_MS = 8_000;

/**
 * WMO 4677 weather codes, as Open-Meteo reports them, reduced to the handful of
 * conditions a farmer's screen needs to name.
 */
const CONDITIONS: Readonly<Record<number, { text: string; key: MessageKey }>> = {
  0: { text: 'Clear sky', key: 'weather.condition.clear' },
  1: { text: 'Mainly clear', key: 'weather.condition.mainlyClear' },
  2: { text: 'Partly cloudy', key: 'weather.condition.partlyCloudy' },
  3: { text: 'Overcast', key: 'weather.condition.overcast' },
  45: { text: 'Fog', key: 'weather.condition.fog' },
  48: { text: 'Depositing rime fog', key: 'weather.condition.fog' },
  51: { text: 'Light drizzle', key: 'weather.condition.drizzle' },
  53: { text: 'Drizzle', key: 'weather.condition.drizzle' },
  55: { text: 'Dense drizzle', key: 'weather.condition.drizzle' },
  56: { text: 'Light freezing drizzle', key: 'weather.condition.drizzle' },
  57: { text: 'Freezing drizzle', key: 'weather.condition.drizzle' },
  61: { text: 'Light rain', key: 'weather.condition.rain' },
  63: { text: 'Rain', key: 'weather.condition.rain' },
  65: { text: 'Heavy rain', key: 'weather.condition.rain' },
  66: { text: 'Light freezing rain', key: 'weather.condition.rain' },
  67: { text: 'Freezing rain', key: 'weather.condition.rain' },
  71: { text: 'Light snow', key: 'weather.condition.snow' },
  73: { text: 'Snow', key: 'weather.condition.snow' },
  75: { text: 'Heavy snow', key: 'weather.condition.snow' },
  77: { text: 'Snow grains', key: 'weather.condition.snow' },
  80: { text: 'Light rain showers', key: 'weather.condition.showers' },
  81: { text: 'Rain showers', key: 'weather.condition.showers' },
  82: { text: 'Violent rain showers', key: 'weather.condition.showers' },
  85: { text: 'Snow showers', key: 'weather.condition.snow' },
  86: { text: 'Heavy snow showers', key: 'weather.condition.snow' },
  95: { text: 'Thunderstorm', key: 'weather.condition.thunderstorm' },
  96: { text: 'Thunderstorm with hail', key: 'weather.condition.thunderstorm' },
  99: { text: 'Thunderstorm with heavy hail', key: 'weather.condition.thunderstorm' },
};

/** Sixteen points, because a farmer reads "NW", not "315°". */
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

function compass(degrees: number | null): string | null {
  if (degrees === null || !Number.isFinite(degrees)) return null;
  const index = Math.round(((degrees % 360) + 360) % 360 / 22.5) % 16;
  return COMPASS[index] ?? null;
}

/** A number the source actually reported, or null. Never a stand-in for zero. */
function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** `2026-10-03T07:15` in GMT, with or without seconds. */
function parseStamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const withSeconds = /T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  const parsed = Date.parse(`${withSeconds}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

const CURRENT_FIELDS = [
  'temperature_2m',
  'relative_humidity_2m',
  'apparent_temperature',
  'is_day',
  'wind_direction_10m',
  'wind_speed_10m',
  'precipitation',
  'weather_code',
  'dew_point_2m',
].join(',');

const DAILY_FIELDS = [
  'temperature_2m_max',
  'temperature_2m_min',
  'apparent_temperature_max',
  'apparent_temperature_min',
  'precipitation_sum',
  'precipitation_probability_max',
  'weather_code',
  'wind_speed_10m_max',
].join(',');

export function emptyWeatherNow(): WeatherNow {
  return {
    tempC: null,
    feelsLikeC: null,
    humidityPct: null,
    precipMm: null,
    windKph: null,
    windDir: null,
    conditionText: null,
  };
}

export class OpenMeteoWeatherProvider implements WeatherProvider {
  readonly name = 'Open-Meteo';

  /**
   * The last successful reading per rounded location, for ten minutes.
   *
   * Home unmounts when the farmer visits another tab, so returning to it used
   * to re-run the same vendor call and show the weather skeleton for the second
   * Open-Meteo takes to answer. A reading minutes old is still the reading the
   * screen describes — its own age label and freshness rules remain in force —
   * and the cache belongs to the provider instance, so a new launch starts clean.
   */
  private readonly recent = new Map<string, { at: number; reading: Sourced<WeatherNow> }>();

  constructor(
    /*
     * A wrapper, not `fetch` itself.
     *
     * `this.fetchImpl(url)` hands fetch a receiver that is not the global object,
     * and every Chromium-based browser brand-checks that receiver:
     * "Failed to execute 'fetch' on 'Window': Illegal invocation". Node and jsdom
     * do not enforce it, so a suite that injects fetch never sees the bug — the
     * app did, in every browser, on every call. The wrapper always calls fetch as
     * a plain function, and resolves it at call time so a test can swap the
     * global afterwards.
     */
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    private readonly endpoint: string = ENDPOINT,
    private readonly now: () => number = Date.now,
  ) {}

  /** The URL, exposed so a test can assert the request rather than the reply. */
  url(point: GeoPoint, query: string, timezone = 'GMT'): string {
    const params = new URLSearchParams({
      latitude: String(point.lat),
      longitude: String(point.lon),
      timezone,
    });
    return `${this.endpoint}?${params.toString()}&${query}`;
  }

  /**
   * One request, with a deadline.
   *
   * `Promise.race` rather than trusting the abort alone: aborting is the polite
   * half — it stops the bytes and the radio work — but a transport that ignores the
   * signal would still leave the caller waiting for ever. The race releases the
   * screen either way, and the abort is what stops a request nobody will read from
   * running on in the background.
   */
  private async request(url: string): Promise<Response> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`Open-Meteo did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.`));
      }, REQUEST_TIMEOUT_MS);
    });

    try {
      return await Promise.race([this.fetchImpl(url, { signal: controller.signal }), deadline]);
    } finally {
      // Cleared on the answering path too, so a fast reply leaves no timer behind.
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async get(
    point: GeoPoint,
    query: string,
    timezone = 'GMT',
  ): Promise<Record<string, unknown>> {
    const response = await this.request(this.url(point, query, timezone));
    if (!response.ok) {
      throw new Error(`Open-Meteo answered ${response.status}.`);
    }
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object') {
      throw new Error('Open-Meteo returned something that is not a forecast.');
    }
    return body as Record<string, unknown>;
  }

  async current(point: GeoPoint): Promise<Sourced<WeatherNow>> {
    const cacheKey = `${point.lat.toFixed(3)},${point.lon.toFixed(3)}`;
    const cached = this.recent.get(cacheKey);
    if (cached && this.now() - cached.at < WEATHER_CACHE_MS) return cached.reading;

    const fetchedAt = this.now();
    try {
      const body = await this.get(point, `current=${CURRENT_FIELDS}`);
      const current = (body.current ?? {}) as Record<string, unknown>;
      const observedAt = parseStamp(current.time) ?? fetchedAt;
      const code = num(current.weather_code);
      const condition = code === null ? undefined : CONDITIONS[code];

      const reading: Sourced<WeatherNow> = {
        data: {
          tempC: num(current.temperature_2m),
          feelsLikeC: num(current.apparent_temperature),
          humidityPct: num(current.relative_humidity_2m),
          precipMm: num(current.precipitation),
          windKph: num(current.wind_speed_10m),
          windDir: compass(num(current.wind_direction_10m)),
          /* The vendor's own wording is kept even when it is translated, so a
             locale without a key still shows a sentence rather than a code. */
          conditionText: condition?.text ?? null,
          conditionKey: condition?.key,
          dewPointC: num(current.dew_point_2m),
        },
        sourceLabel: this.name,
        observedAt,
        fetchedAt,
        freshness: fetchedAt - observedAt <= USABLE_AGE_MS ? 'fresh' : 'stale',
        status: 'live',
      };

      if (this.recent.size >= 24) {
        const oldest = this.recent.keys().next().value;
        if (oldest !== undefined) this.recent.delete(oldest);
      }
      this.recent.set(cacheKey, { at: fetchedAt, reading });
      return reading;
    } catch (error) {
      return {
        data: emptyWeatherNow(),
        sourceLabel: this.name,
        observedAt: fetchedAt,
        fetchedAt,
        freshness: 'unavailable',
        status: 'failing',
        error: error instanceof Error ? error.message : 'Open-Meteo could not be reached.',
      };
    }
  }

  /**
   * The next day, hour by hour.
   *
   * Requested in Pakistan Standard Time, because "6 to 9 AM" on the card must be
   * the farmer's morning and not UTC's. The vendor answers without an offset, so
   * it is attached here rather than left to the device's clock — a phone set to
   * another timezone still reads its own field's hours.
   */
  async hourly(point: GeoPoint, hours = 24): Promise<Sourced<WeatherHour[]>> {
    const fetchedAt = this.now();
    const wanted = Math.max(6, Math.min(Math.trunc(hours), 48));
    try {
      const body = await this.get(
        point,
        'hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation,precipitation_probability,dew_point_2m,weather_code' +
          '&forecast_days=2',
        /* One timezone, set in `url`. Appending a second `timezone` here made
           Open-Meteo answer 400 and left the advisory engine with no hours, which
           is why the card always fell back to the dry summary. */
        'Asia/Karachi',
      );
      const hourly = (body.hourly ?? {}) as Record<string, unknown>;
      const times = Array.isArray(hourly.time) ? hourly.time : [];
      const temps = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
      const humidities = Array.isArray(hourly.relative_humidity_2m)
        ? hourly.relative_humidity_2m
        : [];
      const winds = Array.isArray(hourly.wind_speed_10m) ? hourly.wind_speed_10m : [];
      const rain = Array.isArray(hourly.precipitation) ? hourly.precipitation : [];
      const chances = Array.isArray(hourly.precipitation_probability)
        ? hourly.precipitation_probability
        : [];
      const dew = Array.isArray(hourly.dew_point_2m) ? hourly.dew_point_2m : [];
      const codes = Array.isArray(hourly.weather_code) ? hourly.weather_code : [];

      const out: WeatherHour[] = [];
      for (let index = 0; index < times.length; index += 1) {
        const stamp = times[index];
        if (typeof stamp !== 'string') continue;
        const at = Date.parse(`${stamp}:00+05:00`);
        if (!Number.isFinite(at)) continue;
        const code = num(codes[index]);
        out.push({
          at,
          tempC: num(temps[index]),
          humidityPct: num(humidities[index]),
          windKph: num(winds[index]),
          precipMm: num(rain[index]),
          precipChancePct: num(chances[index]),
          dewPointC: num(dew[index]),
          conditionText: code === null ? null : (CONDITIONS[code]?.text ?? null),
          conditionKey: code === null ? undefined : CONDITIONS[code]?.key,
        });
      }

      return {
        data: out.slice(0, wanted),
        sourceLabel: this.name,
        observedAt: fetchedAt,
        fetchedAt,
        freshness: 'fresh',
        status: 'live',
      };
    } catch (error) {
      return {
        data: [],
        sourceLabel: this.name,
        observedAt: fetchedAt,
        fetchedAt,
        freshness: 'unavailable',
        status: 'failing',
        error: error instanceof Error ? error.message : 'Open-Meteo could not be reached.',
      };
    }
  }

  async forecast(point: GeoPoint, days: number): Promise<Sourced<WeatherDay[]>> {
    const fetchedAt = this.now();
    const wanted = Math.max(1, Math.min(Math.trunc(days), 16));
    try {
      const body = await this.get(
        point,
        `daily=${DAILY_FIELDS}&forecast_days=${wanted}`,
      );
      const daily = (body.daily ?? {}) as Record<string, unknown>;
      const times = Array.isArray(daily.time) ? daily.time : [];
      const maxes = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max : [];
      const mins = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min : [];
      const feelsMaxes = Array.isArray(daily.apparent_temperature_max)
        ? daily.apparent_temperature_max
        : [];
      const feelsMins = Array.isArray(daily.apparent_temperature_min)
        ? daily.apparent_temperature_min
        : [];
      const rain = Array.isArray(daily.precipitation_sum) ? daily.precipitation_sum : [];
      const chances = Array.isArray(daily.precipitation_probability_max)
        ? daily.precipitation_probability_max
        : [];
      const winds = Array.isArray(daily.wind_speed_10m_max) ? daily.wind_speed_10m_max : [];
      const codes = Array.isArray(daily.weather_code) ? daily.weather_code : [];

      const out: WeatherDay[] = [];
      for (let index = 0; index < times.length; index += 1) {
        const date = times[index];
        if (typeof date !== 'string') continue;
        const code = num(codes[index]);
        out.push({
          date,
          minC: num(mins[index]),
          maxC: num(maxes[index]),
          feelsMinC: num(feelsMins[index]),
          feelsMaxC: num(feelsMaxes[index]),
          precipMm: num(rain[index]),
          precipChancePct: num(chances[index]),
          windMaxKph: num(winds[index]),
          conditionText: code === null ? null : (CONDITIONS[code]?.text ?? null),
          conditionKey: code === null ? undefined : CONDITIONS[code]?.key,
        });
      }

      return {
        data: out,
        sourceLabel: this.name,
        observedAt: fetchedAt,
        fetchedAt,
        freshness: 'fresh',
        status: 'live',
      };
    } catch (error) {
      return {
        data: [],
        sourceLabel: this.name,
        observedAt: fetchedAt,
        fetchedAt,
        freshness: 'unavailable',
        status: 'failing',
        error: error instanceof Error ? error.message : 'Open-Meteo could not be reached.',
      };
    }
  }
}

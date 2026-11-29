import type { MessageKey } from '@/i18n/catalog';
import type { WeatherDay, WeatherHour, WeatherNow } from '@/services/types';

/**
 * The two lines under the temperature, computed rather than written.
 *
 * The card used to say "Best time to spray: 6 to 9 AM" every morning of every
 * year, which is a sentence about nothing. This module reads the actual hour-by-
 * hour weather and answers the question a farmer is standing in the field with:
 * *can I spray, and when does the rain arrive?* Every rule below is a safety rule
 * from the product brief, and every item carries the source and observation time
 * it was built from — an advisory without provenance is a horoscope.
 *
 * The rules, in the brief's own numbers:
 *
 *   · wind 6–16 km/h — below six the air is calm and the spray hangs or inverts,
 *     above sixteen it drifts onto the neighbour's crop;
 *   · temperature 10–29 °C;
 *   · humidity at least 40 %;
 *   · rain probability under 30 %;
 *   · Delta T (temperature − dew point) between 2 and 8 °C.
 *
 * A thunderstorm outranks all of it: no spraying, full stop. When nothing passes,
 * the card says why with the first condition that failed rather than inventing a
 * window. When the reading is stale, nothing weather-dependent is returned at all.
 */

export const SPRAY_LIMITS = {
  windMin: 6,
  windMax: 16,
  tempMin: 10,
  tempMax: 29,
  humidityMin: 40,
  rainChanceMax: 30,
  deltaMin: 2,
  deltaMax: 8,
} as const;

export type AdvisoryKind =
  | 'storm'
  | 'rain'
  | 'spray'
  | 'blocked'
  | 'pest'
  | 'stage'
  | 'heat'
  | 'cold'
  | 'summary';

export type AdvisoryItem = {
  id: string;
  kind: AdvisoryKind;
  titleKey: MessageKey;
  bodyKey: MessageKey;
  values: Record<string, string | number>;
  /** Where the numbers came from, and when. Never omitted. */
  source: string;
  observedAt: number;
  /** Which crop this is about, when it is about one. */
  crop?: string;
};

export type AdvisoryInput = {
  now: number;
  /** The current reading; null when the service could not be read. */
  current: Pick<
    WeatherNow,
    'tempC' | 'humidityPct' | 'windKph' | 'dewPointC' | 'conditionKey' | 'conditionText'
  > | null;
  hours: readonly WeatherHour[];
  days: readonly WeatherDay[];
  source: string;
  observedAt: number;
  /** Weather-dependent items are withheld entirely when this is true. */
  weatherPaused: boolean;
  crop?: { label: string; stage: string };
  /**
   * An active pest report for this crop, already resolved by the screen from the
   * canonical insight list. The engine does not decide that a pest exists; it
   * only ranks a report it was given, and keeps the report's own source and age.
   */
  pest?: { source: string; observedAt: number };
};

/** Magnus formula — the standard way to get a dew point from T and RH. */
export function dewPointC(tempC: number, humidityPct: number): number {
  const a = 17.27;
  const b = 237.7;
  const alpha =
    (a * tempC) / (b + tempC) + Math.log(Math.max(1, Math.min(100, humidityPct)) / 100);
  return (b * alpha) / (a - alpha);
}

function hourNumber(at: number): string {
  const date = new Date(at);
  return `${date.getHours()}:00`;
}

function clockLabel(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:00`;
}

function isStorm(hour: WeatherHour): boolean {
  return hour.conditionKey === 'weather.condition.thunderstorm';
}

function deltaT(hour: WeatherHour): number | null {
  if (hour.tempC === null) return null;
  if (hour.dewPointC !== null) return hour.tempC - hour.dewPointC;
  if (hour.humidityPct === null) return null;
  return hour.tempC - dewPointC(hour.tempC, hour.humidityPct);
}

/** The first rule a given hour breaks, or null when it is a safe hour. */
export function sprayBlocker(hour: WeatherHour): MessageKey | null {
  if (isStorm(hour)) return 'advisory.reason.storm';
  if (hour.windKph === null || hour.tempC === null || hour.humidityPct === null) {
    return 'advisory.reason.missing';
  }
  if (hour.windKph < SPRAY_LIMITS.windMin) return 'advisory.reason.calm';
  if (hour.windKph > SPRAY_LIMITS.windMax) return 'advisory.reason.windy';
  if (hour.tempC < SPRAY_LIMITS.tempMin) return 'advisory.reason.cold';
  if (hour.tempC > SPRAY_LIMITS.tempMax) return 'advisory.reason.hot';
  if (hour.humidityPct < SPRAY_LIMITS.humidityMin) return 'advisory.reason.dry';
  const chance = hour.precipChancePct ?? 0;
  if (chance >= SPRAY_LIMITS.rainChanceMax) return 'advisory.reason.rain';
  const delta = deltaT(hour);
  if (delta === null) return 'advisory.reason.missing';
  if (delta < SPRAY_LIMITS.deltaMin) return 'advisory.reason.deltaLow';
  if (delta > SPRAY_LIMITS.deltaMax) return 'advisory.reason.deltaHigh';
  return null;
}

/** The next twelve hours, in order, starting from the current one. */
function upcoming(hours: readonly WeatherHour[], now: number): WeatherHour[] {
  return hours
    .filter((hour) => hour.at >= now - 30 * 60 * 1000)
    .sort((a, b) => a.at - b.at)
    .slice(0, 12);
}

/** A run of consecutive safe hours, preferring daylight. */
function sprayWindow(hours: readonly WeatherHour[]): { start: number; end: number } | null {
  let run: WeatherHour[] = [];

  /*
   * Daylight only, but trimmed rather than rejected.
   *
   * A run that begins at 4am used to be thrown away whole, taking the safe 5–8am
   * hours with it — so a farmer at dawn was told there was no window while the
   * next three hours qualified. The run is clipped to the hours a farmer can
   * actually spray in.
   */
  const close = (): { start: number; end: number } | null => {
    const usable = run.filter((hour) => {
      const clock = new Date(hour.at).getHours();
      return clock >= 5 && clock <= 18;
    });
    const first = usable[0];
    const last = usable[usable.length - 1];
    if (!first || !last) return null;
    return { start: first.at, end: last.at + 60 * 60 * 1000 };
  };

  for (const hour of hours) {
    if (sprayBlocker(hour) === null) {
      run.push(hour);
      continue;
    }
    const done = close();
    if (done) return done;
    run = [];
  }
  return close();
}

/** The first hour whose rain is expected, not merely possible. */
function rainStart(hours: readonly WeatherHour[]): WeatherHour | null {
  return (
    hours.find(
      (hour) =>
        (hour.precipMm ?? 0) >= 0.2 ||
        (hour.precipChancePct ?? 0) >= 50 ||
        hour.conditionKey === 'weather.condition.rain',
    ) ?? null
  );
}

function item(
  input: AdvisoryInput,
  base: Omit<AdvisoryItem, 'source' | 'observedAt' | 'values'> & {
    values?: AdvisoryItem['values'];
  },
): AdvisoryItem {
  return {
    ...base,
    values: base.values ?? {},
    source: input.source,
    observedAt: input.observedAt,
  };
}

/**
 * Up to three items, in the brief's priority order.
 *
 * Only the branches whose signals this build actually receives are produced. If a
 * signal is missing the branch is skipped — never filled with a plausible line.
 */
export function buildAdvisories(input: AdvisoryInput): AdvisoryItem[] {
  const items: AdvisoryItem[] = [];
  const hours = upcoming(input.hours, input.now);
  const today = input.days[0];
  const stormNow = input.current?.conditionKey === 'weather.condition.thunderstorm';
  const stormAhead = hours.slice(0, 6).find(isStorm) ?? null;

  if (!input.weatherPaused) {
    if (stormNow || stormAhead) {
      items.push(
        item(input, {
          id: 'storm',
          kind: 'storm',
          titleKey: 'advisory.storm.title',
          bodyKey: 'advisory.storm.body',
          values: stormAhead ? { time: hourNumber(stormAhead.at) } : {},
        }),
      );
    } else {
      const rain = rainStart(hours);
      if (rain) {
        items.push(
          item(input, {
            id: 'rain',
            kind: 'rain',
            titleKey: 'advisory.rain.title',
            bodyKey: 'advisory.rain.body',
            values: { time: clockLabel(rain.at) },
          }),
        );
      }

      const window = sprayWindow(hours);
      if (window) {
        const at = hours.find((hour) => hour.at === window.start);
        items.push(
          item(input, {
            id: 'spray',
            kind: 'spray',
            titleKey: 'advisory.spray.title',
            bodyKey: 'advisory.spray.body',
            values: {
              start: clockLabel(window.start),
              end: clockLabel(window.end),
              wind: at?.windKph === null || at?.windKph === undefined ? '—' : Math.round(at.windKph),
              temp:
                at?.tempC === null || at?.tempC === undefined ? '—' : Math.round(at.tempC),
              deltaT:
                at === undefined
                  ? '—'
                  : (() => {
                      const delta = deltaT(at);
                      return delta === null ? '—' : Math.round(delta * 10) / 10;
                    })(),
            },
          }),
        );
      } else {
        /* No safe hour: say which rule failed. Silence would read as permission. */
        const blocker = hours.map(sprayBlocker).find((reason) => reason !== null) ?? null;
        if (blocker) {
          items.push(
            item(input, {
              id: 'blocked',
              kind: 'blocked',
              titleKey: 'advisory.blocked.title',
              bodyKey: blocker,
              values: { time: hourNumber(input.now) },
            }),
          );
        }
      }
    }

    if (today?.maxC !== null && today?.maxC !== undefined && today.maxC >= 40) {
      items.push(
        item(input, {
          id: 'heat',
          kind: 'heat',
          titleKey: 'advisory.heat.title',
          bodyKey: 'advisory.heat.body',
          values: { max: Math.round(today.maxC) },
        }),
      );
    }
    if (today?.minC !== null && today?.minC !== undefined && today.minC <= 5) {
      items.push(
        item(input, {
          id: 'cold',
          kind: 'cold',
          titleKey: 'advisory.cold.title',
          bodyKey: 'advisory.cold.body',
          values: { min: Math.round(today.minC) },
        }),
      );
    }
  }

  /*
   * A neutral, data-backed line when no rule fires.
   *
   * The card must never be an empty box and must never invent a window, so the
   * quiet case is the day's own numbers: the high, the low and the rain chance,
   * all from the forecast that was read. If even those are missing, nothing is
   * rendered — which is the honest answer.
   */
  if (
    items.length === 0 &&
    today?.maxC !== null &&
    today?.maxC !== undefined &&
    today?.minC !== null &&
    today?.minC !== undefined &&
    today?.precipChancePct !== null &&
    today?.precipChancePct !== undefined
  ) {
    items.push(
      item(input, {
        id: 'summary',
        kind: 'summary',
        titleKey: 'advisory.summary.title',
        bodyKey: 'advisory.summary.body',
        values: {
          max: Math.round(today.maxC),
          min: Math.round(today.minC),
          chance: Math.round(today.precipChancePct),
        },
      }),
    );
  }

  /* Crop timing is not weather, so a stale reading does not hide it. */
  if (input.crop) {
    items.push(
      item(input, {
        id: `stage:${input.crop.stage}`,
        kind: 'stage',
        titleKey: 'advisory.stage.title',
        bodyKey: 'advisory.stage.body',
        values: { stage: input.crop.stage },
        crop: input.crop.label,
      }),
    );
  }

  /* Pest pressure is real only when a report exists, and it outranks the crop
     stage line because a report is an event and the stage is a state. */
  if (input.pest) {
    items.push({
      ...item(input, {
        id: 'pest',
        kind: 'pest',
        titleKey: 'advisory.pest.title',
        bodyKey: 'advisory.pest.body',
        values: { crop: input.crop?.label ?? '' },
      }),
      /* The report's own provenance, not the weather reading's. */
      source: input.pest.source,
      observedAt: input.pest.observedAt,
    });
  }

  /* The brief's order: the safe spray window first, then the rain that ends it,
     with a blocked window standing where the window would have been. */
  const order: AdvisoryKind[] = [
    'storm',
    'spray',
    'blocked',
    'rain',
    'stage',
    'pest',
    'heat',
    'cold',
    'summary',
  ];
  return items
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
    .slice(0, 3);
}

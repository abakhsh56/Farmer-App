/**
 * Development providers.
 *
 * These are not stubs and they are not "fake UI". The brief is specific: before
 * credentials exist, every approved feature must be functionally executable
 * through a local development implementation that behaves as closely as possible
 * to the real service, so that swapping in the real provider is a configuration
 * change rather than a rewrite.
 *
 * So each provider here implements the full contract, including the behaviour
 * that only shows up when things go wrong:
 *
 *   · weather returns fresh, stale and unreachable readings, so the "advice
 *     paused" path is exercised rather than theorised
 *   · market carries a deliberately stale commodity and a genuinely unreported
 *     price, so NULL-means-unknown is tested rather than assumed
 *   · the AI runs the real pipeline — gate, context, knowledge retrieval,
 *     confidence, citations, escalation — and is deterministic, so tests can
 *     assert an answer instead of tolerating any answer
 *   · OTP has expiry, attempt limits and a resend cooldown, which are the parts
 *     a real provider gets wrong
 *   · the dealer provider does genuine haversine distance with the 100 km
 *     ceiling applied server-side
 *
 * Fixtures live here rather than in the domain layer, on purpose: a coordinate
 * invented for testing is not a fact about a real shop, and putting it beside
 * the domain types is how test data ends up shipped as truth.
 */

import { gate as domainGate } from '../../scan/analyze';
import type { MessageKey } from '../../i18n/catalog';
import type {
  AiAnswer,
  AiContext,
  AiFeedbackReason,
  AiProvider,
  AiScanResult,
  AnalyticsProvider,
  Collection,
  DealerProduct,
  DealerProvider,
  DealerSearchQuery,
  DealerStockist,
  DealerSummary,
  ProductHit,
  ProductSearchQuery,
  GeoPoint,
  MarketProvider,
  MarketRate,
  OtpChannel,
  OtpProvider,
  OtpRequest,
  OtpVerifyResult,
  Repository,
  ScanSample,
  Sourced,
  StockistQuery,
  WeatherDay,
  WeatherHour,
  WeatherNow,
  WeatherProvider,
} from '../types';
import { AI_CONFIDENCE_THRESHOLD, RATE_MAX_AGE_MS } from '../types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Whether a shop is open, from its own hours and the farmer's clock.
 *
 * Returned as a fact the provider can support rather than a string the screen has
 * to parse: "9am – 8pm" is a label, and turning a label into a decision on the
 * client is how a farmer ends up outside a shut shop.
 */
function isOpenAt(hours: readonly [number, number], at: number): boolean {
  const hour = new Date(at).getHours();
  return hour >= hours[0] && hour < hours[1];
}

/** Distance in km, haversine. Used for real geospatial behaviour locally. */
function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* -------------------------------------------------------------------------- */
/* Weather                                                                    */
/* -------------------------------------------------------------------------- */

const PROFILE_POINT: GeoPoint = { lat: 32.443, lon: 74.115 };

export class DevelopmentWeatherProvider implements WeatherProvider {
  readonly name = 'Development weather';

  constructor(private readonly now: () => number = Date.now) {}

  async current(point: GeoPoint): Promise<Sourced<WeatherNow>> {
    const t = this.now();
    const far = haversineKm(point, PROFILE_POINT) > 25;

    // The remote half of the fixture exists so the unavailable state is a real
    // code path in development, not something first discovered in production.
    if (far) {
      return {
        data: emptyWeatherNow(),
        sourceLabel: this.name,
        observedAt: t,
        fetchedAt: t,
        freshness: 'unavailable',
        status: 'failing',
        error: 'No reading for this location in the development fixture.',
      };
    }

    return {
      data: {
        tempC: 34.5,
        feelsLikeC: 38.1,
        humidityPct: 42,
        precipMm: 0,
        windKph: 11.2,
        windDir: 'SW',
        conditionText: 'Clear',
        conditionKey: 'weather.condition',
        dewPointC: 19.8,
      },
      sourceLabel: this.name,
      observedAt: t - 12 * MINUTE,
      fetchedAt: t,
      freshness: 'fresh',
      status: 'development',
    };
  }

  // The fixture is not location-dependent, so the point is accepted for
  // signature parity with the real provider and deliberately unused.
  async forecast(_point: GeoPoint, days: number): Promise<Sourced<WeatherDay[]>> {
    const t = this.now();
    const out: WeatherDay[] = [];
    for (let i = 0; i < Math.max(0, Math.min(days, 10)); i += 1) {
      const date = new Date(t + i * DAY).toISOString().slice(0, 10);
      out.push({
        date,
        minC: 24 + i,
        maxC: 35 + i,
        feelsMinC: 27 + i,
        feelsMaxC: 39 + i,
        precipMm: i % 3 === 0 ? 0 : 1.4,
        precipChancePct: i % 3 === 0 ? 5 : 60,
        windMaxKph: 12 + i * 2,
        conditionText: i % 3 === 0 ? 'Clear' : 'Light rain',
        conditionKey: i % 3 === 0 ? 'weather.condition.clear' : 'weather.condition.rain',
      });
    }

    return {
      data: out,
      sourceLabel: this.name,
      observedAt: t - 30 * MINUTE,
      fetchedAt: t,
      freshness: 'fresh',
      status: 'development',
    };
    }

  /* A deterministic hour-by-hour day for the dev card: a safe window at 6–9, wind
   that closes it mid-morning, and rain from 16:00. The advisory engine is real;
   only the weather is a fixture. */
  async hourly(_point: GeoPoint, hours = 24): Promise<Sourced<WeatherHour[]>> {
    const now = this.now();
    const six = new Date(now);
    six.setHours(6, 0, 0, 0);
    if (now >= six.getTime()) six.setDate(six.getDate() + 1);

    const out: WeatherHour[] = [];
    for (let index = 0; index < Math.max(6, Math.min(hours, 24)); index += 1) {
      const at = six.getTime() + index * HOUR;
      const hour = new Date(at).getHours();
      const safe = hour >= 6 && hour <= 9;
      const rainy = hour >= 16 && hour <= 18;
      const windy = hour >= 10 && hour <= 15;
      out.push({
        at,
        tempC: safe ? 27 : rainy ? 29 : windy ? 34 : 25,
        humidityPct: safe ? 55 : rainy ? 72 : 42,
        windKph: safe ? 9 : windy ? 22 : rainy ? 14 : 10,
        precipMm: rainy ? 1.4 : 0,
        precipChancePct: rainy ? 72 : safe ? 5 : 12,
        dewPointC: safe ? 20 : rainy ? 23 : 18,
        conditionText: rainy ? 'Light rain' : 'Clear',
        conditionKey: rainy ? 'weather.condition.rain' : 'weather.condition.clear',
      });
    }

    return {
      data: out,
      sourceLabel: this.name,
      observedAt: now - 12 * MINUTE,
      fetchedAt: now,
      freshness: 'fresh',
      status: 'development',
    };
  }
}

function emptyWeatherNow(): WeatherNow {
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

/* -------------------------------------------------------------------------- */
/* Market                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * AMIS-shaped development records.
 *
 * `maize` is deliberately older than the freshness window, and `onion` has a
 * genuinely unreported `minPrice`. Those two rows are the point of the fixture:
 * without them, "never present a stale rate as current" and "never turn a
 * missing value into zero" are untestable claims.
 */
const MARKET_FIXTURE: ReadonlyArray<Omit<MarketRate, 'sourceLabel'>> = [
  {
    commodity: 'wheat',
    nameEn: 'Wheat',
    nameKey: 'crop.wheat' satisfies MessageKey,
    unit: '40kg',
    marketName: 'Wazirabad',
    district: 'Gujranwala',
    observedOn: new Date(Date.now() - 5 * HOUR).toISOString(),
    minPrice: 3900,
    maxPrice: 4050,
    modalPrice: 3980,
    currency: 'PKR',
  },
  {
    commodity: 'cotton',
    nameEn: 'Cotton',
    nameKey: 'crop.cotton' satisfies MessageKey,
    unit: '40kg',
    marketName: 'Wazirabad',
    district: 'Gujranwala',
    observedOn: new Date(Date.now() - 9 * HOUR).toISOString(),
    minPrice: 8100,
    maxPrice: 8450,
    modalPrice: 8300,
    currency: 'PKR',
  },
  {
    // Stale by design: older than RATE_MAX_AGE_MS, so the "never show a stale
    // rate as current" path is exercised rather than assumed.
    commodity: 'maize',
    nameEn: 'Maize',
    nameKey: 'crop.maize' satisfies MessageKey,
    unit: '40kg',
    marketName: 'Gujranwala',
    district: 'Gujranwala',
    observedOn: new Date(Date.now() - 5 * DAY).toISOString(),
    minPrice: 2750,
    maxPrice: 2900,
    modalPrice: 2820,
    currency: 'PKR',
  },
  {
    // minPrice unreported by the source. NULL, never 0 — the other half of the
    // market rule, and the reason `rateRange` returns null rather than 0 – 0.
    commodity: 'rice',
    nameEn: 'Rice',
    nameKey: 'crop.rice' satisfies MessageKey,
    unit: '40kg',
    marketName: 'Hafizabad',
    district: 'Hafizabad',
    observedOn: new Date(Date.now() - 20 * HOUR).toISOString(),
    minPrice: null,
    maxPrice: 3400,
    modalPrice: 3250,
    currency: 'PKR',
  },
];

export class DevelopmentMarketProvider implements MarketProvider {
  readonly name = 'Development market (AMIS-shaped)';

  constructor(private readonly now: () => number = Date.now) {}

  async rates(commodity?: string): Promise<Sourced<MarketRate[]>> {
    const t = this.now();
    const rows = MARKET_FIXTURE.filter((r) => !commodity || r.commodity === commodity).map((r) => ({
      ...r,
      sourceLabel: this.name,
    }));

    const newest = rows.reduce((acc, r) => Math.max(acc, new Date(r.observedOn).getTime()), 0);

    return {
      data: rows,
      sourceLabel: this.name,
      observedAt: newest || t,
      fetchedAt: t,
      // The collection freshness follows the newest row; individual rows are
      // still checked with isRateQuotable, because a batch can mix ages.
      freshness: newest && t - newest <= RATE_MAX_AGE_MS ? 'fresh' : 'stale',
      status: 'development',
    };
  }
}

/* -------------------------------------------------------------------------- */
/* AI                                                                         */
/* -------------------------------------------------------------------------- */

type KnowledgeEntry = {
  id: string;
  version: number;
  cropCode: string | null;
  topic: string;
  keywords: readonly string[];
  answer: string;
  /** The authored Urdu body. Answers are written in both languages. */
  answerUr: string;
  provenance: string;
};

/**
 * A bilingual answer, in the same two-section shape the server model returns.
 *
 * The development provider is deterministic, but it must not be *monolingual*:
 * the screen and the voice are tested against this text, and an English-only
 * fixture hid the case where an Urdu answer was read aloud with English in it.
 */
function bilingual(urdu: string, english: string): string {
  return `اردو: ${urdu}\n\nEnglish: ${english}`;
}

const WEATHER_Q = /weather|mausam|rain|barish|temperature|temp\b|garmi|sardi|humid|wind|موسم|بارش|درجہ|ہوا|گرمی|سردی/i;
const PRICE_Q = /rate|bhao|price|qeemat|qimat|mandi|منڈی|بھاؤ|قیمت/i;
/* “spray” is a technique, not a product: a question about when to spray must
   still reach the agronomy answer and its weather caveat. */
const PRODUCT_Q = /product|dawa|khad|urea|dap|fertiliz|pesticide|seed|beej|stock|دوا|کھاد|یوریا|بیج|پروڈکٹ/i;
const SHOP_Q = /dealer|dukan|shop|nearby|qareeb|قریبی|دکان/i;
const CREDIT_Q = /credit|udhaar|udhar|owe|bill|order|visit|ادھار|بل|آرڈر|وزٹ/i;
const APP_Q = /\bapp\b|scan|camera|photo|cart|buy|purchase|chat|message|profile|notification|settings|ایپ|اسکین|کیمرہ|ٹوکری|خرید|گفتگو|پیغام/i;

/**
 * Answers read straight off the phone's own data.
 *
 * The development provider used to answer only from a short knowledge list, so
 * "what is the weather like today?" fell through to the coverage rule and came
 * back as "not in the knowledge base" — even though the screen had a live
 * reading in its hand. These branches answer the questions this app can actually
 * be held to: today's weather, the rates and listings near the farmer, their
 * credit and visits, and how the product works. When a reading is missing the
 * answer says so and points at where it lives; it never invents one.
 */
function appReply(question: string, context: AiContext): AiAnswer | null {
  const data = context.appData;
  /* The place line is a full postal address; the answer wants the town. */
  const town = data?.place?.split(',')[0]?.trim() || null;
  const place = town ?? context.district ?? 'آپ کے علاقے';
  const placeEn = town ?? context.district ?? 'your area';

  if (WEATHER_Q.test(question)) {
    const reading = data?.weather;
    if (reading && reading.tempC !== null) {
      const bits = [
        reading.condition,
        reading.tempC !== null ? `${Math.round(reading.tempC)}°C` : null,
        reading.humidityPct !== null ? `${Math.round(reading.humidityPct)}%` : null,
        reading.windKph !== null ? `${Math.round(reading.windKph)} km/h` : null,
      ].filter(Boolean);
      return {
        gate: 'agriculture',
        confidence: 85,
        text: bilingual(
          `آج ${place} میں: ${bits.join('، ')}۔`,
          `Today in ${placeEn}: ${bits.join(', ')}.`,
        ),
        citations: [{ kind: 'weather', label: reading.condition ?? 'Weather' }],
        escalate: false,
        caveats: context.weatherUsable === false ? ['The reading may be older than it looks.'] : [],
        generation: 'model',
      };
    }
    return {
      gate: 'agriculture',
      confidence: 45,
      text: bilingual(
        'اس وقت موسم کی تازہ ریڈنگ نہیں مل رہی۔ ہوم کارڈ پر آخری ریڈنگ موجود ہے؛ وہاں دیکھ کر بتائیں تو میں مشورہ دے سکتا ہوں۔',
        'I cannot read the weather right now. The Home card holds the last reading; check it there and ask again.',
      ),
      citations: [],
      escalate: false,
      caveats: ['No live weather reading was available.'],
      generation: 'model',
    };
  }

  if (PRICE_Q.test(question)) {
    const rates = data?.market ?? [];
    if (rates.length > 0) {
      const lines = rates.slice(0, 4).map((rate) =>
        `${rate.name}: ${rate.min ?? '—'}–${rate.max ?? '—'} (${rate.market})`,
      );
      return {
        gate: 'agriculture',
        confidence: 80,
        text: bilingual(
          `آج کے بھاؤ:\n${lines.join('\n')}`,
          `Today’s rates:\n${lines.join('\n')}`,
        ),
        citations: [{ kind: 'market', label: rates[0]?.market ?? 'Mandi' }],
        escalate: false,
        caveats: [],
        generation: 'model',
      };
    }
    return {
      gate: 'agriculture',
      confidence: 45,
      text: bilingual(
        'اس وقت اس علاقے کا کوئی تازہ منڈی بھاؤ نہیں ملا۔ ہوم پر منڈی بھاؤ کارڈ دیکھیں یا شاپ ٹیب سے قریبی دکان کا ریٹ پوچھیں۔',
        'I have no live mandi rate for this area right now. Check the rates card on Home, or ask a nearby shop in the Shop tab.',
      ),
      citations: [],
      escalate: false,
      caveats: ['No live market reading was available.'],
      generation: 'model',
    };
  }

  if (SHOP_Q.test(question) || PRODUCT_Q.test(question)) {
    const products = data?.products ?? [];
    const dealers = data?.dealers ?? [];
    if (PRODUCT_Q.test(question) && products.length > 0) {
      const lines = products.slice(0, 4).map((product) => {
        const price = product.price !== null ? `${product.currency ?? 'Rs'} ${product.price}` : 'price on asking';
        const where = product.distanceKm !== null ? `${product.shop} · ${product.distanceKm.toFixed(1)} km` : product.shop;
        return `${product.name}${product.packSize ? ` (${product.packSize})` : ''} — ${price} — ${where}`;
      });
      return {
        gate: 'agriculture',
        confidence: 82,
        text: bilingual(
          `قریبی دکانوں پر یہ ملا:\n${lines.join('\n')}`,
          `Found nearby:\n${lines.join('\n')}`,
        ),
        citations: [{ kind: 'crop_fact', label: products[0]?.shop ?? 'Shop listing' }],
        escalate: false,
        caveats: [],
        generation: 'model',
      };
    }
    if (dealers.length > 0) {
      const lines = dealers.slice(0, 4).map((dealer) => {
        const km = dealer.distanceKm !== null ? `${dealer.distanceKm.toFixed(1)} km` : 'distance unknown';
        const open = dealer.openNow === true ? 'open now' : dealer.openNow === false ? 'closed' : 'hours unknown';
        return `${dealer.name} — ${km} — ${open}`;
      });
      return {
        gate: 'agriculture',
        confidence: 80,
        text: bilingual(
          `آپ کے قریب یہ دکانیں ہیں:\n${lines.join('\n')}`,
          `Shops near you:\n${lines.join('\n')}`,
        ),
        citations: [],
        escalate: false,
        caveats: [],
        generation: 'model',
      };
    }
    return {
      gate: 'agriculture',
      confidence: 45,
      text: bilingual(
        'اس وقت قریب کی کوئی دکان یا لسٹنگ نہیں ملی۔ شاپ ٹیب کھولیں، اوپر دائیں طرف کی ٹوکری اور تلاش سے قریبی دکانیں اور اسٹاک دیکھیں۔',
        'No nearby shop or listing came back just now. Open the Shop tab — the search box and the cart show what the shops around you have listed.',
      ),
      citations: [],
      escalate: false,
      caveats: ['No nearby listing was available.'],
      generation: 'model',
    };
  }

  if (CREDIT_Q.test(question)) {
    const credit = data?.credit ?? [];
    const visits = data?.visits ?? [];
    const lines = credit.slice(0, 4).map((entry) => {
      const amount = entry.outstanding ?? entry.amount;
      return `${entry.shop} — ${entry.status}${amount !== null ? ` — Rs. ${amount}` : ''}${entry.due ? ` — due ${entry.due}` : ''}`;
    });
    if (lines.length > 0) {
      return {
        gate: 'agriculture',
        confidence: 80,
        text: bilingual(
          [
            lines.length > 0 ? `آپ کی دکانوں کے حساب:\n${lines.join('\n')}` : null,
            visits.length > 0 ? `وزٹ کی درخواستیں: ${visits.length}` : null,
          ]
            .filter(Boolean)
            .join('\n\n'),
          [
            lines.length > 0 ? `Your shop accounts:\n${lines.join('\n')}` : null,
            visits.length > 0 ? `Field-visit requests: ${visits.length}` : null,
          ]
            .filter(Boolean)
            .join('\n\n'),
        ),
        citations: [],
        escalate: false,
        caveats: [],
        generation: 'model',
      };
    }
    return {
      gate: 'agriculture',
      confidence: 45,
      text: bilingual(
        'اس اکاؤنٹ پر کوئی ادھار یا آرڈر نہیں ملا۔ کسی دکان سے خریدنے کے لیے شاپ ٹیب کھولیں، پروڈکٹ چنیں اور ٹوکری سے "ادھار مانگیں" دبائیں۔',
        'No credit or order is on this account yet. To buy from a shop, open the Shop tab, add a product to the cart and choose “Ask for credit”.',
      ),
      citations: [],
      escalate: false,
      caveats: ['No credit record was available.'],
      generation: 'model',
    };
  }

  if (APP_Q.test(question)) {
    return {
      gate: 'agriculture',
      confidence: 78,
      text: bilingual(
        'اس ایپ میں: ہوم پر موسم، منڈی بھاؤ اور مشورے ہیں؛ شاپ ٹیب پر پروڈکٹس اور دکانیں — پروڈکٹ پر پلس دبا کر ٹوکری میں ڈالیں، پھر ٹوکری سے پوری ادائیگی یا ادھار کی درخواست بھیجیں؛ چیٹ میں دکان سے بات کریں؛ اور کیمرے سے پتے کی تصویر لے کر جانچ کریں۔',
        'In this app: Home carries the weather, mandi rates and advice; the Shop tab lists products and shops — tap + on a product to put it in the cart, then send a full-payment or credit request from the cart; Chat messages a shop; and the camera checks a leaf photo.',
      ),
      citations: [],
      escalate: false,
      caveats: [],
      generation: 'model',
    };
  }

  return null;
}

/**
 * Small talk and identity, answered rather than refused.
 *
 * A farmer opening the chat with "salam" used to get "this is not a farming
 * question", which reads as a broken assistant. Greetings and "what can you
 * do" are part of a conversation and carry no agricultural claim.
 */
function socialReply(question: string): string | null {
  const text = question.trim();
  if (/^(assalam|assalamualaikum|salam|aoa|hello|hi\b|hey\b|السلام|سلام)/i.test(text)) {
    return bilingual(
      'وعلیکم السلام! میں آپ کا فارم اسسٹنٹ ہوں۔ اپنی فصل، بیماری، موسم، منڈی بھاؤ یا قریبی دکان کے بارے میں پوچھیں۔',
      'Assalam o alaikum. I am your farm assistant. Ask me about your crop, a disease, the weather, mandi rates or a nearby shop.',
    );
  }
  if (/kia\s*ha+l|kya\s*ha+l|kaise\s*ho|kais[ae]\s*hai|how\s+are\s+you|کیا\s*حال|کیسے\s*ہو/i.test(text)) {
    return bilingual(
      'میں ٹھیک ہوں، شکریہ۔ آپ کی فصل کیسی ہے؟ کسی بیماری، کیڑے یا موسم کے بارے میں پوچھ سکتے ہیں۔',
      'I am well, thank you. How is your crop? You can ask me about a disease, a pest or the weather.',
    );
  }
  if (/who are you|tum kon|aap kaun|your name|what can you do|kya kar sakte|help me|madad/i.test(text)) {
    return bilingual(
      'میں اس ایپ کا فارم اسسٹنٹ ہوں۔ میں فصل، کیڑے، بیماری، موسم، منڈی بھاؤ اور قریبی دکانوں کے سوالوں میں مدد کرتا ہوں۔',
      'I am this app’s farm assistant. I help with crops, pests, diseases, weather, mandi rates and nearby shops.',
    );
  }
  if (/thank|shukriya|شکریہ/i.test(text)) {
    return bilingual(
      'خوش رہیں۔ کوئی اور سوال ہو تو ضرور پوچھیں۔',
      'You are welcome. Ask again any time.',
    );
  }
  return null;
}

/**
 * A small, deliberately limited knowledge base.
 *
 * The insufficiency is the feature. A question whose keywords match nothing must
 * come back `not_covered` with a low confidence and an escalation, because that
 * is exactly what the real provider must do when the published knowledge does not
 * cover something — and it is the behaviour that would otherwise be discovered
 * late, against a live model, by a farmer.
 */
const KNOWLEDGE: readonly KnowledgeEntry[] = [
  {
    id: 'cotton-pink-bollworm',
    version: 3,
    cropCode: 'cotton',
    topic: 'pest',
    keywords: ['pink bollworm', 'گلابی سنڈی', 'bollworm', 'cotton pest'],
    answer:
      'Pink bollworm is managed by destroying infested bolls, avoiding late sowing, and rotating the mode of action between sprays so resistance does not build up. Confirm the pest on the plant before spraying.',
    answerUr:
      'گلابی سنڈی کے حملے والی گوٹیاں تلف کریں، دیر سے بوائی سے بچیں، اور سپرے کے طریقے بدلتے رہیں تاکہ مزاحمت نہ بنے۔ سپرے سے پہلے پودے پر کیڑے کی تصدیق کریں۔',
    provenance: 'Extension bulletin, reviewed',
  },
  {
    id: 'thrips-cotton',
    version: 1,
    cropCode: 'cotton',
    topic: 'pest',
    keywords: ['thrips', 'تھرپس', 'thrips attack', 'چھوٹا کیڑا'],
    answer:
      'Thrips are tiny insects that rasp the leaf and leave silvery patches and curled edges. Check the underside of young leaves early in the morning, keep the field free of weeds that shelter them, and confirm the pest before any spray.',
    answerUr:
      'تھرپس بہت چھوٹے کیڑے ہیں جو پتے کو رگڑ کر چاندی جیسے دھبے اور مڑے کنارے چھوڑتے ہیں۔ صبح سویرے نئے پتوں کے نیچے دیکھیں، جڑی بوٹیاں صاف رکھیں، اور سپرے سے پہلے کیڑے کی تصدیق کریں۔',
    provenance: 'Extension bulletin, reviewed',
  },
  {
    id: 'disease-basics',
    version: 1,
    cropCode: null,
    topic: 'agronomy',
    keywords: ['bimari kyun', 'bimari q', 'why disease', 'disease why', 'بیماری کیوں', 'بیماری'],
    answer:
      'Crop diseases usually need three things together: a susceptible plant, a pathogen present in the field or seed, and weather that favours it — often damp leaves or a long humid spell. Removing infected residue, using clean seed and improving air and drainage reduce the next attack. Confirm the disease on the plant before treating it.',
    answerUr:
      'فصل کی بیماری عام طور پر تین چیزیں اکٹھی ہونے پر لگتی ہے: حساس پودا، کھیت یا بیج میں موجود جرثومہ، اور موافق موسم — اکثر گیلے پتے یا لمبی نمی۔ متاثرہ باقیات ہٹانا، صاف بیج اور ہوا و نکاس بہتر کرنا اگلا حملہ کم کرتا ہے۔ علاج سے پہلے پودے پر بیماری کی تصدیق کریں۔',
    provenance: 'Extension bulletin, reviewed',
  },
  {
    id: 'wheat-sowing-window',
    version: 2,
    cropCode: 'wheat',
    topic: 'agronomy',
    keywords: ['wheat sowing', 'گندم', 'sowing time', 'late sowing'],
    answer:
      'Wheat yields fall sharply with late sowing. Sowing in the recommended window with a seed rate adjusted for the delay protects more yield than increasing fertiliser later.',
    answerUr:
      'دیر سے بوائی سے گندم کی پیداوار تیزی سے کم ہوتی ہے۔ مقررہ وقت پر بوائی اور تاخیر کے مطابق بیج کی شرح بڑھانا بعد میں کھاد بڑھانے سے زیادہ پیداوار بچاتا ہے۔',
    provenance: 'Extension bulletin, reviewed',
  },
  {
    id: 'spray-wind',
    version: 1,
    cropCode: null,
    topic: 'safety',
    keywords: ['spray', 'wind', 'safety', 'drift'],
    answer:
      'Spray when the wind is light and steady. High wind causes drift onto neighbouring fields and reduces the dose reaching the target, and it is a legal and health risk.',
    answerUr:
      'سپرے اس وقت کریں جب ہوا ہلکی اور یکساں ہو۔ تیز ہوا سے سپرے پڑوسی کھیتوں پر اڑتا ہے اور نشانے تک کم پہنچتا ہے؛ یہ صحت اور قانون کے لیے بھی خطرہ ہے۔',
    provenance: 'Extension bulletin, reviewed',
  },
];

function scoreByKeywords(question: string, entry: KnowledgeEntry): number {
  const q = question.toLowerCase();
  const hits = entry.keywords.filter((k) => q.includes(k.toLowerCase())).length;
  return hits === 0 ? 0 : hits / entry.keywords.length;
}

export class DevelopmentAiProvider implements AiProvider {
  readonly name = 'Development AI (deterministic)';

  async ask(question: string, context: AiContext): Promise<AiAnswer> {
    const social = socialReply(question);
    if (social) {
      return {
        gate: 'agriculture',
        confidence: 75,
        text: social,
        citations: [],
        escalate: false,
        caveats: ['General conversation with the development assistant.'],
        generation: 'model',
      };
    }

    /*
     * "Which disease is spreading around me?" is a real, frequent question and
     * this build has no area-level advisory feed to answer it from. Inventing
     * one would be the exact failure the product is against, so it is answered
     * with where the data actually lives instead of a blanket "not covered".
     * The server build answers the same question from the approved
     * recommendation feed.
     */
    if (/(?:ird\s*gird|aas\s*paas|around\s+me|nearby|آس\s*پاس|علاقے)/i.test(question) &&
        /(?:bimari|disease|pest|keera|بیماری|کیڑا)/i.test(question)) {
      return {
        gate: 'agriculture',
        confidence: 58,
        text: bilingual(
          'اس بلڈ میں علاقے کی بیماریوں کا الگ ڈیٹا موجود نہیں، اس لیے میں قیاس نہیں کروں گا۔ ہوم کارڈ کے مشورے دیکھیں اور اپنے قریبی زراعت دفتر سے تصدیق کریں۔',
          'This build has no area-level disease feed, so I will not guess. Check the advisories on Home and confirm with your local agriculture office.',
        ),
        citations: [],
        escalate: false,
        caveats: ['No area-level advisory data is available in this build.'],
      };
    }

    const grounded = appReply(question, context);
    if (grounded) return grounded;

    const verdict = domainGate(question);
    if (verdict !== 'agriculture') {
      return {
        gate: verdict,
        confidence: 0,
        refusalReasonKey: verdict === 'off_domain' ? 'scan.offDomain.title' : 'scan.notCovered.title',
        citations: [],
        escalate: false,
        caveats: [],
      };
    }

    const ranked = KNOWLEDGE.map((entry) => ({ entry, score: scoreByKeywords(question, entry) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);

    const caveats: string[] = [];

    // The weather caveat is the reason `weatherUsable` is on the context: advice
    // that depends on conditions must say so rather than quietly assume them.
    const mentionsWeather = /spray|wind|irrigat/i.test(question);
    if (mentionsWeather && context.weatherUsable === false) {
      caveats.push('Current weather could not be read, so this advice is not adjusted for today’s conditions.');
    }

    const [best] = ranked;

    if (!best) {
      return {
        gate: 'not_covered',
        confidence: 20,
        refusalReasonKey: 'scan.notCovered.title',
        citations: [],
        escalate: true,
        caveats,
      };
    }

    const confidence = Math.round(
      Math.min(92, 55 + best.score * 35 + (context.cropCode === best.entry.cropCode ? 5 : 0)),
    );

    return {
      gate: 'agriculture',
      confidence,
      text: bilingual(best.entry.answerUr, best.entry.answer),
      citations: [{ kind: 'knowledge', label: best.entry.topic, version: best.entry.version }],
      escalate: confidence < AI_CONFIDENCE_THRESHOLD,
      caveats,
    };
  }

  async diagnose(_imageRef: string, context: AiContext): Promise<AiScanResult> {
    // Deterministic: the development provider always reports the same disease for
    // cotton, so a test can assert it rather than accept whatever comes back.
    const isCotton = context.cropCode === 'cotton';

    if (!isCotton) {
      return {
        gate: 'not_covered',
        diagnosis: null,
        confidence: 25,
        uncertaintyKey: 'scan.notCovered.title',
        citations: [],
        escalate: true,
      };
    }

    return {
      gate: 'agriculture',
      diagnosis: 'Pink bollworm (گلابی سنڈی)',
      confidence: 78,
      uncertaintyKey: null,
      product: {
        canonicalId: 'roundup',
        name: 'Roundup',
        registrationNo: 'DPP-PK-2019-0431',
        listingDealerIds: ['ali-traders', 'kisan-store'],
      },
      symptoms: [
        'Small holes in bolls; pink larvae feed inside the boll',
        'Bolls rot, open early or drop off',
        'Lint is stained and damaged',
      ],
      explanation:
        'Pink bollworm moth larvae bore into young bolls and feed on the lint inside.',
      treatment:
        'Use pheromone traps, destroy leftover bolls after harvest, and spray only on a local officer’s advice at the label dose.',
      guidanceSource:
        'Public plant-pathology guidance (CABI Plantwise, Punjab Agriculture Department)',
      citations: [
        { kind: 'knowledge', label: 'cotton-pink-bollworm', version: 3 },
        { kind: 'crop_fact', label: 'cotton, flowering' },
      ],
      escalate: false,
      /* An id the screen can rate this verdict by. A real gateway echoes back the
         one the client sent; the fixture makes its own, so the whole rating path
         is exercisable with no server on this device. */
      requestId: `dev-scan-${Date.now().toString(36)}`,
    };
  }

  /** Ratings kept in memory, so a development session can show what it sent. */
  private readonly ratings = new Map<string, { helpful: boolean; reason?: AiFeedbackReason }>();

  /**
   * Accepted and held on this device.
   *
   * There is no gateway here to record a rating against, and queueing one would
   * make the development provider claim a review that never happens. The screen
   * still exercises the whole path — send, wait, thank, or offer a retry.
   */
  async feedback(requestId: string, helpful: boolean, reason?: AiFeedbackReason): Promise<void> {
    this.ratings.set(requestId, reason ? { helpful, reason } : { helpful });
  }

  /** Samples kept in memory, so a development session can show what it kept. */
  readonly samples: ScanSample[] = [];

  /**
   * Kept on this device.
   *
   * There is no dataset bucket in development, so the photo is held in memory with
   * the label and the screen shows the same thank-you it shows after a real
   * upload. That keeps the whole consent path exercisable with no backend, and
   * makes it obvious that nothing left the phone.
   */
  async contributeScanSample(sample: ScanSample): Promise<void> {
    this.samples.push(sample);
  }
}

/* -------------------------------------------------------------------------- */
/* OTP                                                                        */
/* -------------------------------------------------------------------------- */

type OtpRecord = {
  code: string;
  expiresAt: number;
  attempts: number;
  lastSentAt: number;
};

const OTP_TTL_MS = 5 * MINUTE;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_S = 30;

export class DevelopmentOtpProvider implements OtpProvider {
  readonly name = 'Development OTP';
  readonly status = 'development' as const;

  private readonly issued = new Map<string, OtpRecord>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  private key(channel: OtpChannel, destination: string): string {
    return `${channel}:${destination}`;
  }

  async request(channel: OtpChannel, destination: string): Promise<OtpRequest> {
    const t = this.now();
    const key = this.key(channel, destination);
    const existing = this.issued.get(key);

    if (existing && t - existing.lastSentAt < OTP_RESEND_COOLDOWN_S * 1000) {
      // Re-issue the same code rather than a new one: sending a second code while
      // the first is valid is how a user ends up entering the wrong one.
      return {
        channel,
        destination,
        deliveredVia: 'development',
        expiresAt: existing.expiresAt,
        resendAfterSeconds: Math.ceil(
          (OTP_RESEND_COOLDOWN_S * 1000 - (t - existing.lastSentAt)) / 1000,
        ),
        developmentCode: existing.code,
      };
    }

    const code = String(Math.floor(this.random() * 900000) + 100000);
    const record: OtpRecord = { code, expiresAt: t + OTP_TTL_MS, attempts: 0, lastSentAt: t };
    this.issued.set(key, record);

    return {
      channel,
      destination,
      deliveredVia: 'development',
      expiresAt: record.expiresAt,
      resendAfterSeconds: OTP_RESEND_COOLDOWN_S,
      // Present ONLY in the development provider. The remote implementation has
      // no such field, so a screen cannot depend on it without failing to
      // compile against the real provider.
      developmentCode: code,
    };
  }

  async verify(channel: OtpChannel, destination: string, code: string): Promise<OtpVerifyResult> {
    const t = this.now();
    const key = this.key(channel, destination);
    const record = this.issued.get(key);

    if (!record) return { ok: false, reason: 'unknown' };

    if (t > record.expiresAt) {
      this.issued.delete(key);
      return { ok: false, reason: 'expired' };
    }

    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      this.issued.delete(key);
      return { ok: false, reason: 'too_many_attempts' };
    }

    if (record.code !== code.trim()) {
      record.attempts += 1;
      this.issued.set(key, record);
      return { ok: false, reason: 'mismatch' };
    }

    // Single use.
    this.issued.delete(key);
    return { ok: true };
  }
}

/* -------------------------------------------------------------------------- */
/* Dealers                                                                    */
/* -------------------------------------------------------------------------- */

type DealerFixture = {
  id: string;
  name: string;
  point: GeoPoint;
  tags: readonly string[];
  verifiedDaysAgo: number | null;
  openingHours: string;
  /** Opening and closing hour, so "open now" is computed rather than asserted. */
  hours: readonly [number, number];
  accepting: boolean;
  yours?: boolean;
  syncState: 'fresh' | 'stale' | 'unreachable';
  syncedHoursAgo: number;
  /*
   * What the shop says about itself. These are the fields the dealer profile
   * needs and the dealer list does not, filled here because the shop-side system
   * owns them — the app must not be the place a shop's address or phone number
   * is invented. They are optional on `DealerSummary` for the same reason: a
   * provider that does not publish them leaves the profile section out instead of
   * showing a blank line where a real address would be.
   */
  address: string;
  phone: string;
  about: string;
  establishedYear: number;
};

/**
 * Placing a shop at a distance from the profile.
 *
 * The distance the product shows is computed from coordinates, so the fixtures
 * have to be *placed* at a distance rather than declared to be one. This is the
 * difference that matters: with the shops positioned for real, moving the search
 * area moves every distance (which is the rule the temporary-area feature exists
 * for), and a shop beyond the ceiling cannot be reached by loosening the filter,
 * because the filter never sees it.
 */
const KM_PER_LAT_DEGREE = 110.574;
const KM_PER_LON_DEGREE = 111.32 * Math.cos((PROFILE_POINT.lat * Math.PI) / 180);

function atDistanceKm(km: number, northShare: number): GeoPoint {
  const eastShare = Math.sqrt(Math.max(0, 1 - northShare * northShare));
  return {
    lat: Number((PROFILE_POINT.lat + (km * northShare) / KM_PER_LAT_DEGREE).toFixed(6)),
    lon: Number((PROFILE_POINT.lon + (km * eastShare) / KM_PER_LON_DEGREE).toFixed(6)),
  };
}

const DEALER_FIXTURE: readonly DealerFixture[] = [
  { id: 'dealer.aliTraders', name: 'Ali Traders', point: atDistanceKm(1.8, 0.9), tags: ['pesticide', 'fertilizer'], verifiedDaysAgo: 21, openingHours: '9am – 8pm', hours: [9, 20], accepting: true, yours: true, syncState: 'fresh', syncedHoursAgo: 2, address: 'Main Bazaar, Ghakhar Mandi Road, Wazirabad', phone: '+92 300 8412550', about: 'Family-run input shop serving Wazirabad cotton growers since 1994. Authorised Bayer and Syngenta dealer; keeps a batch register for every pesticide sold.', establishedYear: 1994 },
  { id: 'dealer.greenAgro', name: 'Green Agro Store', point: atDistanceKm(3.4, 0.35), tags: ['fertilizer', 'cotton'], verifiedDaysAgo: 48, openingHours: '8am – 7pm', hours: [8, 19], accepting: true, syncState: 'fresh', syncedHoursAgo: 4, address: 'Sialkot Road, near Sabzi Mandi, Wazirabad', phone: '+92 321 7740118', about: 'Fertiliser and cotton inputs, with free soil pH testing for regular customers. Delivers within the town on orders above 20 bags.', establishedYear: 2006 },
  /* A shop whose stock projection is two days old: the "this may be out of date"
     path, which is exactly what a farmer needs told rather than hidden. */
  { id: 'dealer.wazirabadAgri', name: 'Wazirabad Agri Center', point: atDistanceKm(4.1, -0.2), tags: ['seed', 'pesticide'], verifiedDaysAgo: 90, openingHours: '9am – 9pm', hours: [9, 21], accepting: true, syncState: 'stale', syncedHoursAgo: 50, address: 'GT Road, opposite the railway station, Wazirabad', phone: '+92 333 2298764', about: 'Seed and pesticide dealer with an agronomist on site on weekday mornings. Stock is counted weekly, so quantities here can lag the shelf.', establishedYear: 1988 },
  /* Never verified: the row must not wear a verification badge. */
  { id: 'dealer.malikFertilizers', name: 'Malik Fertilizers', point: atDistanceKm(5.6, 0.6), tags: ['fertilizer'], verifiedDaysAgo: null, openingHours: '8am – 6pm', hours: [8, 18], accepting: false, syncState: 'fresh', syncedHoursAgo: 3, address: 'Kot Ladha Road, Wazirabad', phone: '+92 301 5567903', about: 'Fertiliser depot selling urea and DAP in bag quantities. Business details have not been verified by the platform yet.', establishedYear: 2011 },
  /* Not reached for four days: availability from this shop is unknowable. */
  { id: 'dealer.punjabSeed', name: 'Punjab Seed Corner', point: atDistanceKm(6.2, -0.7), tags: ['seed', 'cotton'], verifiedDaysAgo: 12, openingHours: '10am – 6pm', hours: [10, 18], accepting: true, syncState: 'unreachable', syncedHoursAgo: 96, address: 'Hafizabad Road, Wazirabad', phone: '+92 345 8890221', about: 'Certified seed corner for cotton and wheat. Has not reported stock to the platform for four days.', establishedYear: 2015 },
  /*
   * 112 km away: past the product's hard ceiling. It exists so the boundary is
   * testable from the top — at the maximum radius the list must still not contain
   * it, which is only provable if there is something on the other side of the line.
   */
  { id: 'dealer.farMandi', name: 'Far Mandi Depot', point: atDistanceKm(162, 0.99), tags: ['fertilizer'], verifiedDaysAgo: 30, openingHours: '9am – 7pm', hours: [9, 19], accepting: true, syncState: 'fresh', syncedHoursAgo: 1, address: 'Mandi Road, Gujrat', phone: '+92 300 1122334', about: 'Bulk fertiliser depot on the Gujrat mandi road, beyond the app’s search ceiling.', establishedYear: 2003 },
];

const DEALER_PRODUCTS: Readonly<Record<string, readonly DealerProduct[]>> = {
  'dealer.aliTraders': [
    { id: 'ali-roundup', name: 'Roundup', brand: 'Bayer', category: 'herbicide', canonicalProductId: 'roundup', registrationNo: 'DPP-PK-2019-0431', packSize: '1 L', availableQty: 14, inStock: true, unitPrice: 1850, currency: 'PKR', syncState: 'fresh' },
    /* Quantity not reported by the dealer system — unknown, never zero. */
    { id: 'ali-confidor', name: 'Confidor', brand: 'Bayer', category: 'pesticide', canonicalProductId: 'confidor', registrationNo: 'DPP-PK-2017-0228', packSize: '250 ml', availableQty: null, inStock: null, unitPrice: 1420, currency: 'PKR', syncState: 'fresh' },
    { id: 'ali-tilt', name: 'Tilt 250 EC', brand: 'Syngenta', category: 'fungicide', canonicalProductId: 'tilt-250', registrationNo: 'DPP-PK-2016-0194', packSize: '250 ml', availableQty: 9, inStock: true, unitPrice: 2450, currency: 'PKR', syncState: 'fresh' },
  ],
  'dealer.greenAgro': [
    /* Confirmed none. The opposite of the row above, and it must look different. */
    { id: 'green-urea', name: 'Urea', brand: null, category: 'fertilizer', canonicalProductId: 'urea', registrationNo: null, packSize: '50 kg', availableQty: 0, inStock: false, unitPrice: 4600, currency: 'PKR', syncState: 'fresh' },
    /* The same product as Ali Traders carries, at this shop's own price: two live
       listings for one canonical product, which is what a scan result shows. */
    { id: 'green-roundup', name: 'Roundup', brand: 'Bayer', category: 'herbicide', canonicalProductId: 'roundup', registrationNo: 'DPP-PK-2019-0431', packSize: '1 L', availableQty: 6, inStock: true, unitPrice: 1880, currency: 'PKR', syncState: 'fresh' },
    { id: 'green-dap', name: 'Sarsabz DAP', brand: 'Sarsabz', category: 'fertilizer', canonicalProductId: 'sarsabz-dap', registrationNo: 'FERT-PK-DAP-18-46', packSize: '50 kg', availableQty: 40, inStock: true, unitPrice: 11200, currency: 'PKR', syncState: 'fresh' },
    { id: 'green-karate', name: 'Karate 2.5 EC', brand: 'Syngenta', category: 'pesticide', canonicalProductId: 'karate', registrationNo: 'DPP-PK-2018-0352', packSize: '250 ml', availableQty: 5, inStock: true, unitPrice: 1980, currency: 'PKR', syncState: 'fresh' },
  ],
  'dealer.wazirabadAgri': [
    { id: 'wazirabad-tilt', name: 'Tilt 250 EC', brand: 'Syngenta', category: 'fungicide', canonicalProductId: 'tilt-250', registrationNo: 'DPP-PK-2016-0194', packSize: '250 ml', availableQty: 3, inStock: true, unitPrice: 2520, currency: 'PKR', syncState: 'stale' },
    { id: 'wazirabad-btcotton', name: 'Bt cotton seed', brand: null, category: 'seed', canonicalProductId: 'bt-cotton-seed', registrationNo: 'DPP-PK-2020-0117', packSize: '1 kg', availableQty: 12, inStock: true, unitPrice: 1290, currency: 'PKR', syncState: 'stale' },
  ],
  'dealer.malikFertilizers': [
    { id: 'malik-dap', name: 'Sarsabz DAP', brand: 'Sarsabz', category: 'fertilizer', canonicalProductId: 'sarsabz-dap', registrationNo: 'FERT-PK-DAP-18-46', packSize: '50 kg', availableQty: 25, inStock: true, unitPrice: 11450, currency: 'PKR', syncState: 'fresh' },
  ],
  'dealer.punjabSeed': [
    { id: 'punjab-btcotton', name: 'Bt cotton seed', brand: null, category: 'seed', canonicalProductId: 'bt-cotton-seed', registrationNo: 'DPP-PK-2020-0117', packSize: '1 kg', availableQty: 22, inStock: true, unitPrice: 1250, currency: 'PKR', syncState: 'unreachable' },
  ],
};

export class DevelopmentDealerProvider implements DealerProvider {
  readonly name = 'Development dealer directory';
  readonly maxRadiusKm = 150 as const;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly profilePoint: GeoPoint = PROFILE_POINT,
  ) {}

  async search(query: DealerSearchQuery): Promise<Sourced<DealerSummary[]>> {
    const t = this.now();
    const origin = query.origin ?? this.profilePoint;

    // The ceiling is applied here as well as in the UI, so the rule survives a
    // caller that forgets it.
    const radius = Math.min(Math.max(query.radiusKm, 1), this.maxRadiusKm);
    const text = query.query?.trim().toLowerCase() ?? '';

    const rows: DealerSummary[] = DEALER_FIXTURE.map((d) => ({
      id: d.id,
      name: d.name,
      distanceKm: Number(haversineKm(origin, d.point).toFixed(1)),
      verifiedAt: d.verifiedDaysAgo === null ? null : t - d.verifiedDaysAgo * DAY,
      openingHours: d.openingHours,
      /* Computed from the shop's own hours against the farmer's clock, so the
         "open now" line is a fact the source can support. */
      openNow: isOpenAt(d.hours, t),
      isAcceptingRequests: d.accepting,
      isYourDealer: d.yours === true,
      syncState: d.syncState,
      syncedAt: t - d.syncedHoursAgo * HOUR,
      tags: d.tags,
      address: d.address,
      phone: d.phone,
      about: d.about,
      establishedYear: d.establishedYear,
    }))
      .filter((d) => d.distanceKm <= radius)
      .filter((d) => (query.tags?.length ? query.tags.every((tag) => d.tags.includes(tag)) : true))
      .filter((d) =>
        text.length === 0
          ? true
          : d.name.toLowerCase().includes(text) || d.tags.some((tag) => tag.includes(text)),
      )
      .sort((a, b) => a.distanceKm - b.distanceKm);

    return {
      data: rows,
      sourceLabel: this.name,
      observedAt: t,
      fetchedAt: t,
      freshness: 'fresh',
      status: 'development',
    };
  }

  async products(dealerId: string): Promise<Sourced<DealerProduct[]>> {
    const t = this.now();
    const fixture = DEALER_FIXTURE.find((d) => d.id === dealerId);
    const rows = [...(DEALER_PRODUCTS[dealerId] ?? [])];

    return {
      data: rows,
      sourceLabel: this.name,
      observedAt: t,
      fetchedAt: t,
      // A dealer whose projection is stale reports stale here, so the screen has
      // something truthful to show instead of inventing availability.
      freshness: fixture && fixture.syncState === 'fresh' ? 'fresh' : 'stale',
      status: fixture && fixture.syncState === 'unreachable' ? 'failing' : 'development',
      error: fixture?.syncState === 'unreachable' ? 'The dealer system could not be reached.' : undefined,
    };
  }

  /**
   * Products by name, across the shops in range.
   *
   * Every listing comes from the same per-shop fixtures that a shop's own page
   * shows, so a price found by searching is the price found by opening the shop.
   * A search that kept its own copy of the catalogue is how the two drift.
   *
   * A shop the source cannot reach is still searched and still listed, because its
   * listing exists — only its stock state is unknown, and that is already carried
   * on the row. Dropping the shop would answer a question the source did not.
   */
  async searchProducts(query: ProductSearchQuery): Promise<Sourced<ProductHit[]>> {
    const t = this.now();
    const origin = query.origin ?? this.profilePoint;
    const radius = Math.min(Math.max(query.radiusKm, 1), this.maxRadiusKm);
    const text = query.query?.trim().toLowerCase() ?? '';

    const hits: ProductHit[] = [];
    for (const dealer of DEALER_FIXTURE) {
      const distanceKm = Number(haversineKm(origin, dealer.point).toFixed(1));
      if (distanceKm > radius) continue;

      for (const product of DEALER_PRODUCTS[dealer.id] ?? []) {
        const haystack = [product.name, product.brand ?? '', product.category ?? '']
          .join(' ')
          .toLowerCase();
        if (text.length > 0 && !haystack.includes(text)) continue;
        hits.push({ product, dealerId: dealer.id, dealerName: dealer.name, distanceKm });
      }
    }

    hits.sort((a, b) => a.distanceKm - b.distanceKm);

    return {
      data: hits,
      sourceLabel: this.name,
      observedAt: t,
      fetchedAt: t,
      // A listing from a shop whose projection has gone unreachable is not fresh,
      // and saying "fresh" here would make the search the one screen that lies
      // about the age of its prices.
      freshness: hits.some((hit) => hit.product.syncState === 'fresh') ? 'fresh' : 'stale',
      status: 'development',
    };
  }

  /**
   * Which shops have this product, nearest first.
   *
   * The listings come from the same fixtures as each shop's own product list, so
   * the price a farmer reads on a scan result is the price on the shop's page.
   * They used to be written next to the treatment, and the two disagreed — the
   * scan quoting Ali Traders' Roundup at one price while Ali Traders' own page
   * quoted another.
   *
   * A shop that has confirmed it is out is not a place to send a farmer, so those
   * rows are dropped. A shop whose stock is *unknown* stays, marked as such: it may
   * well have the product, and hiding it would answer a question the source did not.
   */
  async stockists(query: StockistQuery): Promise<Sourced<DealerStockist[]>> {
    const t = this.now();
    const origin = query.origin ?? this.profilePoint;
    const radius = Math.min(Math.max(query.radiusKm, 1), this.maxRadiusKm);

    const rows = DEALER_FIXTURE.map((d): DealerStockist | null => {
      const listing = (DEALER_PRODUCTS[d.id] ?? []).find(
        (product) =>
          product.canonicalProductId === query.canonicalProductId && product.inStock !== false,
      );
      if (!listing) return null;

      return {
        dealerId: d.id,
        name: d.name,
        distanceKm: Number(haversineKm(origin, d.point).toFixed(1)),
        unitPrice: listing.unitPrice,
        currency: listing.currency,
        packSize: listing.packSize,
        inStock: listing.inStock,
        syncState: d.syncState,
        // When the shop's projection was last confirmed, which is what the
        // freshness line on the scan result reports.
        observedAt: t - d.syncedHoursAgo * HOUR,
      };
    })
      .filter((row): row is DealerStockist => row !== null)
      .filter((row) => row.distanceKm <= radius)
      .sort((a, b) => a.distanceKm - b.distanceKm);

    return {
      data: rows,
      sourceLabel: this.name,
      observedAt: t,
      fetchedAt: t,
      freshness: 'fresh',
      status: 'development',
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Analytics                                                                  */
/* -------------------------------------------------------------------------- */

export class DevelopmentAnalyticsProvider implements AnalyticsProvider {
  readonly name = 'Development analytics';
  /** Kept in memory so tests can assert what would have been sent. */
  readonly events: Array<{ event: string; properties?: Record<string, unknown> }> = [];

  capture(event: string, properties?: Record<string, unknown>): void {
    this.events.push({ event, properties });
  }

  identify(): void {
    /* no-op: nothing leaves the device */
  }

  reset(): void {
    this.events.length = 0;
  }
}

/* -------------------------------------------------------------------------- */
/* Repository                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The development repository.
 *
 * Every read and write is async, even though localStorage is synchronous. That
 * is deliberate: a synchronous local repository would let a screen depend on
 * data being available immediately, and that dependency would only break on the
 * day the Supabase repository replaced it.
 */
export class LocalRepository implements Repository {
  readonly name = 'Local device storage';
  readonly isRemote = false;

  constructor(private readonly keyPrefix = 'agri-shop') {}

  private key(collection: Collection, ownerId: string): string {
    return `${this.keyPrefix}.${collection}.${ownerId}`;
  }

  async read<T>(collection: Collection, ownerId: string): Promise<T | null> {
    try {
      const raw = localStorage.getItem(this.key(collection, ownerId));
      if (raw === null) return null;
      return JSON.parse(raw) as T;
    } catch {
      // A corrupt or unreadable document is treated as absent rather than as a
      // crash: the app must still open, and the caller decides what to seed.
      return null;
    }
  }

  async write<T>(collection: Collection, ownerId: string, value: T): Promise<void> {
    try {
      localStorage.setItem(this.key(collection, ownerId), JSON.stringify(value));
    } catch {
      /* storage full or unavailable — the session continues in memory */
    }
  }

  async remove(collection: Collection, ownerId: string): Promise<void> {
    try {
      localStorage.removeItem(this.key(collection, ownerId));
    } catch {
      /* nothing to do */
    }
  }
}

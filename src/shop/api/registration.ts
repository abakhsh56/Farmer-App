/**
 * When this phone may call `farmer_api_start`.
 *
 * WHY A GATE AT ALL. `farmer_api_start` is not a "get me a token" call: every call
 * RETIRES the live token for that phone number and mints a new one. Measured on the
 * dealer staging project on 2026-12-03, the second call for one phone answered
 * `token_rotated: true` and the token from the first answered `NOT_AUTHORIZED`
 * immediately afterwards. So an app that calls it on launch — or on the first tap,
 * every time — silently signs the farmer out of his other phone, mid-conversation.
 *
 * The contract therefore allows it in exactly two places:
 *
 *   · the first registration of this phone number on this device, and
 *   · after the shop said `NOT_AUTHORIZED`, where there is no live token left to
 *     keep and re-registering is the only way back in.
 *
 * Everything else recovers from the account's stored copy of the credential
 * (`credentialSync.ts`) or from a join code, and never touches the shop's token
 * table.
 *
 * The record lives beside the credential, in this device's storage, because that is
 * the unit the shop's rule is about: one phone number, registered once per install.
 */

export const REGISTERED_PHONES_KEY = 'farmer.shop.registered.phones';
export const REAUTHORIZE_PHONE_KEY = 'farmer.shop.reauthorize.phone';

export type StartGate =
  /** Never registered from this device: `farmer_api_start` is the way in. */
  | 'first-registration'
  /** The shop ended the credential; there is nothing live to retire. */
  | 'after-unauthorized'
  /** Registered already: calling start would sign the farmer's other phone out. */
  | 'blocked';

/**
 * One spelling for one phone number: `0300…`, `+92300…`, `0092300…` and `92300…`
 * must not be four registrations of the same line.
 *
 * The shop's identity for a farmer is the number itself, and this record is what
 * decides whether `farmer_api_start` may run again — so a mismatch here is not a
 * cosmetic one, it is a second call that retires the live token.
 */
export function normalisePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  /* A local Pakistani number: 03xx xxxxxxx is 92 3xx xxxxxxx internationally. */
  if (digits.startsWith('0') && digits.length === 11) return `92${digits.slice(1)}`;
  return digits;
}

export function decideStart(input: {
  phone: string;
  registered: string[];
  reauthorize: string | null;
}): StartGate {
  const phone = normalisePhone(input.phone);
  if (!phone) return 'blocked';
  if (input.reauthorize && normalisePhone(input.reauthorize) === phone) {
    return 'after-unauthorized';
  }
  return input.registered.map(normalisePhone).includes(phone) ? 'blocked' : 'first-registration';
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function readRegistered(store: Storage | null = storage()): string[] {
  try {
    const raw = store?.getItem(REGISTERED_PHONES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && value.length > 0)
      : [];
  } catch {
    return [];
  }
}

/** Called only after `farmer_api_start` answered with a token. */
export function markRegistered(phone: string, store: Storage | null = storage()): void {
  const digits = normalisePhone(phone);
  if (!digits) return;
  try {
    const next = [...new Set([...readRegistered(store), digits])].slice(-10);
    store?.setItem(REGISTERED_PHONES_KEY, JSON.stringify(next));
  } catch {
    /* Storage refused: the gate treats the next start as a first registration. */
  }
}

export function readReauthorize(store: Storage | null = storage()): string | null {
  try {
    const value = store?.getItem(REAUTHORIZE_PHONE_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

/**
 * The shop revoked the credential: the next start is allowed, and only the next.
 *
 * Written when `expire()` runs for a `NOT_AUTHORIZED`, never when the farmer
 * deliberately disconnects — a forget leaves a token that is still live at the shop,
 * and re-registering would retire it on the other device for no reason.
 */
export function markReauthorize(phone: string, store: Storage | null = storage()): void {
  const digits = normalisePhone(phone);
  if (!digits) return;
  try {
    store?.setItem(REAUTHORIZE_PHONE_KEY, digits);
  } catch {
    /* Storage refused: the farmer is offered the join code instead. */
  }
}

export function clearReauthorize(store: Storage | null = storage()): void {
  try {
    store?.removeItem(REAUTHORIZE_PHONE_KEY);
  } catch {
    /* Nothing to clear. */
  }
}

/** The gate, read from this device's own record. */
export function startGate(phone: string, store: Storage | null = storage()): StartGate {
  return decideStart({
    phone,
    registered: readRegistered(store),
    reauthorize: readReauthorize(store),
  });
}

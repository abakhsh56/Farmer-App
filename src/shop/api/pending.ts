/**
 * A line of text this phone has pressed Send on, and has not yet seen the shop accept.
 *
 * WHY IT EXISTS. `farmer_api_send_message` now takes `p_client_id`, and the shop
 * answers the same key with the same message id and `duplicate: true`. That only
 * helps if the key outlives the tap: a farmer on a weak line retries, or the app is
 * killed between the request leaving and the answer arriving, and the key has to be
 * the one the first attempt used. A key generated per attempt would post the same
 * sentence twice, which is exactly the bug the column was added to stop.
 *
 * So the key is minted once, at the tap, and kept beside the words until the shop
 * has answered. A retry looks up the pending entry by shop and body and reuses its
 * key. The entry is removed only when the shop has accepted the line.
 *
 * WHY IT IS BOUNDED. A message the shop refuses for a reason (an empty body, a
 * revoked credential) would otherwise stay here for the life of the install. The
 * store keeps the newest few and drops the oldest, and the sender removes an entry
 * the shop calls `validation` — a retry of that one cannot succeed.
 */

export type PendingTextMessage = {
  /** The `p_client_id` the shop was given. The whole point of this record. */
  clientId: string;
  /** The conversation it belongs to, so a retry cannot land in another shop. */
  shopId: string | null;
  body: string;
  createdAt: number;
  /** How many times this phone has posted it. `0` while the first attempt runs. */
  attempts: number;
};

export const PENDING_TEXT_KEY = 'farmer.shop.pending.text';

/** Newest kept. A phone offline for a week must not grow an unbounded outbox. */
const MAX_PENDING = 20;

/**
 * How long a pending line may be reused for a retry.
 *
 * Long enough to cover a farmer who reads the error, fixes his signal and presses
 * send again; short enough that an identical sentence typed days later is a new
 * message rather than a silent duplicate of the old one.
 */
const REUSE_WINDOW_MS = 10 * 60 * 1000;

/** A v4 uuid, from the platform when it has one. */
export function newClientId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();

  /* A WebView old enough to lack `randomUUID` still has `getRandomValues`. The
     shape matters: the shop's column is a uuid, so anything else is a validation
     error rather than a key. */
  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isPending(value: unknown): value is PendingTextMessage {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<PendingTextMessage>;
  return (
    typeof row.clientId === 'string' &&
    row.clientId.length >= 8 &&
    typeof row.body === 'string' &&
    row.body.trim().length > 0 &&
    typeof row.createdAt === 'number' &&
    Number.isFinite(row.createdAt) &&
    (row.shopId === null || typeof row.shopId === 'string')
  );
}

/** Tolerant reader: a row this build cannot use is dropped, never guessed at. */
export function parsePending(raw: string | null): PendingTextMessage[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const rows: PendingTextMessage[] = [];
  for (const entry of parsed) {
    if (!isPending(entry)) continue;
    rows.push({
      clientId: entry.clientId,
      shopId: entry.shopId,
      body: entry.body,
      createdAt: entry.createdAt,
      attempts:
        typeof entry.attempts === 'number' && Number.isFinite(entry.attempts) && entry.attempts > 0
          ? Math.floor(entry.attempts)
          : 0,
    });
  }
  return rows.slice(-MAX_PENDING);
}

export function loadPending(store: Storage | null = storage()): PendingTextMessage[] {
  try {
    return parsePending(store?.getItem(PENDING_TEXT_KEY) ?? null);
  } catch {
    return [];
  }
}

export function savePending(items: PendingTextMessage[], store: Storage | null = storage()): void {
  try {
    store?.setItem(PENDING_TEXT_KEY, JSON.stringify(items.slice(-MAX_PENDING)));
  } catch {
    /* A full or locked store: the in-memory outbox is still correct for this run. */
  }
}

/**
 * The key for a line the farmer just sent.
 *
 * Same shop and same words, still pending, inside the window: that is the retry of
 * a line the shop has not answered, so the first key is reused. Anything else is a
 * new message and gets a new key — a repeated sentence after a successful send must
 * arrive twice, because the farmer meant it twice.
 */
export function queueText(
  items: PendingTextMessage[],
  input: { shopId: string | null; body: string; now?: number; clientId?: string },
): { items: PendingTextMessage[]; item: PendingTextMessage } {
  const now = input.now ?? Date.now();
  const retry = items.find(
    (entry) =>
      entry.shopId === input.shopId &&
      entry.body === input.body &&
      now - entry.createdAt <= REUSE_WINDOW_MS,
  );

  if (retry) {
    const bumped = items.map((entry) =>
      entry.clientId === retry.clientId ? { ...entry, attempts: entry.attempts + 1 } : entry,
    );
    return { items: bumped, item: raised(bumped, retry.clientId, retry) };
  }

  const item: PendingTextMessage = {
    clientId: input.clientId ?? newClientId(),
    shopId: input.shopId,
    body: input.body,
    createdAt: now,
    attempts: 0,
  };
  return { items: [...items, item].slice(-MAX_PENDING), item };
}

function raised(
  items: PendingTextMessage[],
  clientId: string,
  fallback: PendingTextMessage,
): PendingTextMessage {
  return items.find((entry) => entry.clientId === clientId) ?? fallback;
}

/** The shop accepted this key: it is no longer waiting on this phone. */
export function settleText(
  items: PendingTextMessage[],
  clientId: string,
): PendingTextMessage[] {
  return items.filter((entry) => entry.clientId !== clientId);
}

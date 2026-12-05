import type { ChatAudio, ChatImage, ChatMessage } from '@/data/chat';
import type { ShopMediaRow } from './media';

/**
 * The shop backend's responses, as this app understands them.
 *
 * The contract fixes the *calls* and their parameters; it does not pin the shape
 * of what comes back beyond naming the fields each call is for. Two things follow
 * from that, and both are deliberate:
 *
 *  · Every reader here is tolerant about where a field sits — `shop` or `branch`,
 *    `credit_requests` or `requests` — because a backend that renames a key must
 *    not blank the farmer's conversation.
 *  · Nothing is invented. A thread without messages is an empty thread, a message
 *    without a body and without a file is dropped rather than rendered as an empty
 *    bubble, and a field that is missing stays missing so the screen can say it does
 *    not know.
 */

export type ShopMe = {
  farmerId: string;
  farmerName: string | null;
  shopId: string;
  shopName: string;
  shopPhone: string | null;
  /**
   * The shop's live channel for this credential (`farmer_api_me` → `realtime_topic`).
   * Derived by the shop from the credential's own hash, so only its holder is given
   * it. Optional because an older shop backend does not answer it — a missing topic
   * means "poll", never an error.
   */
  realtimeTopic?: string | null;
};

export type ShopOffer = {
  id: string;
  amount: number | null;
  note: string | null;
  status: string;
};

/**
 * A person the shop named, from a string or from the row it points at.
 *
 * The dealer's `visits.assigned_to` is a `uuid` into its own staff table, and a
 * uuid printed on the farmer's card is not a name. So a value is only taken when
 * it reads as a name: either a plain string that is not an id, or the `name` of the
 * object a backend that resolved the person sends back.
 */
function personName(value: unknown): string | null {
  const direct = text(value);
  if (direct) return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(direct) ? null : direct;
  const row = record(value);
  return text(firstOf(row, ['name', 'full_name', 'fullName', 'display_name', 'displayName']));
}

export type ShopVisit = {
  id: string;
  purpose: string | null;
  window: string | null;
  status: string;
  createdAt: string | null;
  /**
   * Who the shop is sending, once it has accepted.
   *
   * The shop's own words for the person's name. Absent until a decision, and
   * absent even then on a shop that does not staff visits by name — the card
   * omits the row rather than inventing "Shop staff".
   */
  assignedTo?: string | null;
  /** The time the shop fixed, when its answer named one (`scheduled_for`). */
  scheduledFor?: string | null;
  /** When the shop answered, so the answer sits at its own moment in the thread. */
  decidedAt?: string | null;
};

/**
 * One credit request as the shop records it, state and amounts included.
 *
 * This is the whole history, not only what is waiting: the chat shows a request as
 * a running thing — asked for, offer sent, agreed, declined — and a list filtered
 * to the actionable rows could only ever show the last state it was in when the
 * farmer happened to look.
 */
export type ShopCreditRequest = {
  id: string;
  /** What the farmer asked for, when the shop recorded it. */
  requestedAmount: number | null;
  /** What the shop offered, when it has made an offer. */
  offerAmount: number | null;
  note: string | null;
  /** The shop's own word for the state, lower-cased. */
  status: string;
  createdAt: string | null;
};

export type ShopThread = {
  shopName: string | null;
  shopPhone: string | null;
  messages: ChatMessage[];
  /** Every credit request on this thread, in the shop's order. */
  creditRequests: ShopCreditRequest[];
  /** The credit requests waiting on the farmer — the accept/decline rows. */
  offers: ShopOffer[];
  visits: ShopVisit[];
};

/** One shop as the dealer platform lists it to a connected farmer. */
export type ShopSummary = {
  shopId: string;
  name: string;
  city: string | null;
  locationLabel: string | null;
  phone: string | null;
  logoUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  /** True when this farmer already has a credential for it. */
  isLinked: boolean;
};

/** `farmer_api_shops` — `{ shops: [...] }`, tolerant of a bare array. */
export function normaliseShops(value: unknown): ShopSummary[] {
  const row = record(value);
  const list = Array.isArray(row.shops) ? row.shops : Array.isArray(value) ? value : [];
  const shops: ShopSummary[] = [];

  for (const entry of list) {
    const item = record(entry);
    const shopId = text(firstOf(item, ['shop_id', 'shopId', 'id']));
    const name = text(firstOf(item, ['name', 'shop_name', 'shopName']));
    /* A shop with no id cannot be opened or messaged, so it is not listed. */
    if (!shopId || !name) continue;

    shops.push({
      shopId,
      name,
      city: text(item.city),
      locationLabel: text(firstOf(item, ['location_label', 'locationLabel', 'address'])),
      /* A branch that publishes a WhatsApp line but no landline is still reachable,
         and a "contact the shop" row with no number is the one thing this card
         cannot leave out. The shop's own profile supplies both fields. */
      phone: text(
        firstOf(item, [
          'phone',
          'contact_phone',
          'shop_phone',
          'shopPhone',
          'whatsapp_phone',
          'whatsappPhone',
        ]),
      ),
      logoUrl: text(firstOf(item, ['logo_url', 'logoUrl'])),
      latitude: numberOrNull(item.latitude),
      longitude: numberOrNull(item.longitude),
      isLinked: item.is_linked === true,
    });
  }

  return shops;
}

export type ShopNotification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  createdAt: string | null;
  /**
   * The message this notice is about.
   *
   * The shop's outbox names a message id in `payload`, not a shop id. That is what
   * lets the app count unread messages *per conversation*: the id is looked up in
   * the threads already read, and the notice is credited to the shop that holds
   * that message. No shop is invented when the id matches nothing.
   */
  messageId: string | null;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function numberOrNull(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function firstOf(source: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return null;
}

/** PostgREST returns a scalar row as an object or as a one-row array; accept both. */
export function firstRow(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    return value.length > 0 ? record(value[0]) : null;
  }
  const single = record(value);
  return Object.keys(single).length > 0 ? single : null;
}

/**
 * `farmer_api_me` — who this credential belongs to.
 *
 * A `token` in the response is ignored: the app already holds one, and adopting a
 * second from a payload would let a stale response overwrite a fresh credential.
 *
 * Two shapes are read, because the shop answers with the second one and an older
 * build of this app expected the first:
 *
 *   `{farmer_id, shop_id, shop_name}`                     — one shop per credential
 *   `{id, name, shops: [{shop_id, shop_name}]}`           — the shop's actual answer
 *
 * A farmer joined to one shop still has exactly one conversation here, so the
 * first entry of `shops` stands in for the pair. Reading only the flat shape was
 * why a valid credential was reported as "not recognised by the shop".
 */
export function normaliseMe(value: unknown): ShopMe | null {
  const row = firstRow(value);
  if (!row) return null;

  const shop = record(firstOf(row, ['shop', 'branch']));
  const shops = Array.isArray(row.shops) ? row.shops : [];
  const joined = record(shops[0] ?? {});

  const farmerId = text(firstOf(row, ['farmer_id', 'farmerId', 'id']));
  const shopId =
    text(firstOf(row, ['shop_id', 'shopId'])) ??
    text(shop.id) ??
    text(firstOf(joined, ['shop_id', 'shopId', 'id']));

  /* Without these two the credential points at nothing this app can show. */
  if (!farmerId || !shopId) return null;

  /*
   * The live channel, when the shop answers one. It is omitted rather than set to
   * `null` when absent, so "this backend does not publish a channel" is a missing
   * field and not a second kind of absent — and an older payload keeps its shape.
   */
  const realtimeTopic = text(firstOf(row, ['realtime_topic', 'realtimeTopic']));

  return {
    farmerId,
    farmerName: text(firstOf(row, ['farmer_name', 'farmerName', 'name'])),
    shopId,
    shopName:
      text(firstOf(row, ['shop_name', 'shopName'])) ??
      text(shop.name) ??
      text(firstOf(joined, ['shop_name', 'shopName', 'name'])) ??
      '',
    shopPhone: text(firstOf(row, ['shop_phone', 'phone'])) ?? text(shop.phone),
    ...(realtimeTopic ? { realtimeTopic } : {}),
  };
}

/**
 * A message row, as a chat bubble.
 *
 * The shop marks each row with `direction`, and its two values are the two
 * parties: `farmer` for what the farmer sent, `owner` for the shop's reply. That
 * is not the same vocabulary as `sender_role`/`outbound`, so all of them are read:
 * recognising only `outbound` drew the farmer's own messages on the shop's side of
 * the conversation, and made his join notice look like an incoming line.
 *
 * A row that names no side at all is drawn as the shop's, since assuming the
 * farmer wrote it would show him his own words as a reply.
 */
/**
 * A voice row, as the shop stores it.
 *
 * The shop records `kind = 'voice'` beside the object it stored, and returns a
 * signed `audio_url` in the thread so playback needs no second round trip. The
 * duration is read from whichever name the backend uses — milliseconds first, then
 * seconds — because a bar that says `0:00` for a real recording reads as a broken
 * message rather than a missing field.
 */
function normaliseVoice(row: Record<string, unknown>): ChatAudio | null {
  const kind = (text(firstOf(row, ['kind', 'message_kind', 'type'])) ?? '').toLowerCase();
  const url = text(firstOf(row, ['audio_url', 'voice_url', 'audioUrl', 'signed_url']));
  const flagged = row.audio === true || row.voice === true;
  if (!flagged && kind !== 'voice' && kind !== 'audio' && !url) return null;

  const asMs = (value: unknown): number => {
    const number = typeof value === 'number' ? value : Number(text(value));
    return Number.isFinite(number) && number > 0 ? number : 0;
  };

  const hoursMs = asMs(firstOf(row, ['duration_ms', 'durationMs', 'audio_duration_ms']));
  const seconds = asMs(firstOf(row, ['duration_seconds', 'duration_s', 'duration']));
  const durationMs = hoursMs > 0 ? hoursMs : seconds > 0 ? Math.round(seconds * 1000) : 0;

  return {
    /* Not every backend signs the URL on every read; a null here draws the bubble
       with a duration and a disabled play control rather than hiding the message. */
    url,
    durationMs,
    mimeType: text(firstOf(row, ['mime_type', 'mimeType'])),
    status: 'sent',
  };
}

function normaliseMessage(
  value: unknown,
  index: number,
  media: ShopMediaRow | undefined,
): ChatMessage | null {
  const row = record(value);
  const body = text(firstOf(row, ['body', 'text', 'message']))?.trim();
  const serverId = text(row.id);

  /*
   * The file, from the thread's own media call rather than from the message row.
   *
   * The shop keeps them apart on purpose: `farmer_api_thread` says who said what,
   * `farmer_api_media` says which messages carry a file and how long it runs. So the
   * two are joined here by message id, and a message with no attachment is an
   * ordinary message. The older inline shape (`kind`/`audio_url` on the row) is still
   * read as a fallback, because a backend that returns it is telling the truth too.
   */
  const voice: ChatAudio | null =
    media?.kind === 'voice'
      ? {
          /* Never a stored URL: the shop mints a sixty-second signature on demand. */
          url: null,
          durationMs: media.durationMs ?? 0,
          mimeType: media.mimeType,
          status: 'sent',
          serverId,
        }
      : media
        ? null
        : normaliseVoice(row);

  const image: ChatImage | null =
    media?.kind === 'image'
      ? {
          url: null,
          mimeType: media.mimeType,
          width: media.width,
          height: media.height,
          status: 'sent',
          serverId,
        }
      : null;

  /* A voice note or a photo has no text of its own, so the old "drop anything without
     a body" rule would have silently deleted every recording and picture. */
  if (!body && !voice && !image) return null;

  const role = (text(firstOf(row, ['sender_role', 'role'])) ?? '').toLowerCase();
  const direction = (text(row.direction) ?? '').toLowerCase();
  const mine =
    role === 'farmer' || direction === 'farmer' || direction === 'outbound' || direction === 'out';

  /*
   * The shop's own clock, read from whichever name it uses. Nothing here is
   * guessed: a time it does not send stays absent, and the screen then shows the
   * message without a timestamp rather than one this app invented.
   *
   * `delivered_to_app_at` is the shop's delivery record for a message it pushed to
   * the farmer's app; `read_at` is a receipt the shop may publish. Both are rare on
   * the farmer side — the bubble draws only what is present.
   */
  const sentAt = text(firstOf(row, ['created_at', 'sent_at', 'sentAt']));
  const deliveredAt = text(
    firstOf(row, ['delivered_to_app_at', 'delivered_at', 'deliveredAt']),
  );
  /*
   * The shop's read receipt, under whichever name its backend uses. A shop that
   * publishes only one of these — `owner_seen_at`, or the read time on the thread
   * rather than on each row — was still a shop that had read the message, so every
   * spelling it might use is read here. Blue double ticks are earned, never faked.
   */
  const readAt = text(
    firstOf(row, [
      'read_at',
      'owner_read_at',
      'owner_seen_at',
      'read_by_owner_at',
      'shop_read_at',
      'seen_at',
      'readAt',
    ]),
  );

  return {
    /* The thread's own order is the identity React needs: ids from two servers
       (a uuid here, an integer in the local store) must not be mixed. */
    id: index + 1,
    from: mine ? 'me' : 'dealer',
    /* The shop's id, kept for the one thing it is for: asking for this message's
       file link. It is not used as a React key. */
    ...(serverId ? { serverId } : {}),
    text: body ?? undefined,
    ...(voice ? { audio: voice } : {}),
    ...(image ? { image } : {}),
    ...(sentAt ? { sentAt } : {}),
    ...(deliveredAt ? { deliveredAt } : {}),
    ...(readAt ? { readAt } : {}),
  };
}

export function normaliseThread(value: unknown, media: ShopMediaRow[] = []): ShopThread {
  const row = firstRow(value) ?? {};
  const shop = record(firstOf(row, ['shop', 'branch']));
  const rawMessages = firstOf(row, ['messages', 'thread', 'chat']) ?? [];
  const mediaByMessage = new Map(media.map((entry) => [entry.messageId, entry]));

  let messages = (Array.isArray(rawMessages) ? rawMessages : [])
    .map((message, index) => {
      const serverId = text(record(message).id);
      return normaliseMessage(message, index, serverId ? mediaByMessage.get(serverId) : undefined);
    })
    .filter((message): message is ChatMessage => message !== null);

  /*
   * A read watermark for the whole thread.
   *
   * Some shop backends record "the owner last read up to this moment" on the thread
   * and nothing on the individual rows. That is a read receipt just as much as a
   * per-message one, so every message this farmer sent before it is marked read —
   * which is what draws the second, blue tick.
   */
  const watermark = text(
    firstOf(row, ['owner_last_read_at', 'last_read_at', 'shop_last_read_at', 'lastReadAt']),
  );
  const watermarkMs = watermark ? new Date(watermark).getTime() : Number.NaN;
  if (Number.isFinite(watermarkMs)) {
    messages = messages.map((message) => {
      if (message.from !== 'me' || message.readAt) return message;
      const sent = message.sentAt ? new Date(message.sentAt).getTime() : Number.NaN;
      return Number.isFinite(sent) && sent <= watermarkMs
        ? { ...message, readAt: watermark as string }
        : message;
    });
  }

    /*
   * No reply-implies-read pass here.
   *
   * It used to mark every message the farmer sent before a later shop reply as
   * read, and a reply was treated as proof the shop had opened the line. It is not
   * proof: a shop can answer the newest message without reading the ones above it.
   * The blue tick means "the shop read this", and the only things that can say so
   * are the shop's own receipts — a read time on the row, or the thread's read
   * watermark handled above. A shop that publishes neither gets grey ticks, which
   * is the truth rather than a guess dressed as one.
   */

  const creditRequests = (Array.isArray(firstOf(row, ['credit_requests', 'creditRequests', 'requests', 'offers']))
    ? (firstOf(row, ['credit_requests', 'creditRequests', 'requests', 'offers']) as unknown[])
    : [])
    .map((entry) => {
      const request = record(entry);
      const id = text(request.id);
      if (!id) return null;
      /*
       * The shop names these by what was asked for (`requested_amount`) and what it
       * offered (`offer_total`); the older flat names are still read beside them.
       * Both are kept, because the two questions a farmer has are "what did I ask
       * for" and "what did they agree to", and one number cannot answer either.
       */
      const amountOf = (...keys: string[]): number | null => {
        const raw = firstOf(request, keys);
        const value = typeof raw === 'number' ? raw : Number(text(raw));
        return Number.isFinite(value) && value > 0 ? value : null;
      };
      return {
        id,
        requestedAmount: amountOf('requested_amount', 'requestedAmount', 'amount'),
        offerAmount: amountOf('offer_total', 'offer_amount', 'offerAmount', 'approved_amount'),
        note: text(firstOf(request, ['note', 'requested_note', 'offer_note'])),
        status: (text(request.status) ?? 'unknown').toLowerCase(),
        createdAt: text(firstOf(request, ['created_at', 'createdAt', 'requested_at'])),
      } satisfies ShopCreditRequest;
    })
    .filter((request): request is ShopCreditRequest => request !== null);

  /*
   * Only an offer the shop has made and the farmer has not answered is
   * actionable; the rest are shown by the request cards in their own states.
   */
  const offers: ShopOffer[] = creditRequests
    .filter((request) => request.status === 'offered' || request.status === 'pending')
    .map((request) => ({
      id: request.id,
      amount: request.offerAmount ?? request.requestedAmount,
      note: request.note,
      status: request.status,
    }));

  const visits = (Array.isArray(firstOf(row, ['visits', 'visit_requests']))
    ? (firstOf(row, ['visits', 'visit_requests']) as unknown[])
    : [])
    .map((entry): ShopVisit | null => {
      const visit = record(entry);
      const id = text(visit.id);
      if (!id) return null;
      /*
       * A visit's answer carries who and when, and the farmer needs both: "accepted"
       * alone leaves him waiting at the gate with no name and no hour. Each field is
       * read from the names the shop contract has used and stays `undefined` when the
       * shop sent none, so the card can leave the row out instead of filling it in.
       */
      return {
        id,
        purpose: text(visit.purpose),
        window: text(firstOf(visit, ['window', 'preferred_window', 'day'])),
        status: (text(visit.status) ?? 'unknown').toLowerCase(),
        createdAt: text(firstOf(visit, ['created_at', 'createdAt', 'requested_at'])),
        assignedTo: personName(
          firstOf(visit, [
            'assigned_name',
            'assignedName',
            'assignee_name',
            'assigneeName',
            'staff_name',
            'visitor_name',
            'assigned_person',
            'assignee',
            'assigned_to',
            'assignedTo',
          ]),
        ),
        scheduledFor: text(
          firstOf(visit, [
            'scheduled_for',
            'scheduledFor',
            'scheduled_at',
            'scheduledAt',
            'visit_at',
            'slot',
          ]),
        ),
        decidedAt: text(
          firstOf(visit, ['decided_at', 'decidedAt', 'responded_at', 'respondedAt', 'answered_at']),
        ),
      } satisfies ShopVisit;
    })
    .filter((visit): visit is ShopVisit => visit !== null);

  return {
    shopName: text(firstOf(row, ['shop_name', 'shopName'])) ?? text(shop.name),
    shopPhone: text(firstOf(row, ['shop_phone', 'phone'])) ?? text(shop.phone),
    messages,
    creditRequests,
    offers,
    visits,
  };
}

/**
 * A fresh read of a conversation, merged into the copy already on screen.
 *
 * WHY MERGE AND NOT REPLACE. A thread is read from several places at once — launch,
 * every return to the foreground, `online`, every realtime frame and every socket
 * reconnection — and two of those can be in flight together. Replacing the thread
 * with whichever answer landed last means an older answer can erase a message a
 * newer one had already delivered: the reply vanishes from the screen until the next
 * poll, which is exactly the "message disappeared" the farmer reports.
 *
 * Messages are joined by the shop's own id (`serverId`), which is the identity the
 * contract names. A row the new read carries is the new row; a message the previous
 * copy had and the new read does not is kept rather than dropped. `id` is the
 * bubble's position in the merged list, so React keys stay stable and unique.
 */
export function mergeThread(
  previous: ShopThread | undefined,
  next: ShopThread,
): ShopThread {
  if (!previous) return next;

  const known = new Set(
    next.messages.map((message) => message.serverId).filter((id): id is string => Boolean(id)),
  );
  const missing = previous.messages.filter(
    (message) => message.serverId && !known.has(message.serverId),
  );
  if (missing.length === 0) return next;

  /* Ordered by the shop's clock where both sides have one; a message with no time
     keeps the order it arrived in, which is the best that payload supports. */
  const merged = [...next.messages, ...missing];
  merged.sort((a, b) => {
    const at = a.sentAt ? Date.parse(a.sentAt) : Number.NaN;
    const bt = b.sentAt ? Date.parse(b.sentAt) : Number.NaN;
    return Number.isFinite(at) && Number.isFinite(bt) ? at - bt : 0;
  });

  return {
    ...next,
    messages: merged.map((message, index) => ({ ...message, id: index + 1 })),
  };
}

/** `farmer_api_notifications` — the shop's outbox, newest first. */
export function normaliseNotifications(value: unknown): ShopNotification[] {
  const rows = Array.isArray(value) ? value : Array.isArray(firstOf(record(value), ['notifications'])) ? (firstOf(record(value), ['notifications']) as unknown[]) : [];
  return rows
    .map((entry) => {
      const row = record(entry);
      const id = text(row.id);
      if (!id) return null;
      const payload = record(firstOf(row, ['payload', 'data']));
      return {
        id,
        kind: (text(row.kind) ?? 'message').toLowerCase(),
        title: text(row.title) ?? '',
        body: text(row.body) ?? '',
        createdAt: text(firstOf(row, ['created_at', 'createdAt'])),
        messageId: text(firstOf(payload, ['message_id', 'messageId'])),
      } satisfies ShopNotification;
    })
    .filter((entry): entry is ShopNotification => entry !== null);
}

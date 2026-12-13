import {
  Camera,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  MessageCircle,
  Mic,
  Plus,
  Search,
  Send,
  ShieldCheck,
  UsersRound,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImageCropDialog } from '@/components/ImageCropDialog';
import { EmptyState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { useChat } from '@/chat/ChatProvider';
import { GroupThread } from '@/chat/GroupThread';
import { NewChatSheets, type NewChatMode } from '@/chat/NewChatSheets';
import {
  groupCountKey,
  groupMemberCount,
  groupName,
  kindLabelKey,
  type GroupMember,
} from '@/chat/groups';
import { useCommunity } from '@/community/CommunityProvider';
import { authorNameOf, ME } from '@/data/community';
import { ShopDetailSheet, type ShopDetail } from '@/shop/ShopDetailSheet';
import { THREAD_META, type ChatMessage } from '@/data/chat';
import { dealerNameKey } from '@/data/dealers';
import { formatDealerPhone } from '@/lib/phone';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { initialsOf } from '@/lib/initials';
import { useSession } from '@/session/SessionProvider';
import { useShopApi } from '@/shop/ShopApiProvider';
import {
  RequestCard,
  ShopDecisionCard,
  orderIdOf,
  requestTimeline,
  type RequestItem,
} from '@/shop/ChatRequestCards';
import { OrderWidget } from '@/orders/OrderWidgets';
import { useOrders } from '@/orders/OrdersProvider';
import type { Order } from '@/orders/store';
import { ShopConnectSheet, ShopRequestSheet } from '@/shop/ShopRequestSheet';
import { PhotoBubble } from '@/chat/PhotoBubble';
import { IMAGE_TARGET_BYTES, compressImage } from '@/chat/compressImage';
import { VoiceBubble } from '@/chat/VoiceBubble';
import { VoiceComposer, useRecorderFailureText } from '@/chat/VoiceComposer';
import { useVoiceRecorder } from '@/chat/useVoiceRecorder';
import type { PendingRecording } from '@/chat/useVoiceRecorder';
import { deliveryOf, type MessageDelivery } from '@/chat/messageStatus';
import {
  MEDIA_LIMITS,
  formatDuration,
  imageMimeTypeFor,
  voiceMimeTypeFor,
  voiceRecordingSupported,
} from '@/shop/api/media';

type Props = {
  onBrowseDealers: () => void;
  /** Opens a shop's own page, which is what its name in the thread header means. */
  onOpenDealer?: (dealerId: string) => void;
  /**
   * The name of a shop the farmer tapped, by id.
   *
   * A conversation can be opened before the shop network has described it, and then
   * there is no thread to read a name from — so the screen headed it "Shop" while
   * the row the farmer tapped said "Mudasir testing shop". The shell knows the name
   * at the moment of the tap, so it passes it along.
   */
  dealerNames?: Record<string, string>;
  /**
   * The numbers those rows showed, by id.
   *
   * A conversation is headed the moment it is opened, and the shop network has not
   * answered for it yet; the row the farmer tapped already had the number, so it
   * comes along exactly as the name does.
   */
  dealerPhones?: Record<string, string>;
  /** Opens Buy Product for this conversation's shop. */
  onBuyProduct?: (shopId: string, shopName: string) => void;
  /** Opens Buy Product in edit mode for an order the shop has not answered. */
  onEditOrder?: (order: Order) => void;
};

/**
 * The farmer's side of the dealer conversations.
 *
 * The conversations themselves live in `ChatProvider` — above this screen, on the
 * service layer — so a message sent here is still here after a reload, and so the
 * same conversation opens whether the farmer came from the Home card, a dealer
 * row or the list below.
 *
 * A reply to a shop needs an owner, so sending is gated. The gate carries the send
 * *and* the clearing of the box, so a farmer who signs in mid-message does not
 * come back to the same words still sitting there.
 */
export function ChatScreen({
  onBrowseDealers,
  onOpenDealer,
  dealerNames,
  dealerPhones,
  onBuyProduct,
  onEditOrder,
}: Props) {
  const { t } = useLocale();
  const { requestIdentity } = useSession();
  const chat = useChat();
  const orders = useOrders();
  /* The people a group can be made with are the ones already talking nearby. */
  const community = useCommunity();
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  /* Nothing, the four-door list, or one of the three forms. */
  const [newChat, setNewChat] = useState<NewChatMode | null>(null);
  /*
   * The shop's own thread, when this build is connected to one. The screen asks it
   * only for the things the local store could never know: the shop's current name,
   * the offers waiting on an answer, and the notices the shop has sent.
   */
  const shop = useShopApi();
  /*
   * The name behind a conversation.
   *
   * A conversation is a shop the dealer network knows, and the network is the only
   * source that answers for every one of them. The header used to fall through to
   * the raw id, and then to the nearby-dealer directory — which is scoped to where
   * the farmer is standing, so a conversation with a dealer in another city lost
   * its name when the farmer moved. The thread, the platform's own shop list and
   * the credential are all account facts and all available anywhere.
   */
  const [sheet, setSheet] = useState<null | 'visit'>(null);
  /* The shop page behind the name in the header. */
  const [shopInfo, setShopInfo] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const liveDealerId = shop.activeShopId ?? shop.credential?.shopId ?? null;
  /* The microphone lives on this screen rather than in the provider: it is a
     transient control, and a recording must not survive navigating away. */
  const recorder = useVoiceRecorder();
  const recorderMessage = useRecorderFailureText(recorder.failure);
  const [photoError, setPhotoError] = useState<string | null>(null);
  /* The photo being framed. Nothing is uploaded until the farmer has framed what he
     means to show the shop, and the frame is what gets compressed and sent. */
  const [crop, setCrop] = useState<{ file: File; mimeType: string } | null>(null);
  /* Why the last line typed here did not reach the shop. Kept until a send works,
     because the draft is kept too: the farmer should not have to remember it. */
  const [sendError, setSendError] = useState<string | null>(null);
  /* The message whose details are being looked at, if any. */
  const [messageInfo, setMessageInfo] = useState<ChatMessage | null>(null);
  /**
   * The conversation this phone can write in, opened on the way in.
   *
   * A shop code is a shop's invitation, not the only door: a farmer who found the
   * shop near him should be able to write to it without going to the counter
   * first. So the first line he sends opens the conversation directly
   * (`farmer_api_open_shop`), and only the shop can refuse. When it does, the
   * reason is shown and the code path is offered beside it — a farmer is never
   * left with a composer that silently does nothing.
   */
  const ensureConnected = useCallback(async (): Promise<boolean> => {
    if (!chat.live || shop.credential) return true;
    /*
     * A refused connection has to say so.
     *
     * This used to return `false` silently when there was no shop to connect to,
     * so the send button did nothing at all: no bubble, no error, no reason — the
     * app looking broken while simply having nowhere to put the message. Both
     * refusals now name themselves above the composer.
     */
    if (!liveDealerId) {
      setSendError(t('chat.noShop'));
      return false;
    }
    const opened = await shop.connectToShop(liveDealerId);
    /* The shop's own answer, not a generic one: a backend that has not published the
       no-code door says so, and the code in this sentence is the door that works. */
    if (!opened.ok) setSendError(opened.message ?? t('chat.connectFailed'));
    return opened.ok;
  }, [chat.live, liveDealerId, shop, t]);

  const photoInput = useRef<HTMLInputElement | null>(null);
  /* The gallery is a second door on purpose: `capture` forces the camera, and a
     farmer who already has the photo should not have to retake it. */

  /**
   * One recording, handed to the shop.
   *
   * Kept above the thread's render for one reason: the send arrow on the recording
   * bar has to be able to stop the microphone and upload in the same press, and the
   * recording only exists once `MediaRecorder` fires `onstop`. The effect below is
   * that hand-off; this function is what both paths (preview's send, and the arrow)
   * call, so the two can never drift apart in container choice or duration.
   */
  const sendRecording = useCallback(
    (recording: PendingRecording) => {
      /* The container the shop accepts, not the codec string the recorder reports:
         `audio/webm;codecs=opus` is answered with `400 unsupported mime type`. */
      const mimeType = voiceMimeTypeFor(recording.mimeType);
      requestIdentity(() => {
        void (async () => {
          if (!(await ensureConnected())) return;
          await shop.sendMedia({
            kind: 'voice',
            blob: recording.blob,
            mimeType,
            durationMs: recording.durationMs,
          });
        })();
      }, 'session.why.message');
    },
    [ensureConnected, requestIdentity, shop],
  );

  /*
   * A recording the farmer ended with the send arrow.
   *
   * The arrow stops the recorder; the blob is only complete when `onstop` has run.
   * Waiting for `preview` here is that moment, and the flag makes sure a recording
   * that merely reached the cap (or was played back) is never sent on its own.
   *
   * A failed or empty stop returns to `idle` instead, and the flag is cleared in the
   * same breath so the next recording starts with a clean slate.
   */
  const sendAfterStop = useRef(false);
  useEffect(() => {
    if (!sendAfterStop.current) return;
    if (recorder.status === 'preview' && recorder.recording) {
      sendAfterStop.current = false;
      const recording = recorder.take();
      if (recording) sendRecording(recording);
      return;
    }
    if (recorder.status === 'idle') sendAfterStop.current = false;
  }, [recorder, sendRecording]);

  /**
   * The shop's name, which on the live source comes from the shop, not a catalogue.
   *
   * The credential names only the shop it was minted for, so using it for every
   * conversation labelled the second shop with the first one's name — or, when the
   * thread had not answered yet, with the raw shop id. The platform's own list is
   * asked first; the credential is the fallback for its own shop alone.
   */
  const nameFor = (dealerId: string) => {
    /*
     * A name is a name.
     *
     * The header used to end at `lineText(dealerId)`, which spells an id out and
     * returns it — so a conversation with a shop the platform did not describe was
     * headed `0f3d1b50-206d-45b8-ac10-21fc123c81eb`. An id, an empty string or a
     * UUID is refused here, and the conversation is called what it is instead.
     */
    const named = (value: string | null | undefined): string | null => {
      const text = value?.trim();
      if (!text || text === dealerId) return null;
      return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text) ? null : text;
    };

    /* The row the farmer tapped named the shop before any thread existed. */
    const fromTap = named(dealerNames?.[dealerId]);
    if (fromTap) return fromTap;
    const fromConversation = named(
      chat.conversations.find((row) => row.dealerId === dealerId)?.name,
    );
    if (fromConversation) return fromConversation;
    const listed = named(shop.shops.find((row) => row.shopId === dealerId)?.name);
    if (listed) return listed;
    if (dealerId === liveDealerId) {
      const fromThread = named(shop.threads[dealerId]?.shopName ?? shop.thread?.shopName);
      if (fromThread) return fromThread;
    }
    if (dealerId === shop.credential?.shopId) {
      const fromCredential = named(shop.credential?.shopName);
      if (fromCredential) return fromCredential;
    }
    /* A dealer the catalogue ships with still answers to its catalogue name. */
    const key = dealerNameKey(dealerId);
    if (key) return t(key);
    return t('chat.shopFallback');
  };

  /* The data the dealer's own list holds for the shop being read, which is what the
     header's page shows. A shop the list did not describe still opens, with only
     what the conversation itself knows. */
  /*
   * A reply that arrives while its conversation is open is already read.
   *
   * Opening a thread marks its notices read once, but the shop's reply arrives
   * afterwards, and a badge counting a message the farmer is looking at would be
   * wrong. This runs whenever the outbox changes, and clears only the open
   * conversation.
   */
  const pendingNotices = shop.notifications.length;
  useEffect(() => {
    if (!chat.live || chat.openThreadKey === null) return;
    shop.markNotificationsRead(chat.openThreadKey);
    /* Keyed on the count, not on the shop object or the array: those are replaced on
       every refresh, and an effect that ran on each one would keep asking to mark
       the same notices read. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.live, chat.openThreadKey, pendingNotices]);

  const activeConversation = chat.conversations.find((row) => row.dealerId === liveDealerId);
  const tappedPhone = (liveDealerId ? dealerPhones?.[liveDealerId] : null) ?? null;
  const listedShop = shop.shops.find((row) => row.shopId === liveDealerId) ?? null;
  /*
   * The shop shown above the conversation.
   *
   * A directory entry with no number is not the last word on the number: the
   * conversation and the thread carry the same shop's line, and the header used
   * to stop at the directory — so a shop that published its phone only when the
   * thread was opened showed a number in the list and "usually replies" in the
   * conversation the farmer had just come from.
   */
  const activeShopDetail: ShopDetail = listedShop
    ? {
        ...listedShop,
        phone:
          listedShop.phone ??
          activeConversation?.phone ??
          shop.thread?.shopPhone ??
          tappedPhone,
      }
    : {
        name: activeConversation?.name ?? nameFor(liveDealerId ?? ''),
        city: null,
        locationLabel: null,
        phone: activeConversation?.phone ?? shop.thread?.shopPhone ?? tappedPhone,
        logoUrl: null,
        isLinked: true,
      };

  const list = chat.conversations;

  /*
   * Who can be added to a group: the people who already posted in the community,
   * once each, named the way the feed names them. This phone has no address book,
   * and inventing contacts would put strangers in a farmer's group.
   */
  const people = useMemo<GroupMember[]>(() => {
    const found: GroupMember[] = [];
    for (const post of community.posts) {
      if (post.author === ME) continue;
      if (found.some((person) => person.id === post.author)) continue;
      found.push({ id: post.author, name: authorNameOf(post, t) });
    }
    return found.slice(0, 12);
  }, [community.posts, t]);

  /*
   * The search box filters on what the list actually shows — the shop's name, its
   * number and the last line of the conversation. A search field that accepts
   * typing and ignores it is worse than no field at all, because the farmer
   * concludes the conversation they are looking for is gone.
   */
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return list;
    return list.filter(({ dealerId, name, phone, lastMessage }) => {
      const label = (name || nameFor(dealerId)).toLowerCase();
      const preview = previewOf(lastMessage, t).toLowerCase();
      const number = (phone ?? '').replace(/\s+/g, '');
      return (
        label.includes(needle) ||
        preview.includes(needle) ||
        (number.length > 0 && number.includes(needle.replace(/\s+/g, '')))
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, query, t, shop.configured, shop.shops, shop.credential?.shopName]);

  /* The same search, over the groups the farmer made. */
  const groupMatches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return chat.groups;
    return chat.groups.filter((group) => group.name.toLowerCase().includes(needle));
  }, [chat.groups, query]);

  /*
   * The thread follows its newest line.
   *
   * Opening a conversation and receiving a reply should both leave the farmer at
   * the bottom of it — the place a message arrives. Without this the view stayed
   * where the previous conversation was scrolled, so a new message could land
   * above the fold and the thread looked like it had lost its content.
   */
  const threadScroll = useRef<HTMLDivElement | null>(null);
  const openMessageCount = chat.openThreadKey ? chat.messages(chat.openThreadKey).length : 0;
  /* Orders are rows in the flow now, so a thread that gains one should follow it
     down exactly like it follows a new message. */
  const openOrderCount = chat.openThreadKey ? orders.forShop(chat.openThreadKey).length : 0;
  useEffect(() => {
    const node = threadScroll.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [chat.openThreadKey, openMessageCount, openOrderCount]);

  /**
   * Opens one conversation, at the shop network first.
   *
   * The list is a list of shops, and the shop backend keeps one thread per shop. A
   * row that only changed the screen would show the previous dealer's history and
   * send the next line to the previous dealer — the failure this screen used to
   * have when its rows bypassed `App.openThread`.
   */
  const openConversation = (dealerId: string) => {
    if (chat.live && dealerId !== liveDealerId) {
      void shop.openShopConversation(dealerId);
    }
    chat.openThread(dealerId);
  };

  /* The conversation on screen is chosen below, after every hook has run. */

  const openMessages = chat.openThreadKey ? chat.messages(chat.openThreadKey) : null;

  /*
   * The thread as one sequence.
   *
   * Requests and visits were drawn as a block under the last bubble, so a request
   * made yesterday sat below a message sent a minute ago — the opposite of what the
   * conversation says happened. Both sides of a request are now rows with a time of
   * their own and are sorted among the messages: the farmer's request where he made
   * it, the shop's answer where the shop gave it.
   */
  const threadRequests = useMemo<RequestItem[]>(() => {
    const thread = chat.openThreadKey ? shop.threads[chat.openThreadKey] : undefined;
    if (!chat.live || !thread) return [];
    return requestTimeline(thread);
  }, [chat.live, chat.openThreadKey, shop.threads]);

  const rows = useMemo(() => {
    type Row = {
      key: string;
      at: number;
      message?: ChatMessage;
      request?: RequestItem;
      order?: Order;
    };
    const list: Row[] = [];
    /* A message the shop has not dated yet keeps its place after the last dated one
       instead of jumping to 1970. */
    let last = 0;
    (openMessages ?? []).forEach((message, index) => {
      /*
       * The credit request the order flow sends is also echoed back as a message.
       * Its words carry the order id, and the order card already shows the same
       * basket — drawing both was an order in a widget and the same order in a
       * text bubble.
       */
      if (orderIdOf(message.text)) return;
      const parsed = message.sentAt ? Date.parse(message.sentAt) : Number.NaN;
      if (Number.isFinite(parsed)) last = parsed;
      list.push({
        key: `m-${message.id}`,
        at: Number.isFinite(parsed) ? parsed : last + index / 1000,
        message,
      });
    });
    for (const item of threadRequests) list.push({ key: item.key, at: item.at, request: item });
    /* Orders take their place at the moment they were placed, so a message sent
       after the request appears below it and the request moves up like any other
       line of the conversation. */
    if (chat.live && chat.openThreadKey) {
      for (const order of orders.forShop(chat.openThreadKey)) {
        list.push({ key: `o-${order.id}`, at: order.createdAt, order });
      }
    }
    return list.sort((a, b) => a.at - b.at);
  }, [chat.live, chat.openThreadKey, openMessages, orders, threadRequests]);

  /*
   * The wait for the document, drawn after every hook.
   *
   * It used to return above the two `useMemo` calls below, so a status that
   * changed from `loading` to `ready` ran more hooks than the render before it —
   * the same rendered-fewer-hooks crash the group return had.
   */
  if (chat.status === 'loading') {
    return (
      <div className="flex flex-col px-4 pt-4">
        <h1 className="text-title">{t('chat.title')}</h1>
        <LoadingState label={t('chat.loading')} />
      </div>
    );
  }

  /*
   * A group is a conversation of its own, so it takes the whole screen the way a
   * shop thread does: same header, same composer, no tab bar underneath.
   *
   * This return sits after every hook on purpose: an early return above a `useMemo`
   * changes how many hooks run between renders, which is fatal as soon as the
   * group opens.
   */
  if (chat.openGroup) {
    const group = chat.openGroup;
    return (
      <GroupThread
        group={group}
        onBack={chat.closeGroup}
        onSend={(text) => chat.sendToGroup(group.id, text)}
        onRemove={chat.removeGroup}
      />
    );
  }

  if (chat.openThreadKey !== null) {
    const dealerId = chat.openThreadKey;
    /*
     * This conversation is always writable.
     *
     * It used to be hidden behind a shop code, and the composer was replaced by a
     * connect button — so a farmer who had found the shop near him could not write
     * to it at all. A shop code is one way in, not the way in: `ensureConnected`
     * opens the conversation directly on the first send, and the code is offered
     * only when the shop itself has not published that door.
     */
    /*
     * A line of text, handed to the shop.
     *
     * The box used to be cleared the moment the send was *started*, so a refusal —
     * or a conversation the shop backend had never opened — looked like a message
     * that had gone. It is cleared only after the shop accepted the line, and a
     * refusal leaves the words in place with the reason above the composer.
     */
    const deliver = async (text: string) => {
      if (!(await ensureConnected())) return;
      /*
       * The shop's own refusal, not a stale copy of it.
       *
       * `shop.failure` is read from this render, and the failure is set *by* the
       * send — so the screen was showing the previous attempt's reason, or the
       * generic one. The write now answers with the sentence it was given.
       */
      if (chat.live) {
        const result = await shop.send(text, dealerId);
        if (!result.ok) {
          setSendError(result.message ?? t('chat.send.failed'));
          return;
        }
      } else if (!chat.send(dealerId, text)) {
        setSendError(t('chat.send.failed'));
        return;
      }
      setSendError(null);
      setDraft('');
    };

    const send = () => {
      const text = draft.trim();
      if (!text) return;
      requestIdentity(() => {
        void deliver(text);
      }, 'session.why.message');
    };

    /* The recording is taken before the identity gate opens, so the bar does not sit
       on a blob that has already been handed over if the gate is dismissed. */
    const sendVoice = () => {
      const recording = recorder.take();
      if (!recording) return;
      sendRecording(recording);
    };

    /*
     * A photo is framed, then prepared on this phone, then offered to the shop.
     *
     * The order is the point. A 12-megapixel capture is mostly background, and the
     * part that answers the question is the label or the leaf — so the farmer crops
     * to it first, the app shrinks what is left to 400 KB, and a farmer on 2G uploads
     * a picture that arrives in seconds instead of minutes. The size check happens
     * before the camera roll is opened, so a photo the shop will refuse is refused
     * here rather than after paying to upload it.
     */
    const sendPhoto = (file: File) => {
      const mimeType = imageMimeTypeFor(file);
      if (!mimeType) {
        setPhotoError(t('chat.photo.unsupported'));
        return;
      }
      if (file.size > MEDIA_LIMITS.maxImageBytes) {
        setPhotoError(t('chat.photo.tooLarge'));
        return;
      }
      setPhotoError(null);
      setCrop({ file, mimeType });
    };

    /** The framed photo: compressed, then sent. */
    const uploadPhoto = (picked: File | Blob, mimeType: string) => {
      requestIdentity(() => {
        void (async () => {
          if (!(await ensureConnected())) return;
          const compressed = await compressImage(picked, { mimeType });
          /* Compression is best effort. If the platform could not encode, the
             original is all there is — and it is sent only if it was small enough. */
          if (compressed.blob.size > IMAGE_TARGET_BYTES && compressed.compressed) {
            setPhotoError(t('chat.photo.tooLarge'));
            return;
          }
          void shop.sendMedia({
            kind: 'image',
            blob: compressed.blob,
            mimeType: compressed.compressed ? compressed.mimeType : mimeType,
          });
        })();
      }, 'session.why.message');
    };

    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <button
            type="button"
            aria-label={t('common.back')}
            onClick={chat.closeThread}
            className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
          >
            <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
          </button>
          {/*
            The name is the way into the shop's page: a farmer who wants to know
            where the counter is, or which number to ring, should not have to leave
            the conversation to find out.
          */}
          {/*
            The name opens the shop's own page — the one with the number, the address
            and the listings — not a summary sheet. A farmer who taps the name is
            asking who this is, and the page answers it with data synced from the
            dealer's platform.
          */}
          <button
            type="button"
            onClick={() => (onOpenDealer ? onOpenDealer(dealerId) : setShopInfo(true))}
            className="min-w-0 flex-1 text-start"
            aria-label={t('dealer.detail.title')}
          >
            <span className="block truncate text-subheading">{nameFor(dealerId)}</span>
            {/* The number is the only second line. A shop that has not published
                one has no line here — the old "usually replies" sentence was a
                guess dressed as a fact, and the farmer asked for the real number
                or nothing. */}
            {formatDealerPhone(activeShopDetail.phone) ? (
              <span
                dir="ltr"
                className="block truncate text-caption tabular-nums text-muted-foreground"
              >
                {formatDealerPhone(activeShopDetail.phone)}
              </span>
            ) : null}
          </button>
          {/* The chevron is the affordance: the name opens the shop's page. */}
          <ChevronRight className="size-5 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
        </header>

        {shopInfo ? (
          <ShopDetailSheet
            shop={activeShopDetail}
            onClose={() => setShopInfo(false)}
            onChat={() => {}}
            onOpenDealer={
              onOpenDealer
                ? () => {
                    setShopInfo(false);
                    onOpenDealer(dealerId);
                  }
                : undefined
            }
          />
        ) : null}

        {chat.live ? (
          <div className="space-y-3 border-b border-border px-4 py-3">
            {shop.notifications.length > 0 ? (
              <div>
                <p className="text-caption font-medium text-muted-foreground">
                  {t('shop.notifications.title')}
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {shop.notifications.slice(0, 3).map((notice) => (
                    <li key={notice.id} className="rounded-md bg-muted px-3 py-2">
                      <p className="text-body-sm font-medium">{notice.title}</p>
                      {notice.body ? (
                        <p className="text-caption text-muted-foreground">{notice.body}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Credit and a visit are the two things a farmer asks the shop for, and
                both are rows in the shop's contract rather than messages. */}
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-9 flex-1 rounded-full"
                onClick={() => onBuyProduct?.(dealerId, nameFor(dealerId))}
              >
                {t('shop.request.buy')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-9 flex-1 rounded-full"
                onClick={() => setSheet('visit')}
              >
                {t('shop.request.visit')}
              </Button>
            </div>
          </div>
        ) : null}

        <div ref={threadScroll} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-4">
          {rows.length > 0 ? (
            rows.map((row) => {
              if (row.request) {
                const item = row.request;
                return (
                  <div
                    key={row.key}
                    className={`flex flex-col gap-1 ${item.side === 'farmer' ? 'items-end' : 'items-start'}`}
                  >
                    <div className="w-[86%] max-w-[86%]">
                      {item.side === 'farmer' ? (
                        <RequestCard item={item} />
                      ) : (
                        <ShopDecisionCard item={item} />
                      )}
                    </div>
                    <RowClock at={item.at} />
                  </div>
                );
              }
              if (row.order) {
                const order = row.order;
                return (
                  <div key={row.key} className="flex flex-col items-end gap-1">
                    <div className="w-full">
                      <OrderWidget order={order} onEdit={onEditOrder} />
                    </div>
                    <RowClock at={order.createdAt} />
                  </div>
                );
              }
              const message = row.message as ChatMessage;
              const mine = message.from === 'me';
              return (
                <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  {/* The bubble and its line of time/status are one column, so a
                      double tick sits under the message it belongs to rather than
                      floating at the edge of the screen. */}
                  <div className={`flex min-w-0 max-w-[78%] flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
                  {message.image ? (
                    <div
                      className={`max-w-full rounded-lg px-2 py-2 ${mine ? 'bg-brand text-brand-foreground' : 'bg-muted text-foreground'}`}
                    >
                      <span className="sr-only">
                        {mine ? t('chat.you') : nameFor(dealerId)}: {t('chat.photo.label')}
                      </span>
                      <PhotoBubble
                        image={message.image}
                        mine={mine}
                        onResolve={
                          message.image.serverId
                            ? () => shop.resolveMediaUrl(message.image?.serverId)
                            : undefined
                        }
                        onRetry={
                          message.image.localId
                            ? () => void shop.retryMedia(message.image!.localId!)
                            : undefined
                        }
                        onDiscard={
                          message.image.localId
                            ? () => shop.discardMedia(message.image!.localId!)
                            : undefined
                        }
                      />
                      {message.text ? (
                        <p className="mt-1.5 px-1 text-body-sm leading-relaxed">{message.text}</p>
                      ) : null}
                    </div>
                  ) : message.audio ? (
                    <div
                      className={`max-w-full rounded-lg px-3 py-2 ${mine ? 'bg-brand text-brand-foreground' : 'bg-muted text-foreground'}`}
                    >
                      <span className="sr-only">
                        {mine ? t('chat.you') : nameFor(dealerId)}: {t('chat.voice.label')}
                      </span>
                      <VoiceBubble
                        audio={message.audio}
                        mine={mine}
                        onResolve={
                          message.audio.serverId
                            ? () => shop.resolveMediaUrl(message.audio?.serverId)
                            : undefined
                        }
                        onRetry={
                          message.audio.localId
                            ? () => void shop.retryMedia(message.audio!.localId!)
                            : undefined
                        }
                        onDiscard={
                          message.audio.localId
                            ? () => shop.discardMedia(message.audio!.localId!)
                            : undefined
                        }
                      />
                    </div>
                  ) : (
                    <p
                      className={`max-w-full rounded-lg px-3 py-2 text-body-sm leading-relaxed ${
                        mine ? 'bg-brand text-brand-foreground' : 'bg-muted text-foreground'
                      }`}
                    >
                      {/* A thread read aloud is otherwise a run of sentences with no
                          one attached to them. */}
                      <span className="sr-only">
                        {mine ? t('chat.you') : nameFor(dealerId)}:{' '}
                      </span>
                      {message.text ?? (message.key ? t(message.key) : '')}
                    </p>
                  )}
                  <MessageMeta
                    message={message}
                    mine={mine}
                    onOpen={() => setMessageInfo(message)}
                  />
                  </div>
                </div>
              );
            })
          ) : (
            /* A conversation the farmer has never written to starts empty, and
               says so instead of looking like a thread that failed to load. */
            <p className="pt-6 text-center text-body-sm text-muted-foreground">
              {t('chat.thread.empty')}
            </p>
          )}
        </div>

        {recorderMessage ? (
          <p role="status" className="mx-3 mt-2 rounded-md bg-muted px-3 py-2 text-caption text-muted-foreground">
            {recorderMessage}
          </p>
        ) : null}

        {photoError ? (
          <p role="status" className="mx-3 mt-2 rounded-md bg-muted px-3 py-2 text-caption text-muted-foreground">
            {photoError}
          </p>
        ) : null}

        {sendError ? (
          <div className="mx-3 mt-2 rounded-md bg-amber-50 px-3 py-2 dark:bg-amber-500/20">
            <p role="alert" className="text-caption text-amber-800 dark:text-amber-100">
              {sendError}
            </p>
            {chat.live && shop.credential === null ? (
              <button
                type="button"
                onClick={() => setConnecting(true)}
                className="mt-1 text-caption font-medium text-amber-900 underline underline-offset-2 dark:text-amber-100"
              >
                {t('chat.useCode')}
              </button>
            ) : null}
          </div>
        ) : null}

        {recorder.status !== 'idle' ? (
          <VoiceComposer
            status={recorder.status}
            durationMs={recorder.durationMs}
            recording={recorder.recording}
            onSendNow={() => {
              sendAfterStop.current = true;
              recorder.stop();
            }}
            onCancel={recorder.cancel}
            onSend={sendVoice}
          />
        ) : (
        <form
          className="shrink-0 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          {/* The same composer as the assistant: one bordered pill, the media doors
              inside it on the left, send on the right. It stays the same in every
              dealer conversation, whether the shop takes media or not — only the
              doors disappear, never the shape. */}
          <div className="flex items-end gap-1 rounded-lg border border-border bg-card px-1.5 py-1.5">
            <label className="sr-only" htmlFor="chat-composer">
              {t('chat.placeholder')}
            </label>

            {/*
              The media doors are always here.

              They used to be hidden until a connected shop's own capability answer
              came back — so a conversation opened from the Shop tab, which is not a
              connected shop, showed a bare text box: not the composer the farmer
              uses everywhere else in the app. The shape is now the assistant's, in
              every conversation; whether this shop can take a photo is checked when
              one is actually sent, and said then.
            */}
            <>
                {/*
                  One door, two ways in.

                  The gallery icon is gone. A plain image picker with no `capture`
                  hint is what opens the phone's own chooser, so this single button
                  offers the camera *and* the gallery — which is what the two icons
                  were doing, at twice the width and with the camera one guessing at
                  a rear lens the phone may not have.
                */}
                <input
                  ref={photoInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) sendPhoto(file);
                  }}
                />
                <button
                  type="button"
                  onClick={() => photoInput.current?.click()}
                  aria-label={t('chat.photo.send')}
                  className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground"
                >
                  <Camera className="size-5" aria-hidden />
                </button>
            </>

            <textarea
              id="chat-composer"
              rows={1}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
              placeholder={t('chat.placeholder')}
              className="max-h-28 min-h-9 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-body placeholder:text-muted-foreground focus-visible:outline-none"
            />

            {voiceRecordingSupported() ? (
              <button
                type="button"
                onClick={() => void recorder.start()}
                aria-label={t('chat.voice.record')}
                aria-pressed={recorder.status !== 'idle'}
                className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground"
              >
                <Mic className="size-5" aria-hidden />
              </button>
            ) : null}

            <Button
              type="submit"
              size="icon"
              className="size-9 shrink-0 rounded-full"
              aria-label={t('chat.send')}
              disabled={draft.trim().length === 0}
            >
              <Send className="size-4 rtl:rotate-180" aria-hidden />
            </Button>
          </div>
        </form>
        )}

        {messageInfo ? (
          <MessageInfoSheet
            message={messageInfo}
            shopName={nameFor(dealerId)}
            onClose={() => setMessageInfo(null)}
          />
        ) : null}

        {sheet ? <ShopRequestSheet onClose={() => setSheet(null)} /> : null}

        {/* The way out of a conversation that cannot be written in yet. */}
        {connecting ? <ShopConnectSheet onClose={() => setConnecting(false)} /> : null}

        {/* Framing the picture before it is sent, the way every phone's messenger
            does it: drag to place, zoom, send the frame. */}
        {crop ? (
          <ImageCropDialog
            file={crop.file}
            onCancel={() => setCrop(null)}
            onConfirm={(blob) => {
              const { mimeType } = crop;
              setCrop(null);
              uploadPhoto(blob, blob.type || mimeType);
            }}
            /* The original, compressed but unframed. */
            onSkip={() => {
              const { file, mimeType } = crop;
              setCrop(null);
              uploadPhoto(file, mimeType);
            }}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col px-4 pt-4 pb-4">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-title">{t('chat.title')}</h1>
        {/*
          The way in for a shop the farmer was handed a code for.

          It lived on the Shop tab's heading, which is where a farmer browses — but
          connecting a counter is something done before writing to it, and this is
          the tab a farmer opens to talk to a shop.
        */}
        {/*
          The plus opens the same four doors WhatsApp puts behind its own: a
          group, a community, a broadcast, and the shop code this app needs in
          place of WhatsApp's linked devices.
        */}
        <button
          type="button"
          aria-label={t('chat.new.title')}
          onClick={() => setNewChat('menu')}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-brand text-brand-foreground shadow-[0_8px_20px_-8px_rgba(23,22,18,0.55)] motion-safe:transition-transform motion-safe:active:scale-95"
        >
          <Plus className="size-5" aria-hidden />
        </button>
      </header>

      {chat.online ? null : (
        <p className="mt-2 rounded-md bg-muted px-3 py-2 text-caption text-muted-foreground">
          {t('chat.offline')}
        </p>
      )}

      {/* A credential the shop has revoked is not an outage: the shop replaced it.
          Saying which is which is the difference between "try again" and "ask for
          a new invitation". */}
      {shop.configured && shop.status === 'expired' ? (
        <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-caption text-amber-800 dark:bg-amber-500/20 dark:text-amber-100">
          {t('shop.expired')}
        </p>
      ) : null}

      {shop.configured && shop.status === 'error' ? (
        <p className="mt-2 rounded-md bg-muted px-3 py-2 text-caption text-muted-foreground">
          {shop.failure?.message ?? t('shop.failed')}
        </p>
      ) : null}

      <div className="relative mt-3.5">
        <Search
          className="pointer-events-none absolute start-3.5 top-1/2 size-4.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('chat.search')}
          aria-label={t('chat.search')}
          className="h-12 w-full rounded-md bg-muted ps-11 pe-3.5 text-body placeholder:text-muted-foreground"
        />
      </div>

      {list.length === 0 && chat.groups.length === 0 ? (
        <EmptyState
          icon={MessageCircle}
          title={t('chat.empty.title')}
          body={t('chat.empty.body')}
          action={
            <div className="flex flex-col gap-2">
              {shop.configured ? (
                <Button className="h-11 rounded-full" onClick={() => setConnecting(true)}>
                  {t('shop.connect.title')}
                </Button>
              ) : null}
              <Button variant="outline" className="h-11 rounded-full" onClick={onBrowseDealers}>
                {t('nav.dealers')}
              </Button>
            </div>
          }
        />
      ) : matches.length === 0 && groupMatches.length === 0 ? (
        /* The search found nothing — which is a different sentence from having no
           conversations at all. */
        <EmptyState
          icon={MessageCircle}
          title={t('chat.searchEmpty.title')}
          body={t('chat.searchEmpty.body', { query: query.trim() })}
        />
      ) : (
        /* Rows divided by a hairline rather than boxed into cards: the design
           reads as one list of conversations, not four unrelated objects. */
        <ul className="mt-2">
          {/* Groups first: the rooms the farmer made, newest activity first. */}
          {groupMatches.map((group) => {
            const last = group.messages[group.messages.length - 1];
            const name = groupName(group, t);
            return (
              <li key={group.id} className="border-b border-border">
                <button
                  type="button"
                  onClick={() => chat.openGroupThread(group.id)}
                  aria-label={t('chat.thread.open', { name })}
                  className="flex w-full items-center gap-3 py-3 text-start"
                >
                  <span className="grid size-12 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
                    <UsersRound className="size-6" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium">{name}</span>
                      <span className="shrink-0 text-caption text-muted-foreground">
                        {t(kindLabelKey(group.kind))}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-body-sm text-muted-foreground">
                      {last
                        ? `${last.authorId === ME ? `${t('chat.you')}: ` : ''}${last.text}`
                        : t('chat.group.previewEmpty')}
                    </span>
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {t(groupCountKey(group.kind, groupMemberCount(group)), {
                      count: groupMemberCount(group),
                    })}
                  </span>
                </button>
              </li>
            );
          })}
          {matches.map((conversation, index) => {
            const { dealerId, lastMessage, unread: unreadCount, lastAt } = conversation;
            const meta = THREAD_META[dealerId];
            const name = conversation.name || nameFor(dealerId);
            const preview = previewOf(lastMessage, t);
            const stamp = listStamp(lastAt, t) ?? (meta ? t(meta.timeKey) : null);
            const state = lastMessage ? deliveryOf(lastMessage) : null;
            const first = index === 0 && groupMatches.length === 0;

            return (
              <li key={dealerId} className={first ? '' : 'border-t border-border'}>
                <button
                  type="button"
                  onClick={() => openConversation(dealerId)}
                  aria-label={
                    unreadCount > 0
                      ? `${t('chat.thread.open', { name })} — ${t('chat.unread', { count: unreadCount })}`
                      : t('chat.thread.open', { name })
                  }
                  className="flex w-full items-center gap-3 py-3 text-start"
                >
                  <span
                    className={`grid size-12 shrink-0 place-items-center rounded-md text-subheading ${
                      meta?.muted ? 'bg-muted text-muted-foreground' : 'bg-brand-soft text-brand'
                    }`}
                  >
                    {initialsOf(name)}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium">{name}</span>
                      <ShieldCheck className="size-3.5 shrink-0 text-brand" aria-hidden />
                    </span>
                    <span
                      className={`mt-0.5 block truncate text-body-sm ${
                        unreadCount > 0 ? 'text-foreground' : 'text-muted-foreground'
                      }`}
                    >
                      {preview || t('chat.thread.empty')}
                    </span>
                  </span>

                  <span className="flex shrink-0 flex-col items-end gap-1.5">
                    {stamp ? (
                      <span className="text-caption text-muted-foreground">{stamp}</span>
                    ) : null}
                    {unreadCount > 0 ? (
                      <span className="grid size-5 place-items-center rounded-full bg-brand text-caption font-semibold text-brand-foreground">
                        {unreadCount}
                      </span>
                    ) : lastMessage?.from === 'me' ? (
                      /* The tick belongs to the farmer's own last line; a
                         conversation the shop spoke last has nothing to acknowledge. */
                      <MessageTicks state={state} />
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {connecting ? <ShopConnectSheet onClose={() => setConnecting(false)} /> : null}

      <NewChatSheets
        mode={newChat}
        suggestions={people}
        shopConfigured={shop.configured}
        onClose={() => setNewChat(null)}
        onPick={(mode) => setNewChat(mode)}
        onCreate={(name, kind, members) => {
          chat.createGroup({ name, kind, members });
          setNewChat(null);
        }}
        onShopCode={() => {
          setNewChat(null);
          setConnecting(true);
        }}
        rooms={chat.rooms}
        onJoin={(roomId) => {
          chat.joinPublicRoom(roomId);
          setNewChat(null);
        }}
      />
    </div>
  );
}

/**
 * The last line a conversation shows in the list.
 *
 * A voice note has no text of its own, and an empty preview would make a conversation
 * that ends on a recording look like a conversation that ended on nothing — so it
 * says what it is and how long it runs, which is what the bubble says too.
 */
function previewOf(
  message: ChatMessage | null | undefined,
  t: (key: MessageKey, values?: Record<string, string | number>) => string,
): string {
  if (!message) return '';
  if (message.image) return t('chat.photo.label');
  if (message.audio) {
    return `${t('chat.voice.label')} · ${formatDuration(message.audio.durationMs)}`;
  }
  return message.text ?? (message.key ? t(message.key) : '');
}

/**
 * The time a conversation shows in the list.
 *
 * The shop's `created_at`, not a typed placeholder: today shows a clock, yesterday
 * says so, the last week shows the weekday and anything older shows the date. A
 * conversation with no messages has no time to show, which is the truth.
 */
function listStamp(
  value: string | null,
  t: (key: MessageKey, values?: Record<string, string | number>) => string,
): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return t('chat.time.yesterday');

  if (now.getTime() - date.getTime() < 7 * 24 * 60 * 60 * 1000) {
    return date.toLocaleDateString(undefined, { weekday: 'short' });
  }

  return date.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
}

/** The shop's own clock for a message, or `null` when it did not send one. */
/** The time under a request or order row, like the time under a message. */
function RowClock({ at }: { at: number }) {
  const time = clockOf(new Date(at).toISOString());
  if (!time) return null;
  return (
    <span className="px-1 text-caption tabular-nums text-muted-foreground">{time}</span>
  );
}

function clockOf(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * The tick beside an outgoing message.
 *
 * `delivered` is drawn as the double tick the farmer already knows, but it is not
 * a guess: a bubble exists only because the shop's thread returned that row. Blue
 * is reserved for a read receipt the shop actually published — this backend does
 * not publish one for the farmer's messages, so blue is absent rather than faked.
 */
function MessageTicks({ state }: { state: MessageDelivery | null }) {
  const { t } = useLocale();
  if (!state) return null;
  if (state === 'sending') {
    return <Clock className="size-3.5 text-muted-foreground" aria-label={t('chat.message.sending')} />;
  }
  if (state === 'failed') {
    return <CircleAlert className="size-3.5 text-destructive" aria-label={t('chat.message.failed')} />;
  }
  if (state === 'read') {
    return <CheckCheck className="size-3.5 text-sky-500" aria-label={t('chat.message.read')} />;
  }
  return <CheckCheck className="size-3.5 text-muted-foreground" aria-label={t('chat.message.delivered')} />;
}

/**
 * Time and delivery state under a bubble, and the door to the details.
 *
 * Pressing it is the app's version of WhatsApp's "message info": one panel that
 * says what the shop's record actually contains, including the fact that it does
 * not report reads, instead of a second legend the farmer has to learn.
 */
function MessageMeta({
  message,
  mine,
  onOpen,
}: {
  message: ChatMessage;
  mine: boolean;
  onOpen: () => void;
}) {
  const { t } = useLocale();
  const state = deliveryOf(message);
  const time = clockOf(message.sentAt);
  if (!mine && !time) return null;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('chat.message.info')}
      className="flex items-center gap-1 rounded-full px-1 text-caption text-muted-foreground"
    >
      {time ? <span className="tabular-nums">{time}</span> : null}
      {!time && state === 'sending' ? <span>{t('chat.message.sending')}</span> : null}
      <MessageTicks state={state} />
    </button>
  );
}

/** What is known about one message, said plainly. */
function MessageInfoSheet({
  message,
  shopName,
  onClose,
}: {
  message: ChatMessage;
  shopName: string;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const state = deliveryOf(message);
  const sent = clockOf(message.sentAt);
  const delivered = clockOf(message.deliveredAt);
  const read = clockOf(message.readAt);
  const status =
    state === 'read'
      ? t('chat.message.read')
      : state === 'failed'
        ? t('chat.message.failed')
        : state === 'sending'
          ? t('chat.message.sending')
          : state === 'delivered'
            ? t('chat.message.delivered')
            : t('chat.message.sent');

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/60 px-4 pb-6"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('chat.message.info')}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[430px] rounded-xl border border-border bg-card p-4 shadow-2xl"
      >
        <p className="text-subheading">{t('chat.message.info')}</p>
        <dl className="mt-3 space-y-2 text-body-sm">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-muted-foreground">{t('chat.message.status')}</dt>
            <dd className="text-end">{status}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="text-muted-foreground">{t('chat.message.sentAt')}</dt>
            <dd className="tabular-nums">{sent ?? '—'}</dd>
          </div>
          {message.from === 'me' ? (
            <>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">{t('chat.message.deliveredAt')}</dt>
                <dd className="text-end">
                  {delivered ??
                    (state === 'delivered' || state === 'read'
                      ? t('chat.message.stored', { shop: shopName })
                      : '—')}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-muted-foreground">{t('chat.message.readAt')}</dt>
                <dd className="text-end">{read ?? t('chat.message.readUnknown')}</dd>
              </div>
            </>
          ) : null}
        </dl>
        <Button variant="outline" className="mt-4 h-10 w-full rounded-full" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  );
}


import { Capacitor } from '@capacitor/core';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CartProvider, useCart } from '@/cart/CartProvider';
import { CartScreen } from '@/cart/CartScreen';
import { AppTabBar, type TabKey } from '@/components/AppTabBar';
import { Sparkles } from 'lucide-react';
import { ImagePreviewProvider } from '@/components/ImageViewer';
import { onNotificationScreen } from '@/lib/notificationScreen';
import { Toaster } from '@/components/ui/sonner';
import { ChatProvider, useChat } from '@/chat/ChatProvider';
import { CommunityProvider } from '@/community/CommunityProvider';
import { AiCreditsProvider } from '@/aiagent/AiCreditsProvider';
import { CreditProvider } from '@/credit/CreditProvider';
import { LocaleProvider, useLocale } from '@/i18n/LocaleProvider';
import { InsightProvider } from '@/insights/InsightProvider';
import { LocationProvider } from '@/location/LocationProvider';
import {
  isOnboardingComplete,
  OnboardingFlow,
} from '@/onboarding/OnboardingFlow';
import { ServicesProvider, type Services } from '@/services/registry';
import { setScreen } from '@/services/telemetry';
import { SessionProvider } from '@/session/SessionProvider';
import { SpeechProvider } from '@/speech/SpeechProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { VisitProvider } from '@/visits/VisitProvider';
import { ChatScreen } from '@/screens/ChatScreen';
import { CommunityScreen } from '@/screens/CommunityScreen';
import { DealersScreen } from '@/screens/DealersScreen';
import { HomeScreen } from '@/screens/HomeScreen';
import { AlertSettingsScreen } from '@/screens/AlertSettingsScreen';
import { InterestsScreen } from '@/screens/InterestsScreen';
import { LocationSearchScreen } from '@/screens/LocationSearchScreen';
import { SearchScreen } from '@/screens/SearchScreen';
import { ProfileScreen } from '@/screens/ProfileScreen';
import { ProfileSettingsScreen } from '@/screens/ProfileSettingsScreen';
import { AssistantScreen } from '@/screens/AssistantScreen';
import { ScanScreen } from '@/screens/ScanScreen';
import { DealerDetailScreen } from '@/screens/DealerDetailScreen';
import { ProductDetailScreen } from '@/screens/ProductDetailScreen';
import { BuyProductScreen, type BuyProductTarget } from '@/screens/BuyProductScreen';
import { CreditScoreScreen } from '@/screens/CreditScoreScreen';
import { OrdersScreen } from '@/screens/OrdersScreen';
import { ChooseDealerScreen } from '@/screens/ChooseDealerScreen';
import { WeatherScreen } from '@/screens/WeatherScreen';
import { NotificationsScreen } from '@/screens/NotificationsScreen';
import { AppUpdateNotice } from '@/components/AppUpdateNotice';
import { ShopJoinDialog } from '@/shop/ShopJoinDialog';
import { ShopApiProvider, useShopApi } from '@/shop/ShopApiProvider';
import { OrdersProvider } from '@/orders/OrdersProvider';
import type { Order } from '@/orders/store';
import { useShopJoin } from '@/shop/useShopJoin';
import { useShopPush } from '@/shop/useShopPush';

/**
 * The reviewer workspace is the one screen a farmer never opens: it is gated by
 * a server-derived authority and reached from Profile by reviewers alone. Its
 * editor, dialogs and review forms are ~60 kB, so loading it on demand keeps
 * that work out of the first paint every farmer pays for.
 */
const ReviewScreen = lazy(() =>
  import('@/screens/ReviewScreen').then((module) => ({ default: module.ReviewScreen })),
);

/**
 * Two levels of navigation: the tab bar, and one pushed screen on top of it.
 *
 * Profile is deliberately not a sixth tab. The bar already carries the five
 * things a farmer does daily, and settings are not one of them — so it is reached
 * from the home header and pushes over the tabs, which is also why the bar is
 * hidden while it is open.
 */
type View =
  | 'tabs'
  | 'notifications'
  | 'profile'
  /* The farmer's own record — name, number, photo, language, crop, area —
     pushed from Profile, and returnable to it. */
  | 'settings'
  | 'interests'
  | 'alerts'
  | 'review'
  | 'locationSearch'
  | 'search'
  | 'weather'
  /* The purchase record and the score dealers see. Pushed, like Profile: both are
     account records rather than a sixth daily tab. */
  | 'orders'
  | 'creditScore'
  /* Buy Product, opened from a shop, a product, an order or a chat. */
  | 'buyProduct'
  /* The cart, a full page: the same order form as Buy Product, without a shelf. */
  | 'cart'
  /* The shop picker that starts a purchase from Home. */
  | 'chooseDealer'
  /*
   * The camera flow, pushed rather than tabbed.
   *
   * It was the middle tab until the assistant took that slot. Scanning is now
   * reached from the one place a farmer already goes when a plant looks wrong —
   * the Home card's *Crop check* row — and from a photo attached to a question.
   * Pushed means the tab bar is out of the way while a photo is being taken, which
   * is also why Profile and Weather are pushed.
   */
  | 'scan';

/**
 * The two detail pages.
 *
 * They are pushed rather than shown in a sheet: a shop and a product both carry
 * more than a sheet can hold, and each links to the other. Which is exactly why
 * they are a stack — a shop's page lists products, a product's page lists shops,
 * and following that trail has to be walkable in both directions. Two "where did
 * I come from" variables could not do it: opening a shop from a product made the
 * shop's "back" point at the product, and the product's "back" point at the shop,
 * so Back bounced between the two pages forever instead of reaching the list.
 * A stack records the trail itself, so Back always unwinds one real step.
 */
type Detail =
  | { kind: 'dealer'; dealerId: string }
  | { kind: 'product'; canonicalProductId: string; dealerId: string | null };

/**
 * The whole app.
 *
 * `services` is an injection seam, not a feature: it lets a test run the real
 * screens, the real stores and the real rules against a backend that is slow,
 * offline or refusing writes. Without it the states that matter most — loading,
 * retry, a queue draining after a reconnect — could only be tested by pretending
 * they happened.
 *
 * Every store lives above the tab bar, in a fixed order, because each one owns
 * state that outlives the screen that shows it: a half-written reply survives a
 * trip to the mandi rates, a credit counteroffer opened from an alert is the same
 * sheet as the one opened from the Home card, and a sent message is still sent
 * after the app is reopened. Identity sits above all of them because every
 * accountable action asks it one question first.
 */
export function App({ services }: { services?: Services } = {}) {
  return (
    <ThemeProvider>
      <LocaleProvider>
        {/*
          Services sit above the stores on purpose. Each store reads and writes
          through this layer rather than reaching for localStorage, so the swap
          from device storage to the backend happens in one place and the screens
          never learn about it.
        */}
        <ServicesProvider services={services}>
          <SessionProvider>
            {/*
              Location sits directly under identity because it depends on it: the
              saved location belongs to an account, so it is loaded when there is
              one and dropped when there is not. Every location-dependent read
              (weather, dealers, the assistant's context) is above the tab bar for
              the same reason the stores are — switching tabs must not change the
              answer.
            */}
            <LocationProvider>
            <VisitProvider>
              <CreditProvider>
                <InsightProvider>
                  {/*
                   * The community feed sits above the screens rather than inside
                   * the tab, so a half-written reply survives a trip to the mandi
                   * rates and back — and so the feed's own state is one object
                   * instead of one per mount.
                   */}
                  <CommunityProvider>
                    {/*
                      The shop sits above the chat because the chat is one of its
                      faces: when a shop backend is configured, the conversation,
                      the offers and the notices all come from there. Above the
                      chat rather than inside it, so the shop survives a trip to
                      another tab the way every other store does.
                    */}
                    <ShopApiProvider>
                    {/* Orders sit inside the shop because one of their two halves
                        is the shop's own answer: the provider reads the dealer's
                        credit row and folds it back into the farmer's order. */}
                    <OrdersProvider>
                    {/* Conversations, same idea: one chat document, opened from
                        wherever the farmer happens to be standing. */}
                    <ChatProvider>
                      {/*
                        Read-aloud sits above the screens that offer it — the
                        weather card today — so the same voice reads whatever
                        they say, and leaving one screen can stop what it
                        started. It is a capability of the device, so it is
                        mounted here rather than inside a screen that would
                        then have to import the other one's.
                      */}
                      <SpeechProvider>
                        <AiCreditsProvider>
                          {/* One photo viewer for the whole app: a shop cover, a
                              product picture and a chat attachment all open the
                              same way, wherever they were tapped. */}
                          <ImagePreviewProvider>
                            <CartProvider>
                              <Shell />
                            </CartProvider>
                          </ImagePreviewProvider>
                        </AiCreditsProvider>
                      </SpeechProvider>
                    </ChatProvider>
                    </OrdersProvider>
                    </ShopApiProvider>
                    <Toaster position="top-center" />
                  </CommunityProvider>
                </InsightProvider>
              </CreditProvider>
            </VisitProvider>
            </LocationProvider>
          </SessionProvider>
        </ServicesProvider>
      </LocaleProvider>
    </ThemeProvider>
  );
}

/** The screens and the tab bar — the part that needs the stores above it. */
function Shell() {
  const chat = useChat();
  const { t } = useLocale();
  const [view, setView] = useState<View>('tabs');
  const [tab, setTab] = useState<TabKey>('home');
  /*
   * A scan arrives as a `?join=` parameter on the launch URL, so it is read here
   * — above the tab bar — and shown over whatever the farmer was doing. Opening
   * the app from a shop's sticker must not depend on which tab was last used.
   */
  const shopJoin = useShopJoin();
  /*
   * Where the place-search screen goes back to. It is opened from the dealer
   * filter and from Profile's own location slot, and it has to return the farmer
   * to the screen they left — landing on the dealer list after changing a village
   * from Profile would lose their place.
   */
  const [locationReturn, setLocationReturn] = useState<View>('tabs');
  /* The cart the nav bar draws its badge from. */
  const cart = useCart();
  /*
   * Which half of the Shop tab is showing. It lives here so it survives a trip
   * into a dealer or a product page — those are pushed screens, and the list under
   * them is unmounted while they are open.
   */
  const [shopSection, setShopSection] = useState<'products' | 'dealers'>('products');
  /* Where Buy Product returns to, and what it is buying. */
  const [buyTarget, setBuyTarget] = useState<BuyProductTarget | null>(null);
  const [buyReturn, setBuyReturn] = useState<View>('tabs');
  /*
   * The detail trail: the shop or product currently open, and everything it was
   * reached through. Back pops one entry, so shop → product → shop → Back lands
   * on the product that was actually visited, and the next Back keeps unwinding
   * towards the list — never back into the page it just left.
   */
  const [details, setDetails] = useState<Detail[]>([]);
  const detail: Detail | null = details.length > 0 ? (details[details.length - 1] ?? null) : null;

  /*
   * First run, before anything else. It sits here rather than in `App` because
   * the flow's last two steps choose a language and a crop through the locale
   * and insight providers — so it has to be *inside* them, not above them.
   *
   * Read once into state: the flag is a device preference, and re-reading it on
   * every render would restart the flow the moment it was written.
   */
  const [onboarded, setOnboarded] = useState(isOnboardingComplete);
  /*
   * A tap on the shop's notification opens the conversation — `data.route` is `/`,
   * which for a farmer means exactly this. It is wired above the early return so
   * the listener exists for the whole session, and it drives navigation through
   * the same tab and thread state the rest of the app uses rather than through a
   * URL the app has no router for.
   */
  const shop = useShopApi();
  useShopPush(() => {
    const shopId = shop.credential?.shopId;
    if (shopId) chat.openThread(shopId);
    setDetails([]);
    setView('tabs');
    setTab('chat');
  });

  /*
   * The phone's Back button.
   *
   * In the browser the history stack does this for us; in the installed APK there
   * is no history, so Android delivers `backButton` to the WebView and, with no
   * listener, the default is to close the app — which is the reported bug: Back did
   * nothing visible and the farmer had to reach for the chevron at the top. This
   * walks the app's own stack instead: close the open detail, leave the pushed
   * screen, close the conversation, return to Home, and only then leave the app.
   */
  const backRef = useRef<() => boolean>(() => false);
  /*
   * Returns whether the app used the press. That answer is what lets the browser
   * path tell "I went back a screen" from "this is the first screen", where Back
   * should leave the site rather than trap the farmer in it.
   */
  backRef.current = () => {
    if (view === 'buyProduct') {
      setView(buyReturn);
      return true;
    }
    if (view === 'orders' || view === 'creditScore') {
      setView('profile');
      return true;
    }
    if (view === 'chooseDealer') {
      setView('tabs');
      return true;
    }
    if (details.length > 0) {
      setDetails((stack) => stack.slice(0, -1));
      return true;
    }
    if (view !== 'tabs') {
      setView('tabs');
      return true;
    }
    if (tab === 'chat' && chat.openThreadKey !== null) {
      chat.closeThread();
      return true;
    }
    if (tab !== 'home') {
      setTab('home');
      return true;
    }
    if (Capacitor.isNativePlatform()) {
      void import('@capacitor/app')
        .then(({ App }) => App.exitApp())
        .catch(() => undefined);
      return true;
    }
    return false;
  };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let remove: (() => void) | undefined;
    let cancelled = false;

    void import('@capacitor/app')
      .then(({ App }) =>
        App.addListener('backButton', () => backRef.current()).then((listener) => {
          /*
           * React may have unmounted this effect while the import was in flight
           * (the development build mounts twice). Without this check the first
           * listener is never removed and one press navigates twice — which reads
           * as "Back does nothing" because the app skips the screen it was on.
           */
          if (cancelled) {
            void listener.remove();
            return;
          }
          remove = () => void listener.remove();
        }),
      )
      .catch(() => undefined);

    return () => {
      cancelled = true;
      remove?.();
    };
  }, []);

  /*
   * Back for the browser, the installed PWA and the Android WebView itself.
   *
   * The native listener above covers Android's hardware Back only when the shell
   * reports a listener; when it does not, the plugin falls back to
   * `webView.canGoBack()`. This app never pushes history entries, so that answer
   * was always "no" and the press vanished — the reported bug. One sentinel entry
   * gives the WebView somewhere to go, and `popstate` then runs the same stack walk
   * the hardware button does. After a press the sentinel is put back, so Back keeps
   * working screen after screen instead of escaping the app on the second press.
   */
  useEffect(() => {
    if (typeof window === 'undefined' || !window.history?.pushState) return;

    const sentinelState = { farmerApp: true };
    const ensureSentinel = () => {
      const current = window.history.state as { farmerApp?: boolean } | null;
      if (current?.farmerApp === true) return;
      window.history.pushState(sentinelState, '');
    };

    ensureSentinel();
    const onPopState = () => {
      if (backRef.current()) ensureSentinel();
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  /* The bell's sheet asks for the full list; the shell is what can open a screen. */
  useEffect(() => onNotificationScreen(() => setView('notifications')), []);

  /*
   * What the farmer is looking at, for the owner's dashboard.
   *
   * The shell already owns the one piece of state that answers this, so the
   * instrumentation is here rather than in sixteen screens. Screen names are
   * identifiers from our own code, never text a farmer typed.
   */
  useEffect(() => {
    setScreen(view === 'tabs' ? tab : view);
  }, [view, tab]);

  /**
   * Opening a conversation from a dealer row, the chat list or the Scan result
   * lands on Chat with it already open — the same destination, whichever door the
   * farmer came through. Reading a thread is also what clears its unread count, so
   * the badge reflects something they actually did rather than a timer.
   */
  /*
   * The names of shops the farmer has tapped, by id.
   *
   * A shop in the dealer list is named before its conversation exists, and the chat
   * screen had nothing to read a name from until the shop network answered — so it
   * headed the thread "Shop". The tap carries the name; this keeps it for the life
   * of the session, in memory only: a name is a label, not a conversation.
   */
  const [threadNames, setThreadNames] = useState<Record<string, string>>({});
  /* The same for the counter's number: the row that was tapped showed it. */
  const [threadPhones, setThreadPhones] = useState<Record<string, string>>({});
  const openThread = (dealerId: string, name?: string, phone?: string | null) => {
    if (name) {
      setThreadNames((current) =>
        current[dealerId] === name ? current : { ...current, [dealerId]: name },
      );
    }
    if (phone) {
      setThreadPhones((current) =>
        current[dealerId] === phone ? current : { ...current, [dealerId]: phone },
      );
    }
    /*
     * A shop the farmer has not opened yet is opened at the shop's side first.
     *
     * The chat button on a dealer row used to jump straight to the thread screen,
     * which left the shop backend still pointed at the previous shop: the heading
     * named the shop the farmer tapped, the bubbles showed an empty thread, and the
     * message went into the other shop's conversation. Asking the backend for this
     * shop is what makes the heading, the thread and the send target the same shop.
     */
    if (shop.configured && shop.credential) {
      const liveShopId = shop.activeShopId ?? shop.credential.shopId;
      if (dealerId !== liveShopId) void shop.openShopConversation(dealerId);
    }
    chat.openThread(dealerId);
    /*
     * A conversation opened from a shop or a product leaves the detail trail: the
     * thread lives on the Chat tab, and setting the tab while a detail page was
     * still the visible screen changed nothing the farmer could see.
     */
    setDetails([]);
    setView('tabs');
    setTab('chat');
  };

  /** A shop's own page, pushed onto wherever the farmer already was. */
  const openDealer = (dealerId: string) => {
    setDetails((stack) => [...stack, { kind: 'dealer', dealerId }]);
  };

  /** One product's page, pushed the same way — which is what makes the two
      pages link in both directions without one of them owning the other. */
  const openProduct = (target: { canonicalProductId: string; dealerId: string | null }) => {
    setDetails((stack) => [...stack, { kind: 'product', ...target }]);
  };

  /** One step back along the trail; the list itself when it runs out. */
  const closeDetail = () => setDetails((stack) => stack.slice(0, -1));

  /**
   * Opens Buy Product from wherever the farmer found it.
   *
   * The return view is recorded rather than inferred: the same screen is reached
   * from Orders (which must still be there on Back), from a shop or product page
   * (the detail trail is kept underneath), and from a conversation.
   */
  const openBuy = (target: BuyProductTarget, from: View) => {
    setBuyTarget(target);
    setBuyReturn(from);
    setView('buyProduct');
  };

  const buyAgain = (order: Order) =>
    openBuy(
      {
        dealerId: order.shopId,
        shopName: order.shopName,
        initialLines: order.lines,
      },
      'orders',
    );

  const editOrder = (order: Order, from: View = 'orders') =>
    openBuy(
      { dealerId: order.shopId, shopName: order.shopName, editOrderId: order.id },
      from,
    );

  /*
   * First run, or the app. Not both.
   *
   * The flow is returned *instead of* the tabs rather than layered over them:
   * the screens beneath are data-driven, and letting them mount and fetch while
   * nobody can see them would have a first-run farmer's device asking the
   * backend questions for a screen they have not reached.
   */
  if (!onboarded) {
    return <OnboardingFlow onDone={() => setOnboarded(true)} />;
  }

  return (
    /*
     * The shell owns the viewport, so a screen can own its own scrolling.
     *
     * `h-dvh` alone is not enough on a phone: some WebViews report a viewport
     * shorter than the window (measured on a device: the whole app drew in the top
     * two-thirds, with blank page below the tab bar). Pinning the shell to the
     * viewport fixes it to the actual window, and `overflow-hidden` keeps the page
     * itself from scrolling — a chat that scrolls the page and the thread at the
     * same time is what leaves the composer floating above empty space.
     */
    <div className="fixed inset-0 mx-auto flex w-full max-w-[430px] flex-col overflow-hidden bg-background text-foreground">
      <main className="min-h-0 flex-1 overflow-y-auto">
        {/* Every notification, grouped by when it arrived. Pushed from the bell's
            sheet, whose heading is the door to it. */}
        {view === 'notifications' ? (
          <NotificationsScreen onBack={() => setView('tabs')} />
        ) : null}

        {view === 'profile' ? (
          <ProfileScreen
            onBack={() => setView('tabs')}
            onOpenDealers={() => {
              setView('tabs');
              setTab('dealers');
            }}
            onOpenInterests={() => setView('interests')}
            onOpenAlerts={() => setView('alerts')}
            onOpenReview={() => setView('review')}
            onOpenLocationSearch={() => {
              setLocationReturn('profile');
              setView('locationSearch');
            }}
            onOpenOrders={() => setView('orders')}
            onOpenCreditScore={() => setView('creditScore')}
            onOpenSettings={() => setView('settings')}
          />
        ) : null}

        {view === 'settings' ? (
          <ProfileSettingsScreen
            onBack={() => setView('profile')}
            onOpenLocationSearch={() => {
              setLocationReturn('settings');
              setView('locationSearch');
            }}
          />
        ) : null}

        {view === 'orders' ? (
          <OrdersScreen
            onBack={() => setView('profile')}
            onBuyAgain={buyAgain}
            onEdit={editOrder}
          />
        ) : null}

        {view === 'creditScore' ? (
          <CreditScoreScreen onBack={() => setView('profile')} />
        ) : null}

        {view === 'buyProduct' && buyTarget ? (
          <BuyProductScreen
            target={buyTarget}
            onBack={() => setView(buyReturn)}
            onDone={() => {
              setBuyTarget(null);
              setView('orders');
            }}
          />
        ) : null}

        {view === 'cart' ? (
          <CartScreen
            onBack={() => setView('tabs')}
            onDone={() => {
              setView('orders');
            }}
          />
        ) : null}

        {view === 'chooseDealer' ? (
          <ChooseDealerScreen
            onBack={() => setView('tabs')}
            onSelect={(dealerId, shopName) =>
              openBuy({ dealerId, shopName }, 'chooseDealer')
            }
            onSetLocation={() => {
              setLocationReturn('chooseDealer');
              setView('locationSearch');
            }}
          />
        ) : null}

        {/* Advice preferences, pushed from Profile so the tab bar stays out of
            the way and Back returns to the settings list the farmer left. */}
        {view === 'interests' ? (
          <InterestsScreen onBack={() => setView('profile')} />
        ) : null}

        {/* Alert preferences are account settings, pushed from Profile. */}
        {view === 'alerts' ? (
          <AlertSettingsScreen onBack={() => setView('profile')} />
        ) : null}

        {/* The reviewer workspace is pushed from Profile and is gated by the
            server-derived named authority, not by the presence of this route. */}
        {view === 'review' ? (
          <Suspense
            fallback={
              <div
                role="status"
                aria-live="polite"
                className="px-8 py-14 text-center text-body-sm text-muted-foreground"
              >
                {t('review.loading')}
              </div>
            }
          >
            <ReviewScreen onBack={() => setView('profile')} />
          </Suspense>
        ) : null}

        {/*
          Finding your area by name. It comes from the filter sheet rather than
          from a button beside it, and it returns to the list the moment a place
          is tapped — the save has already happened by then.
        */}
        {view === 'locationSearch' ? (
          <LocationSearchScreen onBack={() => setView(locationReturn)} />
        ) : null}

        {/*
          Search is a page rather than a box in the list, because the answer has
          two halves — a shop and a stock list — and the list could only show one
          of them.
        */}
        {/*
          Hidden rather than unmounted while a shop or product page sits on top:
          the keyword, which half of the answer is showing and what is typed in
          the box all survive the trip, so Back returns to the results that were
          left instead of to an empty search form.
        */}
        {view === 'search' ? (
          <div className={detail !== null ? 'hidden' : undefined}>
            <SearchScreen
              onBack={() => setView('tabs')}
              onOpenChat={(dealerId) => {
                openThread(dealerId);
                setView('tabs');
              }}
              onOpenDealer={openDealer}
              onOpenProduct={openProduct}
            />
          </div>
        ) : null}

        {/* The Home weather card at full size. A pushed screen, like Profile, so
            the tab bar is out of the way while the sky has the room. */}
        {view === 'weather' ? <WeatherScreen onBack={() => setView('tabs')} /> : null}

        {/* The camera flow, pushed from the Home card's *Crop check* row. Its own
            Back leaves the flow; *View dealers* leaves it too, and lands on the
            tab the treatment points at rather than on Home. */}
        {/*
          Hidden rather than unmounted while the order form sits on top of it.

          "Order" from a verdict opens the shop's shelf with the treatment in the
          basket; unmounting the scan would have made Back land on an empty
          camera, losing the diagnosis the farmer was acting on.
        */}
        {view === 'scan' || (view === 'buyProduct' && buyReturn === 'scan') ? (
          <div hidden={view !== 'scan'}>
            <ScanScreen
              onBack={() => setView('tabs')}
              onOpenDealers={() => {
                setView('tabs');
                setTab('dealers');
              }}
              onOrder={({ dealerId, shopName, canonicalProductId }) =>
                openBuy({ dealerId, shopName, initialCanonicalProductId: canonicalProductId }, 'scan')
              }
            />
          </div>
        ) : null}

        {/* Whatever is on top of the detail trail: a shop in full, or one
            product with its catalogue entry above and the shops that list it
            below. Both read the services rather than a list held in a screen. */}
        {detail !== null && view !== 'buyProduct' ? (
          detail.kind === 'dealer' ? (
            <DealerDetailScreen
              dealerId={detail.dealerId}
              onBack={closeDetail}
              onOpenChat={openThread}
              onOpenProduct={openProduct}
            />
          ) : (
            <ProductDetailScreen
              canonicalProductId={detail.canonicalProductId}
              dealerId={detail.dealerId}
              onBack={closeDetail}
              onOpenDealer={openDealer}
              onBuyProduct={({ dealerId, shopName, productId }) =>
                openBuy({ dealerId, shopName, initialProductId: productId ?? null }, 'tabs')
              }
            />
          )
        ) : null}

        {view === 'tabs' && detail === null && tab === 'home' ? (
          <HomeScreen
            onScan={() => setView('scan')}
            onOpenProfile={() => setView('profile')}
            onOpenWeather={() => setView('weather')}
            onOpenLocationSearch={() => {
              setLocationReturn('tabs');
              setView('locationSearch');
            }}
            onOpenCommunity={() => setTab('community')}
            onOpenChat={openThread}
            onChooseDealer={() => setView('chooseDealer')}
          />
        ) : null}
        {view === 'tabs' && detail === null && tab === 'dealers' ? (
          <DealersScreen
            section={shopSection}
            onSectionChange={setShopSection}
            onOpenShopChat={(shopId, name, phone) => {
              openThread(shopId, name, phone);
              setTab('chat');
            }}
            onOpenSearch={() => setView('search')}
            onOpenDealer={openDealer}
            onOpenProduct={openProduct}
            onOpenLocationSearch={() => {
              setLocationReturn('tabs');
              setView('locationSearch');
            }}
          />
        ) : null}
        {view === 'tabs' && detail === null && tab === 'assistant' ? (
          <AssistantScreen onBack={() => setTab('home')} />
        ) : null}
        {view === 'tabs' && detail === null && tab === 'chat' ? (
          <ChatScreen
            onBrowseDealers={() => setTab('dealers')}
            onOpenDealer={openDealer}
            dealerNames={threadNames}
            dealerPhones={threadPhones}
            onBuyProduct={(shopId, shopName) => openBuy({ dealerId: shopId, shopName }, 'tabs')}
            onEditOrder={(order) => editOrder(order, 'tabs')}
          />
        ) : null}
        {view === 'tabs' && detail === null && tab === 'community' ? <CommunityScreen /> : null}
      </main>

      {/* The assistant, floating over every tab on the right, where the cart
          used to sit. It is not a tab any more, so it keeps its own place. */}
      {view === 'tabs' && detail === null && tab !== 'assistant' ? (
        <button
          type="button"
          aria-label={t('nav.assistant')}
          onClick={() => setTab('assistant')}
          className="absolute bottom-20 end-4 z-30 grid size-14 place-items-center rounded-full bg-brand text-brand-foreground shadow-[0_10px_24px_-8px_rgba(23,22,18,0.55)] ring-4 ring-background motion-safe:transition-transform motion-safe:active:scale-95"
        >
          <Sparkles className="size-6" aria-hidden />
        </button>
      ) : null}

      {/* A downloaded update waits here until the farmer says yes: see
          `AppUpdateNotice` and `services/liveUpdate.ts`. */}
      <AppUpdateNotice />

      {/* Over the tabs, under nothing: a join is a single question and the app
          stays where it was once it is answered. */}
      <ShopJoinDialog
        state={shopJoin.state}
        onClose={shopJoin.dismiss}
        onOpenShop={(dealerId) => {
          setView('tabs');
          openDealer(dealerId);
        }}
      />

      {/* The assistant takes the whole screen: a conversation with a tab bar
          under the composer reads as a form. Its own Back button returns to
          Home, so nothing needs the bar to be escapable. */}
      {/* An open conversation takes the whole screen too: a bar under a composer
          is a form, and a conversation with a shop is somewhere the farmer goes
          to write, not somewhere to switch tabs. */}
      {/* The bar stays under the cart too: opening the basket is a place in the
          app, not a modal over it, so the farmer can leave it the same way they
          left any other page. */}
      {(view === 'tabs' || view === 'cart') &&
      detail === null &&
      tab !== 'assistant' &&
      !(tab === 'chat' && (chat.openThreadKey !== null || chat.openGroupId !== null)) ? (
        <AppTabBar
          value={tab}
          cartCount={cart.count}
          onOpenCart={() => setView('cart')}
          onChange={(next) => {
            if (next !== 'chat') {
              chat.closeThread();
              chat.closeGroup();
            }
            setTab(next);
            setView('tabs');
          }}
        />
      ) : null}
    </div>
  );
}

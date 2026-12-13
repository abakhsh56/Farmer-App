import { ShoppingBag, Sparkles } from 'lucide-react';
import { TabGlyph } from '@/components/FilledTabIcon';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';

export type TabKey = 'home' | 'dealers' | 'assistant' | 'chat' | 'community';

/**
 * The daily destinations, and the basket.
 *
 * The assistant is the last item rather than a circle over the bar: a farmer was
 * told the assistant is a place to go, and a place belongs in the bar with the
 * other five. Floating over the tabs also hid it behind a dialogue and put it in
 * the composer's way inside a conversation.
 *
 * The middle slot went to the cart: a basket the farmer has filled is a thing
 * they need to see from wherever they are, and the badge has to be visible
 * without opening anything.
 *
 * The destinations keep their glyphs — outlined when idle, filled when active, so
 * the silhouette never changes.
 */
const TABS: ReadonlyArray<{ key: TabKey; labelKey: MessageKey }> = [
  { key: 'home', labelKey: 'nav.home' },
  { key: 'dealers', labelKey: 'nav.shop' },
  { key: 'chat', labelKey: 'nav.chat' },
  { key: 'community', labelKey: 'nav.community' },
  { key: 'assistant', labelKey: 'nav.assistant' },
];

export function AppTabBar({
  value,
  onChange,
  cartCount,
  onOpenCart,
}: {
  value: TabKey;
  onChange: (key: TabKey) => void;
  cartCount: number;
  onOpenCart: () => void;
}) {
  const { t } = useLocale();

  const tabButton = ({ key, labelKey }: { key: TabKey; labelKey: MessageKey }) => {
    const active = key === value;
    return (
      <li key={key}>
        <button
          type="button"
          onClick={() => onChange(key)}
          aria-current={active ? 'page' : undefined}
          className={`flex h-16 w-full flex-col items-center justify-center gap-1 text-caption font-medium ${
            active ? 'text-brand' : 'text-muted-foreground'
          }`}
        >
          {key === 'assistant' ? (
            <Sparkles
              className="size-5"
              strokeWidth={1.8}
              fill={active ? 'currentColor' : 'none'}
              aria-hidden
            />
          ) : (
            <TabGlyph tab={key} filled={active} />
          )}
          <span className="max-w-full truncate">{t(labelKey)}</span>
        </button>
      </li>
    );
  };

  return (
    <nav
      aria-label={t('nav.main')}
      className="relative border-t border-border bg-background pb-[env(safe-area-inset-bottom)]"
    >
      <ul className="grid grid-cols-6">
        {TABS.slice(0, 2).map(tabButton)}

        {/* The cart is a nav item like the other four: same height, same label,
            same glyph size. Only the badge is extra, and it sits on the bag
            rather than giving the slot a shape of its own. */}
        <li>
          <button
            id="cart-target"
            type="button"
            onClick={onOpenCart}
            aria-label={cartCount > 0 ? t('cart.openWith', { count: cartCount }) : t('cart.open')}
            className="flex h-16 w-full flex-col items-center justify-center gap-1 text-caption font-medium text-muted-foreground motion-safe:transition-transform motion-safe:active:scale-95"
          >
            <span className="relative grid place-items-center">
              <ShoppingBag className="size-5" strokeWidth={1.8} aria-hidden />
              {cartCount > 0 ? (
                <span className="absolute -top-1.5 -end-2 grid min-w-4 place-items-center rounded-full bg-brand px-1 text-caption font-semibold leading-4 text-brand-foreground tabular-nums">
                  {cartCount}
                </span>
              ) : null}
            </span>
            {t('cart.open')}
          </button>
        </li>

        {TABS.slice(2).map(tabButton)}
      </ul>
    </nav>
  );
}

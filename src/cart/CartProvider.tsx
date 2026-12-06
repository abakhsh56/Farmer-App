import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

/**
 * One bag the farmer has put aside, and the shop that listed it.
 *
 * The price is the listing's own and may be missing — a shop that has not told
 * the app what it charges must not be shown with a number this app invented,
 * and the cart's total is therefore `null` rather than a wrong sum.
 */
export type CartItem = {
  /** `dealerId:productId` — one line per listing, however many times it is tapped. */
  key: string;
  dealerId: string;
  dealerName: string;
  productId: string;
  name: string;
  brand?: string | null;
  packSize: string | null;
  imageUrl: string | null;
  unitPrice: number | null;
  qty: number;
};

/** What a shelf row has to know to put itself in the cart. */
export type CartDraft = Omit<CartItem, 'key' | 'qty'>;

type CartValue = {
  items: CartItem[];
  /** How many bags, for the badge. */
  count: number;
  /** The sum of the lines, or null when any line has no price. */
  total: number | null;
  /** The one shop this cart is for — a request goes to exactly one counter. */
  shopId: string | null;
  /**
   * Adds a bag. A cart belongs to one shop: adding from another counter starts
   * a new cart and reports `new-shop`, so the screen can say so instead of
   * silently mixing two shops into one request.
   */
  add: (draft: CartDraft) => 'added' | 'new-shop';
  setQty: (key: string, qty: number) => void;
  remove: (key: string) => void;
  clear: () => void;
  /** Bumped on every add, so the badge can replay its pop. */
  pulse: number;
};

const STORAGE_KEY = 'farmer.cart.v1';

/**
 * The shape a screen sees when it is drawn outside the cart's provider — a unit
 * test, a story, a pushed screen that does not offer the basket. The cart is a
 * piece of chrome, not a dependency: a shop row must still render without it.
 */
const EMPTY_CART: CartValue = {
  items: [],
  count: 0,
  total: null,
  shopId: null,
  add: () => 'added',
  setQty: () => undefined,
  remove: () => undefined,
  clear: () => undefined,
  pulse: 0,
};

const CartContext = createContext<CartValue>(EMPTY_CART);

function readStored(): CartItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is CartItem =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as CartItem).key === 'string' &&
        typeof (entry as CartItem).productId === 'string' &&
        Number.isFinite((entry as CartItem).qty),
    );
  } catch {
    return [];
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(readStored);
  const [pulse, setPulse] = useState(0);

  /* The cart outlives a reload: a farmer who closed the app mid-basket finds it
     where they left it, on the phone and only on the phone. */
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      /* A phone with storage full still gets a working cart for this session. */
    }
  }, [items]);

  const add = useCallback((draft: CartDraft): 'added' | 'new-shop' => {
    const key = `${draft.dealerId}:${draft.productId}`;
    let outcome: 'added' | 'new-shop' = 'added';
    setItems((current) => {
      const otherShop = current.length > 0 && current[0]?.dealerId !== draft.dealerId;
      if (otherShop) {
        outcome = 'new-shop';
        return [{ ...draft, key, qty: 1 }];
      }
      const existing = current.find((entry) => entry.key === key);
      if (!existing) return [...current, { ...draft, key, qty: 1 }];
      return current.map((entry) =>
        entry.key === key ? { ...entry, qty: entry.qty + 1 } : entry,
      );
    });
    setPulse((value) => value + 1);
    return outcome;
  }, []);

  const setQty = useCallback((key: string, qty: number) => {
    setItems((current) =>
      qty <= 0
        ? current.filter((entry) => entry.key !== key)
        : current.map((entry) => (entry.key === key ? { ...entry, qty } : entry)),
    );
  }, []);

  const remove = useCallback((key: string) => {
    setItems((current) => current.filter((entry) => entry.key !== key));
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const value = useMemo<CartValue>(() => {
    const count = items.reduce((sum, entry) => sum + entry.qty, 0);
    const priced = items.every((entry) => entry.unitPrice !== null);
    const total = priced
      ? items.reduce((sum, entry) => sum + (entry.unitPrice ?? 0) * entry.qty, 0)
      : null;
    return {
      items,
      count,
      total,
      shopId: items[0]?.dealerId ?? null,
      add,
      setQty,
      remove,
      clear,
      pulse,
    };
  }, [items, add, setQty, remove, clear, pulse]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartValue {
  return useContext(CartContext);
}

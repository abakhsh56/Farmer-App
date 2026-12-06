/**
 * A bag leaving its shelf and dropping into the cart.
 *
 * The flight is a throwaway card pinned to the viewport. It starts exactly over
 * the product's own picture, rises out of the row on an arc, shrinks and turns
 * slightly as it falls into the bag, then hands over: a ring opens from the cart
 * button and the button itself gives a small bounce. Nothing in the list moves,
 * so tapping three bags in a row does not make the shelf jump under the finger.
 *
 * Web Animations is used rather than a CSS transition because a transition needs
 * a committed start style before the end value is set, and a tap can easily land
 * between two paints — which is how the first version of this ended up with no
 * visible motion at all.
 */
export function flyToCart(from: DOMRect | null, imageUrl: string | null, initial: string) {
  if (typeof document === 'undefined') return;
  if (document.visibilityState !== 'visible') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  const target = document.getElementById('cart-target');
  if (!target) return;
  const to = target.getBoundingClientRect();
  const size = 56;

  const start = from ?? new DOMRect(to.x, to.y, size, size);
  const startX = start.x + start.width / 2;
  const startY = start.y + start.height / 2;

  const node = document.createElement('div');
  node.style.cssText = [
    'position:fixed',
    `left:${startX - size / 2}px`,
    `top:${startY - size / 2}px`,
    `width:${size}px`,
    `height:${size}px`,
    'z-index:95',
    'pointer-events:none',
    'overflow:hidden',
    'border-radius:14px',
    'border:2px solid rgba(255,255,255,.85)',
    'box-shadow:0 18px 34px -12px rgba(23,22,18,.55)',
    'display:grid',
    'place-items:center',
    'background:var(--brand-soft,#e8f0e3)',
    'color:var(--brand,#2f6b3a)',
    'font-weight:600',
  ].join(';');

  if (imageUrl) {
    const image = document.createElement('img');
    image.src = imageUrl;
    image.alt = '';
    image.style.cssText = 'width:100%;height:100%;object-fit:cover';
    node.appendChild(image);
  } else {
    node.textContent = initial;
  }

  document.body.appendChild(node);

  const dx = to.x + to.width / 2 - startX;
  const dy = to.y + to.height / 2 - startY;
  /* The arc peaks above both ends, so the bag is seen to travel rather than
     slide along a straight line into the corner. */
  const peak = Math.min(dy * 0.45, 0) - 88;

  const flight = node.animate(
    [
      { transform: 'translate3d(0,0,0) scale(1) rotate(0deg)', opacity: 1, offset: 0 },
      {
        transform: `translate3d(${dx * 0.5}px, ${peak}px, 0) scale(.86) rotate(-7deg)`,
        opacity: 1,
        offset: 0.55,
      },
      {
        transform: `translate3d(${dx}px, ${dy}px, 0) scale(.16) rotate(-14deg)`,
        opacity: 0.25,
        offset: 1,
      },
    ],
    { duration: 680, easing: 'cubic-bezier(.24,.66,.32,1)', fill: 'forwards' },
  );

  /* A timer as well as the animation's own end: a backgrounded tab freezes the
     document timeline, and a frozen flight must not leave a card stuck on the
     screen when the farmer comes back. */
  window.setTimeout(() => node.remove(), 1000);

  flight.onfinish = () => {
    node.remove();
    landingRing(to);
    target.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(1.14)' },
        { transform: 'scale(1)' },
      ],
      { duration: 340, easing: 'cubic-bezier(.3,.7,.4,1)' },
    );
    /* A short tick on a phone, so the hand knows the bag arrived. */
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate?.(12);
    }
  };
}

/** The ring the cart opens when a bag lands in it. */
function landingRing(to: DOMRect) {
  const ring = document.createElement('span');
  ring.style.cssText = [
    'position:fixed',
    `left:${to.x + to.width / 2 - 12}px`,
    `top:${to.y + to.height / 2 - 12}px`,
    'width:24px',
    'height:24px',
    'z-index:94',
    'pointer-events:none',
    'border-radius:9999px',
    'border:2px solid var(--brand,#2f6b3a)',
  ].join(';');
  document.body.appendChild(ring);
  const pulse = ring.animate(
    [
      { transform: 'scale(.6)', opacity: 0.85 },
      { transform: 'scale(2.6)', opacity: 0 },
    ],
    { duration: 440, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' },
  );
  pulse.onfinish = () => ring.remove();
}

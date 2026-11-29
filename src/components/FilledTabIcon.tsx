import type { TabKey } from '@/components/AppTabBar';

/**
 * Home and Shop, in both states.
 *
 * These are one drawing per tab, not two: the outlined state strokes the shape
 * and the filled state fills the very same path, so switching tabs never swaps
 * the icon for a different one. The doorway (and the shop's window) is part of
 * the path, which means it is a hole when filled and an outlined opening when
 * not — exactly the outline-to-filled pair in the reference.
 *
 * Chat, Community and the assistant keep their Lucide glyphs; those already read
 * correctly stroked and filled.
 */
export function TabGlyph({
  tab,
  filled,
  size = 20,
}: {
  tab: Extract<TabKey, 'home' | 'dealers' | 'chat' | 'community'>;
  filled: boolean;
  size?: number;
}) {
  const common = {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    'aria-hidden': true,
    focusable: false,
    fill: filled ? 'currentColor' : 'none',
    stroke: filled ? 'none' : 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fillRule: 'evenodd' as const,
    clipRule: 'evenodd' as const,
  };

  if (tab === 'home') {
    return (
      <svg {...common}>
        <path d="M11.4 3.1a1 1 0 0 1 1.2 0l8.2 6.7c.2.2.3.4.3.7v9.4c0 .6-.4 1-1 1h-5.3v-6.6a1 1 0 0 0-1-1h-3.6a1 1 0 0 0-1 1v6.6H3.9c-.6 0-1-.4-1-1v-9.4c0-.3.1-.5.3-.7z" />
      </svg>
    );
  }

  if (tab === 'chat') {
    return (
      <svg {...common}>
        {/* Bubble with its tail, and the three dots cut clean through it. */}
        <path d="M6.5 4h11A3.5 3.5 0 0 1 21 7.5v6A3.5 3.5 0 0 1 17.5 17H10l-4.3 3.1c-.7.5-1.7 0-1.7-.9V7.5A3.5 3.5 0 0 1 6.5 4Zm2 5.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm3.5 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm3.5 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z" />
      </svg>
    );
  }

  if (tab === 'community') {
    return (
      <svg {...common}>
        {/* Two people, filled as separate silhouettes with a gap between them
            instead of one merged blob. */}
        <path d="M9.2 4.4a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6ZM9.2 12.7c-3.2 0-5.7 1.9-5.7 4.2v2.5h11.4v-2.5c0-2.3-2.5-4.2-5.7-4.2ZM16.8 5.6a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2ZM17.4 12.9c-.6 0-1.2.1-1.8.3 1 .9 1.6 2.1 1.6 3.5v2.7H22v-2.1c0-2.5-2-4.4-4.6-4.4Z" />
      </svg>
    );
  }

  return (
    <svg {...common}>
      {/* Awning with its scalloped edge. */}
      <path d="M3.5 4h17c.4 0 .7.3.8.7l.6 2.5c.3 1.4-.8 2.6-2.2 2.6-.7 0-1.3-.3-1.7-.8a2.5 2.5 0 0 1-3.9 0 2.5 2.5 0 0 1-3.9 0 2.5 2.5 0 0 1-3.9 0c-.4.5-1 .8-1.7.8-1.4 0-2.5-1.2-2.2-2.6l.6-2.5c.1-.4.4-.7.8-.7Z" />
      {/* Body, with the window and the doorway cut through it. */}
      <path d="M4 10.6h16v8.9c0 .8-.7 1.5-1.5 1.5h-13c-.8 0-1.5-.7-1.5-1.5v-8.9Zm3 2.2h3v2.7H7v-2.7Zm7.2 0h3.1V21h-3.1v-8.2Z" />
    </svg>
  );
}

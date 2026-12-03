import { Inbox, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';

/**
 * The three states every data-backed screen needs, in one place so they cannot
 * drift apart. Presentational only — the caller supplies translated copy.
 *
 * Each one says what happened, why, and what to do next, which is the pattern
 * the rest of the product follows.
 */

/**
 * Waiting, drawn as the shape of what is coming.
 *
 * A spinner on an empty screen is the state a farmer reads as "broken": nothing
 * says what is being fetched, how long it will take, or that anything is happening
 * at all. This is the same wait with a place held for the answer — a soft breathing
 * dot beside the sentence that names the read, and skeleton rows in the rhythm of
 * the content underneath. The screen keeps its layout while it fills, so content
 * arrives into a place rather than replacing a hole.
 *
 * Every screen uses this one component, which is what makes the behaviour the same
 * everywhere instead of one screen loading beautifully and the next one blinking.
 */
export function LoadingState({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="px-1 py-5">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="relative grid size-5 shrink-0 place-items-center">
          <span className="absolute inset-0 rounded-full bg-brand/15 motion-safe:animate-ping" />
          <span className="size-2.5 rounded-full bg-brand motion-safe:animate-pulse" />
        </span>
        <p className="text-body-sm text-muted-foreground">{label}</p>
      </div>

      <div aria-hidden className="mt-4 space-y-3">
        {Array.from({ length: Math.max(1, rows) }, (_, index) => (
          <div key={index} className="flex items-center gap-3">
            <span className="skeleton size-10 shrink-0 rounded-full" />
            <span className="flex-1 space-y-2">
              <span
                className="skeleton block h-3 rounded-full"
                style={{ width: `${88 - index * 14}%` }}
              />
              <span className="skeleton block h-2.5 w-1/3 rounded-full" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  body,
  icon: Icon = Inbox,
  action,
}: {
  title: string;
  body: string;
  icon?: LucideIcon;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-8 py-14 text-center">
      <Icon aria-hidden className="size-5 text-muted-foreground" />
      <p className="text-subheading">{title}</p>
      <p className="max-w-[34ch] text-body-sm text-muted-foreground">{body}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title,
  body,
  onRetry,
  retryLabel,
}: {
  title: string;
  body: string;
  onRetry?: () => void;
  retryLabel: string;
}) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-2 px-8 py-14 text-center">
      <TriangleAlert aria-hidden className="size-5 text-amber-700 dark:text-amber-100" />
      <p className="text-subheading">{title}</p>
      <p className="max-w-[34ch] text-body-sm text-muted-foreground">{body}</p>
      {onRetry ? (
        <Button variant="outline" className="mt-2 h-11" onClick={onRetry}>
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}

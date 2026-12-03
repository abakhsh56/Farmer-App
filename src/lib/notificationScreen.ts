/**
 * "Show me all of them."
 *
 * The notification sheet is rendered by the insights provider, which sits above the
 * shell that owns navigation, so the sheet cannot receive a `setView` prop. This is
 * the one line between them: the sheet asks, the shell listens. It is a signal and
 * not a route, because the app has no router and the screen it opens is a plain
 * pushed view.
 */
type Listener = () => void;

const listeners = new Set<Listener>();

export function requestNotificationScreen(): void {
  for (const listener of listeners) listener();
}

export function onNotificationScreen(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

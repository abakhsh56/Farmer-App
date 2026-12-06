import { BellRing, ChevronLeft, Sprout, TriangleAlert } from 'lucide-react';
import { useMemo } from 'react';
import { EmptyState } from '@/components/States';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { useInsights } from '@/insights/InsightProvider';
import { insightById } from '@/insights/store';
import { useSession } from '@/session/SessionProvider';

/**
 * Every notification, in one place.
 *
 * The bell's sheet is a glance — the three things that arrived while the farmer was
 * away. This is the record: all of them, nothing deleted, grouped the way a person
 * remembers when something happened ("today", "yesterday", "this week") and each
 * with the time it actually arrived. Opening one marks it read; reading it is not
 * the same as removing it, so nothing here has a delete button.
 */
type Item = {
  id: string;
  at: number | null;
  title: string;
  body: string | null;
  unread: boolean;
  tone: 'alert' | 'advice';
  onOpen: () => void;
};

type Group = { key: MessageKey; items: Item[] };

const GROUP_KEYS = [
  'notifications.today',
  'notifications.yesterday',
  'notifications.week',
  'notifications.earlier',
] as const;

function startOfDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Which heading a moment belongs under, by the calendar rather than by an age. */
function groupIndex(at: number, now: number): number {
  const today = startOfDay(now);
  if (at >= today) return 0;
  if (at >= today - 24 * 60 * 60 * 1000) return 1;
  if (at >= today - 6 * 24 * 60 * 60 * 1000) return 2;
  return 3;
}

export function NotificationsScreen({ onBack }: { onBack: () => void }) {
  const { t, locale } = useLocale();
  const insights = useInsights();
  const { account } = useSession();
  const now = Date.now();

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];

    if (account) {
      for (const alert of insights.alerts) {
        const at = alert.alertAt ? new Date(alert.alertAt).getTime() : Number.NaN;
        out.push({
          id: alert.notificationId,
          at: Number.isFinite(at) ? at : null,
          title: locale === 'ur' ? (alert.titleUr ?? alert.title) : alert.title,
          body: locale === 'ur' ? (alert.bodyUr ?? alert.body) : alert.body,
          unread: !alert.isRead,
          tone: 'alert',
          onOpen: () => void insights.readAlert(alert.notificationId),
        });
      }
    } else {
      for (const entry of insights.notifications) {
        const insight = insightById(insights.data, entry.insightId);
        if (!insight) continue;
        out.push({
          id: entry.id,
          at: entry.at,
          title: t(insight.titleKey),
          body: t(insight.bodyKey),
          unread: !entry.read,
          tone: 'advice',
          onOpen: () => insights.open(insight.id),
        });
      }
    }

    return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  }, [account, insights, locale, t]);

  const groups = useMemo<Group[]>(() => {
    const buckets: Item[][] = [[], [], [], []];
    for (const item of items) {
      /* An entry with no clock is today's: it was delivered while the app was open. */
      buckets[groupIndex(item.at ?? now, now)]?.push(item);
    }
    return GROUP_KEYS.map((key, index) => ({ key, items: buckets[index] ?? [] })).filter(
      (group) => group.items.length > 0,
    );
  }, [items, now]);

  return (
    <div className="flex flex-col pb-8">
      <header className="flex items-center gap-2 px-4 pt-4">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={onBack}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-title">{t('notification.title')}</h1>
        {account && insights.unreadAlerts > 0 ? (
          <button
            type="button"
            onClick={() => void insights.readAllAlerts()}
            className="shrink-0 rounded-full py-1 text-caption font-medium text-brand"
          >
            {t('alerts.markAllRead')}
          </button>
        ) : null}
      </header>

      {account &&
      items.length === 0 &&
      (insights.alertStatus === 'loading' ||
        insights.alertStatus === 'error' ||
        insights.alertStatus === 'offline') ? (
        <p
          role="status"
          className="mx-4 mt-4 rounded-md border border-border bg-muted p-3.5 text-body-sm text-muted-foreground"
        >
          {insights.alertStatus === 'loading'
            ? t('alerts.loading')
            : insights.alertStatus === 'offline'
              ? t('alerts.offline')
              : t('alerts.error')}
        </p>
      ) : null}

      {items.length === 0 &&
      (!account || insights.alertStatus === 'empty') &&
      insights.alertStatus !== 'loading' ? (
        <EmptyState
          icon={BellRing}
          title={t('notification.empty.title')}
          body={t('notification.empty.body')}
        />
      ) : null}

      {groups.map((group) => (
        <section key={group.key} className="mt-4 px-4">
          <h2 className="text-label text-muted-foreground">{t(group.key)}</h2>
          <ul className="mt-2 space-y-2">
            {group.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={item.onOpen}
                  className="flex w-full items-start gap-3 rounded-lg border border-border bg-card p-3.5 text-start"
                >
                  <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-brand-soft">
                    {item.tone === 'alert' ? (
                      <TriangleAlert className="size-4 text-brand" aria-hidden />
                    ) : (
                      <Sprout className="size-4 text-brand" aria-hidden />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 text-body font-medium">{item.title}</span>
                      <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
                        {item.at
                          ? new Date(item.at).toLocaleTimeString(undefined, {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : ''}
                      </span>
                    </span>
                    {item.body ? (
                      <span className="mt-0.5 line-clamp-3 block text-body-sm leading-relaxed text-muted-foreground">
                        {item.body}
                      </span>
                    ) : null}
                  </span>
                  {item.unread ? (
                    <span aria-hidden className="mt-2 size-2 shrink-0 rounded-full bg-brand" />
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

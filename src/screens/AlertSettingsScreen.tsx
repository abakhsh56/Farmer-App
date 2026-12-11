import { useEffect, useState } from 'react';
import { BellOff, BellRing, ChevronLeft, CloudSun, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { EmptyState, ErrorState, LoadingState } from '@/components/States';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import {
  ALERT_CATEGORIES,
  ALERT_CATEGORY_KEYS,
  type AlertPreferenceCategory,
} from '@/intelligence/alertPreferences';
import { useAlertPreferences } from '@/intelligence/useAlertPreferences';
import {
  ensureNotifications,
  notificationStatus,
  notificationsSupported,
  type PermissionStatus,
} from '@/services/permissions';
import { useOnline } from '@/services/persistence';
import { enableShopPush, pushSupported, registerShopDevice } from '@/services/push';
import { useSession } from '@/session/SessionProvider';
import { useShopApi } from '@/shop/ShopApiProvider';

/**
 * Alert settings, reached from the previously inert Notifications row in Profile.
 *
 * This is a settings screen, not an alert dashboard. It writes one explicit
 * preference object, and it separates the two things a farmer can turn on:
 *
 *  · **Farm alerts** — weather, pest, disease and crop-stage notices, shown in the
 *    app and, once the phone allows it, on the phone.
 *  · **Shop messages** — a reply or an offer from the shop this phone is connected
 *    to. That is the shop's own push, and it is on or off per phone.
 *
 * The second one used to be a switch that was always off and always disabled, under
 * the sentence "push delivery is not connected in this build". That was true when it
 * was written and wrong once the shop's push started working, so the row now reports
 * the real state and offers the one action that changes it.
 */
export function AlertSettingsScreen({ onBack }: { onBack: () => void }) {
  const { t } = useLocale();
  const { account, prompt } = useSession();
  const online = useOnline();
  const preferences = useAlertPreferences({
    accountId: account?.id ?? null,
    enabled: Boolean(account),
    online,
  });
  const [inApp, setInApp] = useState(preferences.preferences.inApp);
  const [categories, setCategories] = useState<AlertPreferenceCategory[]>(
    preferences.preferences.categories,
  );
  const [formError, setFormError] = useState<MessageKey | null>(null);

  useEffect(() => {
    setInApp(preferences.preferences.inApp);
    setCategories(preferences.preferences.categories);
  }, [preferences.preferences]);

  const canEdit =
    account !== null &&
    online &&
    preferences.status === 'ready' &&
    !preferences.saving;

  const toggleCategory = (category: AlertPreferenceCategory) => {
    setCategories((current) =>
      current.includes(category)
        ? current.filter((entry) => entry !== category)
        : [...current, category],
    );
  };

  const save = async () => {
    if (inApp && categories.length === 0) {
      setFormError('alerts.settings.emptyCategory');
      return;
    }
    setFormError(null);
    /*
     * `push` stays false on purpose: it is the server's own alert push, which has no
     * sender configured. The phone's shop messages are a different switch, on the
     * shop's channel, and they are turned on below rather than written here.
     */
    const saved = await preferences.save({
      inApp,
      push: false,
      categories,
      consentVersion: preferences.preferences.consentVersion,
    });
    if (saved) toast.success(t('alerts.settings.saved'));
    else setFormError('alerts.settings.saveFailed');
  };

  return (
    <div className="flex flex-col px-4 pt-4 pb-8">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={onBack}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <h1 className="text-heading">{t('alerts.settings.title')}</h1>
      </div>

      <p className="mt-3 max-w-[48ch] text-body-sm leading-relaxed text-muted-foreground">
        {t('alerts.settings.intro')}
      </p>

      {!account ? (
        <EmptyState
          icon={BellOff}
          title={t('alerts.settings.signIn')}
          body={t('alerts.settings.signInBody')}
          action={
            <button
              type="button"
              onClick={() => prompt('session.why.alerts')}
              className="h-11 rounded-full bg-primary px-5 text-body text-primary-foreground"
            >
              {t('profile.account.signIn')}
            </button>
          }
        />
      ) : null}

      {account && (preferences.status === 'idle' || preferences.status === 'loading') ? (
        <LoadingState label={t('alerts.settings.loading')} />
      ) : null}

      {account && preferences.status === 'error' ? (
        <ErrorState
          title={t('alerts.settings.loadError')}
          body={t('alerts.settings.loadError')}
          onRetry={preferences.refresh}
          retryLabel={t('common.tryAgain')}
        />
      ) : null}

      {account && preferences.status === 'offline' ? (
        <EmptyState
          icon={CloudSun}
          title={t('alerts.offline')}
          body={t('alerts.settings.offline')}
        />
      ) : null}

      {account && preferences.status === 'ready' ? (
        <>
          <section className="mt-5 rounded-md border border-border bg-card p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-body font-medium">{t('alerts.settings.inApp')}</p>
                <p className="mt-1 text-body-sm leading-relaxed text-muted-foreground">
                  {t('alerts.settings.inAppHint')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={inApp}
                aria-label={t('alerts.settings.inApp')}
                disabled={!canEdit}
                onClick={() => setInApp((current) => !current)}
                className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full border transition-colors disabled:opacity-50 ${
                  inApp ? 'border-brand bg-brand' : 'border-border bg-muted'
                }`}
              >
                <span
                  className={`absolute top-0.5 size-5 rounded-full bg-card shadow-sm transition-transform ${
                    inApp ? 'end-0.5' : 'start-0.5'
                  }`}
                  aria-hidden
                />
              </button>
            </div>
          </section>

          <section className="mt-4 rounded-md border border-border bg-card p-4">
            <div className="flex items-start gap-2">
              <BadgeCheckIcon />
              <div>
                <p className="text-body font-medium">{t('alerts.settings.categories')}</p>
                <p className="mt-1 text-body-sm leading-relaxed text-muted-foreground">
                  {t('alerts.settings.categoriesHint')}
                </p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {ALERT_CATEGORIES.map((category) => {
                const selected = categories.includes(category);
                return (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={selected}
                    disabled={!canEdit}
                    onClick={() => toggleCategory(category)}
                    className={`min-h-9 rounded-full border px-3 text-body-sm disabled:opacity-50 ${
                      selected
                        ? 'border-brand bg-brand-soft text-brand'
                        : 'border-border bg-background text-muted-foreground'
                    }`}
                  >
                    {t(ALERT_CATEGORY_KEYS[category])}
                  </button>
                );
              })}
            </div>
          </section>

          <PhoneNotificationsSection />

          <ShopMessagesSection />

          <div className="mt-4 flex items-start gap-2 rounded-md bg-muted p-3.5">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
            <p className="text-caption leading-relaxed text-muted-foreground">
              {t('alerts.settings.safety')}
            </p>
          </div>

          <p className="mt-3 text-caption leading-relaxed text-muted-foreground">
            {t('alerts.settings.consent')}
          </p>

          {formError ? (
            <p role="alert" className="mt-3 text-body-sm text-red-700 dark:text-red-100">
              {t(formError)}
            </p>
          ) : null}
          {preferences.saveFailed && !formError ? (
            <p role="alert" className="mt-3 text-body-sm text-red-700 dark:text-red-100">
              {t('alerts.settings.saveFailed')}
            </p>
          ) : null}

          <Button
            className="mt-4 h-11 w-full rounded-full"
            disabled={!canEdit}
            onClick={() => void save()}
          >
            {t('alerts.settings.save')}
          </Button>

        </>
      ) : null}
    </div>
  );
}

/**
 * The phone's own notification permission.
 *
 * It is a section rather than a prompt on launch because that is the industry
 * rule this app now follows: the system dialog appears when the farmer presses
 * *Allow*, next to the sentence that says what it is for. The status is read when
 * the screen opens, so a permission already granted — or already refused — is
 * shown as what it is instead of being asked for again, which the platform would
 * ignore anyway.
 */
function PhoneNotificationsSection() {
  const { t } = useLocale();
  /*
   * A build that cannot post a phone notification — the website — knows that
   * synchronously, so it never shows a loading state or asks the plugin. Only a
   * native build waits for the platform's answer.
   */
  const [status, setStatus] = useState<PermissionStatus | null>(() =>
    notificationsSupported() ? null : 'unsupported',
  );
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    if (!notificationsSupported()) return;
    let cancelled = false;
    void notificationStatus().then((next) => {
      if (!cancelled) setStatus(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const allow = async () => {
    setAsking(true);
    const result = await ensureNotifications();
    setStatus(result.status);
    setAsking(false);
    if (result.status === 'granted') toast.success(t('permission.grantedToast'));
    else if (result.status === 'denied') toast.error(t('permission.deniedToast'));
  };

  if (status === null) return null;

  const granted = status === 'granted';
  const blocked = status === 'denied';
  const unsupported = status === 'unsupported';

  return (
    <section className="mt-4 rounded-md border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-body font-medium">{t('permission.phone')}</p>
          <p className="mt-1 text-body-sm leading-relaxed text-muted-foreground">
            {unsupported
              ? t('permission.phoneUnavailable')
              : blocked
                ? t('permission.phoneBlocked')
                : granted
                  ? t('permission.phoneOn')
                  : t('permission.phoneHint')}
          </p>
        </div>
        <span
          aria-hidden
          className={`mt-0.5 h-7 w-12 shrink-0 rounded-full border transition-colors ${
            granted ? 'border-brand bg-brand' : 'border-border bg-muted'
          }`}
        >
          <span
            className={`mt-0.5 block size-5 rounded-full bg-card shadow-sm ${
              granted ? 'ms-auto me-0.5' : 'ms-0.5'
            }`}
          />
        </span>
      </div>

      {!granted && !unsupported ? (
        <Button
          type="button"
          className="mt-3 h-10 w-full rounded-full"
          disabled={asking}
          onClick={() => void allow()}
        >
          {asking ? t('permission.asking') : t('permission.allow')}
        </Button>
      ) : null}
    </section>
  );
}

/**
 * Shop messages on this phone.
 *
 * It says what it controls — a reply or an offer from the shop this phone is
 * connected to — and it reports what actually happened, not what was allowed:
 *
 *  · **On** only after the shop accepted this phone's token. A granted phone
 *    permission is not the same thing: the registration can still fail because
 *    the phone is offline or the shop did not answer, and the row used to say "On"
 *    the moment the permission existed.
 *  · **Could not turn on** with a retry, when the registration failed.
 *
 * Opening the screen re-runs the same registration the app runs on launch, so the
 * answer is this phone's real state rather than a remembered one.
 */
function ShopMessagesSection() {
  const { t } = useLocale();
  const shop = useShopApi();
  const supported = pushSupported();
  const token = shop.credential?.token ?? null;
  const shopName = shop.credential?.shopName ?? null;

  const [permission, setPermission] = useState<PermissionStatus | null>(null);
  const [registration, setRegistration] = useState<'idle' | 'checking' | 'on' | 'failed'>(
    'idle',
  );

  useEffect(() => {
    if (!supported || !token) return;
    let cancelled = false;

    void (async () => {
      const next = await notificationStatus();
      if (cancelled) return;
      setPermission(next);
      if (next !== 'granted') return;

      setRegistration('checking');
      const registered = await registerShopDevice(token);
      if (!cancelled) setRegistration(registered ? 'on' : 'failed');
    })();

    return () => {
      cancelled = true;
    };
  }, [supported, token]);

  const blocked = permission === 'denied';
  const on = registration === 'on';
  const failed = registration === 'failed';
  const checking = registration === 'checking';

  const body = !supported
    ? t('alerts.settings.shopPushUnavailable')
    : !token
      ? t('alerts.settings.shopPushNoShop')
      : blocked
        ? t('alerts.settings.shopPushBlocked')
        : on
          ? t('alerts.settings.shopPushOn', { shop: shopName ?? t('chat.shopFallback') })
          : failed
            ? t('alerts.settings.shopPushFailed')
            : t('alerts.settings.shopPushBody');

  const enable = async () => {
    if (!token) return;
    setRegistration('checking');
    const result = await enableShopPush(token);
    if (result.status === 'registered') {
      setRegistration('on');
      return;
    }
    if (result.status === 'denied') {
      setPermission('denied');
      setRegistration('idle');
      return;
    }
    setRegistration('failed');
  };

  return (
    <section className="mt-4 rounded-md border border-border bg-card p-4">
      <div className="flex items-start gap-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft">
          <BellRing className="size-4 text-brand" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-body font-medium">{t('alerts.settings.shopPush')}</p>
          <p className="mt-1 text-body-sm leading-relaxed text-muted-foreground">{body}</p>
        </div>
      </div>

      {supported && token && !on && !blocked && !checking ? (
        <Button
          type="button"
          className="mt-3 h-10 w-full rounded-full"
          onClick={() => void enable()}
        >
          {failed ? t('alerts.settings.shopPushRetry') : t('alerts.settings.shopPushEnable')}
        </Button>
      ) : null}
    </section>
  );
}

function BadgeCheckIcon() {
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft">
      <ShieldCheck className="size-4 text-brand" aria-hidden />
    </span>
  );
}

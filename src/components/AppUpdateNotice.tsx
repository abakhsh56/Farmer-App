import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import {
  applyLiveUpdate,
  getLiveUpdateState,
  subscribeLiveUpdate,
  type LiveUpdateState,
} from '@/services/liveUpdate';

/**
 * The question a new OTA bundle asks the farmer.
 *
 * The bundle is downloaded and verified in the background, but it is not applied
 * on its own: swapping the app's web layer means a reload, and a reload under an
 * order that is half typed or a voice note that has not been sent loses work. So
 * the last step is a visible choice — *Update now* reloads into the new version,
 * *Later* keeps this session and lets the next cold start use it.
 *
 * It renders nothing at all unless a bundle is actually staged, and nothing on the
 * website: a browser already loads the deployed files, so `liveUpdate` never
 * reaches `ready` there.
 */
export function AppUpdateNotice() {
  const { t } = useLocale();
  const [state, setState] = useState<LiveUpdateState>(getLiveUpdateState);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => subscribeLiveUpdate(setState), []);

  /* A new bundle is a new question: an old "Later" must not hide it. */
  useEffect(() => {
    if (state.status === 'ready' && state.bundleId !== dismissed) setApplying(false);
  }, [state, dismissed]);

  if (state.status !== 'ready' || state.bundleId === dismissed) return null;

  const update = () => {
    setApplying(true);
    void applyLiveUpdate().finally(() => setApplying(false));
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="mx-4 mb-3 flex shrink-0 items-start gap-3 rounded-md border border-border bg-card p-3.5 shadow-sm"
    >
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-brand-soft">
        <RefreshCw className="size-4 text-brand" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium">{t('appUpdate.title')}</p>
        <p className="mt-1 text-caption leading-relaxed text-muted-foreground">
          {t('appUpdate.body')}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <Button
            type="button"
            className="h-9 rounded-full px-4 text-body-sm"
            disabled={applying}
            onClick={update}
          >
            {applying ? t('appUpdate.updating') : t('appUpdate.now')}
          </Button>
          <button
            type="button"
            className="h-9 rounded-full px-3 text-body-sm text-muted-foreground"
            disabled={applying}
            onClick={() => setDismissed(state.bundleId)}
          >
            {t('appUpdate.later')}
          </button>
        </div>
      </div>
    </div>
  );
}

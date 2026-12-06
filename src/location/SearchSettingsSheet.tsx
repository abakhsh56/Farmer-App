import { BookmarkPlus, Map as MapIcon, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { RADIUS_OPTIONS } from '@/data/dealers';
import { useLocale } from '@/i18n/LocaleProvider';
import { useLocation } from '@/location/LocationProvider';

export function SearchSettingsSheet({
  radius,
  onChangeRadius,
  onOpenLocationSearch,
  trigger,
}: {
  radius: number;
  onChangeRadius: (next: number) => void;
  onOpenLocationSearch: () => void;
  /**
   * What opens the sheet. The shop tab uses the map button below; Home passes the
   * place line it already shows, so the farmer gets the same sheet from the same
   * fact rather than a second page that asks the same question.
   */
  trigger?: ReactNode;
}) {
  const { t } = useLocale();
  const location = useLocation();

  /**
   * The explicit save, moved here with the card it used to live in.
   *
   * No identity gate: choosing where you are is not said *to* anyone — see
   * LocationProvider — so it is written to the account when there is one and to
   * the phone when there is not, and neither path needs the farmer to sign up
   * first. The temporary area is released once it is the saved location, because
   * keeping it would leave the app reporting "temporary" about the very place it
   * now owns.
   */
  const saveLocation = () => {
    const point = location.temporary;
    if (!point) return;

    void (async () => {
      try {
        await location.save({
          label: point.label,
          lat: point.lat,
          lon: point.lon,
          source: point.source,
          radiusKm: location.radiusKm,
        });
        location.clearTemporary();
        toast.success(t('location.savedToast'));
      } catch (failure) {
        toast.error(
          t('location.saveFailed', {
            reason: failure instanceof Error ? failure.message : '',
          }),
        );
      }
    })();
  };

  /*
   * Two facts, in the order a farmer thinks about them: where the app is reading
   * from, then the circle drawn around it.
   *
   * The four hard-coded towns that used to be listed here looked like a choice
   * but were not one: they could only ever be the same four places, while the
   * search page can find any village in the country. So the row states the place
   * and "Change" opens the page that can actually change it — one destination,
   * not a second list that competes with it.
   */
  return (
    <Sheet>
      <SheetTrigger asChild>
        {trigger ?? (
        <button
          type="button"
          aria-label={t('dealer.search.settings')}
          className="grid size-10 place-items-center rounded-full bg-muted"
        >
          {/* The farm-map glyph, with the verified badge from the same art: the
              two facts this sheet owns are the area and the shops confirmed in
              it. Composed from two icons rather than shipped as an image, so it
              inherits the theme's colour in both themes. */}
          <span className="relative grid size-5 place-items-center">
            <MapIcon className="size-5" aria-hidden />
            <ShieldCheck
              className="absolute -bottom-1 -end-1 size-3.5 rounded-full bg-muted"
              aria-hidden
            />
          </span>
        </button>
        )}
      </SheetTrigger>
      <SheetContent side="bottom" className="mx-auto w-full max-w-[430px]">
        <SheetHeader>
          <SheetTitle>{t('dealer.search.settings')}</SheetTitle>
        </SheetHeader>

        <div className="flex flex-col gap-5 p-4 pt-0">
          <section>
            <p className="text-label text-muted-foreground">{t('location.current')}</p>
            <div className="mt-1 flex items-start justify-between gap-3">
              <p className="min-w-0 flex-1 truncate text-body font-medium">
                {location.placeLabel || t('location.none')}
              </p>
              <button
                type="button"
                onClick={onOpenLocationSearch}
                className="shrink-0 rounded-full py-0.5 text-label font-medium text-brand motion-safe:transition-transform motion-safe:active:scale-95"
              >
                {t('location.changePlace')}
              </button>
            </div>

            {/*
              The sentence the shop header used to carry, kept where the place is
              changed. It is the app being honest about whose the place is: a guest's
              is on the phone, a signed-in farmer's is on the account, and a search
              in a temporary area is not either of those until it is saved.
            */}
            <p className="mt-1.5 text-caption text-muted-foreground">
              {location.isTemporary
                ? t('location.temporaryHint', {
                    place: location.placeLabel,
                    saved: location.saved?.label ?? t('location.none'),
                  })
                : location.hasSaved
                  ? t(location.savedOnDevice ? 'location.savedHintDevice' : 'location.savedHint')
                  : t('location.defaultHint')}
            </p>

            {location.isTemporary ? (
              <div className="mt-2 flex items-center gap-3">
                <Button
                  size="sm"
                  className="h-9 rounded-full"
                  disabled={location.saving}
                  onClick={saveLocation}
                >
                  <BookmarkPlus className="size-4" aria-hidden />
                  {location.saving ? t('location.saving') : t('location.save')}
                </Button>
                {location.hasSaved ? (
                  <button
                    type="button"
                    onClick={location.clearTemporary}
                    className="rounded-full py-1 text-caption text-muted-foreground"
                  >
                    {t('location.useSaved')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>

          <section>
            <p className="text-label text-muted-foreground">{t('dealer.search.currentRadius')}</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {RADIUS_OPTIONS.map((km) => {
                const active = km === radius;
                return (
                  <li key={km}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeRadius(km)}
                      className={`rounded-full px-3.5 py-2 text-body-sm font-medium leading-none ${
                        active
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {t('dealer.search.radiusValue', { km })}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        {/* A way out at the foot of the sheet, a full 48px clear of the content
            above it and of the screen's edge below. */}
        <SheetClose asChild>
          <button
            type="button"
            aria-label={t('location.sheetCloseAria')}
            className="mx-4 mb-12 mt-12 flex h-11 w-[calc(100%-2rem)] items-center justify-center rounded-full bg-muted text-body font-medium"
          >
            {t('cart.close')}
          </button>
        </SheetClose>
      </SheetContent>
    </Sheet>
  );
}


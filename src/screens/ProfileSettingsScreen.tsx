import { Check, ChevronLeft, MapPin, Pencil } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { ImageCropDialog } from '@/components/ImageCropDialog';
import { Button } from '@/components/ui/button';
import { useInsights } from '@/insights/InsightProvider';
import { useLocale } from '@/i18n/LocaleProvider';
import { formatDay } from '@/i18n/format';
import { initialsOf } from '@/lib/initials';
import { useLocation } from '@/location/LocationProvider';
import { CROP_CHOICES } from '@/onboarding/OnboardingFlow';
import { useSession } from '@/session/SessionProvider';

/**
 * The farmer's own record, in one place, editable.
 *
 * Everything the app collected about this farmer — before sign-in (the crop, the
 * area) and after it (the name, the number, the email, the photo) — is shown here
 * as the thing it is: their own answer, which they may correct. That is why it is
 * a screen and not a set of rows scattered through Profile.
 *
 * Language is deliberately not here. It is a choice about the app, not a fact about
 * the farmer, and Profile already owns it — one screen per question.
 */

type Props = {
  onBack: () => void;
  /** Leaves this screen for the place search, which saves on the tap. */
  onOpenLocationSearch: () => void;
};

/**
 * The framed picture, squared and shrunk before it is stored.
 *
 * The crop dialog has already produced the frame the farmer chose, at 1080 px; the
 * session document travels to the backend with every other document, so it is cut
 * down again to the size the avatar is actually drawn at. 192 px is bigger than the
 * circle on any phone this app runs on, and small enough that the document stays
 * the size it was.
 */
async function avatarFromBlob(blob: Blob): Promise<string> {
  const bitmap = await createImageBitmap(blob);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const size = 192;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas');
    const scale = size / side;
    context.drawImage(
      bitmap,
      ((bitmap.width - side) / 2) * scale,
      ((bitmap.height - side) / 2) * scale,
      side * scale,
      side * scale,
    );
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    bitmap.close();
  }
}

export function ProfileSettingsScreen({ onBack, onOpenLocationSearch }: Props) {
  const { t, locale } = useLocale();
  const { account, prompt, updateProfile } = useSession();
  const insights = useInsights();
  const location = useLocation();

  const [name, setName] = useState(account?.name ?? '');
  const [phone, setPhone] = useState(account?.phone ?? '');
  const [email, setEmail] = useState(account?.email ?? '');
  const [photo, setPhoto] = useState<string | null>(account?.photo ?? null);
  /* The picture waiting to be framed; the dialog is the only thing that sets it. */
  const [framing, setFraming] = useState<File | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  const area = location.saved?.label ?? location.placeLabel;
  const crop = insights.primary;

  /* Framed first, then shrunk: choosing a photo opens the same drag-and-zoom
     dialog the chat uses, so the farmer frames the face they want rather than
     whatever square the centre of the picture happens to be. */
  const frame = (file: File | undefined) => {
    if (file) setFraming(file);
  };

  const applyPhoto = async (framed: Blob) => {
    try {
      setPhoto(await avatarFromBlob(framed));
    } catch {
      toast.error(t('profile.settings.photoFailed'));
    }
  };

  const save = () => {
    if (!account) {
      prompt('profile.account.createReason');
      return;
    }
    const result = updateProfile({ name, phone, email, photo });
    if (!result.ok) {
      toast.error(t(result.error));
      return;
    }
    toast.success(t('profile.settings.saved'));
  };

  const field = 'mt-1 h-12 w-full rounded-md bg-muted px-3.5 text-body';

  return (
    <div className="flex flex-col px-4 pt-4 pb-8">
      <header className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t('common.back')}
          onClick={onBack}
          className="-ms-2 grid size-9 shrink-0 place-items-center rounded-full bg-background/80 backdrop-blur"
        >
          <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-title">{t('profile.settings')}</h1>
      </header>

      {/* The face on the header. One control: the pencil, or the picture itself,
          opens the picker. No separate add/change/remove row — after the first
          upload the same icon is the edit, which is the only thing left to do. */}
      <div className="mt-4 flex flex-col items-center">
        <button
          type="button"
          disabled={!account}
          aria-label={t('profile.settings.editPhoto')}
          onClick={() => input.current?.click()}
          className="relative grid size-24 shrink-0 place-items-center overflow-hidden rounded-full bg-brand text-heading font-medium text-brand-foreground disabled:cursor-default"
        >
          {photo ? (
            <img src={photo} alt="" className="size-full object-cover" />
          ) : (
            initialsOf(account?.name ?? t('farmer.guestName'))
          )}
          {account ? (
            <span
              aria-hidden
              className="absolute end-0 bottom-0 grid size-8 place-items-center rounded-full bg-card text-brand ring-2 ring-background"
            >
              <Pencil className="size-3.5" />
            </span>
          ) : null}
        </button>

        <input
          ref={input}
          type="file"
          accept="image/*"
          aria-label={t('profile.settings.photo')}
          className="hidden"
          onChange={(event) => {
            frame(event.target.files?.[0]);
            /* Cleared so picking the same file again still fires a change. */
            event.target.value = '';
          }}
        />

        {account ? (
          <p className="mt-2 text-caption text-muted-foreground">
            {t('profile.settings.memberSince', {
              date: formatDay(new Date(account.verifiedAt), locale),
            })}
          </p>
        ) : null}
      </div>

      {account ? (
        <section className="mt-6">
          <p className="text-overline uppercase text-muted-foreground">
            {t('profile.settings.details')}
          </p>
          <div className="mt-2 space-y-3">
            <label className="block">
              <span className="text-caption text-muted-foreground">
                {t('profile.settings.name')}
              </span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="name"
                className={field}
              />
            </label>

            {/* Both contacts, each its own field: a farmer may add an email to a
                phone account, or correct one without touching the other. */}
            <label className="block">
              <span className="text-caption text-muted-foreground">
                {t('profile.settings.phone')}
              </span>
              <input
                dir="ltr"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                inputMode="tel"
                autoComplete="tel"
                placeholder="03xx xxxxxxx"
                className={`${field} tabular-nums`}
              />
            </label>

            <label className="block">
              <span className="text-caption text-muted-foreground">
                {t('profile.settings.email')}
              </span>
              <input
                dir="ltr"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                inputMode="email"
                autoComplete="email"
                className={field}
              />
            </label>
          </div>
        </section>
      ) : (
        <section className="mt-6 rounded-lg bg-muted p-3.5">
          <p className="text-body-sm text-muted-foreground">{t('profile.settings.guest')}</p>
          <Button
            className="mt-3 h-11 w-full rounded-full"
            onClick={() => prompt('profile.account.createReason')}
          >
            {t('profile.settings.guestAction')}
          </Button>
        </section>
      )}

      {/* What the app learned about the farm, and where that lives. */}
      <section className="mt-6">
        <p className="text-overline uppercase text-muted-foreground">
          {t('profile.settings.farm')}
        </p>

        <div className="mt-2 rounded-lg border border-border bg-card">
          <div className="flex items-center gap-3 border-b border-border px-3.5 py-3">
            <MapPin className="size-4 shrink-0 text-brand" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-body">{t('profile.settings.area')}</span>
              <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                {area || t('profile.settings.areaNone')}
              </span>
            </span>
            <button
              type="button"
              onClick={onOpenLocationSearch}
              className="shrink-0 text-label font-medium text-brand"
            >
              {t('profile.settings.areaChange')}
            </button>
          </div>

          <div className="px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body">{t('profile.settings.crop')}</span>
              <span className="text-label text-muted-foreground">
                {crop ? t(crop.nameKey) : t('profile.settings.noCrop')}
              </span>
            </div>
            <ul className="mt-2 flex flex-wrap gap-2">
              {CROP_CHOICES.map((choice) => {
                const active = crop?.nameKey === choice.key;
                return (
                  <li key={choice.key}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        insights.chooseCrop({ nameKey: choice.key, stageKey: choice.stage })
                      }
                      className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-body-sm font-medium ${
                        active
                          ? 'bg-brand-soft text-brand'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {active ? <Check className="size-3.5" aria-hidden /> : null}
                      {t(choice.key)}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>

      {account ? (
        <Button className="mt-6 h-12 w-full rounded-full" onClick={save}>
          {t('profile.settings.save')}
        </Button>
      ) : null}

      {framing ? (
        <ImageCropDialog
          file={framing}
          aspect={1}
          onCancel={() => setFraming(null)}
          onConfirm={(framed) => {
            setFraming(null);
            void applyPhoto(framed);
          }}
        />
      ) : null}
    </div>
  );
}

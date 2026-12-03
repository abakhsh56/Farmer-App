import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useLocale } from '@/i18n/LocaleProvider';
import { intlLocale } from '@/i18n/format';
import type { MessageKey } from '@/i18n/catalog';

/**
 * A date, chosen from a calendar rather than typed.
 *
 * The app's own field, not the browser's: a phone's native date picker is a
 * different shape on every handset, and on the low-end Android WebViews this app
 * runs in it can open a spinner that starts at today and makes a farmer scroll
 * months to reach next week. This one opens on a month grid, keeps the next few
 * dates one tap away, and never accepts a day before the one it is allowed to.
 *
 * The value is the app's own `YYYY-MM-DD`; every comparison is done on that string
 * so a time zone cannot turn "tomorrow" into "today".
 */

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

function parseISO(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function toISO(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, months: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/** The first day of the grid: the Monday on or before the month's first day. */
function gridStart(month: Date): Date {
  const offset = (month.getDay() + 6) % 7;
  return addDays(month, -offset);
}

export function DateField({
  id,
  value,
  onChange,
  min,
  ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  /** The earliest day that may be chosen, as `YYYY-MM-DD`. */
  min?: string;
  ariaLabel: string;
}) {
  const { t, locale } = useLocale();
  const selected = parseISO(value);
  const floor = parseISO(min ?? '') ?? new Date();
  floor.setHours(0, 0, 0, 0);
  const floorISO = toISO(floor);

  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState<Date>(() =>
    startOfMonth(selected ?? floor),
  );

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(intlLocale(locale), {
        month: 'long',
        year: 'numeric',
      }).format(month),
    [locale, month],
  );

  const selectedLabel = selected
    ? new Intl.DateTimeFormat(intlLocale(locale), {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(selected)
    : t('date.pick');

  const days = useMemo(() => {
    const first = gridStart(month);
    return Array.from({ length: 42 }, (_, index) => addDays(first, index));
  }, [month]);

  const today = toISO(new Date());
  const canGoBack = toISO(month) > toISO(startOfMonth(floor));

  const choose = (date: Date) => {
    const iso = toISO(date);
    if (iso < floorISO) return;
    onChange(iso);
    setOpen(false);
  };

  const openCalendar = () => {
    const seed = selected ?? floor;
    setMonth(startOfMonth(seed < floor ? floor : seed));
    setOpen(true);
  };

  const quick: Array<{ key: MessageKey; days: number }> = [
    { key: 'date.tomorrow', days: 1 },
    { key: 'date.inWeek', days: 7 },
    { key: 'date.inMonth', days: 30 },
  ];

  return (
    <>
      <button
        id={id}
        type="button"
        onClick={openCalendar}
        aria-label={`${ariaLabel}: ${selectedLabel}`}
        aria-haspopup="dialog"
        className="mt-1 flex h-11 w-full items-center justify-between gap-2 rounded-md bg-muted px-3.5 text-start text-body"
      >
        <span className="flex min-w-0 items-center gap-2">
          <CalendarDays className="size-4 shrink-0 text-brand" aria-hidden />
          <span className={`truncate ${selected ? 'tabular-nums' : 'text-muted-foreground'}`}>
            {selectedLabel}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
      </button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="mx-auto max-h-[88dvh] w-full max-w-[430px] rounded-t-xl"
        >
          <SheetHeader>
            <SheetTitle className="text-start">{t('date.title')}</SheetTitle>
          </SheetHeader>

          <div className="overflow-y-auto px-4 pb-6">
            {/* Three dates a farmer usually promises, as real dates, not words. */}
            <div className="flex flex-wrap gap-2">
              {quick.map((option) => {
                const date = addDays(new Date(), option.days);
                const disabled = toISO(date) < floorISO;
                return (
                  <button
                    key={option.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => choose(date)}
                    className="rounded-full bg-muted px-3.5 py-2 text-body-sm font-medium text-foreground disabled:opacity-40"
                  >
                    {t(option.key)}
                  </button>
                );
              })}
            </div>

            <div className="mt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setMonth((current) => addMonths(current, -1))}
                disabled={!canGoBack}
                aria-label={t('date.previous')}
                className="grid size-9 place-items-center rounded-full text-foreground disabled:opacity-30"
              >
                <ChevronLeft className="size-5 rtl:rotate-180" aria-hidden />
              </button>
              <p className="text-body font-medium" aria-live="polite">
                {monthLabel}
              </p>
              <button
                type="button"
                onClick={() => setMonth((current) => addMonths(current, 1))}
                aria-label={t('date.next')}
                className="grid size-9 place-items-center rounded-full text-foreground"
              >
                <ChevronRight className="size-5 rtl:rotate-180" aria-hidden />
              </button>
            </div>

            <div className="mt-1 grid grid-cols-7 gap-1 text-center">
              {WEEKDAYS.map((day) => (
                <span key={day} className="py-1 text-caption text-muted-foreground">
                  {day}
                </span>
              ))}
              {days.map((date) => {
                const iso = toISO(date);
                const outside = date.getMonth() !== month.getMonth();
                const disabled = iso < floorISO;
                const isSelected = iso === value;
                const isToday = iso === today;
                return (
                  <button
                    key={iso}
                    type="button"
                    disabled={disabled}
                    onClick={() => choose(date)}
                    aria-label={new Intl.DateTimeFormat(intlLocale(locale), {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                    }).format(date)}
                    aria-pressed={isSelected}
                    className={`grid h-10 place-items-center rounded-md text-body-sm tabular-nums ${
                      isSelected
                        ? 'bg-brand font-semibold text-brand-foreground'
                        : disabled
                          ? 'text-muted-foreground/40'
                          : isToday
                            ? 'border border-brand text-brand'
                            : outside
                              ? 'text-muted-foreground/60'
                              : 'text-foreground'
                    }`}
                  >
                    {date.getDate()}
                  </button>
                );
              })}
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

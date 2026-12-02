/**
 * A dealer's number, written the way the farmer would dial it.
 *
 * The shop platform stores `923007788990` and `+923007788990`; the app's own
 * fields write `03007788990`. Both are the same subscriber, and a number is a
 * thing a farmer reads aloud or types into a phone, so it is shown in the one
 * form the handset understands: `0300 7788990`.
 *
 * Anything that is not one of those three shapes is returned as it arrived —
 * trimming, never rewriting, because a half-recognised number is worse than the
 * shop's own text.
 */
export function formatDealerPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits === '') return null;

  /* `92300 7788990` — the international spelling Supabase and the shop use. */
  if (digits.length === 12 && digits.startsWith('92')) {
    const national = digits.slice(2);
    return `0${national.slice(0, 3)} ${national.slice(3)}`;
  }

  /* `0300 7788990` — the national spelling the app's own fields produce. A
     landline is eleven digits too but starts `042`, and is left alone. */
  if (digits.length === 11 && digits.startsWith('03')) {
    return `${digits.slice(0, 4)} ${digits.slice(4)}`;
  }

  return raw.trim() || null;
}

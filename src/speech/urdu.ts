/**
 * Which words the Urdu voice should read.
 *
 * Answers are written in both Urdu and English. The speaker pill is Urdu-only
 * (the device voice, or the app's own Urdu model when the phone has none), so
 * handing it the English half does not say the English half — it pronounces
 * English letters with Urdu sounds. The fix is to read the Urdu section and
 * leave the English one on screen.
 *
 * A monolingual answer is returned whole, because the app's voice translates it
 * before speaking. That is what keeps an older stored turn or a weather sentence
 * audible.
 */
export function urduHalf(text: string): string {
  const marker = /(?:^|\n)\s*English\s*:/i.exec(text);
  const head = (marker ? text.slice(0, marker.index) : text).trim();
  const cleaned = head.replace(/^اردو\s*:\s*/i, '').trim();
  return /[\u0600-\u06FF]/.test(cleaned) ? cleaned : text.trim();
}

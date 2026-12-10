/**
 * The photo, as the AI gateway can actually read it.
 *
 * `/ai/diagnose` accepts `imageRef` and forwards it to the vision model **only**
 * when it is a `data:image/…` URL (`isDataUrl` in `supabase/functions/ai/index.ts`).
 * The app used to send `URL.createObjectURL(blob)` — a `blob:http://localhost/…`
 * string that means nothing outside this WebView — so the model was asked to
 * describe a photo it never received and answered from the prompt text alone. A
 * diagnosis that is not read from the photo is worse than no diagnosis, because it
 * looks like one.
 *
 * The contract in `src/services/types.ts` has always said it: "`imageRef` is a
 * media asset id or a data URL".
 *
 * Size: the function refuses a reference over 6 MB (413). `compressImage` targets
 * ~400 kB at 1280 px, so a normal photo is far inside it; a photo that could not
 * be compressed is refused here with a message the screen can show, rather than
 * being uploaded to fail at the server.
 */

/** The gateway's own ceiling for `imageRef`, mirrored so the failure is local. */
export const MAX_IMAGE_REF_LENGTH = 6_000_000;

/** Reads a blob as a base64 data URL. */
function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === 'undefined') {
      reject(new Error('FileReader is not available.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The photo could not be read.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string' || !isImageDataUrl(result)) {
        reject(new Error('The photo could not be read.'));
        return;
      }
      resolve(result);
    };
    reader.readAsDataURL(blob);
  });
}

/** Whether a string is something the gateway will attach as an image. */
export function isImageDataUrl(value: string): boolean {
  return /^data:image\/[a-z0-9.+-]+;base64,/i.test(value);
}

/**
 * A blob as the `imageRef` the gateway accepts.
 *
 * Throws for a reference over the gateway's ceiling so the caller can say "try
 * another photo" instead of spending a credit on a request the server will reject.
 */
export async function toImageRef(blob: Blob): Promise<string> {
  /* The declared type is honoured when it is an image; a blob with no type is
     treated as JPEG, which is what `compressImage` produces for a photograph. */
  const type = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
  const typed = blob.type === type ? blob : new Blob([blob], { type });
  const dataUrl = await readAsDataUrl(typed);

  if (dataUrl.length > MAX_IMAGE_REF_LENGTH) {
    throw new Error('image_too_large');
  }
  return dataUrl;
}

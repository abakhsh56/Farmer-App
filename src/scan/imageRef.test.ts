import { describe, expect, it } from 'vitest';
import { isImageDataUrl, MAX_IMAGE_REF_LENGTH, toImageRef } from './imageRef';

/**
 * The bug these hold shut: a `blob:` URL reached `/ai/diagnose` and the vision
 * model received no image at all, while the app showed a confident-looking result.
 */
describe('toImageRef', () => {
  it('returns a data URL the gateway forwards to the vision model', async () => {
    const ref = await toImageRef(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }));
    expect(ref.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(isImageDataUrl(ref)).toBe(true);
  });

  it('never returns a blob: URL', async () => {
    const ref = await toImageRef(new Blob(['x'], { type: 'image/png' }));
    expect(ref.startsWith('blob:')).toBe(false);
  });

  it('treats a blob with no type as JPEG rather than refusing it', async () => {
    const ref = await toImageRef(new Blob(['x']));
    expect(ref.startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it('refuses a reference past the gateway ceiling instead of sending it', async () => {
    /* Base64 is 4 characters per 3 bytes, so this blob's data URL crosses the
       6 MB ceiling — the size the function answers 413 for. */
    const bytes = Math.ceil((MAX_IMAGE_REF_LENGTH * 3) / 4) + 4096;
    const big = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
    await expect(toImageRef(big)).rejects.toThrow('image_too_large');
  });
});

describe('isImageDataUrl', () => {
  it('accepts the formats the app produces', () => {
    expect(isImageDataUrl('data:image/jpeg;base64,AAAA')).toBe(true);
    expect(isImageDataUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isImageDataUrl('data:image/webp;base64,AAAA')).toBe(true);
  });

  it('rejects what the gateway would silently ignore', () => {
    expect(isImageDataUrl('blob:http://localhost/1234')).toBe(false);
    expect(isImageDataUrl('https://example.com/leaf.jpg')).toBe(false);
    expect(isImageDataUrl('data:text/plain;base64,AAAA')).toBe(false);
    expect(isImageDataUrl('')).toBe(false);
  });
});

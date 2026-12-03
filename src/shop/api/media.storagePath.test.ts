import { describe, expect, it } from 'vitest';
import { readMediaRows, threadHasStoragePath } from './media';

/**
 * `farmer_api_send_attachment` has no idempotency key yet, so the only safe retry is
 * one that first proves the file already arrived. This is that proof.
 */
describe('threadHasStoragePath', () => {
  const path = '0f3d1b50-206d-45b8-ac10-21fc123c81eb/6b283ff4/abcd.webm';

  it('finds the path on a message row', () => {
    expect(threadHasStoragePath({ messages: [{ id: 1, storage_path: path }] }, path)).toBe(true);
  });

  it('finds it nested inside an attachment', () => {
    expect(
      threadHasStoragePath({ messages: [{ id: 1, attachment: { storage_path: path } }] }, path),
    ).toBe(true);
  });

  it('does not match another file, or a missing path', () => {
    expect(threadHasStoragePath({ messages: [{ storage_path: 'other/x.webm' }] }, path)).toBe(false);
    expect(threadHasStoragePath({ messages: [] }, path)).toBe(false);
    expect(threadHasStoragePath(null, path)).toBe(false);
    expect(threadHasStoragePath({ messages: [{ storage_path: path }] }, null)).toBe(false);
  });
});

describe('readMediaRows storage path', () => {
  it('keeps the path the shop stored, so a retry can be checked', () => {
    const rows = readMediaRows([
      {
        message_id: 'm1',
        kind: 'voice',
        mime_type: 'audio/webm',
        duration_ms: 4000,
        storage_path: 'shop/farmer/voice.webm',
      },
    ]);
    expect(rows[0]?.storagePath).toBe('shop/farmer/voice.webm');
  });

  it('omits the path when the backend does not publish one', () => {
    const rows = readMediaRows([{ message_id: 'm1', kind: 'image', mime_type: 'image/jpeg' }]);
    expect(rows[0]?.storagePath).toBeUndefined();
  });
});

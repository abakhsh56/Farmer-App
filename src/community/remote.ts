/**
 * The Community feed's link to the backend.
 *
 * Everything here is one RPC from migration `20261130000100_community_live.sql`.
 * There is no query builder and no table name in this file on purpose: the
 * server functions are the only way in, they derive the author from the session
 * rather than from anything sent, and they apply blocks and moderation in the same
 * place every client reads from.
 *
 * Media is the one thing that is not an RPC: the phone uploads the bytes to the
 * private `community` bucket under its own party id, stores the *path* in the
 * post, and this module signs the paths the feed returns. A path survives; a
 * signed URL expires, which is why the row never holds one.
 */

import { serviceConfig } from '@/services/config';
import { getSupabaseClient } from '@/services/supabaseClient';

/* -------------------------------------------------------------------------- */
/* Rows, as the functions return them                                          */
/* -------------------------------------------------------------------------- */

export type RemotePostRow = {
  post_id: string;
  board_code: string;
  kind: 'question' | 'update';
  body: string;
  topics: string[] | null;
  crop_code: string | null;
  area_label: string | null;
  media_path: string | null;
  author_id: string | null;
  author_name: string;
  author_expert: boolean;
  author_tint: number;
  reply_count: number;
  reaction_count: number;
  liked_by_me: boolean;
  is_mine: boolean;
  created_at: string;
};

export type RemoteReplyRow = {
  reply_id: string;
  parent_id: string | null;
  body: string;
  media_path: string | null;
  author_id: string | null;
  author_name: string;
  author_expert: boolean;
  author_tint: number;
  reaction_count: number;
  liked_by_me: boolean;
  is_mine: boolean;
  removed: boolean;
  created_at: string;
};

export type RemoteStoryRow = {
  story_id: string;
  caption: string | null;
  media_path: string | null;
  author_id: string | null;
  author_name: string;
  author_tint: number;
  seen: boolean;
  is_mine: boolean;
  expires_at: string;
  created_at: string;
};

/* -------------------------------------------------------------------------- */
/* Transport                                                                   */
/* -------------------------------------------------------------------------- */

async function client() {
  return getSupabaseClient(serviceConfig.supabase);
}

/** Whether a backend is configured at all. The feed stays local without one. */
export async function configured(): Promise<boolean> {
  return (await client()) !== null;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const supabase = await client();
  if (!supabase) throw new Error('The community backend is not configured.');

  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/**
 * The board a post belongs in.
 *
 * The composer asks for topics, and the database files a post under a board. The
 * mapping is deliberately total: an unknown topic lands in `general` rather than
 * failing a publish, because losing somebody's question to a label is worse than
 * filing it in the main room.
 */
export function boardFor(topics: readonly string[]): string {
  if (topics.includes('market')) return 'market';
  if (topics.includes('pest')) return 'pests';
  if (topics.includes('water')) return 'crops';
  if (topics.includes('cotton') || topics.includes('wheat') || topics.includes('rice')) return 'crops';
  return 'general';
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

export async function feed(limit = 30): Promise<RemotePostRow[]> {
  const rows = await rpc<RemotePostRow[] | null>('community_feed_page', {
    p_board: null,
    p_limit: limit,
    p_before: null,
  });
  return rows ?? [];
}

export async function thread(postId: string): Promise<RemoteReplyRow[]> {
  const rows = await rpc<RemoteReplyRow[] | null>('community_thread_for', { p_post_id: postId });
  return rows ?? [];
}

export async function stories(): Promise<RemoteStoryRow[]> {
  const rows = await rpc<RemoteStoryRow[] | null>('community_story_feed', {});
  return rows ?? [];
}

/* -------------------------------------------------------------------------- */
/* Writing                                                                     */
/* -------------------------------------------------------------------------- */

export type PublishInput = {
  body: string;
  kind: 'question' | 'update';
  topics: readonly string[];
  place: string | null;
  mediaPath: string | null;
  idempotencyKey: string;
};

export async function publish(input: PublishInput): Promise<string> {
  const id = await rpc<string>('community_publish', {
    p_board_code: boardFor(input.topics),
    p_body: input.body,
    p_kind: input.kind,
    p_topics: input.topics as string[],
    p_crop_code: null,
    // The composer's place is a village name, and the column holds a label
    // rather than a foreign key, so it is stored as the farmer wrote it.
    p_area_label: input.place,
    p_language: 'ur',
    p_media_path: input.mediaPath,
    p_idempotency_key: input.idempotencyKey,
  });
  return id;
}

export async function respond(
  postId: string,
  body: string,
  parentId: string | null,
  mediaPath: string | null,
  idempotencyKey: string,
): Promise<string> {
  return rpc<string>('community_respond', {
    p_post_id: postId,
    p_body: body,
    p_parent_id: parentId,
    p_media_path: mediaPath,
    p_idempotency_key: idempotencyKey,
  });
}

export async function like(postId: string): Promise<{ liked: boolean; likes: number }> {
  const rows = await rpc<Array<{ liked: boolean; likes: number }> | null>('community_like', {
    p_post_id: postId,
    p_reply_id: null,
  });
  return rows?.[0] ?? { liked: false, likes: 0 };
}

export async function likeReply(replyId: string): Promise<{ liked: boolean; likes: number }> {
  const rows = await rpc<Array<{ liked: boolean; likes: number }> | null>('community_like', {
    p_post_id: null,
    p_reply_id: replyId,
  });
  return rows?.[0] ?? { liked: false, likes: 0 };
}

export async function storyPublish(caption: string, mediaPath: string | null): Promise<string> {
  return rpc<string>('community_story_publish', {
    p_caption: caption,
    p_media_path: mediaPath,
    p_crop_code: null,
  });
}

export async function storySeen(storyId: string): Promise<void> {
  await rpc<null>('community_story_seen', { p_story_id: storyId });
}

export async function block(partyId: string): Promise<void> {
  await rpc<null>('community_block_party', { p_party_id: partyId });
}

export async function unblock(partyId: string): Promise<void> {
  await rpc<null>('community_unblock_party', { p_party_id: partyId });
}

export async function report(
  target: 'post' | 'reply',
  id: string,
  reasonCode: string,
): Promise<string> {
  return rpc<string>('community_report_target', {
    // The database's enum spells a reply `reply`, and the app's ids never leak
    // into it: the caller passes which of the two it is.
    p_target_type: target,
    p_target_id: id,
    p_reason_code: reasonCode,
    p_note: null,
  });
}

export async function withdrawPost(postId: string): Promise<void> {
  await rpc<null>('community_withdraw_post', { p_post_id: postId });
}

export async function withdrawReply(replyId: string): Promise<void> {
  await rpc<null>('community_withdraw_reply', { p_reply_id: replyId });
}

/* -------------------------------------------------------------------------- */
/* Media                                                                       */
/* -------------------------------------------------------------------------- */

/** How long a signed URL lives. Long enough to scroll a feed, short enough to matter. */
const SIGNED_URL_TTL_S = 60 * 60;

function extensionOf(name: string, type: string): string {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1];
  if (fromName) return fromName.toLowerCase();
  if (type.startsWith('video/')) return 'mp4';
  if (type.startsWith('audio/')) return 'webm';
  return 'jpg';
}

/**
 * Uploads one attachment and returns its object path.
 *
 * The path starts with the farmer's party id because the storage policy requires
 * it: an insert into another farmer's folder is refused by the database, not by
 * this function. Nothing here decides who the farmer is — the session does.
 */
export async function uploadMedia(partyId: string, blob: Blob, name: string): Promise<string> {
  const supabase = await client();
  if (!supabase) throw new Error('The community backend is not configured.');

  const path = `${partyId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionOf(name, blob.type)}`;
  const { error } = await supabase.storage
    .from('community')
    .upload(path, blob, { upsert: false, contentType: blob.type || 'image/jpeg' });

  if (error) throw new Error(error.message);
  return path;
}

/**
 * Signed URLs for every picture the feed is about to draw, in one request.
 *
 * A feed of thirty posts with six pictures must not be six round trips on a
 * two-bar connection. Paths that cannot be signed are simply absent from the
 * map, and the card draws its honest "not on this phone" line rather than a
 * broken image.
 */
export async function signedUrls(paths: readonly string[]): Promise<Record<string, string>> {
  const unique = [...new Set(paths.filter((path) => path.length > 0))];
  if (unique.length === 0) return {};

  const supabase = await client();
  if (!supabase) return {};

  const { data, error } = await supabase.storage
    .from('community')
    .createSignedUrls(unique, SIGNED_URL_TTL_S);

  if (error || !data) return {};

  const map: Record<string, string> = {};
  for (const entry of data) {
    if (entry.signedUrl) map[entry.path] = entry.signedUrl;
  }
  return map;
}

/**
 * The boundary between what the database returns and what the screens draw.
 *
 * The server speaks snake_case, uuids and object paths; the feed speaks the
 * shapes in `src/data/community.ts` and draws signed URLs. Doing that translation
 * in one place instead of in the provider is what lets it be tested without a
 * React tree, and it keeps the one rule that matters here explicit: a post's
 * author is *the server's answer*, never an inference from who is signed in.
 */

import {
  ME,
  type Attachment,
  type Comment,
  type Post,
  type Story,
  type TopicId,
} from '@/data/community';
import type { RemotePostRow, RemoteReplyRow, RemoteStoryRow } from './remote';

const TOPICS = new Set<string>(['cotton', 'wheat', 'maize', 'rice', 'pest', 'water', 'market']);

/** A video is played, everything else is shown; the path's extension is enough. */
export function mediaKind(path: string): 'image' | 'video' {
  return /\.(mp4|webm|mov|m4v|quicktime)$/i.test(path) ? 'video' : 'image';
}

/**
 * The attachment for one object path, signed.
 *
 * `url` is empty when the URL could not be signed — expired, deleted, or the
 * signer was offline — which the card already renders as "not on this phone"
 * rather than as a broken image.
 */
export function attachmentFor(
  path: string | null,
  urls: Record<string, string>,
  name?: string,
): Attachment | undefined {
  if (!path) return undefined;
  return { kind: mediaKind(path), url: urls[path] ?? '', name, mediaPath: path };
}

function topicsOf(row: RemotePostRow): TopicId[] {
  const found = (row.topics ?? []).filter((topic): topic is TopicId => TOPICS.has(topic));
  return found.length > 0 ? found : ['cotton'];
}

/**
 * One row as a post.
 *
 * `is_mine` becomes `ME` rather than the party uuid so every existing "is this
 * mine" check in the UI keeps working; the uuid is kept on the entry as
 * `partyId` for the calls that need to address the author (blocking).
 */
export function postFromRow(row: RemotePostRow, urls: Record<string, string>): Post {
  const mine = row.is_mine;
  return {
    id: row.post_id,
    remoteId: row.post_id,
    author: mine ? ME : (row.author_id ?? row.author_name),
    authorName: row.author_name,
    authorExpert: row.author_expert,
    authorTint: row.author_tint,
    partyId: row.author_id ?? undefined,
    kind: row.kind === 'update' ? 'update' : 'question',
    topics: topicsOf(row),
    // A village the app does not know is still the farmer's village: it is shown
    // as they wrote it rather than snapped to the nearest seeded one.
    place: row.area_label ?? 'wazirabad',
    body: { text: row.body },
    createdAt: new Date(row.created_at).getTime(),
    attachment: attachmentFor(row.media_path, urls),
    likes: row.reaction_count,
    likedByMe: row.liked_by_me,
  };
}

export function commentFromRow(row: RemoteReplyRow, urls: Record<string, string>): Comment {
  return {
    id: row.reply_id,
    remoteId: row.reply_id,
    author: row.is_mine ? ME : (row.author_id ?? row.author_name),
    authorName: row.author_name,
    authorExpert: row.author_expert,
    authorTint: row.author_tint,
    partyId: row.author_id ?? undefined,
    parentId: row.parent_id,
    body: { text: row.body },
    createdAt: new Date(row.created_at).getTime(),
    attachment: attachmentFor(row.media_path, urls),
    removed: row.removed ? 'author' : undefined,
  };
}

export function storyFromRow(row: RemoteStoryRow, urls: Record<string, string>): Story {
  return {
    id: row.story_id,
    remoteId: row.story_id,
    author: row.is_mine ? ME : (row.author_id ?? row.author_name),
    authorName: row.author_name,
    authorTint: row.author_tint,
    partyId: row.author_id ?? undefined,
    body: { text: row.caption ?? '' },
    createdAt: new Date(row.created_at).getTime(),
    expiresAt: new Date(row.expires_at).getTime(),
    attachment: attachmentFor(row.media_path, urls),
    seen: row.seen,
  };
}

/**
 * What the feed shows after the server has answered.
 *
 * Anything still waiting to be sent — written on this phone with no network, or
 * in flight right now — is kept above the server's posts. Replacing the whole
 * list would make a farmer watch their own question vanish as the feed refreshes,
 * which is the one thing an offline-first store must never do.
 */
export function mergeFeed(
  current: { posts: Post[]; stories: Story[] },
  posts: Post[],
  stories: Story[],
): { posts: Post[]; stories: Story[] } {
  /*
   * Only *this farmer's* unsent work is kept. The seeded neighbours are design
   * content for an unconnected build; once a real feed has answered, showing
   * "Sajid Khan" beside a real farmer's post would be inventing a villager.
   */
  const unsent = current.posts.filter(
    (post) => post.author === ME && (post.pending || post.remoteId === undefined),
  );
  const serverIds = new Set(posts.map((post) => post.id));

  return {
    posts: [...unsent.filter((post) => !serverIds.has(post.id)), ...posts],
    stories: [
      ...current.stories.filter(
        (story) => story.author === ME && story.remoteId === undefined,
      ),
      ...stories,
    ],
  };
}

/** Every media path in a feed, so one signing request covers the page. */
export function mediaPaths(posts: Post[], stories: Story[]): string[] {
  const paths: string[] = [];
  for (const entry of [...posts, ...stories]) {
    if (entry.attachment?.mediaPath) paths.push(entry.attachment.mediaPath);
  }
  return paths;
}

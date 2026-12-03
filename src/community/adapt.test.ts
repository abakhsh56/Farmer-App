import { describe, expect, it } from 'vitest';
import { ME, type Post, type Story } from '@/data/community';
import { commentFromRow, mediaKind, mergeFeed, postFromRow, storyFromRow } from './adapt';
import type { RemotePostRow, RemoteReplyRow, RemoteStoryRow } from './remote';

const row = (over: Partial<RemotePostRow> = {}): RemotePostRow => ({
  post_id: '9b1c6f1e-0000-4000-8000-000000000001',
  board_code: 'crops',
  kind: 'question',
  body: 'Kapas ki patti peeli ho rahi hai',
  topics: ['cotton', 'water'],
  crop_code: null,
  area_label: 'wazirabad',
  media_path: null,
  author_id: '11111111-1111-4111-8111-111111111111',
  author_name: 'Ayesha Bibi',
  author_expert: false,
  author_tint: 2,
  reply_count: 0,
  reaction_count: 3,
  liked_by_me: false,
  is_mine: false,
  created_at: '2026-11-30T10:00:00.000Z',
  ...over,
});

describe('a post from the server', () => {
  it('is somebody else, with their own name and colour', () => {
    const post = postFromRow(row(), {});

    expect(post.author).toBe('11111111-1111-4111-8111-111111111111');
    expect(post.author).not.toBe(ME);
    expect(post.authorName).toBe('Ayesha Bibi');
    expect(post.authorTint).toBe(2);
    expect(post.partyId).toBe('11111111-1111-4111-8111-111111111111');
    expect(post.id).toBe(post.remoteId);
  });

  /* The server decides who wrote a post, so its `is_mine` is what makes a card
     say "You" — never the fact that this device is the one rendering it. */
  it('is mine only when the server says so', () => {
    const post = postFromRow(row({ is_mine: true }), {});
    expect(post.author).toBe(ME);
  });

  it('keeps the real numbers and the like state', () => {
    const post = postFromRow(row({ reaction_count: 7, liked_by_me: true }), {});
    expect(post.likes).toBe(7);
    expect(post.likedByMe).toBe(true);
  });

  it('draws a photo through its signed URL, and says so when it has none', () => {
    const signed = postFromRow(row({ media_path: 'farm/1.jpg' }), {
      'farm/1.jpg': 'https://example.test/signed/1.jpg',
    });
    expect(signed.attachment).toEqual({
      kind: 'image',
      url: 'https://example.test/signed/1.jpg',
      name: undefined,
      mediaPath: 'farm/1.jpg',
    });

    const unsigned = postFromRow(row({ media_path: 'farm/2.jpg' }), {});
    expect(unsigned.attachment?.url).toBe('');
    expect(unsigned.attachment?.mediaPath).toBe('farm/2.jpg');
  });

  it('plays a video rather than drawing it', () => {
    expect(mediaKind('farm/clip.mp4')).toBe('video');
    expect(mediaKind('farm/clip.jpg')).toBe('image');
  });

  it('keeps a village the app has never heard of', () => {
    const post = postFromRow(row({ area_label: 'Kot Addu' }), {});
    expect(post.place).toBe('Kot Addu');
  });

  it('refuses a topic it does not know, rather than trusting the string', () => {
    const post = postFromRow(row({ topics: ['crypto', 'cotton'] }), {});
    expect(post.topics).toEqual(['cotton']);
  });
});

describe('a reply from the server', () => {
  it('carries its parent, its author and a tombstone', () => {
    const base: RemoteReplyRow = {
      reply_id: '22222222-2222-4222-8222-222222222222',
      parent_id: null,
      body: '',
      media_path: null,
      author_id: '11111111-1111-4111-8111-111111111111',
      author_name: 'Ayesha Bibi',
      author_expert: true,
      author_tint: 4,
      reaction_count: 0,
      liked_by_me: false,
      is_mine: false,
      removed: true,
      created_at: '2026-11-30T10:05:00.000Z',
    };

    const reply = commentFromRow(base, {});
    expect(reply.removed).toBe('author');
    expect(reply.authorExpert).toBe(true);
    expect(reply.parentId).toBeNull();
  });
});

describe('a story from the server', () => {
  it('is not mine unless the server says so, and keeps its read flag', () => {
    const base: RemoteStoryRow = {
      story_id: '33333333-3333-4333-8333-333333333333',
      caption: 'Aaj ginner se baat hui',
      media_path: null,
      author_id: '11111111-1111-4111-8111-111111111111',
      author_name: 'Ayesha Bibi',
      author_tint: 1,
      seen: true,
      is_mine: false,
      expires_at: '2026-12-01T10:00:00.000Z',
      created_at: '2026-11-30T10:00:00.000Z',
    };

    const story = storyFromRow(base, {});
    expect(story.author).not.toBe(ME);
    expect(story.seen).toBe(true);
    expect('text' in story.body && story.body.text).toBe('Aaj ginner se baat hui');
  });
});

describe('merging the server feed into the phone', () => {
  const localPending = {
    id: 'p-local',
    author: ME,
    body: { text: 'not sent yet' },
    createdAt: 1,
    topics: ['cotton'],
    place: 'wazirabad',
    kind: 'question',
    likes: 0,
    likedByMe: false,
    pending: true,
  } as Post;

  /* The one thing an offline-first store must never do: make a farmer's own
     unsent words disappear when somebody else's arrive. */
  it('keeps an unsent post above the posts the server returned', () => {
    const merged = mergeFeed(
      { posts: [localPending], stories: [] },
      [postFromRow(row(), {})],
      [],
    );

    expect(merged.posts.map((post) => post.id)).toEqual([
      'p-local',
      row().post_id,
    ]);
  });

  it('does not duplicate a post the server has already accepted', () => {
    const accepted = { ...postFromRow(row({ is_mine: true }), {}) };
    const stale = { ...accepted, pending: false } as Post;

    const merged = mergeFeed({ posts: [stale], stories: [] }, [accepted], []);
    expect(merged.posts).toHaveLength(1);
  });

  it('keeps a story that has not been sent yet in the ring', () => {
    const localStory = {
      id: 's-local',
      author: ME,
      body: { text: 'mine' },
      createdAt: 1,
      expiresAt: 2,
      seen: true,
    } as Story;

    const merged = mergeFeed({ posts: [], stories: [localStory] }, [], []);
    expect(merged.stories.map((story) => story.id)).toEqual(['s-local']);
  });
});

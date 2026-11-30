import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Attachment, AuthorId, Comment, Post, Story } from '@/data/community';
import type { FilterId } from '@/data/community';
import type { ReportReasonId } from '@/data/community-rules';
import { useServicesOrDefault } from '@/services/registry';
import { ownerFor, useOnline, usePersistentDocument } from '@/services/persistence';
import { useSession } from '@/session/SessionProvider';
import { commentFromRow, mediaPaths, mergeFeed, postFromRow, storyFromRow } from './adapt';
import * as gateway from './remote';
import {
  addComment,
  addPost,
  addStory,
  blockAuthor,
  closeStory as closeStoryIn,
  commenters,
  createState,
  expertAnswered as expertAnsweredFor,
  flushPending,
  hasPending,
  hiddenByBlock,
  hydrate,
  markReported,
  openStory as openStoryIn,
  postById,
  removeEntry,
  replyCount as replyCountFor,
  seeStory as seeStoryFor,
  serialise,
  threadRows,
  toggleLike,
  topAnswer as topAnswerFor,
  unblockAuthor,
  visiblePosts,
  visibleStories,
  type CommunityState,
  type Draft,
  type ReplyDraft,
  type Result,
  type ThreadRow,
} from './store';

/**
 * Holds one `CommunityState` and does the things that are not the feed itself:
 * reads the phone's copy back, writes it out, tracks whether there is a network,
 * keeps a clock so "2h" becomes "3h" while the screen is open — and, when the
 * backend is configured and a farmer is signed in, keeps that document in step
 * with what every other farmer can see.
 *
 * The local document stays the source of truth for *display*. That is deliberate:
 * a village phone with two bars must open the feed at once, and a post written in
 * a dead spot must not be lost. The server is what makes a post reach somebody
 * else, so every write goes out from here, is retried on the next refresh if it
 * failed, and is replaced by the server's own row as soon as it lands.
 */

export type Status = 'loading' | 'ready' | 'error';

type CommunityValue = {
  status: Status;
  /** Storage could not be read at all — the one failure the feed cannot absorb. */
  retry: () => void;
  online: boolean;
  now: number;
  /** True while the server's feed is being fetched, for the first time. */
  syncing: boolean;
  /** Why the last server call failed, when it did. Cleared on the next success. */
  syncError: string | null;
  /** Fetch the feed again, now. */
  refresh: () => void;
  /** The feed under the current filter, with blocked authors removed. */
  posts: Post[];
  /** What the current filter is hiding because of a block, so it can be undone. */
  hidden: Array<{ author: AuthorId; count: number }>;
  /** Every author this farmer has blocked, whether or not they have posts here. */
  blocked: AuthorId[];
  stories: Story[];
  filter: FilterId;
  setFilter: (filter: FilterId) => void;
  openPost: Post | undefined;
  openComments: Comment[];
  rows: ThreadRow[];
  openThread: (postId: string) => void;
  closeThread: () => void;
  draft: Draft;
  replyDraft: ReplyDraft;
  updateDraft: (patch: Partial<Draft>) => void;
  updateReply: (patch: Partial<ReplyDraft>) => void;
  publish: () => Result;
  reply: () => Result;
  publishStory: () => Result;
  /** The story on screen, if the viewer is open. */
  viewingStoryId: string | null;
  openStory: (storyId: string) => void;
  closeStory: () => void;
  like: (postId: string) => void;
  remove: (postId: string, commentId?: string) => void;
  report: (postId: string, commentId: string | null, reason: ReportReasonId) => void;
  block: (author: AuthorId) => void;
  unblock: (author: AuthorId) => void;
  seeStory: (storyId: string) => void;
  replyCount: (postId: string) => number;
  topAnswer: (postId: string) => Comment | undefined;
  expertAnswered: (postId: string) => boolean;
  commenters: (postId: string) => AuthorId[];
  /** True while anything written offline is still waiting to be shared. */
  hasPending: boolean;
};

const CommunityContext = createContext<CommunityValue | null>(null);

/** How often the relative times are recomputed, so a post does not stay "4m" for an hour. */
const TICK_MS = 30_000;

/** A party id is a uuid; anything else cannot be addressed by the backend. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'The community backend could not be reached.';
}

/**
 * The object path for an attachment, uploading it if this is its first trip.
 *
 * The composer holds a `blob:` URL, which dies with the page, so the bytes have
 * to be read back out of it before they can be sent. A file already uploaded
 * keeps its path and is not sent twice.
 */
async function pathFor(attachment: Attachment | undefined, partyId: string): Promise<string | null> {
  if (!attachment) return null;
  if (attachment.mediaPath) return attachment.mediaPath;
  if (!attachment.url) return null;

  const blob = await fetch(attachment.url).then((response) => response.blob());
  return gateway.uploadMedia(partyId, blob, attachment.name ?? 'photo.jpg');
}

export function CommunityProvider({ children }: { children: ReactNode }) {
  const { account } = useSession();
  const { repository } = useServicesOrDefault();
  /*
   * A post a farmer wrote while signed out belongs to that farmer, so the feed
   * migrates to the account on sign-in rather than splitting in two.
   */
  const ownerId = useMemo(() => ownerFor(account?.id ?? null), [account?.id]);
  const document = usePersistentDocument<CommunityState>({
    collection: 'community',
    ownerId,
    seed: () => createState(Date.now()),
    hydrate,
    serialise,
  });
  const { data: state, setData: setState } = document;
  const online = useOnline();
  const [now, setNow] = useState(() => Date.now());

  const [tick, setTick] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  /**
   * The backend can only address a farmer whose party id has arrived. A signed-in
   * account without one (`phone:…`) is a real account with no server-side row
   * key, and the feed stays on the phone for it rather than failing every write.
   */
  const partyId = useMemo(
    () => (account && UUID_PATTERN.test(account.id) ? account.id : null),
    [account],
  );
  const remote = repository.isRemote && partyId !== null;

  const refresh = useMemo(() => () => setTick((value) => value + 1), []);

  /* ---------------------------------------------------------------------- */
  /* Reading what everyone else wrote                                        */
  /* ---------------------------------------------------------------------- */
  useEffect(() => {
    if (!remote || !partyId) return;

    let cancelled = false;
    setSyncing(true);

    void (async () => {
      try {
        const [postRows, storyRows] = await Promise.all([gateway.feed(), gateway.stories()]);
        const posts = postRows.map((row) => postFromRow(row, {}));
        const stories = storyRows.map((row) => storyFromRow(row, {}));
        const urls = await gateway.signedUrls(mediaPaths(posts, stories));
        if (cancelled) return;

        const signedPosts = postRows.map((row) => postFromRow(row, urls));
        const signedStories = storyRows.map((row) => storyFromRow(row, urls));

        setState((current) => {
          const merged = mergeFeed(current, signedPosts, signedStories);
          return { ...current, posts: merged.posts, stories: merged.stories };
        });
        setSyncError(null);
      } catch (error) {
        if (!cancelled) setSyncError(messageOf(error));
      } finally {
        if (!cancelled) setSyncing(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [remote, partyId, tick, setState]);

  /* The open thread is its own read: replies for one post, not for the page. */
  const openPostId = state.openPostId;
  useEffect(() => {
    if (!remote || !openPostId) return;

    let cancelled = false;
    void (async () => {
      try {
        const rows = await gateway.thread(openPostId);
        const replies = rows.map((row) => commentFromRow(row, {}));
        const urls = await gateway.signedUrls(
          replies.flatMap((reply) => (reply.attachment?.mediaPath ? [reply.attachment.mediaPath] : [])),
        );
        if (cancelled) return;

        const signed = rows.map((row) => commentFromRow(row, urls));
        setState((current) => ({
          ...current,
          comments: { ...current.comments, [openPostId]: signed },
        }));
      } catch (error) {
        if (!cancelled) setSyncError(messageOf(error));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [remote, openPostId, tick, setState]);

  /*
   * Being offline is a state this feature is built around, not an error: the post
   * goes to the phone and is marked as waiting. Coming back online drains the
   * queue, so every "Waiting to send" row stops waiting at the same moment.
   */
  useEffect(() => {
    if (online) setState((current) => flushPending(current));
  }, [online, setState]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  /**
   * Run one write against the server, then re-read what everyone can see.
   *
   * A failure is reported, never swallowed, and never rolls back what is already
   * on the phone: the local document is the farmer's, and a server that refused a
   * write is not a reason to take their words off the screen.
   */
  const send = useMemo(
    () =>
      (task: () => Promise<unknown>): void => {
        if (!remote) return;
        void task()
          .then(() => {
            setSyncError(null);
            setTick((value) => value + 1);
          })
          .catch((error) => setSyncError(messageOf(error)));
      },
    [remote],
  );

  /** Drop a local optimistic row once the server owns it. */
  const forget = (id: string, kind: 'post' | 'comment', postId?: string) => {
    setState((current) => {
      if (kind === 'post') {
        return { ...current, posts: current.posts.filter((post) => post.id !== id) };
      }
      if (!postId) return current;
      return {
        ...current,
        comments: {
          ...current.comments,
          [postId]: (current.comments[postId] ?? []).filter((comment) => comment.id !== id),
        },
      };
    });
  };

  const latest = useRef(state);
  latest.current = state;

  const value = useMemo<CommunityValue>(
    () => ({
      status:
        document.status === 'error'
          ? 'error'
          : document.status === 'loading'
            ? 'loading'
            : 'ready',
      retry: document.reload,
      online,
      now,
      syncing,
      syncError,
      refresh,
      posts: visiblePosts(state),
      hidden: hiddenByBlock(state),
      blocked: state.blocked,
      stories: visibleStories(state, now),
      filter: state.filter,
      setFilter: (filter) => setState((current) => ({ ...current, filter })),
      openPost: postById(state, state.openPostId),
      openComments: state.openPostId ? (state.comments[state.openPostId] ?? []) : [],
      rows: state.openPostId ? threadRows(state.comments[state.openPostId] ?? []) : [],
      /*
       * Opening a thread normally starts with an empty box — but *re*-opening the
       * same one keeps whatever was half-written in it. That is the whole reason the
       * draft is in the store: closing the thread to go and read the mandi rates is
       * not the same as deciding not to answer.
       */
      openThread: (postId) =>
        setState((current) =>
          current.replyDraft.postId === postId
            ? { ...current, openPostId: postId }
            : {
                ...current,
                openPostId: postId,
                replyDraft: { postId, parentId: null, text: '', attachment: null },
              },
        ),
      closeThread: () => setState((current) => ({ ...current, openPostId: null })),
      draft: state.draft,
      replyDraft: state.replyDraft,
      updateDraft: (patch) =>
        setState((current) => ({ ...current, draft: { ...current.draft, ...patch } })),
      updateReply: (patch) =>
        setState((current) => ({ ...current, replyDraft: { ...current.replyDraft, ...patch } })),

      publish: () => {
        const { state: next, result } = addPost(state, Date.now(), online);
        setState(next);
        if (result.ok && remote && partyId) {
          const post = next.posts.find((entry) => entry.id === result.id);
          send(async () => {
            const mediaPath = await pathFor(post?.attachment, partyId);
            await gateway.publish({
              body: post?.body && 'text' in post.body ? post.body.text : state.draft.text.trim(),
              kind: post?.kind ?? state.draft.kind,
              topics: post?.topics ?? state.draft.topics,
              place: post?.place ?? state.draft.place,
              mediaPath,
              idempotencyKey: result.id,
            });
            forget(result.id, 'post');
          });
        }
        return result;
      },

      reply: () => {
        const postId = state.openPostId ?? state.replyDraft.postId;
        if (!postId) return { ok: false, error: 'community.error.empty' };
        const { state: next, result } = addComment(state, postId, Date.now(), online);
        setState(next);
        if (result.ok && remote && partyId) {
          const comment = next.comments[postId]?.find((entry) => entry.id === result.id);
          const parent = comment?.parentId ?? null;
          send(async () => {
            const mediaPath = await pathFor(comment?.attachment, partyId);
            await gateway.respond(
              postId,
              comment?.body && 'text' in comment.body ? comment.body.text : state.replyDraft.text.trim(),
              parent,
              mediaPath,
              result.id,
            );
            forget(result.id, 'comment', postId);
          });
        }
        return result;
      },

      publishStory: () => {
        const { state: next, result } = addStory(state, Date.now());
        setState(next);
        if (result.ok && remote && partyId) {
          const story = next.stories.find((entry) => entry.id === result.id);
          send(async () => {
            const mediaPath = await pathFor(story?.attachment, partyId);
            await gateway.storyPublish(
              story?.body && 'text' in story.body ? story.body.text : state.draft.text.trim(),
              mediaPath,
            );
            setState((current) => ({
              ...current,
              stories: current.stories.filter((entry) => entry.id !== result.id),
            }));
          });
        }
        return result;
      },

      viewingStoryId: state.viewingStoryId,
      openStory: (storyId) => setState((current) => openStoryIn(current, storyId)),
      closeStory: () => setState((current) => closeStoryIn(current)),

      like: (postId) => {
        setState((current) => toggleLike(current, postId));
        const post = latest.current.posts.find((entry) => entry.id === postId);
        if (post?.remoteId) send(() => gateway.like(post.remoteId as string));
      },

      remove: (postId, commentId) => {
        setState((current) => removeEntry(current, postId, commentId));
        const post = latest.current.posts.find((entry) => entry.id === postId);
        if (!commentId) {
          if (post?.remoteId) send(() => gateway.withdrawPost(post.remoteId as string));
          return;
        }
        const comment = (latest.current.comments[postId] ?? []).find(
          (entry) => entry.id === commentId,
        );
        if (comment?.remoteId) send(() => gateway.withdrawReply(comment.remoteId as string));
      },

      report: (postId, commentId, reason) => {
        setState((current) => markReported(current, postId, commentId, reason));
        const post = latest.current.posts.find((entry) => entry.id === postId);
        if (!commentId) {
          if (post?.remoteId) send(() => gateway.report('post', post.remoteId as string, reason));
          return;
        }
        const comment = (latest.current.comments[postId] ?? []).find(
          (entry) => entry.id === commentId,
        );
        if (comment?.remoteId) send(() => gateway.report('reply', comment.remoteId as string, reason));
      },

      block: (author) => {
        setState((current) => blockAuthor(current, author));
        /* A block addresses a party, and the party id arrived with the entry. */
        const target = [...latest.current.posts, ...latest.current.stories].find(
          (entry) => entry.author === author && entry.partyId,
        );
        if (target?.partyId) send(() => gateway.block(target.partyId as string));
      },

      unblock: (author) => {
        setState((current) => unblockAuthor(current, author));
        const target = [...latest.current.posts, ...latest.current.stories].find(
          (entry) => entry.author === author && entry.partyId,
        );
        if (target?.partyId) send(() => gateway.unblock(target.partyId as string));
      },

      seeStory: (storyId) => {
        setState((current) => seeStoryFor(current, storyId));
        const story = latest.current.stories.find((entry) => entry.id === storyId);
        if (story?.remoteId) send(() => gateway.storySeen(story.remoteId as string));
      },

      replyCount: (postId) => replyCountFor(state, postId),
      topAnswer: (postId) => topAnswerFor(state, postId),
      expertAnswered: (postId) => expertAnsweredFor(state, postId),
      commenters: (postId) => commenters(state, postId),
      hasPending: hasPending(state),
    }),
    [
      state,
      document.status,
      document.reload,
      online,
      now,
      syncing,
      syncError,
      refresh,
      remote,
      partyId,
      send,
      setState,
    ],
  );

  return <CommunityContext.Provider value={value}>{children}</CommunityContext.Provider>;
}

export function useCommunity() {
  const context = useContext(CommunityContext);
  if (!context) {
    throw new Error('useCommunity must be used inside a CommunityProvider');
  }
  return context;
}

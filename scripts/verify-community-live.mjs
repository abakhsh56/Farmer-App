#!/usr/bin/env node
/**
 * Two farmers, one feed — checked against the local stack, or an environment.
 *
 * This is the check the SQL probe cannot make: it goes over HTTP with two real
 * access tokens, through the same endpoints `supabase-js` uses, and asserts what
 * each phone is allowed to see. It follows the same two rules as
 * `verify-environments.mjs`:
 *
 *   · every row it creates is removed by id in the same run — with the service
 *     key where that is available, and through the author's own withdraw calls
 *     where it is not;
 *   · it names its target, so it cannot reach an environment by accident.
 *
 * Usage:
 *   node scripts/verify-community-live.mjs                 # the local stack
 *   node scripts/verify-community-live.mjs --staging       # the staging project
 *   node scripts/verify-community-live.mjs --production    # the live project
 *
 * Running it against an environment publishes one post, one reply and one story
 * as that environment's two test farmers, then withdraws them. A story has no
 * withdraw call: it is left to expire the way a farmer's story does.
 */

import { execFileSync } from 'node:child_process';
import { backendFor } from '../src/services/appEnvironments.ts';

const failures = [];
const results = [];

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

function status() {
  /* `shell` because `npx` is `npx.cmd` on Windows, and execFile cannot run it. */
  const raw = execFileSync('npx --yes supabase@2 status -o json', {
    encoding: 'utf8',
    shell: true,
  });
  return JSON.parse(raw);
}

/** Service-role key for a hosted project, when this machine is signed in to it. */
function serviceKeyFor(ref) {
  try {
    const raw = execFileSync(`npx --yes supabase@2 projects api-keys --project-ref ${ref} -o json`, {
      encoding: 'utf8',
      shell: true,
    });
    const list = JSON.parse(raw.slice(raw.indexOf('[')));
    return list.find((entry) => entry.name === 'service_role')?.api_key ?? null;
  } catch {
    return null;
  }
}

const target = (process.argv.slice(2).find((value) => value.startsWith('--')) ?? '--dev').slice(2);
if (!['dev', 'staging', 'production'].includes(target)) {
  console.error(`unknown target "${target}": use --dev, --staging or --production`);
  process.exit(1);
}

let API;
let ANON;
let SERVICE = null;

if (target === 'dev') {
  const env = status();
  API = env.API_URL;
  ANON = env.ANON_KEY;
  SERVICE = env.SERVICE_ROLE_KEY;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(API)) {
    console.error(`refusing to run against ${API}: --dev means the local stack`);
    process.exit(1);
  }
} else {
  /* The same table the build reads, so this cannot pass against a project the
     app would not actually use. */
  const backend = backendFor(target);
  if (!backend) {
    console.error(`no ${target} backend is configured in src/services/appEnvironments.ts`);
    process.exit(1);
  }
  API = backend.url;
  ANON = backend.key;
  SERVICE = serviceKeyFor(new URL(API).hostname.split('.')[0]);
}

async function call(path, { method = 'GET', body, token = ANON, headers = {} } = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      apikey: token === SERVICE ? SERVICE : ANON,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { ok: response.ok, status: response.status, body: parsed };
}

async function rpc(fn, args, token) {
  const response = await call(`/rest/v1/rpc/${fn}`, { method: 'POST', body: args, token });
  if (!response.ok) {
    throw new Error(`${fn} failed (${response.status}): ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

/** Signs one farmer in with the stack's fixed test code, as the app does. */
async function signIn(phone, code) {
  /* A hosted project only accepts a code it has just issued; the local stack's
     test codes verify without asking. */
  if (target !== 'dev') {
    const requested = await call('/auth/v1/otp', { method: 'POST', body: { phone, create_user: true } });
    if (!requested.ok) throw new Error(`otp failed for ${phone}: ${JSON.stringify(requested.body)}`);
  }
  const verified = await call('/auth/v1/verify', {
    method: 'POST',
    body: { phone, token: code, type: 'sms' },
  });
  if (!verified.ok || !verified.body?.access_token) {
    throw new Error(`sign-in failed for ${phone}: ${JSON.stringify(verified.body)}`);
  }
  const token = verified.body.access_token;
  await rpc('ensure_party', {}, token);
  const me = await call('/rest/v1/parties?select=id,display_name&limit=1', { token });
  const party = me.body?.[0];
  if (!party?.id) throw new Error(`no party for ${phone}`);
  return { phone, token, partyId: party.id, name: party.display_name };
}

const created = { posts: [], replies: [], stories: [] };

/** A 1×1 PNG, so the upload path is exercised with real bytes. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function main() {
  const a = await signIn('923001234567', '123456');
  const b = await signIn('923001111111', '111111');

  /* ── A uploads a photo into their own folder and posts with it ─────────── */
  const path = `${a.partyId}/${Date.now()}.png`;
  const upload = await fetch(`${API}/storage/v1/object/community/${path}`, {
    method: 'POST',
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${a.token}`,
      'Content-Type': 'image/png',
    },
    body: PNG,
  });
  check('A can upload into their own folder', upload.ok, `status ${upload.status}`);

  const postId = await rpc(
    'community_publish',
    {
      p_board_code: 'crops',
      p_body: 'Probe: kapas ki patti peeli ho rahi hai',
      p_kind: 'question',
      p_topics: ['cotton', 'pest'],
      p_crop_code: null,
      p_area_label: 'wazirabad',
      p_language: 'ur',
      p_media_path: path,
      p_idempotency_key: `probe-${Date.now()}`,
    },
    a.token,
  );
  created.posts.push(postId);
  check('A can publish a post', Boolean(postId));

  /* ── B sees it, with A's name, the photo, and not as their own ─────────── */
  const bFeed = await rpc('community_feed_page', { p_board: null, p_limit: 30, p_before: null }, b.token);
  const seenByB = bFeed.find((row) => row.post_id === postId);
  check('B sees A\'s post', Boolean(seenByB));
  check('the post is not B\'s', seenByB?.is_mine === false);
  check('the author is a real name, not "Farmer"', Boolean(seenByB?.author_name && seenByB.author_name !== 'Farmer'), seenByB?.author_name);
  check('the photo path came with it', seenByB?.media_path === path);

  /* ── B can read the picture, through a signed URL ──────────────────────── */
  const signed = await call(`/storage/v1/object/sign/community/${path}`, {
    method: 'POST',
    body: { expiresIn: 600 },
    token: b.token,
  });
  const signedPath = signed.body?.signedURL ? signed.body.signedURL : null;
  check('B can sign A\'s picture', Boolean(signedPath));
  if (signedPath) {
    const image = await fetch(`${API}/storage/v1${signedPath}`, {
      headers: { apikey: ANON, Authorization: `Bearer ${b.token}` },
    });
    check('the signed picture downloads', image.ok, `status ${image.status}`);
  }

  /* ── B likes it and answers it ─────────────────────────────────────────── */
  const liked = await rpc('community_like', { p_post_id: postId, p_reply_id: null }, b.token);
  check('B\'s like lands', liked?.[0]?.liked === true && liked?.[0]?.likes === 1, JSON.stringify(liked));

  const replyId = await rpc(
    'community_respond',
    {
      p_post_id: postId,
      p_body: 'Probe: do din baad spray karein',
      p_parent_id: null,
      p_media_path: null,
      p_idempotency_key: `probe-reply-${Date.now()}`,
    },
    b.token,
  );
  created.replies.push(replyId);

  const thread = await rpc('community_thread_for', { p_post_id: postId }, a.token);
  check('A sees B\'s reply in the thread', thread.some((row) => row.reply_id === replyId));
  check('the reply is B\'s, not A\'s', thread.find((row) => row.reply_id === replyId)?.is_mine === false);

  const aFeed = await rpc('community_feed_page', { p_board: null, p_limit: 30, p_before: null }, a.token);
  const seenByA = aFeed.find((row) => row.post_id === postId);
  check('A sees B\'s like on their own post', seenByA?.reaction_count === 1 && seenByA?.liked_by_me === false);

  /* ── B cannot take A's words away ──────────────────────────────────────── */
  const theft = await call(`/rest/v1/rpc/community_withdraw_post`, {
    method: 'POST',
    body: { p_post_id: postId },
    token: b.token,
  });
  check('B cannot delete A\'s post', !theft.ok, `status ${theft.status}`);

  /* ── a report is a case, not a deletion ────────────────────────────────── */
  const caseId = await rpc(
    'community_report_target',
    { p_target_type: 'post', p_target_id: postId, p_reason_code: 'falseAdvice', p_note: 'probe' },
    b.token,
  );
  check('a report opens a moderation case', Boolean(caseId));
  const afterReport = await rpc('community_feed_page', { p_board: null, p_limit: 30, p_before: null }, a.token);
  check('the report did not hide the post', afterReport.some((row) => row.post_id === postId));

  /* ── a block removes that author from the reader's feed ────────────────── */
  await rpc('community_block_party', { p_party_id: a.partyId }, b.token);
  const blockedFeed = await rpc('community_feed_page', { p_board: null, p_limit: 30, p_before: null }, b.token);
  check('a block hides A from B', !blockedFeed.some((row) => row.post_id === postId));
  await rpc('community_unblock_party', { p_party_id: a.partyId }, b.token);
  const unblocked = await rpc('community_feed_page', { p_board: null, p_limit: 30, p_before: null }, b.token);
  check('unblocking brings it back', unblocked.some((row) => row.post_id === postId));

  /* ── stories: read is read, and it is per viewer ───────────────────────── */
  const storyId = await rpc(
    'community_story_publish',
    { p_caption: 'Probe story', p_media_path: null, p_crop_code: null },
    a.token,
  );
  created.stories.push(storyId);

  const bStories = await rpc('community_story_feed', {}, b.token);
  const seenStory = bStories.find((row) => row.story_id === storyId);
  check('B sees A\'s story as unseen', seenStory?.seen === false && seenStory?.is_mine === false);

  await rpc('community_story_seen', { p_story_id: storyId }, b.token);
  const bStoriesAfter = await rpc('community_story_feed', {}, b.token);
  const aStoriesAfter = await rpc('community_story_feed', {}, a.token);
  check('reading it marks it seen for B', bStoriesAfter.find((row) => row.story_id === storyId)?.seen === true);
  check('B\'s read does not mark it seen for A', aStoriesAfter.find((row) => row.story_id === storyId)?.seen === false);

  /* ── A can take their own words down ─────────────────────────────────── */
  let withdrawError = '';
  try {
    await rpc('community_withdraw_post', { p_post_id: postId }, a.token);
  } catch (error) {
    withdrawError = error.message.slice(0, 160);
  }
  check('A can withdraw their own post', !withdrawError, withdrawError);
  const afterWithdraw = await rpc('community_feed_page', { p_board: null, p_limit: 30, p_before: null }, b.token);
  check('a withdrawn post leaves the feed', !afterWithdraw.some((row) => row.post_id === postId));

  /* ── anonymous callers are refused ─────────────────────────────────────── */
  const anon = await call('/rest/v1/rpc/community_publish', {
    method: 'POST',
    body: {
      p_board_code: 'crops',
      p_body: 'anon probe',
      p_kind: 'question',
      p_topics: [],
      p_crop_code: null,
      p_area_label: null,
      p_language: 'ur',
      p_media_path: null,
      p_idempotency_key: null,
    },
  });
  check('an anonymous caller cannot publish', !anon.ok, `status ${anon.status}`);

  return { a, b, path };
}

async function cleanup(context) {
  if (!context) return;
  const { path, a, b } = context;

  /*
   * An environment reached over the management API has a service key; one where
   * that key is not available is cleaned through the author's own calls, so the
   * same rule still holds — the run removes what it created, by id, and nothing
   * else.
   */
  if (!SERVICE) {
    for (const id of created.replies) {
      await rpc('community_withdraw_reply', { p_reply_id: id }, b.token).catch(() => {});
    }
    for (const id of created.posts) {
      await rpc('community_withdraw_post', { p_post_id: id }, a.token).catch(() => {});
    }
    if (path) {
      await call(`/storage/v1/object/community/${path}`, { method: 'DELETE', token: a.token });
    }
    if (created.stories.length > 0) {
      console.log(`note: ${created.stories.length} probe story left to expire (no withdraw call for stories)`);
    }
    return;
  }

  /* Every row, by id, and only rows this run created. */
  for (const id of created.replies) {
    await call(`/rest/v1/community_reactions?reply_id=eq.${id}`, { method: 'DELETE', token: SERVICE });
    await call(`/rest/v1/community_replies?id=eq.${id}`, { method: 'DELETE', token: SERVICE });
  }
  for (const id of created.posts) {
    await call(`/rest/v1/community_reactions?post_id=eq.${id}`, { method: 'DELETE', token: SERVICE });
    await call(`/rest/v1/community_replies?post_id=eq.${id}`, { method: 'DELETE', token: SERVICE });
    await call(`/rest/v1/community_reports?target_id=eq.${id}`, { method: 'DELETE', token: SERVICE });
    await call(`/rest/v1/moderation_cases?target_id=eq.${id}`, { method: 'DELETE', token: SERVICE });
    await call(`/rest/v1/community_posts?id=eq.${id}`, { method: 'DELETE', token: SERVICE });
  }
  for (const id of created.stories) {
    await call(`/rest/v1/community_story_views?story_id=eq.${id}`, { method: 'DELETE', token: SERVICE });
    await call(`/rest/v1/community_stories?id=eq.${id}`, { method: 'DELETE', token: SERVICE });
  }
  if (path) {
    await call(`/storage/v1/object/community/${path}`, { method: 'DELETE', token: SERVICE });
  }
}

let context = null;
try {
  context = await main();
} catch (error) {
  failures.push(`probe crashed: ${error.message}`);
} finally {
  await cleanup(context);
}

for (const result of results) {
  console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}${result.detail ? ` (${result.detail})` : ''}`);
}

console.log(`\n${results.length - failures.length}/${results.length} checks passed`);

if (failures.length > 0) {
  console.error('\nFailures:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

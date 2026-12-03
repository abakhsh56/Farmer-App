-- Farmer App · migration 0032 · community goes live
--
-- The community schema has been complete since migration 0008 and has never been
-- used. Everything the app shows is a per-farmer document in `client_documents`
-- seeded with fictional neighbours: two phones never saw each other's posts, and
-- on both staging and production `community_posts` held zero rows while
-- `client_documents` held one private copy per farmer.
--
-- This migration is the server half of connecting it. It does three things.
--
-- 1. **Closes an impersonation hole before anything can use it.** These functions
--    are SECURITY DEFINER, owned by `postgres`, and the project's default ACL
--    grants EXECUTE on every new public function to `anon` and `authenticated`.
--    `relforcerowsecurity` is false, so the owner bypasses RLS inside them. The
--    original `community_create_post(p_author_id, …)` and
--    `community_delete_own_post(p_post_id, p_actor)` therefore let any caller act
--    as any farmer by passing that farmer's uuid. Migration 0013's comment says
--    RLS enforces identity; inside a SECURITY DEFINER function it does not.
--    Every entry point below derives the actor from `current_party_id()` and
--    ignores anything the caller says about who they are, and anon is revoked.
--
-- 2. **Adds the write paths the client needs** — publish, respond, like, story,
--    seen, block, report, withdraw — all of them one row and one rule.
--
-- 3. **Adds what the feed must return** that the 0008 feed could not: the real
--    author's name, whether they are a verified expert, a stable colour index, the
--    media object path, and whether this farmer has liked it.
--
-- Media is uploaded by the client to the private `community` bucket under a
-- folder named after the farmer's party id, and displayed through short-lived
-- signed URLs. The bucket stays private; the policies below are what let a
-- farmer write only into their own folder while every reader can still see the
-- picture on a post in a public feed.

-- ---------------------------------------------------------------------------
-- 1. Columns the UI already has a shape for
-- ---------------------------------------------------------------------------

alter table public.community_posts
  add column if not exists kind       text not null default 'question',
  add column if not exists topics     text[] not null default '{}',
  add column if not exists media_path text;

alter table public.community_replies
  add column if not exists media_path text;

alter table public.community_stories
  add column if not exists media_path text;

alter table public.community_posts drop constraint if exists community_posts_kind_check;
alter table public.community_posts
  add constraint community_posts_kind_check check (kind in ('question', 'update'));

comment on column public.community_posts.kind is
  'question or update: the two things the composer can produce. A column rather than a guess from the title, because the feed filters on it.';
comment on column public.community_posts.topics is
  'Topic ids the author chose (cotton, wheat, pest, water, market). An array because a post can be about more than one, and the feed filters on "contains".';
comment on column public.community_posts.media_path is
  'Object path inside the private `community` bucket, not a URL. URLs expire; a path does not.';

-- ---------------------------------------------------------------------------
-- 2. The three functions that trusted a caller-supplied actor
-- ---------------------------------------------------------------------------
--
-- Signatures are kept so nothing that already knows them breaks, but the actor
-- parameter is now ignored: identity comes from the session. `p_author_id` is
-- left in place, unused and documented, rather than silently doing something a
-- reader would not expect.

create or replace function public.community_create_post(
  p_author_id       uuid,
  p_board_code      text,
  p_title           text,
  p_body            text,
  p_crop_code       text default null,
  p_area_label      text default null,
  p_language        text default 'ur',
  p_idempotency_key text default null
)
returns public.community_posts
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_post public.community_posts;
  v_id   uuid := public.current_party_id();
  v_name text;
begin
  -- The caller's `p_author_id` is deliberately not consulted.
  if v_id is null then
    raise exception 'Posting requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select display_name into v_name from public.parties where id = v_id;

  insert into public.community_posts (
    board_code, author_id, author_name, title, body, crop_code, area_label, language, idempotency_key
  ) values (
    p_board_code, v_id, coalesce(v_name, 'Farmer'), p_title, p_body, p_crop_code, p_area_label, p_language, p_idempotency_key
  )
  returning * into v_post;

  return v_post;
exception
  when unique_violation then
    select * into v_post
      from public.community_posts
     where author_id = v_id and idempotency_key = p_idempotency_key;
    if found then
      return v_post;
    end if;
    raise;
end;
$$;

create or replace function public.community_create_reply(
  p_author_id       uuid,
  p_post_id         uuid,
  p_body            text,
  p_parent_id       uuid default null,
  p_idempotency_key text default null
)
returns public.community_replies
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reply public.community_replies;
  v_id    uuid := public.current_party_id();
  v_name  text;
  v_post  public.community_posts;
begin
  if v_id is null then
    raise exception 'Replying requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select * into v_post from public.community_posts where id = p_post_id;
  if not found then
    raise exception 'Post % not found.', p_post_id using errcode = 'no_data_found';
  end if;

  if v_post.hidden_at is not null then
    raise exception 'This post has been hidden and is closed to replies.' using errcode = 'check_violation';
  end if;

  select display_name into v_name from public.parties where id = v_id;

  insert into public.community_replies (post_id, parent_id, author_id, author_name, body, idempotency_key)
  values (p_post_id, p_parent_id, v_id, coalesce(v_name, 'Farmer'), p_body, p_idempotency_key)
  returning * into v_reply;

  return v_reply;
exception
  when unique_violation then
    select * into v_reply
      from public.community_replies
     where author_id = v_id and idempotency_key = p_idempotency_key;
    if found then
      return v_reply;
    end if;
    raise;
end;
$$;

create or replace function public.community_delete_own_post(p_post_id uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_post public.community_posts;
  v_id   uuid := public.current_party_id();
begin
  if v_id is null then
    raise exception 'Deleting requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select * into v_post from public.community_posts where id = p_post_id for update;
  if not found then
    raise exception 'Post % not found.', p_post_id using errcode = 'no_data_found';
  end if;

  -- `p_actor` is ignored; only the session decides who is deleting.
  if v_post.author_id is distinct from v_id then
    raise exception 'You can only delete your own post.' using errcode = 'insufficient_privilege';
  end if;

  update public.community_posts
     set deleted_at = now(), deleted_by = v_id, body = '', title = null
   where id = p_post_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The feed, for a real reader
-- ---------------------------------------------------------------------------

/**
 * One page of the feed, as this farmer sees it.
 *
 * `author_tint` is a stable 0–5 index derived from the author's id so the client
 * can colour an avatar without storing a colour per farmer. `liked_by_me` is
 * resolved here rather than by a second query per post — a feed of thirty posts
 * must not be thirty round trips on a two-bar connection.
 */
create or replace function public.community_feed_page(
  p_board  text default null,
  p_limit  integer default 30,
  p_before timestamptz default null
)
returns table (
  post_id        uuid,
  board_code     text,
  kind           text,
  body           text,
  topics         text[],
  crop_code      text,
  area_label     text,
  media_path     text,
  author_id      uuid,
  author_name    text,
  author_expert  boolean,
  author_tint    integer,
  reply_count    integer,
  reaction_count integer,
  liked_by_me    boolean,
  is_mine        boolean,
  created_at     timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p.id,
    p.board_code,
    p.kind,
    p.body,
    p.topics,
    p.crop_code,
    p.area_label,
    p.media_path,
    p.author_id,
    p.author_name,
    exists (
      select 1 from public.expert_verifications ev
       where ev.party_id = p.author_id and ev.status = 'verified'
    ),
    (abs(hashtext(coalesce(p.author_id::text, 'guest'))) % 6),
    p.reply_count,
    p.reaction_count,
    exists (
      select 1 from public.community_reactions r
       where r.post_id = p.id
         and r.kind = 'helpful'
         and r.party_id = public.current_party_id()
    ),
    (p.author_id is not null and p.author_id = public.current_party_id()),
    p.created_at
  from public.community_posts p
  where p.deleted_at is null
    and p.hidden_at is null
    and (p_board is null or p.board_code = p_board)
    and (p_before is null or p.created_at < p_before)
    and not exists (
      select 1 from public.community_blocks b
       where b.blocker_id = public.current_party_id()
         and b.blocked_id = p.author_id
    )
  order by p.created_at desc
  limit greatest(1, least(p_limit, 50));
$$;

comment on function public.community_feed_page(text, integer, timestamptz) is
  'The feed a farmer opens. Blocks are applied here, so a blocked author is gone from every client without each one remembering to filter.';

/** The replies under one post, in the order they were written. */
create or replace function public.community_thread_for(p_post_id uuid)
returns table (
  reply_id       uuid,
  parent_id      uuid,
  body           text,
  media_path     text,
  author_id      uuid,
  author_name    text,
  author_expert  boolean,
  author_tint    integer,
  reaction_count integer,
  liked_by_me    boolean,
  is_mine        boolean,
  removed        boolean,
  created_at     timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    r.id,
    r.parent_id,
    case when r.deleted_at is null then r.body else '' end,
    case when r.deleted_at is null then r.media_path else null end,
    r.author_id,
    r.author_name,
    exists (
      select 1 from public.expert_verifications ev
       where ev.party_id = r.author_id and ev.status = 'verified'
    ),
    (abs(hashtext(coalesce(r.author_id::text, 'guest'))) % 6),
    r.reaction_count,
    exists (
      select 1 from public.community_reactions x
       where x.reply_id = r.id
         and x.kind = 'helpful'
         and x.party_id = public.current_party_id()
    ),
    (r.author_id is not null and r.author_id = public.current_party_id()),
    (r.deleted_at is not null),
    r.created_at
  from public.community_replies r
  where r.post_id = p_post_id
    and r.hidden_at is null
  order by r.created_at asc;
$$;

-- ---------------------------------------------------------------------------
-- 4. Writing, always as the session's farmer
-- ---------------------------------------------------------------------------

create or replace function public.community_publish(
  p_board_code      text,
  p_body            text,
  p_kind            text default 'question',
  p_topics          text[] default '{}',
  p_crop_code       text default null,
  p_area_label      text default null,
  p_language        text default 'ur',
  p_media_path      text default null,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id   uuid := public.current_party_id();
  v_name text;
  v_post uuid;
begin
  if v_id is null then
    raise exception 'Posting requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  if p_kind not in ('question', 'update') then
    raise exception 'A post is a question or an update, not %.', p_kind using errcode = 'check_violation';
  end if;

  if not exists (select 1 from public.community_boards where code = p_board_code and is_active) then
    raise exception 'Board % is not open.', p_board_code using errcode = 'check_violation';
  end if;

  select display_name into v_name from public.parties where id = v_id;

  insert into public.community_posts (
    board_code, author_id, author_name, body, kind, topics, crop_code, area_label, language, media_path, idempotency_key
  ) values (
    p_board_code, v_id, coalesce(v_name, 'Farmer'), p_body, p_kind, coalesce(p_topics, '{}'),
    p_crop_code, p_area_label, p_language, p_media_path, p_idempotency_key
  )
  returning id into v_post;

  return v_post;
exception
  when unique_violation then
    -- The offline queue replaying a post it already sent.
    select id into v_post
      from public.community_posts
     where author_id = v_id and idempotency_key = p_idempotency_key;
    if v_post is not null then
      return v_post;
    end if;
    raise;
end;
$$;

create or replace function public.community_respond(
  p_post_id         uuid,
  p_body            text,
  p_parent_id       uuid default null,
  p_media_path      text default null,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id    uuid := public.current_party_id();
  v_name  text;
  v_reply uuid;
  v_post  public.community_posts;
begin
  if v_id is null then
    raise exception 'Replying requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select * into v_post from public.community_posts where id = p_post_id;
  if not found then
    raise exception 'Post % not found.', p_post_id using errcode = 'no_data_found';
  end if;
  if v_post.hidden_at is not null then
    raise exception 'This post has been hidden and is closed to replies.' using errcode = 'check_violation';
  end if;

  select display_name into v_name from public.parties where id = v_id;

  insert into public.community_replies (post_id, parent_id, author_id, author_name, body, media_path, idempotency_key)
  values (p_post_id, p_parent_id, v_id, coalesce(v_name, 'Farmer'), p_body, p_media_path, p_idempotency_key)
  returning id into v_reply;

  return v_reply;
exception
  when unique_violation then
    select id into v_reply
      from public.community_replies
     where author_id = v_id and idempotency_key = p_idempotency_key;
    if v_reply is not null then
      return v_reply;
    end if;
    raise;
end;
$$;

/**
 * One tap on a heart. Exactly one target, and the row is toggled — a farmer who
 * taps twice has not liked it twice, which the unique indexes already say.
 */
create or replace function public.community_like(
  p_post_id  uuid default null,
  p_reply_id uuid default null
)
returns table (liked boolean, likes integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id     uuid := public.current_party_id();
  v_remove boolean;
  v_count  integer;
begin
  if v_id is null then
    raise exception 'Liking requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  if (p_post_id is null) = (p_reply_id is null) then
    raise exception 'Like a post or a reply, exactly one.' using errcode = 'check_violation';
  end if;

  if p_post_id is not null then
    select exists (
      select 1 from public.community_reactions
       where party_id = v_id and post_id = p_post_id and kind = 'helpful'
    ) into v_remove;

    if v_remove then
      delete from public.community_reactions
       where party_id = v_id and post_id = p_post_id and kind = 'helpful';
    else
      insert into public.community_reactions (party_id, post_id, kind)
      values (v_id, p_post_id, 'helpful');
    end if;

    update public.community_posts p
       set reaction_count = (
         select count(*) from public.community_reactions r
          where r.post_id = p_post_id and r.kind = 'helpful'
       )
     where p.id = p_post_id
    returning p.reaction_count into v_count;

    return query select (not v_remove), coalesce(v_count, 0);
    return;
  end if;

  select exists (
    select 1 from public.community_reactions
     where party_id = v_id and reply_id = p_reply_id and kind = 'helpful'
  ) into v_remove;

  if v_remove then
    delete from public.community_reactions
     where party_id = v_id and reply_id = p_reply_id and kind = 'helpful';
  else
    insert into public.community_reactions (party_id, reply_id, kind)
    values (v_id, p_reply_id, 'helpful');
  end if;

  update public.community_replies r
     set reaction_count = (
       select count(*) from public.community_reactions x
        where x.reply_id = p_reply_id and x.kind = 'helpful'
     )
   where r.id = p_reply_id
  returning r.reaction_count into v_count;

  return query select (not v_remove), coalesce(v_count, 0);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Stories
-- ---------------------------------------------------------------------------

create or replace function public.community_story_publish(
  p_caption    text,
  p_media_path text default null,
  p_crop_code  text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id   uuid := public.current_party_id();
  v_name text;
  v_id_out uuid;
begin
  if v_id is null then
    raise exception 'A story needs an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select display_name into v_name from public.parties where id = v_id;

  insert into public.community_stories (author_id, author_name, caption, media_path, crop_code)
  values (v_id, coalesce(v_name, 'Farmer'), p_caption, p_media_path, p_crop_code)
  returning id into v_id_out;

  return v_id_out;
end;
$$;

/** The stories still alive, newest first, with this farmer's read flag. */
create or replace function public.community_story_feed()
returns table (
  story_id    uuid,
  caption     text,
  media_path  text,
  author_id   uuid,
  author_name text,
  author_tint integer,
  seen        boolean,
  is_mine     boolean,
  expires_at  timestamptz,
  created_at  timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    s.id,
    s.caption,
    s.media_path,
    s.author_id,
    s.author_name,
    (abs(hashtext(coalesce(s.author_id::text, 'guest'))) % 6),
    exists (
      select 1 from public.community_story_views v
       where v.story_id = s.id and v.viewer_id = public.current_party_id()
    ),
    (s.author_id = public.current_party_id()),
    s.expires_at,
    s.created_at
  from public.community_stories s
  where s.expires_at > now()
  order by s.created_at desc
  limit 40;
$$;

create or replace function public.community_story_seen(p_story_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := public.current_party_id();
begin
  if v_id is null then
    return;
  end if;

  insert into public.community_story_views (story_id, viewer_id)
  values (p_story_id, v_id)
  on conflict (story_id, viewer_id) do nothing;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Blocks and reports
-- ---------------------------------------------------------------------------

create or replace function public.community_block_party(p_party_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := public.current_party_id();
begin
  if v_id is null then
    raise exception 'Blocking requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;
  if p_party_id = v_id then
    raise exception 'You cannot block yourself.' using errcode = 'check_violation';
  end if;

  insert into public.community_blocks (blocker_id, blocked_id)
  values (v_id, p_party_id)
  on conflict (blocker_id, blocked_id) do nothing;
end;
$$;

create or replace function public.community_unblock_party(p_party_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.community_blocks
   where blocker_id = public.current_party_id()
     and blocked_id = p_party_id;
end;
$$;

create or replace function public.community_blocked()
returns table (party_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select b.blocked_id from public.community_blocks b
   where b.blocker_id = public.current_party_id();
$$;

/**
 * A report from the app's own vocabulary into the moderation vocabulary.
 *
 * The five reasons the farmer is offered are not the seven the moderator triages
 * with, and the mapping belongs on the server so a client cannot invent a reason
 * the queue does not know how to sort.
 */
create or replace function public.community_report_target(
  p_target_type public.moderation_target,
  p_target_id   uuid,
  p_reason_code text,
  p_note        text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id     uuid := public.current_party_id();
  v_reason text;
  v_case   public.moderation_cases;
begin
  if v_id is null then
    raise exception 'Reporting requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  v_reason := case p_reason_code
    when 'falseAdvice' then 'unsafe_advice'
    when 'offTopic'    then 'off_topic'
    when 'spam'        then 'spam'
    when 'abuse'       then 'abuse'
    else 'other'
  end;

  select * into v_case
    from public.community_report_content(v_id, p_target_type, p_target_id, v_reason, p_note);

  return v_case.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Withdrawing your own words
-- ---------------------------------------------------------------------------

create or replace function public.community_withdraw_post(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id   uuid := public.current_party_id();
  v_post public.community_posts;
begin
  if v_id is null then
    raise exception 'Deleting requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select * into v_post from public.community_posts where id = p_post_id for update;
  if not found then
    raise exception 'Post % not found.', p_post_id using errcode = 'no_data_found';
  end if;
  if v_post.author_id is distinct from v_id then
    raise exception 'You can only delete your own post.' using errcode = 'insufficient_privilege';
  end if;

  -- Soft, so the answers written to it stay readable.
  update public.community_posts
     set deleted_at = now(), deleted_by = v_id, body = '', title = null
   where id = p_post_id;
end;
$$;

create or replace function public.community_withdraw_reply(p_reply_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id    uuid := public.current_party_id();
  v_reply public.community_replies;
begin
  if v_id is null then
    raise exception 'Deleting requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  select * into v_reply from public.community_replies where id = p_reply_id for update;
  if not found then
    raise exception 'Reply % not found.', p_reply_id using errcode = 'no_data_found';
  end if;
  if v_reply.author_id is distinct from v_id then
    raise exception 'You can only delete your own reply.' using errcode = 'insufficient_privilege';
  end if;

  update public.community_replies
     set deleted_at = now(), deleted_by = v_id, body = ''
   where id = p_reply_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Grants: signed-in farmers only
-- ---------------------------------------------------------------------------
--
-- The project's default ACL hands EXECUTE to anon on every new function, so each
-- revoke here is load-bearing rather than tidy.

revoke execute on function public.community_feed(uuid, text, integer, timestamptz) from anon, public;
revoke execute on function public.community_create_post(uuid, text, text, text, text, text, text, text) from anon, public;
revoke execute on function public.community_create_reply(uuid, uuid, text, uuid, text) from anon, public;
revoke execute on function public.community_delete_own_post(uuid, uuid) from anon, public;
revoke execute on function public.community_report_content(uuid, public.moderation_target, uuid, text, text) from anon, public;
revoke execute on function public.moderate_apply(uuid, public.moderation_outcome, text, uuid, timestamptz) from anon, public;

revoke execute on function public.community_feed_page(text, integer, timestamptz) from anon, public;
revoke execute on function public.community_thread_for(uuid) from anon, public;
revoke execute on function public.community_publish(text, text, text, text[], text, text, text, text, text) from anon, public;
revoke execute on function public.community_respond(uuid, text, uuid, text, text) from anon, public;
revoke execute on function public.community_like(uuid, uuid) from anon, public;
revoke execute on function public.community_story_publish(text, text, text) from anon, public;
revoke execute on function public.community_story_feed() from anon, public;
revoke execute on function public.community_story_seen(uuid) from anon, public;
revoke execute on function public.community_block_party(uuid) from anon, public;
revoke execute on function public.community_unblock_party(uuid) from anon, public;
revoke execute on function public.community_blocked() from anon, public;
revoke execute on function public.community_report_target(public.moderation_target, uuid, text, text) from anon, public;
revoke execute on function public.community_withdraw_post(uuid) from anon, public;
revoke execute on function public.community_withdraw_reply(uuid) from anon, public;

grant execute on function public.community_feed_page(text, integer, timestamptz) to authenticated;
grant execute on function public.community_thread_for(uuid) to authenticated;
grant execute on function public.community_publish(text, text, text, text[], text, text, text, text, text) to authenticated;
grant execute on function public.community_respond(uuid, text, uuid, text, text) to authenticated;
grant execute on function public.community_like(uuid, uuid) to authenticated;
grant execute on function public.community_story_publish(text, text, text) to authenticated;
grant execute on function public.community_story_feed() to authenticated;
grant execute on function public.community_story_seen(uuid) to authenticated;
grant execute on function public.community_block_party(uuid) to authenticated;
grant execute on function public.community_unblock_party(uuid) to authenticated;
grant execute on function public.community_blocked() to authenticated;
grant execute on function public.community_report_target(public.moderation_target, uuid, text, text) to authenticated;
grant execute on function public.community_withdraw_post(uuid) to authenticated;
grant execute on function public.community_withdraw_reply(uuid) to authenticated;

-- The pre-existing entry points keep working for signed-in farmers.
grant execute on function public.community_create_post(uuid, text, text, text, text, text, text, text) to authenticated;
grant execute on function public.community_create_reply(uuid, uuid, text, uuid, text) to authenticated;
grant execute on function public.community_delete_own_post(uuid, uuid) to authenticated;
grant execute on function public.community_report_content(uuid, public.moderation_target, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. Media: write into your own folder, read what is on a post
-- ---------------------------------------------------------------------------
--
-- The `community` bucket is private (migration 0012), so a path is not a URL and
-- there is nothing in the `storage` schema that can sign one from SQL. The client
-- uploads to `community/<party id>/<file>` and signs what the feed gives it. The
-- policies below are what make the folder mean something: an insert must be inside
-- the caller's own party id, while a read is open because the picture on a feed
-- post is public content by design.

create policy community_media_read on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'community');

create policy community_media_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'community'
    and (storage.foldername(name))[1] = public.current_party_id()::text
  );

create policy community_media_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'community'
    and (storage.foldername(name))[1] = public.current_party_id()::text
  );

comment on policy community_media_read on storage.objects is
  'A community picture is public the moment it is attached to a public post: the read is open, the write is folder-scoped.';

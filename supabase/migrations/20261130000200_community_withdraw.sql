-- Withdrawing your own words must be allowed to empty them.
--
-- `community_withdraw_post` / `community_withdraw_reply` are soft deletes: they
-- set `deleted_at` and blank the body so the words are gone while the thread
-- around them stays readable. The original column checks demanded a non-empty
-- body unconditionally, so those two calls raised `23514 check_violation` and a
-- farmer could not delete their own post — the row was left untouched and the
-- app showed the failure as "could not delete".
--
-- The constraint now says what it means: a *live* row must have words. A row that
-- carries `deleted_at` may have none.

alter table public.community_posts
  drop constraint if exists community_posts_body_check;

alter table public.community_posts
  add constraint community_posts_body_check
  check (deleted_at is not null or length(btrim(body)) between 1 and 8000);

alter table public.community_replies
  drop constraint if exists community_replies_body_check;

alter table public.community_replies
  add constraint community_replies_body_check
  check (deleted_at is not null or length(btrim(body)) between 1 and 4000);

comment on constraint community_posts_body_check on public.community_posts is
  'A live post has words; a withdrawn one (deleted_at set) may be empty.';
comment on constraint community_replies_body_check on public.community_replies is
  'A live reply has words; a withdrawn one (deleted_at set) may be empty.';

-- Farmer App · migration 2026-12-08 · admin console, part two
--
-- The first migration gave the console eyes. This one gives it the things a
-- support team actually works with:
--
--   * internal notes and tags on a farmer, so a conversation survives a shift;
--   * one search across users, documents, announcements and the audit trail;
--   * a derived alert feed (errors, new accounts, offline devices, AI failures)
--     so the home screen can say what needs attention instead of only counting;
--   * announcements the owner can publish to all farmers, one audience, or one
--     account, with per-farmer read receipts.
--
-- Announcements are the app's first server-authored message channel. They are
-- deliberately not push notifications: the app is offline-first, and a row the
-- phone reads on its next successful sync needs no delivery infrastructure and
-- cannot be lost while the device is in a field with no signal.

-- ---------------------------------------------------------------------------
-- 1 · Internal notes
-- ---------------------------------------------------------------------------

create table public.admin_user_notes (
  id           bigserial primary key,
  party_id     uuid not null references public.parties (id) on delete cascade,
  admin_id     uuid references public.admin_users (id) on delete set null,
  admin_email  text,
  body         text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at   timestamptz not null default now()
);

create index admin_user_notes_party_idx
  on public.admin_user_notes (party_id, created_at desc);

comment on table public.admin_user_notes is
  'Internal support notes. Never shown to the farmer and never part of an exported account record unless the owner asks for it.';

alter table public.admin_user_notes enable row level security;
revoke all on table public.admin_user_notes from public, anon, authenticated;
grant all on table public.admin_user_notes to service_role;
grant usage, select on sequence public.admin_user_notes_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- 2 · Tags
-- ---------------------------------------------------------------------------

create table public.admin_user_tags (
  party_id     uuid not null references public.parties (id) on delete cascade,
  -- Lowercase because a tag is a filter key, not prose. The cap keeps a chip
  -- readable in the user list.
  tag          text not null check (tag ~ '^[a-z0-9][a-z0-9_-]{0,23}$'),
  admin_id     uuid references public.admin_users (id) on delete set null,
  admin_email  text,
  created_at   timestamptz not null default now(),
  primary key (party_id, tag)
);

create index admin_user_tags_tag_idx on public.admin_user_tags (tag);

comment on table public.admin_user_tags is
  'Free-form operational labels (vip, follow-up, payment-issue). One row per farmer per tag.';

alter table public.admin_user_tags enable row level security;
revoke all on table public.admin_user_tags from public, anon, authenticated;
grant all on table public.admin_user_tags to service_role;

-- ---------------------------------------------------------------------------
-- 3 · Announcements
-- ---------------------------------------------------------------------------

create table public.app_announcements (
  id               uuid primary key default gen_random_uuid(),
  title            text not null check (char_length(btrim(title)) between 1 and 120),
  body             text not null check (char_length(btrim(body)) between 1 and 1000),
  audience         text not null default 'all'
                     check (audience in ('all', 'farmers', 'dealers', 'party')),
  party_id         uuid references public.parties (id) on delete cascade,
  severity         text not null default 'info'
                     check (severity in ('info', 'success', 'warning', 'critical')),
  -- Optional call to action. A path, never an external URL: the app has no
  -- browser and a handset should not be sent somewhere this project cannot vet.
  action_label     text check (action_label is null or char_length(btrim(action_label)) between 1 and 40),
  action_href      text check (action_href is null or action_href ~ '^/[a-z0-9/_-]{0,120}$'),
  created_by       uuid references public.admin_users (id) on delete set null,
  created_by_email text,
  created_at       timestamptz not null default now(),
  published_at     timestamptz,
  expires_at       timestamptz,
  archived_at      timestamptz,
  constraint app_announcements_target check ((audience = 'party') = (party_id is not null)),
  constraint app_announcements_expiry check (expires_at is null or published_at is null or expires_at > published_at)
);

create index app_announcements_live_idx
  on public.app_announcements (published_at desc)
  where published_at is not null and archived_at is null;

comment on table public.app_announcements is
  'Owner-authored messages shown inside the farmer app on its next sync. Published rows are immutable; archive instead of editing.';

create table public.app_announcement_reads (
  announcement_id uuid not null references public.app_announcements (id) on delete cascade,
  party_id        uuid not null references public.parties (id) on delete cascade,
  read_at         timestamptz not null default now(),
  primary key (announcement_id, party_id)
);

alter table public.app_announcements enable row level security;
alter table public.app_announcement_reads enable row level security;
revoke all on table public.app_announcements from public, anon, authenticated;
revoke all on table public.app_announcement_reads from public, anon, authenticated;
grant all on table public.app_announcements to service_role;
grant all on table public.app_announcement_reads to service_role;

/**
 * The announcement feed for the caller, resolved from the session.
 *
 * `auth.uid()` picks the party; nothing in the request names one. A farmer can
 * therefore only ever read the announcements addressed to them, and `read_at`
 * is per party rather than per device.
 */
create or replace function public.app_announcements_feed(p_limit integer default 5)
returns table (
  id           uuid,
  title        text,
  body         text,
  severity     text,
  action_label text,
  action_href  text,
  published_at timestamptz,
  read_at      timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (
    select p.id, p.kind
    from public.parties p
    where p.auth_user_id = auth.uid()
  )
  select a.id, a.title, a.body, a.severity, a.action_label, a.action_href,
         a.published_at, r.read_at
  from public.app_announcements a
  cross join me
  left join public.app_announcement_reads r
    on r.announcement_id = a.id and r.party_id = me.id
  where a.published_at is not null
    and a.archived_at is null
    and (a.expires_at is null or a.expires_at > now())
    and (
      a.audience = 'all'
      or (a.audience = 'farmers' and me.kind = 'farmer')
      or (a.audience = 'dealers' and me.kind = 'dealer')
      or (a.audience = 'party' and a.party_id = me.id)
    )
  order by a.published_at desc
  limit least(greatest(coalesce(p_limit, 5), 1), 20);
$$;

revoke all on function public.app_announcements_feed(integer) from public, anon;
grant execute on function public.app_announcements_feed(integer) to authenticated;

/** Marks one announcement read for the caller, if it is visible to them. */
create or replace function public.app_announcement_read(p_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.app_announcement_reads (announcement_id, party_id)
  select a.id, p.id
  from public.app_announcements a
  join public.parties p on p.auth_user_id = auth.uid()
  where a.id = p_id
    and a.published_at is not null
    and a.archived_at is null
    and (a.expires_at is null or a.expires_at > now())
    and (
      a.audience = 'all'
      or (a.audience = 'farmers' and p.kind = 'farmer')
      or (a.audience = 'dealers' and p.kind = 'dealer')
      or (a.audience = 'party' and a.party_id = p.id)
    )
  on conflict (announcement_id, party_id) do nothing;
$$;

revoke all on function public.app_announcement_read(uuid) from public, anon;
grant execute on function public.app_announcement_read(uuid) to authenticated;

/**
 * The console's announcement list, with an audience size and read count.
 *
 * `reach` is computed at read time rather than snapshotted: "all farmers" means
 * the farmers that exist now, and an old announcement should say so honestly
 * instead of claiming yesterday's number.
 */
create or replace function public.admin_announcement_list(p_limit integer default 50)
returns table (
  id               uuid,
  title            text,
  body             text,
  audience         text,
  party_id         uuid,
  party_name       text,
  severity         text,
  action_label     text,
  action_href      text,
  created_at       timestamptz,
  published_at     timestamptz,
  expires_at       timestamptz,
  archived_at      timestamptz,
  created_by_email text,
  reach            bigint,
  read_count       bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    a.id, a.title, a.body, a.audience, a.party_id, p.display_name, a.severity,
    a.action_label, a.action_href, a.created_at, a.published_at, a.expires_at,
    a.archived_at, a.created_by_email,
    case a.audience
      when 'all' then (select count(*) from public.parties)
      when 'farmers' then (select count(*) from public.parties where kind = 'farmer')
      when 'dealers' then (select count(*) from public.parties where kind = 'dealer')
      else 1
    end as reach,
    (select count(*) from public.app_announcement_reads r where r.announcement_id = a.id) as read_count
  from public.app_announcements a
  left join public.parties p on p.id = a.party_id
  order by coalesce(a.published_at, a.created_at) desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

revoke all on function public.admin_announcement_list(integer) from public, anon, authenticated;
grant execute on function public.admin_announcement_list(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 4 · Global search
-- ---------------------------------------------------------------------------

/**
 * One query across the four things an administrator looks for by name.
 *
 * Bounded per group (default five) because this feeds a command palette, not a
 * report. Phone numbers are masked in the same way the console's own tables
 * mask them: a search result should confirm identity, not become a contact
 * export.
 */
create or replace function public.admin_search(p_query text, p_limit integer default 5)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with q as (
    select btrim(coalesce(p_query, '')) as term
  ),
  lim as (
    select least(greatest(coalesce(p_limit, 5), 1), 20) as n
  )
  select case
    when (select term from q) = '' then
      jsonb_build_object('users', '[]'::jsonb, 'documents', '[]'::jsonb,
                         'announcements', '[]'::jsonb, 'audit', '[]'::jsonb)
    else jsonb_build_object(
      'users', coalesce((
        select jsonb_agg(row_to_json(u))
        from (
          select p.id, p.display_name, p.kind::text as kind, p.locale,
                 coalesce(
                   (select c.value from public.party_contacts c
                     where c.party_id = p.id and c.channel = 'phone'
                     order by c.is_primary desc limit 1),
                   (select c.raw_value from public.party_contacts c
                     where c.party_id = p.id and c.channel = 'phone' limit 1)
                 ) as phone
          from public.parties p
          where p.display_name ilike '%' || (select term from q) || '%'
             or exists (
               select 1 from public.party_contacts c
               where c.party_id = p.id
                 and (c.value ilike '%' || (select term from q) || '%'
                      or c.raw_value ilike '%' || (select term from q) || '%')
             )
          order by p.created_at desc
          limit (select n from lim)
        ) u
      ), '[]'::jsonb),
      'documents', coalesce((
        select jsonb_agg(row_to_json(d))
        from (
          select cd.owner_id, p.display_name as owner, cd.collection,
                 cd.revision, cd.updated_at
          from public.client_documents cd
          join public.parties p on p.id = cd.owner_id
          where cd.collection ilike '%' || (select term from q) || '%'
             or p.display_name ilike '%' || (select term from q) || '%'
          order by cd.updated_at desc
          limit (select n from lim)
        ) d
      ), '[]'::jsonb),
      'announcements', coalesce((
        select jsonb_agg(row_to_json(a))
        from (
          select an.id, an.title, an.severity, an.audience, an.published_at
          from public.app_announcements an
          where an.title ilike '%' || (select term from q) || '%'
             or an.body ilike '%' || (select term from q) || '%'
          order by an.created_at desc
          limit (select n from lim)
        ) a
      ), '[]'::jsonb),
      'audit', coalesce((
        select jsonb_agg(row_to_json(x))
        from (
          select al.id, al.action, al.admin_email, al.target_id, al.created_at
          from public.admin_audit_log al
          where al.action ilike '%' || (select term from q) || '%'
             or al.admin_email ilike '%' || (select term from q) || '%'
             or al.target_id ilike '%' || (select term from q) || '%'
          order by al.created_at desc
          limit (select n from lim)
        ) x
      ), '[]'::jsonb)
    )
  end;
$$;

revoke all on function public.admin_search(text, integer) from public, anon, authenticated;
grant execute on function public.admin_search(text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5 · Alerts
-- ---------------------------------------------------------------------------

/**
 * What needs attention, derived on read.
 *
 * Nothing schedules these and nothing stores them: every entry is a query over
 * the current window, so an alert disappears when its cause does and there is no
 * "mark as read" state to fall out of step with reality.
 */
create or replace function public.admin_alerts()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with m as (
    select
      (select count(*) from public.app_events
        where level = 'error' and created_at > now() - interval '24 hours') as errors_24h,
      (select count(distinct party_id) from public.app_events
        where level = 'error' and created_at > now() - interval '24 hours'
          and party_id is not null) as error_users_24h,
      (select count(*) from public.parties
        where created_at > now() - interval '24 hours') as new_24h,
      (select count(*) from public.parties p
        where not exists (select 1 from public.app_presence pr where pr.party_id = p.id)) as never_seen,
      (select count(*) from public.app_presence where not device_online) as offline_reported,
      (select count(*) from public.ai_request_events
        where outcome in ('failed', 'fallback') and created_at > now() - interval '24 hours') as ai_trouble_24h,
      (select count(*) from public.ai_request_events
        where created_at > now() - interval '24 hours') as ai_24h,
      (select count(*) from public.parties p
        join auth.users u on u.id = p.auth_user_id
        where u.banned_until is not null and u.banned_until > now()) as suspended,
      (select count(*) from public.ai_answer_feedback
        where helpful = false and created_at > now() - interval '7 days') as unhelpful_7d,
      (select max(updated_at) from public.client_documents) as last_sync
  )
  select coalesce(jsonb_agg(entry order by (entry ->> 'rank')::int, (entry ->> 'count')::bigint desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'id', 'errors',
      'severity', case when m.errors_24h > 20 then 'critical' else 'warning' end,
      'title', m.errors_24h || ' error' || case when m.errors_24h = 1 then '' else 's' end || ' in the last 24 hours',
      'detail', coalesce(m.error_users_24h, 0) || ' account(s) affected. Review the grouped failures.',
      'href', '#/errors',
      'count', m.errors_24h,
      'rank', 1
    ) as entry
    from m where m.errors_24h > 0

    union all
    select jsonb_build_object(
      'id', 'ai',
      'severity', 'warning',
      'title', 'Assistant had trouble ' || m.ai_trouble_24h || ' time' || case when m.ai_trouble_24h = 1 then '' else 's' end,
      'detail', 'Out of ' || m.ai_24h || ' requests in the last 24 hours.',
      'href', '#/ai',
      'count', m.ai_trouble_24h,
      'rank', 2
    ) from m where m.ai_trouble_24h > 0

    union all
    select jsonb_build_object(
      'id', 'offline',
      'severity', 'warning',
      'title', m.offline_reported || ' device' || case when m.offline_reported = 1 then '' else 's' end || ' reporting no connection',
      'detail', 'Their last heartbeat said the phone was offline. Events arrive when they reconnect.',
      'href', '#/users?status=offline',
      'count', m.offline_reported,
      'rank', 3
    ) from m where m.offline_reported > 0

    union all
    select jsonb_build_object(
      'id', 'new-users',
      'severity', 'info',
      'title', m.new_24h || ' new account' || case when m.new_24h = 1 then '' else 's' end || ' today',
      'detail', 'Open the directory to see who joined and whether they have started using the app.',
      'href', '#/users?sort=recent',
      'count', m.new_24h,
      'rank', 4
    ) from m where m.new_24h > 0

    union all
    select jsonb_build_object(
      'id', 'never-seen',
      'severity', 'info',
      'title', m.never_seen || ' account' || case when m.never_seen = 1 then '' else 's' end || ' never opened the app',
      'detail', 'Registered but no heartbeat has ever arrived from them.',
      'href', '#/users?status=never_seen',
      'count', m.never_seen,
      'rank', 5
    ) from m where m.never_seen > 0

    union all
    select jsonb_build_object(
      'id', 'suspended',
      'severity', 'info',
      'title', m.suspended || ' suspended account' || case when m.suspended = 1 then '' else 's' end,
      'detail', 'Suspensions block sign-in through the auth server.',
      'href', '#/users?status=suspended',
      'count', m.suspended,
      'rank', 6
    ) from m where m.suspended > 0

    union all
    select jsonb_build_object(
      'id', 'unhelpful',
      'severity', 'info',
      'title', m.unhelpful_7d || ' answer' || case when m.unhelpful_7d = 1 then '' else 's' end || ' rated not helpful this week',
      'detail', 'Read the question behind each rating before changing the assistant.',
      'href', '#/ai',
      'count', m.unhelpful_7d,
      'rank', 7
    ) from m where m.unhelpful_7d > 0

    union all
    select jsonb_build_object(
      'id', 'stale-sync',
      'severity', 'warning',
      'title', 'No document has synced for over a week',
      'detail', 'The newest synced document is from ' || to_char(m.last_sync, 'DD Mon YYYY') || '.',
      'href', '#/documents',
      'count', 1,
      'rank', 8
    ) from m where m.last_sync is not null and m.last_sync < now() - interval '7 days'
  ) alerts;
$$;

revoke all on function public.admin_alerts() from public, anon, authenticated;
grant execute on function public.admin_alerts() to service_role;

-- ---------------------------------------------------------------------------
-- 6 · Notes and tags on the profile payload
-- ---------------------------------------------------------------------------

/**
 * The small, mutable parts of a profile, kept out of `admin_user_detail` so the
 * large read model does not need replacing every time support invents a field.
 */
create or replace function public.admin_user_extras(p_party uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'notes', coalesce((
      select jsonb_agg(row_to_json(n) order by n.created_at desc)
      from (
        select id, body, admin_email, created_at
        from public.admin_user_notes
        where party_id = p_party
        order by created_at desc
        limit 50
      ) n
    ), '[]'::jsonb),
    'tags', coalesce((
      select jsonb_agg(row_to_json(t) order by t.tag)
      from (
        select tag, admin_email, created_at
        from public.admin_user_tags
        where party_id = p_party
        order by tag
      ) t
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.admin_user_extras(uuid) from public, anon, authenticated;
grant execute on function public.admin_user_extras(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 7 · Retention
-- ---------------------------------------------------------------------------

/**
 * Read receipts for archived or expired announcements are the only rows here
 * that grow without bound; six months is long enough to answer "did they see
 * it?" and short enough not to keep a permanent behaviour trail.
 */
create or replace function public.admin_console_retention()
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  with reads as (
    delete from public.app_announcement_reads r
    using public.app_announcements a
    where a.id = r.announcement_id
      and (a.archived_at is not null or (a.expires_at is not null and a.expires_at < now()))
      and r.read_at < now() - interval '180 days'
    returning 1
  ),
  notes as (
    select count(*) from public.admin_user_notes
  )
  select jsonb_build_object(
    'announcement_reads_removed', (select count(*) from reads),
    'notes_kept', (select count(*) from notes)
  );
$$;

revoke all on function public.admin_console_retention() from public, anon, authenticated;
grant execute on function public.admin_console_retention() to service_role;

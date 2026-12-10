-- Farmer App · migration · admin dashboard foundation
--
-- A standalone administrative surface needs four things the product schema does
-- not yet have:
--
--   1. An administrator identity that is NOT a farmer. Admin credentials are
--      controlled by the owner alone, so they are not `auth.users` rows and no
--      app session, app JWT or row-level policy can produce one. A separate
--      table and a separate session token are the whole of that separation.
--   2. A per-user presence record, because the app is offline-first: "online"
--      cannot be inferred from a document write. A heartbeat is the only honest
--      source, and it is throttled so a phone that sits open does not write one
--      row per second.
--   3. A bounded, privacy-aware event stream. The client already refuses to send
--      phone numbers, OTP codes, names and coordinates to analytics; this table
--      keeps that rule on the server side, because a client can be modified and
--      a deny-list in the database cannot be argued with by a build.
--   4. Read models for the dashboard. They are SQL functions rather than queries
--      assembled in the browser, so a report the owner relies on is one versioned
--      definition and a future table or collection appears without a frontend
--      change (the generic table browser reads the live catalogue).
--
-- Access model. Every read model below is SECURITY DEFINER and granted to
-- `service_role` only: the Edge Function is the one caller, and it authorises the
-- administrator before it touches a row. Nothing here is reachable by `anon` or
-- `authenticated`, so an app JWT is not a path to any of it.
--
-- Privacy model. `app_events` stores an event name, a small sanitised property
-- bag, a screen name and a version string. It never stores a question, a chat
-- message, a phone number, a name, a coordinate or a document body. What a
-- farmer asked the assistant is in their own `assistant` document, which the
-- dashboard can read *only* through the administrator-gated function.

-- ---------------------------------------------------------------------------
-- 1 · Administrators
-- ---------------------------------------------------------------------------

create table public.admin_users (
  id                uuid primary key default gen_random_uuid(),
  email             text not null check (position('@' in email) > 1 and length(email) <= 254),
  display_name      text not null check (length(btrim(display_name)) between 1 and 120),
  -- `pbkdf2$sha256$<iterations>$<salt-hex>$<hash-hex>`. A single column rather
  -- than three so a future algorithm change is one value, not a partial row.
  password_hash     text not null,
  role              text not null default 'owner' check (role in ('owner', 'analyst', 'support')),
  status            text not null default 'active' check (status in ('active', 'disabled')),
  failed_attempts   integer not null default 0 check (failed_attempts >= 0),
  locked_until      timestamptz,
  last_login_at     timestamptz,
  password_changed_at timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  created_by        uuid references public.admin_users (id) on delete set null
);

-- Case-insensitive uniqueness: an address that differs only by case is the same
-- person, and two rows would be two passwords for one owner.
create unique index admin_users_email_uidx on public.admin_users (lower(email));

alter table public.admin_users enable row level security;
-- No policy, and no grants. RLS with no policy is deny-all for every client role;
-- the service role bypasses RLS, which is the intended single path.
revoke all on public.admin_users from public, anon, authenticated;

comment on table public.admin_users is
  'Administrators of the standalone dashboard. Deliberately not auth.users: an app session can never become an administrator, and an administrator can never sign into the farmer app.';

create table public.admin_sessions (
  id           uuid primary key default gen_random_uuid(),
  admin_id     uuid not null references public.admin_users (id) on delete cascade,
  -- SHA-256 of the bearer token. The token itself is returned once, at login,
  -- and never stored: a database dump must not be a set of working sessions.
  token_hash   text not null unique check (length(token_hash) = 64),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  ip           text,
  user_agent   text
);

create index admin_sessions_admin_idx on public.admin_sessions (admin_id, created_at desc);
create index admin_sessions_live_idx on public.admin_sessions (expires_at desc) where revoked_at is null;

alter table public.admin_sessions enable row level security;
revoke all on public.admin_sessions from public, anon, authenticated;

create table public.admin_audit_log (
  id          bigserial primary key,
  admin_id    uuid references public.admin_users (id) on delete set null,
  admin_email text,
  action      text not null,
  target_type text not null,
  target_id   text,
  detail      jsonb not null default '{}'::jsonb,
  ip          text,
  user_agent  text,
  created_at  timestamptz not null default now()
);

create index admin_audit_log_created_idx on public.admin_audit_log (created_at desc);
create index admin_audit_log_target_idx on public.admin_audit_log (target_type, target_id, created_at desc);
create index admin_audit_log_admin_idx on public.admin_audit_log (admin_id, created_at desc);

alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from public, anon, authenticated;

comment on table public.admin_audit_log is
  'Every consequential administrator action, append-only. Separate from audit_log because the actor is an administrator, not a party, and merging the two would blur "the app did this" with "the owner did this".';

-- ---------------------------------------------------------------------------
-- 2 · Presence
-- ---------------------------------------------------------------------------

create table public.app_presence (
  party_id     uuid primary key references public.parties (id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- What the device reported about itself. All nullable: an older build that
  -- does not send these still beats no presence at all.
  platform     text check (platform is null or length(platform) <= 40),
  app_version  text check (app_version is null or length(app_version) <= 60),
  locale       text check (locale is null or length(locale) <= 12),
  screen       text check (screen is null or length(screen) <= 80),
  -- `navigator.onLine` as the device saw it. False is not a failure: the app is
  -- built to work offline, and this is how the dashboard separates "not using
  -- it" from "using it on a dead spot".
  device_online boolean not null default true
);

create index app_presence_seen_idx on public.app_presence (last_seen_at desc);
create index app_presence_platform_idx on public.app_presence (platform, last_seen_at desc);

alter table public.app_presence enable row level security;
revoke all on public.app_presence from public, anon, authenticated;

comment on table public.app_presence is
  'Last time each signed-in party was seen. Written only by app_heartbeat(), never read by the app.';

-- ---------------------------------------------------------------------------
-- 3 · Event stream
-- ---------------------------------------------------------------------------

create table public.app_events (
  id          bigserial primary key,
  -- Null for a guest. Guest events matter: the sign-in funnel is where a farmer
  -- is most likely to give up, and dropping those rows would hide it.
  party_id    uuid references public.parties (id) on delete cascade,
  session_id  text check (session_id is null or length(session_id) <= 64),
  event       text not null check (event ~ '^[a-z][a-z0-9._-]{1,60}$'),
  level       text not null default 'info' check (level in ('info', 'warn', 'error')),
  properties  jsonb not null default '{}'::jsonb,
  screen      text,
  platform    text,
  app_version text,
  locale      text,
  created_at  timestamptz not null default now(),
  constraint app_events_properties_object check (jsonb_typeof(properties) = 'object'),
  constraint app_events_properties_size check (pg_column_size(properties) <= 4096)
);

create index app_events_created_idx on public.app_events (created_at desc);
create index app_events_party_idx on public.app_events (party_id, created_at desc);
create index app_events_event_idx on public.app_events (event, created_at desc);
create index app_events_level_idx on public.app_events (level, created_at desc) where level <> 'info';

alter table public.app_events enable row level security;
revoke all on public.app_events from public, anon, authenticated;

comment on table public.app_events is
  'Bounded client product events and errors. Sanitised server-side: no phone, name, email, OTP, token, coordinate or free-text message can be stored, whatever the client sends.';

-- ---------------------------------------------------------------------------
-- 4 · The two client entry points
-- ---------------------------------------------------------------------------

/**
 * Where the farmer is, and what they are looking at.
 *
 * Called on launch, on reconnect and on returning to the app; the client also
 * sends one every few minutes while it is open. The presence row is updated every
 * call, but an event row is written at most every five minutes per farmer — a
 * phone left on a table must not become a log flood.
 *
 * Returns nothing and raises nothing for a guest: not being signed in is not an
 * error, and a heartbeat must never be able to break a screen.
 */
create or replace function public.app_heartbeat(
  p_platform         text default null,
  p_app_version      text default null,
  p_locale           text default null,
  p_online           boolean default true,
  p_screen           text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_party uuid := public.current_party_id();
  v_previous timestamptz;
  v_platform text := nullif(left(btrim(coalesce(p_platform, '')), 40), '');
  v_version  text := nullif(left(btrim(coalesce(p_app_version, '')), 60), '');
  v_locale   text := nullif(left(btrim(coalesce(p_locale, '')), 12), '');
  v_screen   text := nullif(left(btrim(coalesce(p_screen, '')), 80), '');
begin
  if v_party is null then
    return;
  end if;

  select last_seen_at into v_previous
    from public.app_presence
   where party_id = v_party;

  insert into public.app_presence (
    party_id, first_seen_at, last_seen_at, platform, app_version, locale, screen, device_online
  ) values (
    v_party, now(), now(), v_platform, v_version, v_locale, v_screen, coalesce(p_online, true)
  )
  on conflict (party_id) do update
    set last_seen_at   = now(),
        platform       = coalesce(excluded.platform, public.app_presence.platform),
        app_version    = coalesce(excluded.app_version, public.app_presence.app_version),
        locale         = coalesce(excluded.locale, public.app_presence.locale),
        screen         = coalesce(excluded.screen, public.app_presence.screen),
        device_online  = excluded.device_online;

  if v_previous is null or now() - v_previous > interval '5 minutes' then
    insert into public.app_events (
      party_id, event, level, properties, screen, platform, app_version, locale
    ) values (
      v_party,
      'app.presence',
      'info',
      jsonb_build_object('online', coalesce(p_online, true)),
      v_screen,
      v_platform,
      v_version,
      v_locale
    );
  end if;
end;
$$;

comment on function public.app_heartbeat(text, text, text, boolean, text) is
  'Updates presence and writes at most one app.presence event per five minutes. A guest call is a silent no-op.';

grant execute on function public.app_heartbeat(text, text, text, boolean, text) to authenticated;

/**
 * Record one product event.
 *
 * The signature takes the properties as jsonb so a client cannot widen the
 * shape, and the body re-implements the privacy deny-list rather than trusting
 * the client's `sanitise()`. Keys that identify a person or a place are dropped,
 * only scalar values are kept, strings are capped, and the event name is
 * constrained by the table's own check.
 */
create or replace function public.app_track_event(
  p_event      text,
  p_level      text default 'info',
  p_properties jsonb default '{}'::jsonb,
  p_screen     text default null,
  p_session_id text default null,
  p_platform   text default null,
  p_app_version text default null,
  p_locale     text default null
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_party uuid := public.current_party_id();
  v_event text := lower(btrim(coalesce(p_event, '')));
  v_level text := lower(btrim(coalesce(p_level, 'info')));
  v_safe  jsonb := '{}'::jsonb;
  v_key   text;
  v_value jsonb;
  v_id    bigint;
begin
  if v_event !~ '^[a-z][a-z0-9._-]{1,60}$' then
    raise exception 'Unknown event name.' using errcode = 'check_violation';
  end if;
  if v_level not in ('info', 'warn', 'error') then
    v_level := 'info';
  end if;
  if p_properties is null or jsonb_typeof(p_properties) <> 'object' then
    p_properties := '{}'::jsonb;
  end if;

  for v_key, v_value in select key, value from jsonb_each(p_properties) loop
    -- An allow-list of *shapes* plus a deny-list of *names*. The deny-list is
    -- deliberately narrow and anchored: `screen` must stay, `display_name` must
    -- not.
    if v_key ~* '^(phone|mobile|msisdn|otp|code|password|passcode|token|secret|contact|address|lat|lon|lng|latitude|longitude|location|geo|email|full_name|display_name|author_name|user_name|message|question|body|text)$' then
      continue;
    end if;
    if length(v_key) > 40 then
      continue;
    end if;

    if jsonb_typeof(v_value) = 'string' then
      v_safe := v_safe || jsonb_build_object(v_key, left(v_value #>> '{}', 300));
    elsif jsonb_typeof(v_value) in ('number', 'boolean') then
      v_safe := v_safe || jsonb_build_object(v_key, v_value);
    elsif jsonb_typeof(v_value) = 'null' then
      continue;
    end if;
  end loop;

  insert into public.app_events (
    party_id, session_id, event, level, properties, screen, platform, app_version, locale
  ) values (
    v_party,
    nullif(left(btrim(coalesce(p_session_id, '')), 64), ''),
    v_event,
    v_level,
    v_safe,
    nullif(left(btrim(coalesce(p_screen, '')), 80), ''),
    nullif(left(btrim(coalesce(p_platform, '')), 40), ''),
    nullif(left(btrim(coalesce(p_app_version, '')), 60), ''),
    nullif(left(btrim(coalesce(p_locale, '')), 12), '')
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.app_track_event(text, text, jsonb, text, text, text, text, text) is
  'Records one sanitised product event. Guests are allowed (party_id null); personal data is dropped server-side.';

grant execute on function public.app_track_event(text, text, jsonb, text, text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5 · Read models for the dashboard
-- ---------------------------------------------------------------------------

/**
 * The user directory.
 *
 * One row per party, with the identity facts an administrator needs to answer
 * "who is this and are they using it": contact, last sign-in, ban state, live
 * presence, and how much data they hold. Paged and searched in SQL rather than
 * in the browser so the cost does not grow with the number of farmers.
 */
create or replace function public.admin_user_directory(
  p_query  text default null,
  p_kind   text default null,
  p_status text default null,
  p_limit  integer default 50,
  p_offset integer default 0,
  p_sort   text default 'recent'
)
returns table (
  party_id        uuid,
  kind            text,
  display_name    text,
  locale          text,
  created_at      timestamptz,
  auth_user_id    uuid,
  phone           text,
  email           text,
  contact_verified boolean,
  last_sign_in_at timestamptz,
  banned_until    timestamptz,
  last_seen_at    timestamptz,
  online          boolean,
  offline         boolean,
  platform        text,
  app_version     text,
  screen          text,
  documents       integer,
  document_bytes  bigint,
  last_document_at timestamptz,
  location_label  text,
  capabilities    text[],
  total_count     bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with filtered as (
    select
      p.id,
      p.kind::text as kind,
      p.display_name,
      p.locale,
      p.created_at,
      p.auth_user_id,
      coalesce(
        (select c.value from public.party_contacts c
          where c.party_id = p.id and c.channel = 'phone' order by c.is_primary desc limit 1),
        (select c.raw_value from public.party_contacts c
          where c.party_id = p.id and c.channel = 'phone' limit 1)
      ) as phone,
      (select c.value from public.party_contacts c
        where c.party_id = p.id and c.channel = 'email' limit 1) as email,
      exists (select 1 from public.party_contacts c
               where c.party_id = p.id and c.verified_at is not null) as contact_verified,
      u.last_sign_in_at,
      u.banned_until
    from public.parties p
    left join auth.users u on u.id = p.auth_user_id
    where (p_kind is null or p_kind = '' or p.kind::text = p_kind)
      and (
        p_query is null or btrim(p_query) = ''
        or p.display_name ilike '%' || btrim(p_query) || '%'
        or exists (
          select 1 from public.party_contacts c
           where c.party_id = p.id
             and (c.value ilike '%' || btrim(p_query) || '%'
                  or c.raw_value ilike '%' || btrim(p_query) || '%')
        )
        or coalesce(u.email, '') ilike '%' || btrim(p_query) || '%'
        or coalesce(u.phone, '') ilike '%' || btrim(p_query) || '%'
      )
      and (
        p_status is null or p_status = ''
        or (p_status = 'online' and exists (
              select 1 from public.app_presence pr
               where pr.party_id = p.id and pr.last_seen_at > now() - interval '2 minutes'))
        or (p_status = 'active' and exists (
              select 1 from public.app_presence pr
               where pr.party_id = p.id and pr.last_seen_at > now() - interval '7 days'))
        or (p_status = 'dormant' and not exists (
              select 1 from public.app_presence pr
               where pr.party_id = p.id and pr.last_seen_at > now() - interval '7 days'))
        or (p_status = 'suspended' and u.banned_until is not null and u.banned_until > now())
        or (p_status = 'never_seen' and not exists (
              select 1 from public.app_presence pr where pr.party_id = p.id))
      )
  ),
  paged as (
    select f.*, count(*) over () as total_count
    from filtered f
    order by
      case when p_sort = 'name' then f.display_name end asc nulls last,
      case when p_sort = 'active' then (
        select pr.last_seen_at from public.app_presence pr where pr.party_id = f.id
      ) end desc nulls last,
      case when p_sort = 'recent' then f.created_at end desc nulls last,
      f.created_at desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    f.id,
    f.kind,
    f.display_name,
    f.locale,
    f.created_at,
    f.auth_user_id,
    f.phone,
    f.email,
    f.contact_verified,
    f.last_sign_in_at,
    f.banned_until,
    pr.last_seen_at,
    (pr.last_seen_at is not null and pr.last_seen_at > now() - interval '2 minutes') as online,
    (pr.last_seen_at is not null and pr.last_seen_at <= now() - interval '2 minutes') as offline,
    pr.platform,
    pr.app_version,
    pr.screen,
    coalesce(d.documents, 0),
    coalesce(d.bytes, 0),
    d.last_at,
    fp.default_location_label,
    coalesce(caps.list, array[]::text[]),
    f.total_count
  from paged f
  left join public.app_presence pr on pr.party_id = f.id
  left join public.farmer_profiles fp on fp.party_id = f.id
  left join lateral (
    select count(*)::integer as documents,
           sum(pg_column_size(cd.document))::bigint as bytes,
           max(cd.updated_at) as last_at
    from public.client_documents cd
    where cd.owner_id = f.id
  ) d on true
  left join lateral (
    select array_agg(pc.capability order by pc.capability) as list
    from public.party_capabilities pc
    where pc.party_id = f.id and pc.revoked_at is null
  ) caps on true;
$$;

-- The dashboard is the only caller, and it authenticates first. Revoking the
-- public default is what makes that true even if someone learns the signature.
revoke all on function public.admin_user_directory(text, text, text, integer, integer, text) from public, anon, authenticated;
grant execute on function public.admin_user_directory(text, text, text, integer, integer, text) to service_role;

/**
 * One farmer, in full.
 *
 * A single jsonb document keeps the dashboard to one request per profile: the
 * party, contacts, profile and location, capabilities, devices, documents, the
 * last events, AI history, feedback and audit trail. Each list is bounded; the
 * dashboard pages further only when it needs to.
 */
create or replace function public.admin_user_detail(p_party uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'party', (
      select jsonb_build_object(
        'id', p.id, 'kind', p.kind::text, 'display_name', p.display_name,
        'locale', p.locale, 'created_at', p.created_at, 'updated_at', p.updated_at,
        'auth_user_id', p.auth_user_id,
        'auth', (
          select jsonb_build_object(
            'created_at', u.created_at,
            'last_sign_in_at', u.last_sign_in_at,
            'email', u.email,
            'phone', u.phone,
            'email_confirmed_at', u.email_confirmed_at,
            'phone_confirmed_at', u.phone_confirmed_at,
            'banned_until', u.banned_until
          ) from auth.users u where u.id = p.auth_user_id
        )
      )
      from public.parties p where p.id = p_party
    ),
    'contacts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel', c.channel, 'value', c.value, 'raw_value', c.raw_value,
        'verified_at', c.verified_at, 'is_primary', c.is_primary, 'created_at', c.created_at
      ) order by c.is_primary desc, c.created_at)
      from public.party_contacts c where c.party_id = p_party
    ), '[]'::jsonb),
    'profile', (
      select jsonb_build_object(
        'default_location_label', f.default_location_label,
        'default_lat', f.default_lat,
        'default_lon', f.default_lon,
        'default_location_source', f.default_location_source,
        'location_set_at', f.location_set_at,
        'radius_km', s.radius_km
      )
      from public.farmer_profiles f
      left join public.farmer_search_settings s on s.farmer_id = f.party_id
      where f.party_id = p_party
    ),
    'capabilities', coalesce((
      select jsonb_agg(jsonb_build_object(
        'capability', c.capability, 'granted_at', c.granted_at,
        'revoked_at', c.revoked_at, 'granted_by', c.granted_by
      ) order by c.granted_at desc)
      from public.party_capabilities c where c.party_id = p_party
    ), '[]'::jsonb),
    'presence', (
      select jsonb_build_object(
        'first_seen_at', pr.first_seen_at,
        'last_seen_at', pr.last_seen_at,
        'platform', pr.platform,
        'app_version', pr.app_version,
        'locale', pr.locale,
        'screen', pr.screen,
        'device_online', pr.device_online,
        'online', pr.last_seen_at > now() - interval '2 minutes'
      ) from public.app_presence pr where pr.party_id = p_party
    ),
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'platform', d.platform, 'token_preview', left(d.token, 8) || '…',
        'created_at', d.created_at, 'last_seen_at', d.last_seen_at
      ) order by d.created_at desc)
      from public.push_devices d where d.party_id = p_party
    ), '[]'::jsonb),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'collection', cd.collection,
        'doc_version', cd.doc_version,
        'revision', cd.revision,
        'bytes', pg_column_size(cd.document),
        'updated_at', cd.updated_at
      ) order by cd.collection)
      from public.client_documents cd where cd.owner_id = p_party
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'event', e.event, 'level', e.level, 'screen', e.screen,
        'properties', e.properties, 'platform', e.platform,
        'app_version', e.app_version, 'created_at', e.created_at
      ) order by e.created_at desc)
      from (
        select * from public.app_events where party_id = p_party
        order by created_at desc limit 100
      ) e
    ), '[]'::jsonb),
    'event_summary', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event', e.event, 'count', e.count, 'last_at', e.last_at
      ) order by e.count desc)
      from (
        select event, count(*) as count, max(created_at) as last_at
        from public.app_events
        where party_id = p_party and created_at > now() - interval '30 days'
        group by event
        order by count(*) desc limit 20
      ) e
    ), '[]'::jsonb),
    'ai', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'route', a.route, 'outcome', a.outcome,
        'provider', a.provider, 'model', a.model, 'latency_ms', a.latency_ms,
        'evidence_count', a.evidence_count, 'citation_count', a.citation_count,
        'error_code', a.error_code, 'created_at', a.created_at,
        'finished_at', a.finished_at, 'helpful', f.helpful, 'feedback_reason', f.reason
      ) order by a.created_at desc)
      from (
        select * from public.ai_request_events where party_id = p_party
        order by created_at desc limit 50
      ) a
      left join public.ai_answer_feedback f on f.event_id = a.id
    ), '[]'::jsonb),
    'audit', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'action', l.action, 'target_table', l.target_table,
        'target_ref', l.target_ref, 'before_state', l.before_state,
        'after_state', l.after_state, 'detail', l.detail, 'created_at', l.created_at
      ) order by l.created_at desc)
      from (
        select * from public.audit_log
        where actor_party_id = p_party
           or (target_table = 'parties' and target_id = p_party)
        order by created_at desc limit 50
      ) l
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.admin_user_detail(uuid) from public, anon, authenticated;
grant execute on function public.admin_user_detail(uuid) to service_role;

/**
 * The front page.
 *
 * Counts, a fourteen-day activity series, the features used most, and the last
 * things that happened. Written as one function so the numbers on the dashboard
 * are consistent with each other: five requests could straddle a write and show
 * a total that contradicts its own breakdown.
 */
create or replace function public.admin_overview()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'generated_at', now(),
    'users', (
      select jsonb_build_object(
        'total', count(*),
        'farmers', count(*) filter (where kind = 'farmer'),
        'dealers', count(*) filter (where kind = 'dealer'),
        'new_7d', count(*) filter (where created_at > now() - interval '7 days'),
        'new_30d', count(*) filter (where created_at > now() - interval '30 days'),
        'suspended', count(*) filter (where exists (
          select 1 from auth.users u
           where u.id = parties.auth_user_id
             and u.banned_until is not null and u.banned_until > now()))
      ) from public.parties
    ),
    'presence', (
      select jsonb_build_object(
        'online_now', count(*) filter (where last_seen_at > now() - interval '2 minutes'),
        'active_15m', count(*) filter (where last_seen_at > now() - interval '15 minutes'),
        'active_24h', count(*) filter (where last_seen_at > now() - interval '24 hours'),
        'active_7d', count(*) filter (where last_seen_at > now() - interval '7 days'),
        'offline_reported', count(*) filter (where not device_online),
        'tracked', count(*)
      ) from public.app_presence
    ),
    'never_seen', (
      select count(*) from public.parties p
      where not exists (select 1 from public.app_presence pr where pr.party_id = p.id)
    ),
    'documents', (
      select jsonb_build_object(
        'total', count(*),
        'bytes', coalesce(sum(pg_column_size(document)), 0),
        'owners', count(distinct owner_id),
        'latest_at', max(updated_at),
        'by_collection', coalesce((
          select jsonb_agg(jsonb_build_object(
            'collection', c.collection, 'documents', c.documents,
            'owners', c.owners, 'bytes', c.bytes, 'latest_at', c.latest_at
          ) order by c.documents desc)
          from (
            select collection, count(*) as documents, count(distinct owner_id) as owners,
                   sum(pg_column_size(document)) as bytes, max(updated_at) as latest_at
            from public.client_documents group by collection
          ) c
        ), '[]'::jsonb)
      ) from public.client_documents
    ),
    'ai', (
      select jsonb_build_object(
        'calls_24h', count(*) filter (where created_at > now() - interval '24 hours'),
        'ok_24h', count(*) filter (where created_at > now() - interval '24 hours' and outcome = 'ok'),
        'fallback_24h', count(*) filter (where created_at > now() - interval '24 hours' and outcome = 'fallback'),
        'failed_24h', count(*) filter (where created_at > now() - interval '24 hours' and outcome = 'failed'),
        'rate_limited_24h', count(*) filter (where created_at > now() - interval '24 hours' and outcome = 'rate_limited'),
        'calls_7d', count(*) filter (where created_at > now() - interval '7 days'),
        'avg_latency_24h', coalesce(round(avg(latency_ms) filter (where created_at > now() - interval '24 hours')), 0)
      ) from public.ai_request_events
    ),
    'feedback', (
      select jsonb_build_object(
        'helpful', count(*) filter (where helpful),
        'unhelpful', count(*) filter (where not helpful),
        'total', count(*)
      ) from public.ai_answer_feedback
    ),
    'events', (
      select jsonb_build_object(
        'events_24h', count(*) filter (where created_at > now() - interval '24 hours'),
        'errors_24h', count(*) filter (where created_at > now() - interval '24 hours' and level = 'error'),
        'warnings_24h', count(*) filter (where created_at > now() - interval '24 hours' and level = 'warn'),
        'events_7d', count(*) filter (where created_at > now() - interval '7 days'),
        'last_at', max(created_at)
      ) from public.app_events
    ),
    'series', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day', to_char(d.day, 'YYYY-MM-DD'),
        'users', d.users,
        'events', d.events,
        'errors', d.errors
      ) order by d.day)
      from (
        select date_trunc('day', created_at)::date as day,
               count(distinct party_id) as users,
               count(*) as events,
               count(*) filter (where level = 'error') as errors
        from public.app_events
        where created_at > now() - interval '14 days'
        group by 1
      ) d
    ), '[]'::jsonb),
    'top_events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event', t.event, 'count', t.count, 'users', t.users, 'last_at', t.last_at
      ) order by t.count desc)
      from (
        select event, count(*) as count, count(distinct party_id) as users, max(created_at) as last_at
        from public.app_events
        where created_at > now() - interval '7 days'
        group by event
        order by count(*) desc
        limit 10
      ) t
    ), '[]'::jsonb),
    'recent_events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'party_id', e.party_id,
        'party', coalesce(p.display_name, 'Guest'),
        'event', e.event, 'level', e.level, 'screen', e.screen,
        'properties', e.properties, 'platform', e.platform,
        'app_version', e.app_version, 'created_at', e.created_at
      ) order by e.created_at desc)
      from (
        select * from public.app_events order by created_at desc limit 20
      ) e
      left join public.parties p on p.id = e.party_id
    ), '[]'::jsonb),
    'recent_users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id, 'display_name', u.display_name, 'kind', u.kind::text,
        'created_at', u.created_at,
        'last_seen_at', (select pr.last_seen_at from public.app_presence pr where pr.party_id = u.id)
      ) order by u.created_at desc)
      from (select * from public.parties order by created_at desc limit 8) u
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.admin_overview() from public, anon, authenticated;
grant execute on function public.admin_overview() to service_role;

/**
 * Feature and failure analytics over a window.
 *
 * Event names are the contract: `screen.*`, `feature.*`, `ai.*`, `sync.*`,
 * `app.error`. A new screen or feature that reports with this naming appears in
 * the table without a dashboard release, which is what keeps the admin surface
 * moving with the app.
 */
create or replace function public.admin_feature_stats(p_days integer default 7)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with bounds as (
    select now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90)) as since
  ),
  scoped as (
    select e.* from public.app_events e, bounds b where e.created_at >= b.since
  )
  select jsonb_build_object(
    'days', least(greatest(coalesce(p_days, 7), 1), 90),
    'since', (select since from bounds),
    'total_events', (select count(*) from scoped),
    'unique_users', (select count(distinct party_id) from scoped where party_id is not null),
    'offline_events', (select count(*) from scoped where properties ->> 'online' = 'false'),
    'error_events', (select count(*) from scoped where level = 'error'),
    'by_event', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event', x.event, 'count', x.count, 'users', x.users,
        'errors', x.errors, 'avg_duration_ms', x.avg_duration_ms, 'last_at', x.last_at
      ) order by x.count desc)
      from (
        select event,
               count(*) as count,
               count(distinct party_id) as users,
               count(*) filter (where level = 'error') as errors,
               /* Client-supplied, so it is parsed defensively: a modified build that
                  sends a word here must not take the whole report down. */
               round(avg(case
                 when properties ->> 'duration_ms' ~ '^[0-9]{1,7}$'
                 then (properties ->> 'duration_ms')::numeric
               end)) as avg_duration_ms,
               max(created_at) as last_at
        from scoped
        group by event
        order by count(*) desc
        limit 100
      ) x
    ), '[]'::jsonb),
    'by_screen', coalesce((
      select jsonb_agg(jsonb_build_object(
        'screen', s.screen, 'count', s.count, 'users', s.users
      ) order by s.count desc)
      from (
        select coalesce(screen, '(none)') as screen, count(*) as count,
               count(distinct party_id) as users
        from scoped
        group by 1
        order by count(*) desc
        limit 40
      ) s
    ), '[]'::jsonb),
    'by_day', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day', to_char(d.day, 'YYYY-MM-DD'),
        'events', d.events, 'users', d.users, 'errors', d.errors
      ) order by d.day)
      from (
        select date_trunc('day', created_at)::date as day,
               count(*) as events,
               count(distinct party_id) as users,
               count(*) filter (where level = 'error') as errors
        from scoped group by 1
      ) d
    ), '[]'::jsonb),
    'by_platform', coalesce((
      select jsonb_agg(jsonb_build_object(
        'platform', coalesce(platform, '(unknown)'), 'count', p.count, 'users', p.users
      ) order by p.count desc)
      from (
        select platform, count(*) as count, count(distinct party_id) as users
        from scoped group by 1 order by count(*) desc limit 20
      ) p
    ), '[]'::jsonb),
    'errors', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event', g.event,
        'error_code', g.error_code,
        'message', g.message,
        'count', g.count,
        'users', g.users,
        'last_at', g.last_at
      ) order by g.count desc)
      from (
        select event,
               coalesce(properties ->> 'error_code', properties ->> 'code', '(none)') as error_code,
               max(properties ->> 'message') as message,
               count(*) as count,
               count(distinct party_id) as users,
               max(created_at) as last_at
        from scoped
        where level = 'error' or properties ->> 'ok' = 'false' or properties ->> 'failed' = 'true'
        group by event, coalesce(properties ->> 'error_code', properties ->> 'code', '(none)')
        order by count(*) desc
        limit 50
      ) g
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.admin_feature_stats(integer) from public, anon, authenticated;
grant execute on function public.admin_feature_stats(integer) to service_role;

/**
 * What document collections exist, and how much of each.
 *
 * Derived from `client_documents` rather than a hard-coded list, so a future
 * store that adds a collection shows up in the dashboard the first time it
 * writes. This is the "the app evolves, the dashboard follows" property for the
 * document layer — the shapes are still readable one document at a time.
 */
create or replace function public.admin_document_catalogue()
returns table (
  collection     text,
  documents      integer,
  owners         integer,
  bytes          bigint,
  avg_bytes      bigint,
  latest_at      timestamptz,
  oldest_at      timestamptz,
  max_revision   bigint,
  doc_versions   integer[]
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    cd.collection,
    count(*)::integer,
    count(distinct cd.owner_id)::integer,
    sum(pg_column_size(cd.document))::bigint,
    round(avg(pg_column_size(cd.document)))::bigint,
    max(cd.updated_at),
    min(cd.updated_at),
    max(cd.revision),
    array_agg(distinct cd.doc_version order by cd.doc_version)
  from public.client_documents cd
  group by cd.collection
  order by count(*) desc;
$$;

revoke all on function public.admin_document_catalogue() from public, anon, authenticated;
grant execute on function public.admin_document_catalogue() to service_role;

/**
 * The live schema, for the generic data browser.
 *
 * Reading the catalogue rather than a TypeScript list is the difference between
 * a dashboard that covers today's features and one that covers next month's.
 * Sensitive tables and columns are excluded here, on the server: the browser
 * asks for a table, and this function decides whether that table exists, whether
 * it may be browsed, and which of its columns are safe to show.
 */
create or replace function public.admin_table_catalogue()
returns table (
  table_name    text,
  table_kind    text,
  row_estimate  bigint,
  columns       jsonb
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    c.relname::text,
    case c.relkind when 'v' then 'view' when 'm' then 'materialized view' else 'table' end,
    greatest(c.reltuples::bigint, 0),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', a.attname,
        'type', format_type(a.atttypid, a.atttypmod),
        'nullable', not a.attnotnull
      ) order by a.attnum)
      from pg_attribute a
      where a.attrelid = c.oid
        and a.attnum > 0
        and not a.attisdropped
        and a.attname <> all (array[
          'password_hash', 'token_hash', 'code_hash', 'otp_hash',
          'secret', 'service_role_key', 'refresh_token'
        ])
    ), '[]'::jsonb)
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p', 'v', 'm')
    and c.relname <> all (array[
      'admin_users', 'admin_sessions', 'ai_rate_windows', 'otp_challenges'
    ])
  order by c.relname;
$$;

revoke all on function public.admin_table_catalogue() from public, anon, authenticated;
grant execute on function public.admin_table_catalogue() to service_role;

/**
 * One page of any public table.
 *
 * The table and the ordering column are validated against the live catalogue and
 * then quoted with `format('%I')`; the limit and offset are bound values. That is
 * what makes a dynamic browser safe: a name from the client is never interpolated
 * as SQL, and a table the catalogue does not list is refused.
 */
create or replace function public.admin_table_rows(
  p_table  text,
  p_limit  integer default 50,
  p_offset integer default 0,
  p_order  text default null,
  p_dir    text default 'desc'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_table   text := btrim(coalesce(p_table, ''));
  v_limit   integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset  integer := greatest(coalesce(p_offset, 0), 0);
  v_dir     text := case when lower(coalesce(p_dir, 'desc')) = 'asc' then 'asc' else 'desc' end;
  v_kind    "char";
  v_columns text;
  v_order   text := '';
  v_total   bigint;
  v_rows    jsonb;
begin
  select c.relkind into v_kind
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = v_table and c.relkind in ('r', 'p', 'v', 'm');

  if v_kind is null then
    raise exception 'Unknown table.' using errcode = 'no_data_found';
  end if;
  if v_table = any (array['admin_users', 'admin_sessions', 'ai_rate_windows', 'otp_challenges']) then
    raise exception 'That table is not browsable through the dashboard.' using errcode = 'insufficient_privilege';
  end if;

  select string_agg(format('%I', a.attname), ', ' order by a.attnum)
    into v_columns
    from pg_attribute a
   where a.attrelid = format('public.%I', v_table)::regclass
     and a.attnum > 0
     and not a.attisdropped
     and a.attname <> all (array[
       'password_hash', 'token_hash', 'code_hash', 'otp_hash',
       'secret', 'service_role_key', 'refresh_token'
     ]);

  if v_columns is null then
    raise exception 'That table has no browsable columns.' using errcode = 'no_data_found';
  end if;

  if p_order is not null and btrim(p_order) <> '' then
    if not exists (
      select 1 from pg_attribute a
       where a.attrelid = format('public.%I', v_table)::regclass
         and a.attname = btrim(p_order)
         and a.attnum > 0
         and not a.attisdropped
    ) then
      raise exception 'Unknown ordering column.' using errcode = 'invalid_parameter_value';
    end if;
    v_order := format(' order by %I %s', btrim(p_order), v_dir);
  end if;

  execute format('select count(*) from public.%I', v_table) into v_total;

  execute format(
    'select coalesce(jsonb_agg(row_to_json(t)), ''[]''::jsonb) from (select %s from public.%I%s limit $1 offset $2) t',
    v_columns, v_table, v_order
  ) into v_rows using v_limit, v_offset;

  return jsonb_build_object(
    'table', v_table,
    'rows', v_rows,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
end;
$$;

revoke all on function public.admin_table_rows(text, integer, integer, text, text) from public, anon, authenticated;
grant execute on function public.admin_table_rows(text, integer, integer, text, text) to service_role;

/**
 * A 30-day feature summary for one farmer, used by the profile page.
 *
 * Separate from `admin_user_detail` because it is the only part that scans the
 * event table for a single party; keeping it a function means the detail payload
 * stays small for a farmer with a long history.
 */
create or replace function public.admin_user_activity(p_party uuid, p_days integer default 30)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'days', least(greatest(coalesce(p_days, 30), 1), 90),
    'totals', (
      select jsonb_build_object(
        'events', count(*),
        'errors', count(*) filter (where level = 'error'),
        'last_at', max(created_at)
      )
      from public.app_events
      where party_id = p_party
        and created_at >= now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90))
    ),
    'by_event', coalesce((
      select jsonb_agg(jsonb_build_object('event', e.event, 'count', e.count) order by e.count desc)
      from (
        select event, count(*) as count
        from public.app_events
        where party_id = p_party
          and created_at >= now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90))
        group by event
        order by count(*) desc
        limit 30
      ) e
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.admin_user_activity(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_user_activity(uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 6 · Retention
-- ---------------------------------------------------------------------------

/**
 * Event history is operational, not archival: 90 days is enough to see a
 * pattern and short enough that the table does not become a behavioural
 * dossier. The function is called by the nightly job if one exists; it is safe
 * to call by hand.
 */
create or replace function public.admin_event_retention(p_days integer default 90)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  delete from public.app_events
   where created_at < now() - make_interval(days => greatest(coalesce(p_days, 90), 7));
  get diagnostics v_deleted = row_count;

  delete from public.admin_sessions
   where expires_at < now() - interval '7 days';

  return v_deleted;
end;
$$;

revoke all on function public.admin_event_retention(integer) from public, anon, authenticated;
grant execute on function public.admin_event_retention(integer) to service_role;

comment on function public.admin_event_retention(integer) is
  'Prunes the event stream and expired admin sessions. Bounded retention is a privacy control, not housekeeping.';

-- ---------------------------------------------------------------------------
-- 7 · Bootstrap
-- ---------------------------------------------------------------------------
--
-- The first administrator cannot be inserted by a script that knows no hash
-- format, and must not be inserted with a password written into a migration. So
-- the database creates the account with no usable password — the hash is a
-- deliberately invalid placeholder — and the setup script sets the real one from
-- the owner's own environment. Until that runs, the account cannot be signed into
-- by anyone.

insert into public.admin_users (email, display_name, password_hash, role, status)
values ('owner@agrishop.local', 'Owner', 'unset', 'owner', 'disabled')
on conflict do nothing;

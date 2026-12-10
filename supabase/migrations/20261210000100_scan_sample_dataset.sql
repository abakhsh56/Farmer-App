-- Farmer App · migration 0074 · the labelled scan dataset
--
-- The diagnosis model can only be trusted on Punjab fields when it is measured on
-- Punjab photos. That set did not exist: `docs/DIAGNOSIS-MODEL.md` records the two
-- public sets it was measured on instead, and the maize field score was 33%.
--
-- This migration starts the set. When a farmer presses "Not this" on a verdict,
-- the app offers to keep the photo, the crop he chose, the diagnosis he was shown
-- and the fact that he disagreed. That is the one label a farmer can give without
-- being asked to name a disease, and it is exactly the label the field score in
-- that document is computed from.
--
-- THE CONSENT RULE
--
-- Nothing is stored without the farmer saying yes. The photo is his own property,
-- so the screen asks before the upload, the upload path is refused without his
-- own auth id, and the recording function takes `p_consent` and raises unless it
-- is true. Three separate gates for one decision on purpose: a bug in the screen
-- cannot turn silence into consent.
--
-- WHY A NEW BUCKET AND A NEW TABLE, NOT `media_assets`
--
-- `media_assets` is the general home for uploads, and it cannot be used here for
-- the reason 0029 already documented: `media_class` is an enum and the chain is
-- applied as one transaction, so a value added by `alter type` cannot be used in
-- the same transaction that adds it. More importantly this is not an asset of the
-- farmer's — it is training data, with its own retention and its own readers.
-- Filing it under `scan_source` would give a training photo the retention of a
-- diagnosis the farmer asked for, which is the wrong owner.
--
-- WHAT A ROW MEANS
--
--   verdict = 'not_this'  the shown diagnosis is wrong for this photo. The true
--                         label is unknown, so `predicted_key` is a *negative*
--                         for one class, not a label for another.
--   verdict = 'helpful'   the shown diagnosis is right for this photo. A weak
--                         positive for `predicted_key`: it is his agreement, not
--                         an expert's confirmation, and the column says so.
--
-- `review_status` starts at `unreviewed` and exists so an expert can later confirm
-- a row before it is used to train, without a second table for that decision.

-- ---------------------------------------------------------------------------
-- The bucket
-- ---------------------------------------------------------------------------

-- Private, 10 MiB. Private because the photo is the farmer's own, and 10 MiB
-- because the app compresses a scan to ~400 kB — the cap is a ceiling for a
-- retried or uncompressed upload, not a target.
insert into storage.buckets (id, name, public, file_size_limit)
values ('scan-dataset', 'scan-dataset', false, 10485760)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Storage access: the owner's own folder, and a reviewer's read
-- ---------------------------------------------------------------------------
--
-- Paths are `{auth uid}/{uuid}.{ext}`, so ownership is a property of the path and
-- the recording function checks the same prefix. A farmer cannot upload into
-- another farmer's folder, and cannot cite an object he did not upload.

create policy scan_dataset_own_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'scan-dataset'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy scan_dataset_own_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'scan-dataset'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- A retried upload replaces the object at the same path, which is what an
-- upload that reached storage but whose row was refused needs. Scoped to the
-- owner's own folder, so a retry cannot overwrite anyone else's photo.
create policy scan_dataset_own_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'scan-dataset'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'scan-dataset'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Whoever trains or evaluates the model has to be able to read the photos.
-- `expert` is the capability `grant_expert_verification` already writes, so this
-- reuses the verification gate instead of inventing a second reviewer role.
create policy scan_dataset_reviewer_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'scan-dataset'
    and (
      public.has_capability('expert')
      or public.has_capability('admin')
    )
  );

-- ---------------------------------------------------------------------------
-- The rows
-- ---------------------------------------------------------------------------

create table public.scan_samples (
  id               uuid primary key default gen_random_uuid(),
  -- The farmer who gave the photo and the label.
  party_id         uuid not null references public.parties(id) on delete cascade,
  -- The gateway's opaque id for the verdict this photo belongs to. It joins the
  -- sample to the rating in `ai_answer_feedback` without storing either party's
  -- identity in a shared table.
  request_id       text not null,
  crop_code        text not null,
  verdict          text not null,
  -- The approved entry the farmer was shown, when there was one. A negative for
  -- this class, never a claim that the photo is something else.
  predicted_key    text,
  -- The confidence the gateway reported, 0–100. Kept so the field score can be
  -- compared with what the app told the farmer at the time.
  confidence       smallint not null,
  photo_path       text not null,
  photo_mime       text not null,
  photo_bytes      bigint not null,
  -- Which wording of the consent the farmer agreed to. A later change to the
  -- sentence is a new version, so an old row is never read under a new promise.
  consent_version  smallint not null default 1,
  -- `unreviewed` until an expert confirms the label; a model may not train on a
  -- row that nobody has checked, and the column is how that rule is enforceable.
  review_status    text not null default 'unreviewed',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint scan_samples_crop check (crop_code in ('cotton', 'wheat', 'maize', 'rice')),
  constraint scan_samples_verdict check (verdict in ('helpful', 'not_this')),
  constraint scan_samples_review check (review_status in ('unreviewed', 'confirmed', 'rejected')),
  constraint scan_samples_confidence check (confidence between 0 and 100),
  constraint scan_samples_request check (request_id ~ '^[A-Za-z0-9_-]{8,80}$'),
  constraint scan_samples_predicted check (
    predicted_key is null or predicted_key ~ '^[A-Za-z0-9_]{3,80}$'
  ),
  constraint scan_samples_photo check (
    length(btrim(photo_path)) between 1 and 400
    and photo_mime in ('image/jpeg', 'image/png', 'image/webp')
    and photo_bytes > 0
    and photo_bytes <= 10485760
  ),
  -- One sample per verdict, per farmer. A farmer who changes his mind updates the
  -- row rather than filing a second, contradictory label for the same photo.
  constraint scan_samples_once unique (party_id, request_id)
);

create index scan_samples_crop_idx on public.scan_samples (crop_code, verdict, created_at desc);

alter table public.scan_samples enable row level security;
revoke all on public.scan_samples from public, anon, authenticated;

-- Farmers do not read this table: there is nothing in it for them, and a list of
-- everyone's photos is not a thing a farmer should be able to ask for.
create policy scan_samples_reviewer_read on public.scan_samples
  for select to authenticated
  using (
    public.has_capability('expert')
    or public.has_capability('admin')
  );

comment on table public.scan_samples is
  'Field photos kept with the farmer''s consent, the crop he chose and his verdict on the diagnosis. The only local ground truth this project has; see docs/DIAGNOSIS-MODEL.md.';
comment on column public.scan_samples.predicted_key is
  'The approved entry shown to the farmer. For `not_this` it is a negative for this class, not a label for another one.';
comment on column public.scan_samples.review_status is
  'A model may not train on a row that has not been checked by an expert; `unreviewed` is the default and the honest state of a fresh sample.';

-- ---------------------------------------------------------------------------
-- Recording: the consent is a parameter, not an assumption
-- ---------------------------------------------------------------------------

create or replace function public.record_scan_sample(
  p_request_id    text,
  p_crop_code     text,
  p_verdict       text,
  p_predicted_key text,
  p_confidence    integer,
  p_photo_path    text,
  p_photo_mime    text,
  p_photo_bytes   bigint,
  p_consent       boolean
)
returns public.scan_samples
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_party uuid := public.current_party_id();
  v_uid   text := auth.uid()::text;
  v_key   text := nullif(btrim(coalesce(p_predicted_key, '')), '');
  v_row   public.scan_samples;
begin
  -- A guest has no party, and a photo that cannot be attributed to the farmer who
  -- agreed to it cannot be kept.
  if v_party is null then
    raise exception 'Keeping a sample requires an identified farmer.' using errcode = 'insufficient_privilege';
  end if;

  -- The rule, at the last gate: no consent, no row. The screen asks and the
  -- bucket refuses an anonymous path; this refuses a caller that skipped both.
  if p_consent is not true then
    raise exception 'A sample is kept only with the farmer''s consent.' using errcode = 'insufficient_privilege';
  end if;

  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9_-]{8,80}$' then
    raise exception 'A valid request id is required.' using errcode = 'check_violation';
  end if;

  if p_crop_code is null or p_crop_code not in ('cotton', 'wheat', 'maize', 'rice') then
    raise exception 'A sample must name one of the supported crops.' using errcode = 'check_violation';
  end if;

  if p_verdict is null or p_verdict not in ('helpful', 'not_this') then
    raise exception 'A sample must carry the farmer''s verdict.' using errcode = 'check_violation';
  end if;

  if v_key is not null and v_key !~ '^[A-Za-z0-9_]{3,80}$' then
    raise exception 'The predicted entry is not a valid key.' using errcode = 'check_violation';
  end if;

  if p_confidence is null or p_confidence < 0 or p_confidence > 100 then
    raise exception 'Confidence must be a percentage.' using errcode = 'check_violation';
  end if;

  -- The photo must sit in the caller's own upload folder. Without this a row
  -- could cite any object in the bucket, including another farmer's photo.
  if p_photo_path is null or p_photo_path not like v_uid || '/%' then
    raise exception 'A sample photo must be inside your own upload folder.' using errcode = 'insufficient_privilege';
  end if;

  if p_photo_mime is null or p_photo_mime not in ('image/jpeg', 'image/png', 'image/webp') then
    raise exception 'A sample photo must be a JPEG, PNG or WebP image.' using errcode = 'check_violation';
  end if;

  if p_photo_bytes is null or p_photo_bytes <= 0 or p_photo_bytes > 10485760 then
    raise exception 'A sample photo must be between 1 byte and 10 MB.' using errcode = 'check_violation';
  end if;

  insert into public.scan_samples (
    party_id, request_id, crop_code, verdict, predicted_key, confidence,
    photo_path, photo_mime, photo_bytes, consent_version
  ) values (
    v_party, p_request_id, p_crop_code, p_verdict, v_key, p_confidence,
    btrim(p_photo_path), p_photo_mime, p_photo_bytes, 1
  )
  on conflict (party_id, request_id) do update
    set crop_code     = excluded.crop_code,
        verdict       = excluded.verdict,
        predicted_key = excluded.predicted_key,
        confidence    = excluded.confidence,
        photo_path    = excluded.photo_path,
        photo_mime    = excluded.photo_mime,
        photo_bytes   = excluded.photo_bytes,
        consent_version = excluded.consent_version,
        -- A label that changed is a label nobody has checked again.
        review_status = 'unreviewed',
        updated_at    = now()
  returning * into v_row;

  return v_row;
end;
$$;

comment on function public.record_scan_sample(text, text, text, text, integer, text, text, bigint, boolean) is
  'Keeps one consented field photo with its crop and the farmer''s verdict. The party is the caller''s own, the path must be in the caller''s own folder, and a call without consent is refused.';

revoke all on function public.record_scan_sample(text, text, text, text, integer, text, text, bigint, boolean) from public;
revoke all on function public.record_scan_sample(text, text, text, text, integer, text, text, bigint, boolean) from anon;
grant execute on function public.record_scan_sample(text, text, text, text, integer, text, text, bigint, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Review: the expert's decision, and only the expert's
-- ---------------------------------------------------------------------------

create or replace function public.review_scan_sample(
  p_sample_id uuid,
  p_status    text
)
returns public.scan_samples
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.scan_samples;
begin
  if not (public.has_capability('expert') or public.has_capability('admin')) then
    raise exception 'Reviewing a sample requires the expert capability.' using errcode = 'insufficient_privilege';
  end if;
  if p_status is null or p_status not in ('unreviewed', 'confirmed', 'rejected') then
    raise exception 'Unknown review status.' using errcode = 'check_violation';
  end if;

  update public.scan_samples
     set review_status = p_status,
         updated_at = now()
   where id = p_sample_id
  returning * into v_row;

  if v_row.id is null then
    raise exception 'No such sample.' using errcode = 'no_data_found';
  end if;
  return v_row;
end;
$$;

comment on function public.review_scan_sample(uuid, text) is
  'Marks a kept sample confirmed or rejected. Only an expert or admin may call it, because a confirmed label is what a model is allowed to train on.';

revoke all on function public.review_scan_sample(uuid, text) from public;
revoke all on function public.review_scan_sample(uuid, text) from anon;
grant execute on function public.review_scan_sample(uuid, text) to authenticated;

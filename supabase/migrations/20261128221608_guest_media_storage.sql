-- Guest photo evidence storage bucket, RLS policies, and media_attachments tracking table.
--
-- Security model:
--   * Bucket `guest-evidence` is PRIVATE (`public = false`, 8 MiB per-object cap, image MIME allowlist).
--   * No `anon` access. No direct guest `SELECT`/`INSERT`/`UPDATE`/`DELETE` on `storage.objects`:
--     guests upload via API-issued signed upload URLs or multipart API, and read ONLY their own
--     objects via short-lived signed URLs issued by the API after ownership verification.
--   * Staff (`auditor`, `admin`) of the same organization may read objects under `org/<orgId>/...`.
--   * `public.media_attachments` is staff-only in RLS (same privacy boundary as `public.cases` and
--     `public.guest_intakes`), so internal vision observations/confidence never leak via PostgREST.

-- ---------------------------------------------------------------------------
-- 1. Private Supabase Storage bucket: `guest-evidence`
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'guest-evidence',
  'guest-evidence',
  false,
  8388608,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
)
on conflict (id) do update
set public = false,
    file_size_limit = 8388608,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

-- Staff of the organization can read objects under their own org prefix.
-- Guests have no direct storage.objects policy: they read only via API-issued signed URLs.
drop policy if exists guest_evidence_select_staff on storage.objects;
create policy guest_evidence_select_staff
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'guest-evidence'
    and (select private.current_user_role()) in ('auditor', 'admin')
    and (storage.foldername(name))[1] = 'org'
    and (storage.foldername(name))[2] = (select private.current_user_org_id())::text
    and (storage.foldername(name))[3] in ('case', 'intake')
  );

-- ---------------------------------------------------------------------------
-- 2. Media attachments table (tracks intake & case photo uploads + vision analysis)
-- ---------------------------------------------------------------------------

create table public.media_attachments (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  uploader_user_id    uuid not null,
  intake_id           uuid,
  case_id             uuid,
  message_id          uuid,
  evidence_id         uuid,
  client_upload_id    text not null check (length(client_upload_id) between 8 and 200),
  storage_bucket      text not null default 'guest-evidence'
    check (storage_bucket = 'guest-evidence'),
  storage_path        text not null unique
    check (
      storage_path ~ '^org/[0-9a-f-]{36}/(case|intake)/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|heic|bin)$'
    ),
  status              text not null default 'pending_upload'
    check (status in ('pending_upload', 'finalized', 'analyzed', 'rejected', 'analysis_failed')),
  detected_mime       text
    check (detected_mime is null or detected_mime in ('image/jpeg', 'image/png', 'image/webp', 'image/heic')),
  byte_size           integer
    check (byte_size is null or (byte_size > 0 and byte_size <= 8388608)),
  sha256              text
    check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  exif_stripped       boolean not null default false,
  -- Vision model analysis (provenance: source=guest_photo, observedBy=model, verifiedFact=false).
  analysis            jsonb
    check (analysis is null or jsonb_typeof(analysis) = 'object'),
  analysis_model      text,
  analysis_latency_ms integer
    check (analysis_latency_ms is null or analysis_latency_ms >= 0),
  analyzed_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint media_attachments_id_org_key unique (id, organization_id),
  constraint media_attachments_client_id_key unique (organization_id, uploader_user_id, client_upload_id),
  constraint media_attachments_target_check
    check (intake_id is not null or case_id is not null),
  constraint media_attachments_finalized_fields_check
    check (
      status not in ('finalized', 'analyzed')
      or (
        detected_mime is not null
        and byte_size is not null
        and sha256 is not null
        and exif_stripped = true
        and storage_path ~ '\.(jpg|png|webp|heic)$'
      )
    ),
  constraint media_attachments_uploader_fkey
    foreign key (uploader_user_id, organization_id)
    references public.profiles (id, org_id),
  constraint media_attachments_intake_fkey
    foreign key (intake_id, organization_id)
    references public.guest_intakes (id, organization_id),
  constraint media_attachments_case_fkey
    foreign key (case_id, organization_id)
    references public.cases (id, organization_id),
  constraint media_attachments_message_fkey
    foreign key (message_id, organization_id)
    references public.messages (id, organization_id),
  constraint media_attachments_evidence_fkey
    foreign key (evidence_id, organization_id)
    references public.evidence (id, organization_id)
);

comment on table public.media_attachments is
  'Guest photo attachments stored in private bucket guest-evidence. Finalized via server magic-byte validation, EXIF/GPS stripping, and sha256. Vision observations carry mandatory provenance (source=guest_photo, observedBy=model, verifiedFact=false) and are staff-only in RLS.';

create index media_attachments_organization_idx
  on public.media_attachments (organization_id);
create index media_attachments_case_idx
  on public.media_attachments (case_id, organization_id)
  where case_id is not null;
create index media_attachments_intake_idx
  on public.media_attachments (intake_id, organization_id)
  where intake_id is not null;
create index media_attachments_uploader_idx
  on public.media_attachments (uploader_user_id, organization_id);
create index media_attachments_pending_analysis_idx
  on public.media_attachments (case_id, organization_id, created_at)
  where status = 'finalized' and case_id is not null;

create trigger media_attachments_set_updated_at
  before update on public.media_attachments
  for each row execute function private.set_updated_at();

-- Privileges + RLS (staff-only SELECT; writes only through server service role)
revoke all on public.media_attachments from public, anon, authenticated;
grant select on public.media_attachments to authenticated;
grant all on public.media_attachments to service_role;

alter table public.media_attachments enable row level security;

create policy media_attachments_select_staff
  on public.media_attachments
  for select
  to authenticated
  using (
    (select private.current_user_role()) in ('auditor', 'admin')
    and organization_id = (select private.current_user_org_id())
  );

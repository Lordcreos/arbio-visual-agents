-- Domain schema, part 1/4 (WP-B2): inventory imported from the Arbio dataset
-- (property hierarchy, units, reservations, people, cleaning/repair jobs) and
-- versioned knowledge documents.
--
-- Shapes mirror packages/contracts/src/property.ts and knowledge.ts in
-- snake_case. Conventions used by every domain table:
--   * organization_id on every row.
--   * Composite foreign keys (child_fk, organization_id) -> parent
--     (id, organization_id): a row can never reference a parent that belongs
--     to another organization, whatever the writer does.
--   * Enumerations are text + CHECK (values copied from the contracts), so a
--     contract change is a one-line migration instead of an enum rewrite.
--   * Money is integer minor units plus an ISO-4217 currency.
-- Privileges, RLS and Realtime are set for all domain tables in part 4/4.

-- ---------------------------------------------------------------------------
-- Additions to the identity tables (additive only)
-- ---------------------------------------------------------------------------

-- Organization.externalRef: Arbio dataset organisationId, for traceability.
alter table public.organizations
  add column external_ref text;

alter table public.organizations
  add constraint organizations_external_ref_key unique (external_ref);

comment on column public.organizations.external_ref is
  'Arbio dataset organisationId of the imported fixtures (null for tenants without an import).';

-- Target of composite foreign keys that link a domain row to a user of the
-- SAME organization (reservations.customer_user_id, review_decisions.auditor_user_id, ...).
alter table public.profiles
  add constraint profiles_id_org_id_key unique (id, org_id);

-- ---------------------------------------------------------------------------
-- Property hierarchy: city -> property -> building
-- ---------------------------------------------------------------------------

create table public.property_nodes (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references public.organizations (id) on delete restrict,
  external_ref       text not null check (length(external_ref) > 0),
  layer              text not null check (layer in ('city', 'property', 'building')),
  pms_id             text not null check (length(pms_id) > 0),
  parent_pms_id      text,
  name               text not null check (length(name) > 0),
  city               text,
  country            text check (country is null or length(country) = 2),
  full_address       text,
  operational_notes  text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint property_nodes_id_org_key unique (id, organization_id),
  constraint property_nodes_org_external_ref_key unique (organization_id, external_ref),
  constraint property_nodes_org_pms_id_key unique (organization_id, pms_id),
  constraint property_nodes_parent_fkey
    foreign key (organization_id, parent_pms_id)
    references public.property_nodes (organization_id, pms_id)
);

comment on table public.property_nodes is
  'City / property / building nodes of the Arbio hierarchy. operational_notes is free text that may be stale: agents treat it as unverified.';

create index property_nodes_parent_idx
  on public.property_nodes (organization_id, parent_pms_id);

-- ---------------------------------------------------------------------------
-- Units (apartments)
-- ---------------------------------------------------------------------------

create table public.units (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations (id) on delete restrict,
  external_ref          text not null check (length(external_ref) > 0),
  pms_id                text not null check (length(pms_id) > 0),
  parent_pms_id         text,
  listing_ref           text not null check (length(listing_ref) > 0),
  sku                   text,
  name                  text not null check (length(name) > 0),
  unit_type             text,
  floor                 integer,
  location_in_building  text,
  max_occupancy         integer not null check (max_occupancy > 0),
  max_pets_allowed      integer check (max_pets_allowed is null or max_pets_allowed >= 0),
  technical             jsonb not null check (jsonb_typeof(technical) = 'object'),
  wifi                  jsonb check (wifi is null or jsonb_typeof(wifi) = 'object'),
  operational_notes     text,
  check_in_steps        jsonb not null default '[]'::jsonb check (jsonb_typeof(check_in_steps) = 'array'),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint units_id_org_key unique (id, organization_id),
  constraint units_org_external_ref_key unique (organization_id, external_ref),
  constraint units_org_pms_id_key unique (organization_id, pms_id),
  constraint units_parent_fkey
    foreign key (organization_id, parent_pms_id)
    references public.property_nodes (organization_id, pms_id)
);

comment on table public.units is
  'Apartments. Never readable by guests through the Data API: wifi and operational_notes are internal and are only disclosed by a server tool to the verified guest of an active reservation.';
comment on column public.units.wifi is
  'INTERNAL. {ssid, password, routerLocation}. Never exposed to guests by RLS.';

create index units_parent_idx
  on public.units (organization_id, parent_pms_id);

-- ---------------------------------------------------------------------------
-- Reservations
-- ---------------------------------------------------------------------------

create table public.reservations (
  id                      uuid primary key default gen_random_uuid(),
  organization_id         uuid not null references public.organizations (id) on delete restrict,
  external_ref            text not null check (length(external_ref) > 0),
  unit_id                 uuid not null,
  -- auth user of the guest account linked to this reservation (null until linked).
  customer_user_id        uuid,
  channel_name            text not null check (length(channel_name) > 0),
  channel_reservation_id  text,
  listing_name            text not null,
  lifecycle_state         text not null
    check (lifecycle_state in ('pre_checkin', 'confirmed', 'during_stay', 'completed', 'cancelled')),
  payment_state           text not null
    check (payment_state in ('paid', 'awaiting_charge', 'partially_refunded', 'refunded', 'pending', 'partially_paid')),
  arrival_date            date not null,
  departure_date          date not null,
  check_in_time           time,
  check_out_time          time,
  total_price_minor       bigint not null check (total_price_minor >= 0),
  total_price_currency    text not null check (total_price_currency ~ '^[A-Z]{3}$'),
  total_paid_minor        bigint not null check (total_paid_minor >= 0),
  total_paid_currency     text not null check (total_paid_currency ~ '^[A-Z]{3}$'),
  -- ReservationGuest (name, contact, composition). PII: the guest themself and staff only.
  guest                   jsonb not null check (jsonb_typeof(guest) = 'object'),
  guest_notes             text,
  cancellation_policy     text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint reservations_id_org_key unique (id, organization_id),
  constraint reservations_org_external_ref_key unique (organization_id, external_ref),
  constraint reservations_dates_check check (departure_date >= arrival_date),
  constraint reservations_unit_fkey
    foreign key (unit_id, organization_id)
    references public.units (id, organization_id),
  -- The linked account must be a profile of the same organization. Deleting
  -- the account unlinks the reservation instead of deleting it.
  constraint reservations_customer_fkey
    foreign key (customer_user_id, organization_id)
    references public.profiles (id, org_id)
    on delete set null (customer_user_id)
);

comment on table public.reservations is
  'Reservations imported from the Arbio dataset. customer_user_id links a reservation to the authenticated guest account; guests read only their own.';

create index reservations_unit_idx
  on public.reservations (unit_id, organization_id);
create index reservations_customer_idx
  on public.reservations (customer_user_id, organization_id);

-- ---------------------------------------------------------------------------
-- People: teams, employees, technicians, cleaners, owners
-- ---------------------------------------------------------------------------

create table public.staff_members (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete restrict,
  external_ref         text not null check (length(external_ref) > 0),
  type                 text not null
    check (type in ('Team', 'Employee', 'Technician', 'Cleaner', 'Owner', 'Tool', 'System')),
  name                 text not null check (length(name) > 0),
  description          text,
  parent_external_ref  text,
  languages            text[] not null default '{}',
  city                 text,
  availability         text,
  contacts             jsonb not null default '[]'::jsonb check (jsonb_typeof(contacts) = 'array'),
  active               boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint staff_members_id_org_key unique (id, organization_id),
  constraint staff_members_org_external_ref_key unique (organization_id, external_ref),
  constraint staff_members_parent_fkey
    foreign key (organization_id, parent_external_ref)
    references public.staff_members (organization_id, external_ref)
);

comment on table public.staff_members is
  'Dataset people[]: teams and the humans/vendors behind them. Routing targets, not login accounts. Contains staff contact data: internal.';

create index staff_members_parent_idx
  on public.staff_members (organization_id, parent_external_ref);

-- ---------------------------------------------------------------------------
-- Cleaning & repair plan ("jobs" in the dataset)
-- ---------------------------------------------------------------------------

create table public.service_jobs (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  external_ref     text not null check (length(external_ref) > 0),
  unit_id          uuid not null,
  reservation_id   uuid,
  name             text not null,
  department       text not null check (department in ('housekeeping', 'maintenance')),
  status           text not null check (status in ('not_started', 'in_progress', 'finished', 'cancelled')),
  scheduled_date   date,
  scheduled_time   time,
  finished_at      timestamptz,
  assignees        text[] not null default '{}',
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint service_jobs_id_org_key unique (id, organization_id),
  constraint service_jobs_org_external_ref_key unique (organization_id, external_ref),
  constraint service_jobs_unit_fkey
    foreign key (unit_id, organization_id)
    references public.units (id, organization_id),
  constraint service_jobs_reservation_fkey
    foreign key (reservation_id, organization_id)
    references public.reservations (id, organization_id)
);

comment on table public.service_jobs is
  'Imported cleaning and maintenance plan. Historical context for agents; new work is tracked in service_requests.';

create index service_jobs_unit_idx
  on public.service_jobs (unit_id, organization_id);
create index service_jobs_reservation_idx
  on public.service_jobs (reservation_id, organization_id);

-- ---------------------------------------------------------------------------
-- Knowledge documents (knowledge/*.yaml validated with contracts/knowledge.ts)
-- ---------------------------------------------------------------------------

create table public.knowledge_documents (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete restrict,
  kind             text not null
    check (kind in (
      'guest_catalog', 'cases', 'triage', 'routing', 'playbook',
      'compensation_policy', 'kb_entry', 'agent_instructions'
    )),
  doc_id           text not null check (length(doc_id) > 0),
  version          integer not null check (version > 0),
  body             jsonb not null check (jsonb_typeof(body) = 'object'),
  -- Path of the source file relative to the knowledge directory.
  source_path      text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint knowledge_documents_id_org_key unique (id, organization_id),
  constraint knowledge_documents_doc_version_key unique (organization_id, kind, doc_id, version)
);

comment on table public.knowledge_documents is
  'Versioned playbooks, triage rules, routing, catalog, demo compensation policy and KB entries. The current document of a (kind, doc_id) is the highest version. Internal: never readable by guests.';

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------

create trigger property_nodes_set_updated_at
  before update on public.property_nodes
  for each row execute function private.set_updated_at();
create trigger units_set_updated_at
  before update on public.units
  for each row execute function private.set_updated_at();
create trigger reservations_set_updated_at
  before update on public.reservations
  for each row execute function private.set_updated_at();
create trigger staff_members_set_updated_at
  before update on public.staff_members
  for each row execute function private.set_updated_at();
create trigger service_jobs_set_updated_at
  before update on public.service_jobs
  for each row execute function private.set_updated_at();
create trigger knowledge_documents_set_updated_at
  before update on public.knowledge_documents
  for each row execute function private.set_updated_at();

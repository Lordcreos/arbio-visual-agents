-- Domain schema, part 4/4 (WP-B2): privileges, row level security, the guest
-- projection view and the Realtime publication for every domain table.
--
-- Access model (same as the identity layer):
--   * anon: nothing.
--   * authenticated: SELECT only, filtered by RLS. There is NO insert / update /
--     delete policy and no write grant: every write goes through the server
--     (service role or DATABASE_URL) with explicit organization and permission
--     checks.
--   * Staff (auditor, admin): read every row of their own organization.
--   * Guest: reads only what belongs to them AND is meant for them:
--       reservations        linked to their account
--       conversations       their own
--       messages            visibility = 'public' in their conversations
--       guest_case_states   projection of their cases (view public_cases)
--       compensations       their own, once issued
--       refund_requests     of their reservations, once past the internal proposal
--       evidence            rows the server marked guest_visible on their cases
--     Nothing else: no cases (internal columns), action_events, agent_runs,
--     tasks, triage decisions, approval requests, knowledge, units, staff.
--   * One permissive SELECT policy per table, `to authenticated`. Helpers are
--     wrapped in (select ...) so they run once per statement and never receive
--     a row column.

-- ---------------------------------------------------------------------------
-- Default privileges: new objects in public are closed unless granted here.
-- (Supabase grants ALL to anon / authenticated by default.)
-- ---------------------------------------------------------------------------

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;
-- Functions are executable by PUBLIC unless revoked at the role level.
alter default privileges for role postgres
  revoke execute on functions from public;

-- ---------------------------------------------------------------------------
-- Privileges + RLS on every domain table
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'property_nodes', 'units', 'reservations', 'staff_members', 'service_jobs',
    'knowledge_documents',
    'conversations', 'messages', 'call_sessions', 'guest_intakes',
    'cases', 'guest_case_states',
    'tasks', 'task_dependencies', 'agent_runs', 'delegations',
    'triage_jobs', 'triage_decisions',
    'service_requests', 'evidence', 'human_tasks', 'conversation_controls',
    'approval_requests', 'review_decisions',
    'compensations', 'payment_records', 'refund_requests',
    'action_events', 'outbox_messages', 'idempotency_keys'
  ]
  loop
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

-- Staff policies filter on organization_id: give every table an index that
-- leads with it (the others already have one through a unique constraint).
do $$
declare
  t text;
begin
  foreach t in array array[
    'conversations', 'messages', 'call_sessions', 'guest_intakes', 'guest_case_states',
    'tasks', 'task_dependencies', 'agent_runs', 'delegations',
    'triage_jobs', 'triage_decisions',
    'service_requests', 'evidence', 'human_tasks', 'conversation_controls',
    'approval_requests', 'review_decisions'
  ]
  loop
    execute format('create index %I on public.%I (organization_id)', t || '_organization_idx', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff-only tables: auditors and admins read their own organization.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'property_nodes', 'units', 'staff_members', 'service_jobs', 'knowledge_documents',
    'call_sessions', 'guest_intakes', 'cases',
    'tasks', 'task_dependencies', 'agent_runs', 'delegations',
    'triage_jobs', 'triage_decisions',
    'service_requests', 'human_tasks', 'conversation_controls',
    'approval_requests', 'review_decisions',
    'payment_records',
    'action_events', 'outbox_messages', 'idempotency_keys'
  ]
  loop
    execute format(
      $policy$
        create policy %I
          on public.%I
          for select
          to authenticated
          using (
            (select private.current_user_role()) in ('auditor', 'admin')
            and organization_id = (select private.current_user_org_id())
          )
      $policy$,
      t || '_select_staff', t
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables a guest may read in part: staff of the organization OR the owner.
-- ---------------------------------------------------------------------------

create policy reservations_select_authorized
  on public.reservations
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or customer_user_id = (select auth.uid())
  );

create policy conversations_select_authorized
  on public.conversations
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or customer_user_id = (select auth.uid())
  );

-- Guests never read internal messages (notes, specialist results).
create policy messages_select_authorized
  on public.messages
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or (
      visibility = 'public'
      and conversation_id in (
        select c.id
        from public.conversations c
        where c.customer_user_id = (select auth.uid())
      )
    )
  );

create policy guest_case_states_select_authorized
  on public.guest_case_states
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or customer_user_id = (select auth.uid())
  );

-- Proposed / pending / approved / rejected / cancelled benefits stay internal:
-- the guest sees a benefit (and its code) only once it has been issued.
create policy compensations_select_authorized
  on public.compensations
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or (
      holder_user_id = (select auth.uid())
      and status in ('issued', 'delivered', 'redeemed', 'expired')
    )
  );

-- Internal proposals and cancelled refunds are not shown to the guest
-- (same cut as toPublicCase in the contracts).
create policy refund_requests_select_authorized
  on public.refund_requests
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or (
      status not in ('proposed', 'cancelled')
      and reservation_id in (
        select r.id
        from public.reservations r
        where r.customer_user_id = (select auth.uid())
      )
    )
  );

create policy evidence_select_authorized
  on public.evidence
  for select
  to authenticated
  using (
    (
      (select private.current_user_role()) in ('auditor', 'admin')
      and organization_id = (select private.current_user_org_id())
    )
    or (
      guest_visible
      and case_id in (
        select g.id
        from public.guest_case_states g
        where g.customer_user_id = (select auth.uid())
      )
    )
  );

-- ---------------------------------------------------------------------------
-- Guest projection view (stable read interface over guest_case_states).
-- security_invoker: the caller's RLS on guest_case_states applies.
-- ---------------------------------------------------------------------------

create view public.public_cases
with (security_invoker = true)
as
select
  g.id,
  g.organization_id,
  g.conversation_id,
  g.reservation_id,
  g.reference,
  g.category,
  g.subcategory,
  g.operational_status,
  g.control_mode,
  g.triage_state,
  g.handled_by,
  g.version,
  g.created_at,
  g.updated_at,
  g.resolved_at
from public.guest_case_states g;

comment on view public.public_cases is
  'Guest-safe case projection (AC17). Contains no internal column; rows are filtered by the RLS of guest_case_states.';

revoke all on public.public_cases from public, anon, authenticated;
grant select on public.public_cases to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Realtime: only what the web needs. postgres_changes applies the RLS above
-- per subscriber, so a guest receives only public messages of their own
-- conversations and their own guest_case_states rows; cases, action_events,
-- approval_requests and agent_runs reach staff of the organization only.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end;
$$;

alter publication supabase_realtime add table
  public.messages,
  public.guest_case_states,
  public.cases,
  public.action_events,
  public.approval_requests,
  public.agent_runs;

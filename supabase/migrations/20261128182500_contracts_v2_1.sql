-- Contracts v2.1 schema migration (multi-tenant geo/clock + full knowledge_documents kinds + v2.1 events):
--   1. Widen `public.knowledge_documents.kind` CHECK to match all 12 `KNOWLEDGE_DOCUMENT_KINDS`
--      in `packages/contracts/src/knowledge.ts` (+agent_definition, +service_standards, +service_rubric).
--   2. Add IANA `timezone` to `public.property_nodes` (which already has ISO-3166-1 alpha-2 `country`)
--      and add optional `timezone` & `country` to `public.units`, plus tenant defaults
--      (`case_reference_prefix`, `default_timezone`, `default_country`) to `public.organizations`,
--      mirroring `packages/contracts/src/property.ts` and `packages/contracts/src/identity.ts`.
--   3. Widen `public.action_events.type` CHECK with v2.1 guest status action events
--      (`guest.human_requested`, `guest.resolution_feedback`) from `packages/contracts/src/events.ts`.

-- ---------------------------------------------------------------------------
-- 1. Expanded `knowledge_documents.kind` CHECK (all 12 KNOWLEDGE_DOCUMENT_KINDS)
-- ---------------------------------------------------------------------------

alter table public.knowledge_documents
  drop constraint knowledge_documents_kind_check,
  add constraint knowledge_documents_kind_check
    check (kind in (
      'guest_catalog',
      'cases',
      'triage',
      'routing',
      'playbook',
      'compensation_policy',
      'kb_entry',
      'agent_instructions',
      'first_reply_templates',
      'agent_definition',
      'service_standards',
      'service_rubric'
    ));

comment on table public.knowledge_documents is
  'Versioned tenant knowledge documents (playbooks, triage, routing, catalog, compensation policy, KB entries, agent instructions/definitions, first-reply templates, service standards, service rubric). Internal: staff-only.';

-- ---------------------------------------------------------------------------
-- 2. Multi-tenant timezone & country columns (`property_nodes`, `units`, `organizations`)
-- ---------------------------------------------------------------------------

-- PropertyNode already has `country` (2-char ISO-3166-1 alpha-2); add IANA `timezone`.
alter table public.property_nodes
  add column timezone text
    check (
      timezone is null
      or (
        length(timezone) between 1 and 64
        and timezone ~ '^(UTC|[A-Za-z]+/[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)?)$'
      )
    );

comment on column public.property_nodes.timezone is
  'IANA timezone identifier (e.g. Europe/Berlin, Europe/Vienna, America/New_York, UTC), inherited down city -> property -> building -> unit.';

-- Unit v2.1 optional geo/clock overrides (inherited from parent property_nodes when null).
alter table public.units
  add column timezone text
    check (
      timezone is null
      or (
        length(timezone) between 1 and 64
        and timezone ~ '^(UTC|[A-Za-z]+/[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)?)$'
      )
    ),
  add column country text
    check (country is null or country ~ '^[A-Z]{2}$');

comment on column public.units.timezone is
  'Optional IANA timezone override for the unit (inherits from building/property/city/org when null).';
comment on column public.units.country is
  'Optional ISO-3166-1 alpha-2 country code override for the unit (inherits from property/city/org when null).';

-- Organization v2.1 multi-tenant defaults (packages/contracts/src/identity.ts).
alter table public.organizations
  add column case_reference_prefix text
    check (case_reference_prefix is null or case_reference_prefix ~ '^[A-Z]{2,6}$'),
  add column default_timezone text
    check (
      default_timezone is null
      or (
        length(default_timezone) between 1 and 64
        and default_timezone ~ '^(UTC|[A-Za-z]+/[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)?)$'
      )
    ),
  add column default_country text
    check (default_country is null or default_country ~ '^[A-Z]{2}$');

comment on column public.organizations.case_reference_prefix is
  'Prefix for human-readable case references (2-6 uppercase ASCII letters, e.g. ARB, SOL).';
comment on column public.organizations.default_timezone is
  'Default IANA timezone for the organization when a property/unit does not specify one.';
comment on column public.organizations.default_country is
  'Default ISO-3166-1 alpha-2 country code for the organization (emergency numbers & defaults).';

-- ---------------------------------------------------------------------------
-- 3. Expanded `action_events.type` CHECK (+2 v2.1 guest status action events)
-- ---------------------------------------------------------------------------

alter table public.action_events
  drop constraint action_events_type_check,
  add constraint action_events_type_check
    check (type in (
      'intake.submitted',
      'case.created', 'case.triaged', 'case.status_changed', 'case.reopened', 'case.resolved',
      'task.delegated', 'task.started', 'task.waiting', 'task.completed', 'task.failed',
      'run.started', 'run.completed', 'run.failed',
      'service.requested', 'service.accepted', 'service.failed', 'service.completed',
      'evidence.recorded',
      'verification.passed', 'verification.failed',
      'compensation.proposed', 'compensation.approved', 'compensation.issued',
      'compensation.delivered', 'compensation.blocked',
      'approval.requested',
      'review.approved', 'review.changes_requested', 'review.rejected', 'review.conflict',
      'human.escalated',
      'conversation.takeover_started', 'conversation.takeover_ended',
      'refund.requested', 'refund.accepted', 'refund.failed',
      'message.sent', 'message.delivery_unknown',
      'call.started', 'call.ended',
      -- v2
      'signal.received',
      'case.signal_linked',
      'case.retriaged',
      'case.first_reply_sent',
      'case.first_reply_deadline_missed',
      'case.handled',
      'case.handling_deadline_missed',
      'run.timed_out',
      'followup.scheduled',
      'followup.due',
      'followup.cancelled',
      'stay_change.proposed',
      'stay_change.applied',
      'unit.hold_requested',
      'fact.updated',
      'kb.conflict_flagged',
      -- v2.1: guest status actions
      'guest.human_requested',
      'guest.resolution_feedback'
    ));

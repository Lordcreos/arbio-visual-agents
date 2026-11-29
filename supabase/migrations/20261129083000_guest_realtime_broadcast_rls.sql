-- Guest private Realtime Broadcast authorization for `guest:case:<caseId>` (W2-I2, AC17).
--
-- Security model:
--   * Guests subscribe ONLY to `guest:case:<uuid>` private broadcast topics (`config: { private: true }`)
--     carrying `PublicUpdate` envelopes (never internal tables or raw `action_events`).
--   * Authorization is enforced via RLS on `realtime.messages` (`FOR SELECT TO authenticated`):
--       - `guest:case:<uuid>`: allowed only when `public.guest_case_states` proves the case belongs
--         to `auth.uid()` (or caller is `auditor`/`admin` of the same organization).
--       - `audit:org:<uuid>`: allowed only when caller is `auditor`/`admin` of that organization.
--   * No `INSERT` policy is granted to `authenticated`: clients may only receive broadcasts published
--     by the server (`service_role`), never forge broadcast messages.
--   * Additive migration only (safe to apply without resetting the database).

do $$
begin
  if to_regclass('realtime.messages') is not null then
    alter table realtime.messages enable row level security;

    drop policy if exists guest_case_broadcast_select on realtime.messages;
    create policy guest_case_broadcast_select
      on realtime.messages
      for select
      to authenticated
      using (
        extension = 'broadcast'
        and (
          (
            (select realtime.topic()) ~* '^guest:case:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            and exists (
              select 1
              from public.guest_case_states g
              where g.id = (
                case
                  when (select realtime.topic()) ~* '^guest:case:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then substring((select realtime.topic()) from 12)::uuid
                  else null
                end
              )
                and (
                  g.customer_user_id = (select auth.uid())
                  or (
                    (select private.current_user_role()) in ('auditor', 'admin')
                    and g.organization_id = (select private.current_user_org_id())
                  )
                )
            )
          )
          or (
            (select private.current_user_role()) in ('auditor', 'admin')
            and (select realtime.topic()) = 'audit:org:' || (select private.current_user_org_id())::text
          )
        )
      );
  end if;
end;
$$;

import { createHash } from 'node:crypto';
import type postgres from 'postgres';
import {
  AGENT_TOOL_PERMISSIONS,
  ROLE_TOOL_PERMISSIONS,
  Role,
  SYSTEM_TOOLS,
  TOOL_SCHEMAS,
  ToolCallEnvelope,
  ToolResult,
  parseEventPayload,
  type EventActor,
  type ToolActor,
  type ToolName,
} from '@arbio/contracts';
import type { DatabaseSql } from '../db.js';
import { errorLogFields } from '../logger.js';
import {
  TOOL_SCOPES,
  type ActionEventInsert,
  type IdempotencyReservation,
  type LockedCaseRow,
  type OutboxMessageInsert,
  type PendingEventInput,
  type PendingOutboxInput,
  type ToolExecutor,
  type ToolExecutorDeps,
  type ToolPrincipal,
  type ToolTransactionRunner,
  type ToolTxSession,
} from './types.js';

/**
 * Sentinel error thrown inside a transaction to trigger a Postgres ROLLBACK while
 * returning a typed, non-500 ToolResult (conflict, denied, invalid, failed).
 */
class ToolAbortError extends Error {
  readonly result: ToolResult;

  constructor(result: ToolResult) {
    super(`Tool aborted with status ${result.status}`);
    this.name = 'ToolAbortError';
    this.result = result;
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function computeRequestHash(params: {
  tool: ToolName;
  organizationId: string;
  caseId: string | null;
  actor: ToolActor;
  input: unknown;
}): string {
  const actorFingerprint =
    params.actor.type === 'agent'
      ? { type: 'agent', agentId: params.actor.agentId }
      : params.actor.type === 'user'
        ? { type: 'user', userId: params.actor.userId }
        : { type: 'system', component: params.actor.component };

  const payload = canonicalJson({
    tool: params.tool,
    organizationId: params.organizationId,
    caseId: params.caseId,
    actor: actorFingerprint,
    input: params.input,
  });
  return createHash('sha256').update(payload).digest('hex');
}

function toEventActor(actor: ToolActor, userRole: Role | null): EventActor {
  if (actor.type === 'agent') {
    return { type: 'agent', agentId: actor.agentId, runId: actor.runId };
  }
  if (actor.type === 'user') {
    if (!userRole) {
      throw new Error('Verified user role is required to build user EventActor');
    }
    return { type: 'user', userId: actor.userId, role: userRole };
  }
  return { type: 'system', component: actor.component };
}

function checkStaticActorPermission(actor: ToolActor, tool: ToolName): string | null {
  if (actor.type === 'agent') {
    const allowed = AGENT_TOOL_PERMISSIONS[actor.agentId];
    if (!allowed.includes(tool)) {
      return `Agent "${actor.agentId}" is not permitted to execute tool "${tool}"`;
    }
    return null;
  }

  if (actor.type === 'system') {
    if (!SYSTEM_TOOLS.includes(tool)) {
      return `System actor is not permitted to execute tool "${tool}"`;
    }
    return null;
  }

  // User actor role is checked inside the transaction against public.profiles.
  return null;
}

function formatZodIssuesList(issues: readonly { path: PropertyKey[]; message: string }[]): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join('.') : 'input';
    return `${path}: ${issue.message}`;
  });
}

function extractInputCaseId(input: unknown): string | null {
  if (typeof input !== 'object' || input === null || !('caseId' in input)) {
    return null;
  }
  const raw = (input as { caseId?: unknown }).caseId;
  return typeof raw === 'string' ? raw : null;
}

function extractInputId(input: unknown, field: 'reservationId' | 'conversationId'): string | null {
  if (typeof input !== 'object' || input === null || !(field in input)) {
    return null;
  }
  const raw = (input as Record<string, unknown>)[field];
  return typeof raw === 'string' ? raw : null;
}

/**
 * Idempotency keys are namespaced by actor so one principal can never replay, poison or probe
 * another principal's key. Agents are namespaced by agentId (not runId) so a retried run still
 * dedupes. The client key is hashed to keep the stored key within the 200-char column limit.
 */
export function namespacedIdempotencyKey(actor: ToolActor, key: string): string {
  const ns =
    actor.type === 'agent'
      ? `a:${actor.agentId}`
      : actor.type === 'user'
        ? `u:${actor.userId}`
        : `s:${createHash('sha256').update(actor.component).digest('hex').slice(0, 16)}`;
  return `${ns}:${createHash('sha256').update(key).digest('hex')}`;
}

/** Returns a denial reason when the server principal does not authorise the envelope actor. */
function checkPrincipal(envelope: ToolCallEnvelope, principal: ToolPrincipal): string | null {
  if (envelope.actor.type === 'user') {
    if (principal.kind !== 'user') {
      return 'User actors require an authenticated user principal';
    }
    if (principal.userId !== envelope.actor.userId || principal.organizationId !== envelope.organizationId) {
      return 'Envelope actor or organization does not match the authenticated principal';
    }
    return null;
  }
  if (principal.kind !== 'server') {
    return 'Authenticated users can only act as themselves';
  }
  return null;
}

function isRetryablePostgresError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = String((err as { code?: unknown }).code ?? '');
  // Serialization failure (40001), deadlock detected (40P01), lock not available (55P03)
  return code === '40001' || code === '40P01' || code === '55P03';
}

interface RawProfileRoleRow {
  role: string;
}

interface RawIdempotencyRow {
  tool: string;
  request_hash: string;
  result: unknown;
}

interface RawLockedCaseRow {
  id: string;
  organization_id: string;
  conversation_id: string;
  reservation_id: string;
  reference: string;
  operational_status: string;
  commercial_status: string;
  control_mode: string;
  version: number;
}

interface RawVersionRow {
  version: number;
}

interface RawIdRow {
  id: string;
}

/**
 * Production Postgres transaction runner using the porsager `postgres` driver.
 * Service path bypasses RLS, so EVERY query enforces an explicit organization_id predicate.
 */
export function createPostgresTransactionRunner(sql: DatabaseSql): ToolTransactionRunner {
  return {
    async runInTransaction<T>(fn: (session: ToolTxSession) => Promise<T>): Promise<T> {
      const result = await sql.begin(async (tx) => {
        // Bound lock waits and runaway statements inside tool transactions (security review I2).
        await tx`set local lock_timeout = '3s'`;
        await tx`set local statement_timeout = '15s'`;

        const session: ToolTxSession = {
          tx,

          async verifyGuestOwnership({ userId, organizationId, caseId, reservationId, conversationId }) {
            if (caseId !== null) {
              const rows = await tx<{ ok: number }[]>`
                select 1 as ok
                from public.cases c
                join public.conversations v
                  on v.id = c.conversation_id and v.organization_id = c.organization_id
                where c.id = ${caseId}::uuid
                  and c.organization_id = ${organizationId}::uuid
                  and v.customer_user_id = ${userId}::uuid
              `;
              if (rows.length === 0) return false;
            }
            if (reservationId !== null) {
              const rows = await tx<{ ok: number }[]>`
                select 1 as ok
                from public.reservations
                where id = ${reservationId}::uuid
                  and organization_id = ${organizationId}::uuid
                  and customer_user_id = ${userId}::uuid
              `;
              if (rows.length === 0) return false;
            }
            if (conversationId !== null) {
              const rows = await tx<{ ok: number }[]>`
                select 1 as ok
                from public.conversations
                where id = ${conversationId}::uuid
                  and organization_id = ${organizationId}::uuid
                  and customer_user_id = ${userId}::uuid
              `;
              if (rows.length === 0) return false;
            }
            return true;
          },

          async lockConversationInOrg(conversationId, organizationId) {
            const rows = await tx<RawIdRow[]>`
              select id
              from public.conversations
              where id = ${conversationId}::uuid
                and organization_id = ${organizationId}::uuid
              for update
            `;
            const row = rows[0];
            return row ? { id: row.id } : null;
          },

          async loadUserProfileInOrg(userId: string, organizationId: string) {
            const rows = await tx<RawProfileRoleRow[]>`
              select role
              from public.profiles
              where id = ${userId}::uuid
                and org_id = ${organizationId}::uuid
              limit 1
            `;
            const row = rows[0];
            if (!row) return null;
            const parsed = Role.safeParse(row.role);
            return parsed.success ? { role: parsed.data } : null;
          },

          async reserveIdempotencyKey({ organizationId, key, tool, requestHash }): Promise<IdempotencyReservation> {
            const inserted = await tx<{ key: string }[]>`
              insert into public.idempotency_keys (organization_id, key, tool, request_hash, result)
              values (${organizationId}::uuid, ${key}, ${tool}, ${requestHash}, null)
              on conflict (organization_id, key) do nothing
              returning key
            `;
            if (inserted.length === 1) {
              return { acquired: true };
            }

            const existingRows = await tx<RawIdempotencyRow[]>`
              select tool, request_hash, result
              from public.idempotency_keys
              where organization_id = ${organizationId}::uuid
                and key = ${key}
              limit 1
            `;
            const existing = existingRows[0];
            if (!existing) {
              throw new Error('Idempotency key conflict without existing row');
            }
            return {
              acquired: false,
              existing: {
                tool: existing.tool,
                requestHash: existing.request_hash,
                result: existing.result,
              },
            };
          },

          async completeIdempotencyKey({ organizationId, key, result }) {
            const payload = tx.json(result as unknown as postgres.JSONValue);
            await tx`
              update public.idempotency_keys
              set result = ${payload}
              where organization_id = ${organizationId}::uuid
                and key = ${key}
            `;
          },

          async lockCaseInOrg(
            caseId: string,
            organizationId: string,
            forUpdate: boolean,
          ): Promise<LockedCaseRow | null> {
            const rows = forUpdate
              ? await tx<RawLockedCaseRow[]>`
                  select
                    id,
                    organization_id,
                    conversation_id,
                    reservation_id,
                    reference,
                    operational_status,
                    commercial_status,
                    control_mode,
                    version
                  from public.cases
                  where id = ${caseId}::uuid
                    and organization_id = ${organizationId}::uuid
                  for update
                `
              : await tx<RawLockedCaseRow[]>`
                  select
                    id,
                    organization_id,
                    conversation_id,
                    reservation_id,
                    reference,
                    operational_status,
                    commercial_status,
                    control_mode,
                    version
                  from public.cases
                  where id = ${caseId}::uuid
                    and organization_id = ${organizationId}::uuid
                `;
            const row = rows[0];
            if (!row) return null;
            return {
              id: row.id,
              organizationId: row.organization_id,
              conversationId: row.conversation_id,
              reservationId: row.reservation_id,
              reference: row.reference,
              operationalStatus: row.operational_status,
              commercialStatus: row.commercial_status,
              controlMode: row.control_mode,
              version: Number(row.version),
            };
          },

          async incrementCaseVersion(caseId: string, organizationId: string): Promise<number> {
            const rows = await tx<RawVersionRow[]>`
              update public.cases
              set version = version + 1
              where id = ${caseId}::uuid
                and organization_id = ${organizationId}::uuid
              returning version
            `;
            const row = rows[0];
            if (!row) {
              throw new Error('Failed to increment case version: case not found in organization');
            }
            return Number(row.version);
          },

          async insertActionEvents(events: readonly ActionEventInsert[]): Promise<string[]> {
            const ids: string[] = [];
            for (const ev of events) {
              const actorJson = tx.json(ev.actor as unknown as postgres.JSONValue);
              const summaryJson =
                ev.publicSummary === null
                  ? null
                  : tx.json(ev.publicSummary as unknown as postgres.JSONValue);
              const payloadJson = tx.json(ev.payload as unknown as postgres.JSONValue);

              const rows = await tx<RawIdRow[]>`
                insert into public.action_events (
                  organization_id,
                  conversation_id,
                  case_id,
                  task_id,
                  run_id,
                  parent_run_id,
                  actor,
                  type,
                  target_ref,
                  tool,
                  status,
                  public_summary,
                  payload,
                  case_version
                )
                values (
                  ${ev.organizationId}::uuid,
                  ${ev.conversationId}::uuid,
                  ${ev.caseId}::uuid,
                  ${ev.taskId}::uuid,
                  ${ev.runId}::uuid,
                  ${ev.parentRunId}::uuid,
                  ${actorJson},
                  ${ev.type},
                  ${ev.targetRef},
                  ${ev.tool},
                  ${ev.status},
                  ${summaryJson},
                  ${payloadJson},
                  ${ev.caseVersion}
                )
                returning id
              `;
              const id = rows[0]?.id;
              if (!id) {
                throw new Error('Failed to insert action_event row');
              }
              ids.push(id);
            }
            return ids;
          },

          async insertOutboxMessages(messages: readonly OutboxMessageInsert[]): Promise<string[]> {
            const ids: string[] = [];
            for (const msg of messages) {
              const payloadJson = tx.json(msg.payload as unknown as postgres.JSONValue);
              const rows = await tx<RawIdRow[]>`
                insert into public.outbox_messages (
                  organization_id,
                  case_id,
                  destination,
                  dedupe_key,
                  payload,
                  control_version
                )
                values (
                  ${msg.organizationId}::uuid,
                  ${msg.caseId}::uuid,
                  ${msg.destination},
                  ${msg.dedupeKey},
                  ${payloadJson},
                  ${msg.controlVersion}
                )
                returning id
              `;
              const id = rows[0]?.id;
              if (!id) {
                throw new Error('Failed to insert outbox_message row');
              }
              ids.push(id);
            }
            return ids;
          },
        };

        return fn(session);
      });

      return result as T;
    },
  };
}

/**
 * Server-side tool executor (PRD §10, WP-B3).
 * Enforces schema validation, actor permissions, org scoping, optimistic case version locking,
 * idempotency replay/mismatch detection, and single-transaction atomicity (effect + events + outbox + idempotency).
 */
export function createToolExecutor(deps: ToolExecutorDeps): ToolExecutor {
  return {
    async executeTool(
      rawEnvelope: unknown,
      principal: ToolPrincipal = { kind: 'server' },
    ): Promise<ToolResult> {
      // 1. Validate envelope
      const envelopeParsed = ToolCallEnvelope.safeParse(rawEnvelope);
      if (!envelopeParsed.success) {
        return {
          status: 'invalid',
          issues: formatZodIssuesList(envelopeParsed.error.issues),
        };
      }
      const envelope = envelopeParsed.data;
      const toolName = envelope.tool;
      const schema = TOOL_SCHEMAS[toolName];
      const meta = deps.registry.getMetadata(toolName);

      // 2. Validate tool input against its Zod schema from packages/contracts/src/tools.ts
      const inputParsed = schema.input.safeParse(envelope.input);
      if (!inputParsed.success) {
        return {
          status: 'invalid',
          issues: formatZodIssuesList(inputParsed.error.issues),
        };
      }
      const validatedInput = inputParsed.data;

      // 3. Enforce envelope/input caseId consistency & scope requirements
      const inputCaseId = extractInputCaseId(validatedInput);
      if (inputCaseId !== null && envelope.caseId !== inputCaseId) {
        return {
          status: 'invalid',
          issues: ['caseId in envelope must match input.caseId'],
        };
      }
      if (meta.scope === TOOL_SCOPES.CASE && envelope.caseId === null) {
        return {
          status: 'invalid',
          issues: [`Tool "${toolName}" requires a caseId`],
        };
      }
      if (meta.mutating && envelope.caseId !== null && envelope.expectedCaseVersion === null) {
        return {
          status: 'invalid',
          issues: [`Mutating case-scoped tool "${toolName}" requires expectedCaseVersion`],
        };
      }

      // 4. Static permission check for agent & system actors (before touching DB)
      const staticDenial = checkStaticActorPermission(envelope.actor, toolName);
      if (staticDenial !== null) {
        deps.logger.warn('tool.permission_denied', {
          tool: toolName,
          organizationId: envelope.organizationId,
          actorType: envelope.actor.type,
        });
        return { status: 'denied', reason: staticDenial };
      }

      // 4b. The envelope actor must be the server-established principal (security review B1)
      const principalDenial = checkPrincipal(envelope, principal);
      if (principalDenial !== null) {
        deps.logger.warn('tool.principal_mismatch', {
          tool: toolName,
          organizationId: envelope.organizationId,
          actorType: envelope.actor.type,
        });
        return { status: 'denied', reason: principalDenial };
      }

      if (meta.scope === TOOL_SCOPES.CONVERSATION && extractInputId(validatedInput, 'conversationId') === null) {
        return {
          status: 'invalid',
          issues: [`Tool "${toolName}" requires input.conversationId`],
        };
      }

      // 5. Ensure handler is registered (unimplemented tools fail cleanly, never a fake success)
      const registered = deps.registry.get(toolName);
      if (!registered) {
        return {
          status: 'failed',
          errorCode: 'not_implemented',
          message: `Tool "${toolName}" is not implemented`,
          retryable: false,
        };
      }

      const requestHash = computeRequestHash({
        tool: toolName,
        organizationId: envelope.organizationId,
        caseId: envelope.caseId,
        actor: envelope.actor,
        input: validatedInput,
      });

      // 6. Execute atomically in ONE Postgres transaction
      try {
        const result = await deps.runner.runInTransaction<ToolResult>(async (session) => {
          // 6a. User actor role check strictly from public.profiles within envelope.organizationId
          let verifiedUserRole: Role | null = null;
          if (envelope.actor.type === 'user') {
            const profile = await session.loadUserProfileInOrg(
              envelope.actor.userId,
              envelope.organizationId,
            );
            if (!profile) {
              throw new ToolAbortError({
                status: 'denied',
                reason: 'User profile not found in organization',
              });
            }
            const allowedTools = ROLE_TOOL_PERMISSIONS[profile.role];
            if (!allowedTools.includes(toolName)) {
              throw new ToolAbortError({
                status: 'denied',
                reason: `Role "${profile.role}" is not permitted to execute tool "${toolName}"`,
              });
            }
            verifiedUserRole = profile.role;

            // Guests may only touch their own case / reservation / conversation (security review B1).
            if (profile.role === 'guest') {
              const owned = await session.verifyGuestOwnership({
                userId: envelope.actor.userId,
                organizationId: envelope.organizationId,
                caseId: envelope.caseId,
                reservationId: extractInputId(validatedInput, 'reservationId'),
                conversationId: extractInputId(validatedInput, 'conversationId'),
              });
              if (!owned) {
                throw new ToolAbortError({ status: 'denied', reason: 'Resource not found' });
              }
            }
          }

          const storedIdempotencyKey = namespacedIdempotencyKey(envelope.actor, envelope.idempotencyKey);

          // 6b. Idempotency check BEFORE version check so retries of an already-committed
          //     call return the stored result instead of a spurious version conflict (AC09).
          if (meta.mutating) {
            const reservation = await session.reserveIdempotencyKey({
              organizationId: envelope.organizationId,
              key: storedIdempotencyKey,
              tool: toolName,
              requestHash,
            });

            if (!reservation.acquired) {
              if (
                reservation.existing.tool !== toolName ||
                reservation.existing.requestHash !== requestHash
              ) {
                throw new ToolAbortError({
                  status: 'invalid',
                  issues: ['Idempotency key already used with a different tool or input'],
                });
              }

              const storedParsed = ToolResult.safeParse(reservation.existing.result);
              if (!storedParsed.success) {
                throw new ToolAbortError({
                  status: 'failed',
                  errorCode: 'corrupt_idempotency_record',
                  message: 'Stored idempotency result is unreadable',
                  retryable: false,
                });
              }

              const stored = storedParsed.data;
              if (stored.status === 'ok') {
                return { ...stored, replayed: true };
              }
              return stored;
            }
          }

          // 6c. Explicit org check + row lock (FOR UPDATE on writes) + optimistic case version check
          let lockedCase: LockedCaseRow | null = null;
          if (envelope.caseId !== null) {
            lockedCase = await session.lockCaseInOrg(
              envelope.caseId,
              envelope.organizationId,
              meta.mutating,
            );
            if (!lockedCase) {
              throw new ToolAbortError({
                status: 'denied',
                reason: 'Case not found in organization',
              });
            }

            if (
              envelope.expectedCaseVersion !== null &&
              lockedCase.version !== envelope.expectedCaseVersion
            ) {
              throw new ToolAbortError({
                status: 'conflict',
                currentCaseVersion: lockedCase.version,
                reason: `Expected case version ${envelope.expectedCaseVersion}, but current version is ${lockedCase.version}`,
              });
            }
          }

          // 6c'. Conversation-scoped tools serialise on the conversation row (security review I1)
          if (meta.scope === TOOL_SCOPES.CONVERSATION) {
            const conversationId = extractInputId(validatedInput, 'conversationId');
            const locked =
              conversationId === null
                ? null
                : await session.lockConversationInOrg(conversationId, envelope.organizationId);
            if (!locked) {
              throw new ToolAbortError({ status: 'denied', reason: 'Conversation not found in organization' });
            }
          }

          // 6d. Collect events & outbox messages during handler execution
          const pendingEvents: PendingEventInput[] = [];
          const pendingOutbox: PendingOutboxInput[] = [];

          const outcome = await registered.handler({
            tx: session.tx,
            envelope,
            input: validatedInput as never,
            organizationId: envelope.organizationId,
            actorRole: verifiedUserRole,
            lockedCase,
            emitEvent(event) {
              pendingEvents.push(event);
            },
            enqueueOutbox(message) {
              pendingOutbox.push(message);
            },
          });

          // Abort/rollback on non-committing outcomes
          if (
            outcome.kind === 'conflict' ||
            outcome.kind === 'denied' ||
            outcome.kind === 'invalid' ||
            outcome.kind === 'failed'
          ) {
            if (outcome.kind === 'conflict') {
              throw new ToolAbortError({
                status: 'conflict',
                currentCaseVersion: outcome.currentCaseVersion,
                reason: outcome.reason,
              });
            }
            if (outcome.kind === 'denied') {
              throw new ToolAbortError({ status: 'denied', reason: outcome.reason });
            }
            if (outcome.kind === 'invalid') {
              throw new ToolAbortError({ status: 'invalid', issues: outcome.issues });
            }
            throw new ToolAbortError({
              status: 'failed',
              errorCode: outcome.errorCode,
              message: outcome.message,
              retryable: outcome.retryable,
            });
          }

          // 6e. Validate output against contract output schema (only for 'ok')
          let validatedOutput: unknown = null;
          if (outcome.kind === 'ok') {
            validatedOutput = schema.output.parse(outcome.output);
          }

          // 6f. Increment cases.version when mutating an existing locked case
          const effectiveCaseId =
            outcome.caseId !== undefined ? outcome.caseId : envelope.caseId;

          let finalCaseVersion: number | null = lockedCase ? lockedCase.version : null;
          if (meta.mutating && lockedCase !== null) {
            finalCaseVersion = await session.incrementCaseVersion(
              lockedCase.id,
              envelope.organizationId,
            );
          } else if (outcome.kind === 'ok' && outcome.caseVersion !== undefined) {
            finalCaseVersion = outcome.caseVersion;
          }

          // 6g. Write outbox messages (inside same transaction)
          if (pendingOutbox.length > 0) {
            const outboxInserts: OutboxMessageInsert[] = pendingOutbox.map((msg) => ({
              organizationId: envelope.organizationId,
              caseId: msg.caseId !== undefined ? msg.caseId : effectiveCaseId,
              destination: msg.destination,
              dedupeKey: msg.dedupeKey,
              payload: msg.payload,
              controlVersion: msg.controlVersion ?? null,
            }));
            await session.insertOutboxMessages(outboxInserts);
          }

          // 6h. Write action_events at the end of the transaction to keep the per-org seq advisory lock short
          const defaultActor = toEventActor(envelope.actor, verifiedUserRole);
          const defaultRunId = envelope.actor.type === 'agent' ? envelope.actor.runId : null;

          const eventInserts: ActionEventInsert[] = pendingEvents.map((ev) => {
            const validatedPayload = parseEventPayload(ev.type, ev.payload ?? {});
            return {
              organizationId: envelope.organizationId,
              conversationId:
                ev.conversationId !== undefined
                  ? ev.conversationId
                  : (lockedCase?.conversationId ?? null),
              caseId: ev.caseId !== undefined ? ev.caseId : effectiveCaseId,
              taskId: ev.taskId ?? null,
              runId: ev.runId !== undefined ? ev.runId : defaultRunId,
              parentRunId: ev.parentRunId ?? null,
              actor: ev.actorOverride ?? defaultActor,
              type: ev.type,
              targetRef:
                ev.targetRef !== undefined
                  ? ev.targetRef
                  : effectiveCaseId
                    ? `case:${effectiveCaseId}`
                    : null,
              tool: toolName,
              status: ev.status ?? 'ok',
              publicSummary: ev.publicSummary ?? null,
              payload: validatedPayload,
              caseVersion: finalCaseVersion,
            };
          });

          const eventIds =
            eventInserts.length > 0 ? await session.insertActionEvents(eventInserts) : [];

          // 6i. Build final ToolResult and persist in idempotency_keys inside the SAME transaction
          let finalResult: ToolResult;
          if (outcome.kind === 'pending_approval') {
            if (finalCaseVersion === null) {
              throw new Error('pending_approval outcome requires a caseVersion');
            }
            finalResult = {
              status: 'pending_approval',
              approvalRequestId: outcome.approvalRequestId,
              caseVersion: finalCaseVersion,
            };
          } else {
            finalResult = {
              status: 'ok',
              output: validatedOutput,
              caseVersion: finalCaseVersion,
              eventIds,
              replayed: false,
            };
          }

          if (meta.mutating) {
            await session.completeIdempotencyKey({
              organizationId: envelope.organizationId,
              key: storedIdempotencyKey,
              result: finalResult,
            });
          }

          return finalResult;
        });

        deps.logger.info('tool.executed', {
          tool: toolName,
          organizationId: envelope.organizationId,
          caseId: envelope.caseId,
          status: result.status,
          replayed: result.status === 'ok' ? result.replayed : false,
        });

        return result;
      } catch (err) {
        if (err instanceof ToolAbortError) {
          deps.logger.warn('tool.aborted', {
            tool: toolName,
            organizationId: envelope.organizationId,
            caseId: envelope.caseId,
            status: err.result.status,
          });
          return err.result;
        }

        const retryable = isRetryablePostgresError(err);
        deps.logger.error('tool.execution_failed', {
          tool: toolName,
          organizationId: envelope.organizationId,
          caseId: envelope.caseId,
          retryable,
          ...errorLogFields(err),
        });

        return {
          status: 'failed',
          errorCode: retryable ? 'transient_db_error' : 'tool_execution_error',
          message: 'Tool execution failed',
          retryable,
        };
      }
    },
  };
}

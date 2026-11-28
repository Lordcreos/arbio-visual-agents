import type {
  CaseVersion,
  EventActor,
  EventStatus,
  EventType,
  Role,
  TOOL_SCHEMAS,
  ToolCallEnvelope,
  ToolName,
  ToolResult,
} from '@arbio/contracts';
import type { z } from 'zod';
import type { TransactionSql } from '../db.js';
import type { Logger } from '../logger.js';

export const TOOL_SCOPES = {
  CASE: 'case',
  CASE_OPTIONAL: 'case_optional',
  CONVERSATION: 'conversation',
  ORG: 'org',
} as const;
export type ToolScope = (typeof TOOL_SCOPES)[keyof typeof TOOL_SCOPES];

export type ToolInput<T extends ToolName> = z.infer<(typeof TOOL_SCHEMAS)[T]['input']>;
export type ToolOutput<T extends ToolName> = z.infer<(typeof TOOL_SCHEMAS)[T]['output']>;

export interface LockedCaseRow {
  id: string;
  organizationId: string;
  conversationId: string;
  reservationId: string;
  reference: string;
  operationalStatus: string;
  commercialStatus: string;
  controlMode: string;
  version: number;
}

export interface PublicSummary {
  key: string;
  params: Record<string, string | number>;
}

export interface PendingEventInput {
  type: EventType;
  conversationId?: string | null;
  caseId?: string | null;
  taskId?: string | null;
  runId?: string | null;
  parentRunId?: string | null;
  actorOverride?: EventActor;
  targetRef?: string | null;
  status?: z.infer<typeof EventStatus>;
  publicSummary?: PublicSummary | null;
  payload?: Record<string, unknown>;
}

export interface ActionEventInsert {
  organizationId: string;
  conversationId: string | null;
  caseId: string | null;
  taskId: string | null;
  runId: string | null;
  parentRunId: string | null;
  actor: EventActor;
  type: EventType;
  targetRef: string | null;
  tool: ToolName;
  status: z.infer<typeof EventStatus>;
  publicSummary: PublicSummary | null;
  payload: Record<string, unknown>;
  caseVersion: CaseVersion | null;
}

export interface PendingOutboxInput {
  caseId?: string | null;
  destination: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  controlVersion?: number | null;
}

export interface OutboxMessageInsert {
  organizationId: string;
  caseId: string | null;
  destination: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  controlVersion: number | null;
}

export interface ToolHandlerOk<T extends ToolName> {
  kind: 'ok';
  output: ToolOutput<T>;
  /** Override when a tool creates or resolves a caseId not present on the envelope. */
  caseId?: string | null;
  /** Override when the handler already set or created the final case version. */
  caseVersion?: number | null;
}

export interface ToolHandlerPendingApproval {
  kind: 'pending_approval';
  approvalRequestId: string;
  caseId?: string | null;
}

export interface ToolHandlerConflict {
  kind: 'conflict';
  currentCaseVersion: number | null;
  reason: string;
}

export interface ToolHandlerDenied {
  kind: 'denied';
  reason: string;
}

export interface ToolHandlerInvalid {
  kind: 'invalid';
  issues: string[];
}

export interface ToolHandlerFailed {
  kind: 'failed';
  errorCode: string;
  message: string;
  retryable: boolean;
}

export type ToolHandlerOutcome<T extends ToolName> =
  | ToolHandlerOk<T>
  | ToolHandlerPendingApproval
  | ToolHandlerConflict
  | ToolHandlerDenied
  | ToolHandlerInvalid
  | ToolHandlerFailed;

export interface ToolTxContext<T extends ToolName = ToolName> {
  readonly tx: TransactionSql;
  readonly envelope: ToolCallEnvelope;
  readonly input: ToolInput<T>;
  readonly organizationId: string;
  readonly actorRole: Role | null;
  readonly lockedCase: LockedCaseRow | null;
  emitEvent(event: PendingEventInput): void;
  enqueueOutbox(message: PendingOutboxInput): void;
}

export type ToolHandler<T extends ToolName = ToolName> = (
  ctx: ToolTxContext<T>,
) => Promise<ToolHandlerOutcome<T>>;

export interface ToolMetadata {
  readonly tool: ToolName;
  readonly mutating: boolean;
  readonly scope: ToolScope;
}

export interface RegisteredTool<T extends ToolName = ToolName> extends ToolMetadata {
  readonly tool: T;
  readonly handler: ToolHandler<T>;
}

export interface IdempotencyRecord {
  tool: string;
  requestHash: string;
  result: unknown;
}

export type IdempotencyReservation =
  | { acquired: true }
  | { acquired: false; existing: IdempotencyRecord };

/**
 * Who is calling executeTool, as established by the SERVER (never by the envelope).
 * - `user`: built from the authenticated HTTP session (auth middleware); the envelope actor and
 *   organization must match it exactly.
 * - `server`: in-process callers (agent runtime, worker, triage). User actors are rejected.
 */
export type ToolPrincipal =
  | { kind: 'user'; userId: string; organizationId: string; role: Role }
  | { kind: 'server' };

/** Resources referenced by a guest tool call whose ownership must be proven inside the tx. */
export interface GuestOwnershipCheck {
  userId: string;
  organizationId: string;
  caseId: string | null;
  reservationId: string | null;
  conversationId: string | null;
}

export interface ToolTxSession {
  readonly tx: TransactionSql;
  /**
   * True when every non-null id in `check` belongs to `check.userId` in `check.organizationId`
   * (case → conversation.customer_user_id; reservation/conversation → customer_user_id).
   */
  verifyGuestOwnership(check: GuestOwnershipCheck): Promise<boolean>;
  /** Locks the conversation (FOR UPDATE) inside the organization; null when absent. */
  lockConversationInOrg(conversationId: string, organizationId: string): Promise<{ id: string } | null>;
  loadUserProfileInOrg(userId: string, organizationId: string): Promise<{ role: Role } | null>;
  reserveIdempotencyKey(params: {
    organizationId: string;
    key: string;
    tool: ToolName;
    requestHash: string;
  }): Promise<IdempotencyReservation>;
  completeIdempotencyKey(params: {
    organizationId: string;
    key: string;
    result: ToolResult;
  }): Promise<void>;
  lockCaseInOrg(caseId: string, organizationId: string, forUpdate: boolean): Promise<LockedCaseRow | null>;
  incrementCaseVersion(caseId: string, organizationId: string): Promise<number>;
  insertActionEvents(events: readonly ActionEventInsert[]): Promise<string[]>;
  insertOutboxMessages(messages: readonly OutboxMessageInsert[]): Promise<string[]>;
}

export interface ToolTransactionRunner {
  runInTransaction<T>(fn: (session: ToolTxSession) => Promise<T>): Promise<T>;
}

export interface ToolRegistry {
  register<T extends ToolName>(tool: T, handler: ToolHandler<T>): void;
  get<T extends ToolName>(tool: T): RegisteredTool<T> | undefined;
  getMetadata(tool: ToolName): ToolMetadata;
  listRegistered(): ToolName[];
}

export interface ToolExecutorDeps {
  runner: ToolTransactionRunner;
  registry: ToolRegistry;
  logger: Logger;
}

export interface ToolExecutor {
  /**
   * `principal` defaults to `{ kind: 'server' }`. HTTP routes MUST pass the session principal;
   * a user actor without a matching user principal is denied.
   */
  executeTool(envelope: unknown, principal?: ToolPrincipal): Promise<ToolResult>;
}

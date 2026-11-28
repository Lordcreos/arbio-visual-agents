import type { ToolName } from '@arbio/contracts';
import {
  TOOL_SCOPES,
  type RegisteredTool,
  type ToolHandler,
  type ToolMetadata,
  type ToolRegistry,
} from './types.js';

/**
 * Authoritative metadata for every contract tool (mutating vs read-only, resource scope).
 * Domain handlers are registered onto the registry by WP-B4..WP-B8.
 */
export const TOOL_METADATA: Readonly<Record<ToolName, ToolMetadata>> = {
  submit_guest_intake: { tool: 'submit_guest_intake', mutating: true, scope: TOOL_SCOPES.CASE_OPTIONAL },
  create_or_reuse_case: { tool: 'create_or_reuse_case', mutating: true, scope: TOOL_SCOPES.CASE_OPTIONAL },
  triage_case: { tool: 'triage_case', mutating: true, scope: TOOL_SCOPES.CASE },
  get_case_context: { tool: 'get_case_context', mutating: false, scope: TOOL_SCOPES.CASE },
  search_knowledge: { tool: 'search_knowledge', mutating: false, scope: TOOL_SCOPES.ORG },
  delegate_task: { tool: 'delegate_task', mutating: true, scope: TOOL_SCOPES.CASE },
  request_service: { tool: 'request_service', mutating: true, scope: TOOL_SCOPES.CASE },
  record_service_acceptance: {
    tool: 'record_service_acceptance',
    mutating: true,
    scope: TOOL_SCOPES.CASE_OPTIONAL,
  },
  record_evidence: { tool: 'record_evidence', mutating: true, scope: TOOL_SCOPES.CASE },
  lookup_payment_records: { tool: 'lookup_payment_records', mutating: false, scope: TOOL_SCOPES.CASE },
  propose_compensation: { tool: 'propose_compensation', mutating: true, scope: TOOL_SCOPES.CASE },
  verify_result: { tool: 'verify_result', mutating: true, scope: TOOL_SCOPES.CASE },
  request_review: { tool: 'request_review', mutating: true, scope: TOOL_SCOPES.CASE },
  record_review_decision: {
    tool: 'record_review_decision',
    mutating: true,
    scope: TOOL_SCOPES.CASE_OPTIONAL,
  },
  escalate_to_human: { tool: 'escalate_to_human', mutating: true, scope: TOOL_SCOPES.CASE },
  take_conversation_control: {
    tool: 'take_conversation_control',
    mutating: true,
    scope: TOOL_SCOPES.CONVERSATION,
  },
  release_conversation_control: {
    tool: 'release_conversation_control',
    mutating: true,
    scope: TOOL_SCOPES.CONVERSATION,
  },
  issue_coupon: { tool: 'issue_coupon', mutating: true, scope: TOOL_SCOPES.CASE_OPTIONAL },
  request_refund: { tool: 'request_refund', mutating: true, scope: TOOL_SCOPES.CASE },
  publish_customer_update: { tool: 'publish_customer_update', mutating: true, scope: TOOL_SCOPES.CASE },
  resolve_case: { tool: 'resolve_case', mutating: true, scope: TOOL_SCOPES.CASE },
} as const;

export function createToolRegistry(): ToolRegistry {
  const handlers = new Map<ToolName, ToolHandler>();

  return {
    register<T extends ToolName>(tool: T, handler: ToolHandler<T>): void {
      handlers.set(tool, handler as unknown as ToolHandler);
    },

    get<T extends ToolName>(tool: T): RegisteredTool<T> | undefined {
      const handler = handlers.get(tool);
      if (!handler) return undefined;
      const meta = TOOL_METADATA[tool];
      return {
        ...meta,
        tool,
        handler: handler as unknown as ToolHandler<T>,
      };
    },

    getMetadata(tool: ToolName): ToolMetadata {
      return TOOL_METADATA[tool];
    },

    listRegistered(): ToolName[] {
      return [...handlers.keys()];
    },
  };
}

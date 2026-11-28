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
  // --- v2 MINIMAL variant (PRD §27) ---
  check_availability: { tool: 'check_availability', mutating: false, scope: TOOL_SCOPES.ORG },
  get_turnover_window: { tool: 'get_turnover_window', mutating: false, scope: TOOL_SCOPES.ORG },
  get_device_status: { tool: 'get_device_status', mutating: false, scope: TOOL_SCOPES.ORG },
  get_unit_status: { tool: 'get_unit_status', mutating: false, scope: TOOL_SCOPES.ORG },
  lookup_related_cases: { tool: 'lookup_related_cases', mutating: false, scope: TOOL_SCOPES.ORG },
  set_followup_timer: { tool: 'set_followup_timer', mutating: true, scope: TOOL_SCOPES.CASE },
  ingest_signal: { tool: 'ingest_signal', mutating: true, scope: TOOL_SCOPES.ORG },
  link_signal_to_case: { tool: 'link_signal_to_case', mutating: true, scope: TOOL_SCOPES.CASE },
  send_template_reply: { tool: 'send_template_reply', mutating: true, scope: TOOL_SCOPES.CASE },
  mark_case_handled: { tool: 'mark_case_handled', mutating: true, scope: TOOL_SCOPES.CASE },
  // --- v2 RECOMMENDED variant ---
  propose_stay_change: { tool: 'propose_stay_change', mutating: true, scope: TOOL_SCOPES.CASE },
  hold_unit: { tool: 'hold_unit', mutating: true, scope: TOOL_SCOPES.CASE },
  set_access_window: { tool: 'set_access_window', mutating: true, scope: TOOL_SCOPES.CASE },
  update_job: { tool: 'update_job', mutating: true, scope: TOOL_SCOPES.CASE },
  create_payment_link: { tool: 'create_payment_link', mutating: true, scope: TOOL_SCOPES.CASE },
  upsert_fact: { tool: 'upsert_fact', mutating: true, scope: TOOL_SCOPES.ORG },
  flag_kb_conflict: { tool: 'flag_kb_conflict', mutating: true, scope: TOOL_SCOPES.ORG },
  check_provider_status: { tool: 'check_provider_status', mutating: false, scope: TOOL_SCOPES.ORG },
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

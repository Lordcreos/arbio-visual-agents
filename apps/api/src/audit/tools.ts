/**
 * WP-B7 auditor tool handlers executed atomically inside `createToolExecutor`:
 * - record_review_decision (AC24, AC25)
 * - take_conversation_control (AC16)
 * - release_conversation_control (AC16)
 * - escalate_to_human (with v2 decisionCard support)
 * - record_service_acceptance (AC07)
 * - record_evidence
 */
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Uuid, type SimulatedMarker } from '@arbio/contracts';
import type postgres from 'postgres';
import { canonicalJson } from '../tools/executor.js';
import type { ToolHandler, ToolRegistry } from '../tools/types.js';
import { detectV2Schema } from './schema-caps.js';

const ControlCaseExtra = z.object({ caseId: Uuid.optional() });

type SimulatedMarkerValue = z.infer<typeof SimulatedMarker>;

const TAKEOVER_LEASE_MINUTES = 30;

const SIMULATED_PAYMENT_MARKER: SimulatedMarkerValue = {
  simulated: true,
  kind: 'payment_provider',
  label: 'Simulated Payment Provider (Test Only — No Real Money)',
};

/** Verifies that `proposalHash` is the SHA-256 hex digest of `params` (canonical or raw JSON). */
export function verifyProposalHash(
  proposalHash: string,
  params: Record<string, unknown> | null | undefined,
): boolean {
  if (!/^[0-9a-f]{64}$/i.test(proposalHash)) return false;
  const obj = params ?? {};
  const canonicalDigest = createHash('sha256').update(canonicalJson(obj)).digest('hex');
  const rawDigest = createHash('sha256').update(JSON.stringify(obj)).digest('hex');
  const stored = proposalHash.toLowerCase();
  return stored === canonicalDigest || stored === rawDigest;
}

function generateCouponCode(): string {
  const token = randomBytes(6).toString('hex').toUpperCase();
  return `ARBIO-TEST-${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}`;
}

function decisionToApprovalStatus(decision: 'approve' | 'request_changes' | 'reject' | 'escalate'): string {
  switch (decision) {
    case 'approve':
      return 'approved';
    case 'request_changes':
      return 'changes_requested';
    case 'reject':
      return 'rejected';
    case 'escalate':
      return 'escalated';
  }
}

interface RawApprovalLockRow {
  id: string;
  organization_id: string;
  case_id: string;
  task_id: string | null;
  action: string;
  params: Record<string, unknown>;
  proposal_hash: string;
  proposal_version: number;
  policy_id: string | null;
  policy_version: number | null;
  evidence_ids: string[];
  status: string;
  decided_at: Date | null;
}

interface RawCaseLockRow {
  id: string;
  conversation_id: string;
  reservation_id: string;
  reference: string;
  operational_status: string;
  commercial_status: string;
  version: number;
}

interface RawPriorDecisionRow {
  decision: string;
  auditor_user_id: string;
  proposal_version: number;
  reason: string | null;
  created_at: Date;
}

/**
 * `record_review_decision` (AC24, AC25).
 * Validates org membership, pending status, expectedProposalVersion, proposalHash integrity,
 * active policy version, and absence of prior effect before executing an approved action.
 * Stale or already-decided proposals return a typed `conflict` with the prior decision details.
 */
export const recordReviewDecisionHandler: ToolHandler<'record_review_decision'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  if (actor.type !== 'user') {
    return { kind: 'denied', reason: 'Only an authenticated auditor may record a review decision' };
  }

  // Lock the parent case first (consistent lock order across all case mutations), then the approval request.
  const caseRows = await tx<RawCaseLockRow[]>`
    select c.id, c.conversation_id, c.reservation_id, c.reference,
           c.operational_status, c.commercial_status, c.version
    from public.cases c
    where c.organization_id = ${org}::uuid
      and c.id = (
        select ar.case_id
        from public.approval_requests ar
        where ar.id = ${input.requestId}::uuid
          and ar.organization_id = ${org}::uuid
      )
    for update
  `;
  const caseRow = caseRows[0];
  if (!caseRow) {
    return { kind: 'denied', reason: 'Approval request not found in organization' };
  }

  const reqRows = await tx<RawApprovalLockRow[]>`
    select
      id, organization_id, case_id, task_id, action, params, proposal_hash, proposal_version,
      policy_id, policy_version, evidence_ids, status, decided_at
    from public.approval_requests
    where id = ${input.requestId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const req = reqRows[0];
  if (!req) {
    return { kind: 'denied', reason: 'Approval request not found in organization' };
  }

  const currentProposalVersion = Number(req.proposal_version);
  const currentCaseVersion = Number(caseRow.version);

  // Already decided (double-click with new key or second auditor): return typed conflict with prior decision (AC25).
  if (req.status !== 'pending') {
    const priorRows = await tx<RawPriorDecisionRow[]>`
      select decision, auditor_user_id, proposal_version, reason, created_at
      from public.review_decisions
      where request_id = ${req.id}::uuid
        and organization_id = ${org}::uuid
      order by created_at desc
      limit 1
    `;
    const prior = priorRows[0];
    const priorDesc = prior
      ? `previous decision="${prior.decision}" at proposalVersion=${prior.proposal_version} by ${prior.auditor_user_id}`
      : `current status="${req.status}"`;
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: `Proposal already decided (${priorDesc})`,
    };
  }

  // Stale proposal version check (AC25): must match expectedProposalVersion AND be the latest version for this (case, action).
  if (currentProposalVersion !== input.expectedProposalVersion) {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: `Stale proposal version: expected ${input.expectedProposalVersion}, current is ${currentProposalVersion}`,
    };
  }

  const latestVerRows = await tx<{ max_ver: number | null }[]>`
    select max(proposal_version) as max_ver
    from public.approval_requests
    where case_id = ${caseRow.id}::uuid
      and organization_id = ${org}::uuid
      and action = ${req.action}
  `;
  const latestVersion = Number(latestVerRows[0]?.max_ver ?? currentProposalVersion);
  if (currentProposalVersion < latestVersion) {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: `Superseded proposal version ${currentProposalVersion}: latest proposal for ${req.action} is v${latestVersion}`,
    };
  }

  // Strict proposal_hash integrity check against stored params (AC25, ARCH_VALIDATION B3).
  if (!verifyProposalHash(req.proposal_hash, req.params)) {
    return {
      kind: 'conflict',
      currentCaseVersion,
      reason: 'Proposal parameters no longer match proposalHash; refresh and re-review',
    };
  }

  // Policy staleness check when approving a commercial action bound to a policy version.
  if (
    input.decision === 'approve' &&
    req.policy_version !== null &&
    (req.action === 'issue_coupon' || req.action === 'request_refund')
  ) {
    const latestPolicy = await tx<{ version: number }[]>`
      select version
      from public.knowledge_documents
      where organization_id = ${org}::uuid
        and kind = 'compensation_policy'
      order by version desc
      limit 1
    `;
    const activeVersion = latestPolicy[0]?.version;
    if (activeVersion !== undefined && Number(activeVersion) !== Number(req.policy_version)) {
      return {
        kind: 'conflict',
        currentCaseVersion,
        reason: `Policy version ${req.policy_version} is outdated (active policy version is ${activeVersion})`,
      };
    }
  }

  const trimmedReason = input.reason !== null ? input.reason.trim() : null;
  const reasonToStore = trimmedReason && trimmedReason.length > 0 ? trimmedReason : null;
  if (input.decision !== 'approve' && reasonToStore === null) {
    return { kind: 'invalid', issues: ['reason is required unless approving'] };
  }

  // Persist append-only decision row (AC24).
  const insertedDecision = await tx<{ id: string }[]>`
    insert into public.review_decisions (
      organization_id, request_id, auditor_user_id, decision, reason, proposal_version, correlation_id
    )
    values (
      ${org}::uuid,
      ${req.id}::uuid,
      ${actor.userId}::uuid,
      ${input.decision},
      ${reasonToStore},
      ${currentProposalVersion},
      ${ctx.envelope.idempotencyKey}
    )
    returning id
  `;
  const decisionId = insertedDecision[0]?.id;
  if (!decisionId) {
    return { kind: 'failed', errorCode: 'review_decision_insert_failed', message: 'Insert failed', retryable: true };
  }

  const nextStatus = decisionToApprovalStatus(input.decision);
  await tx`
    update public.approval_requests
    set status = ${nextStatus},
        decided_at = now()
    where id = ${req.id}::uuid
      and organization_id = ${org}::uuid
  `;

  let executed = false;

  if (input.decision === 'approve') {
    ctx.emitEvent({
      type: 'review.approved',
      conversationId: caseRow.conversation_id,
      caseId: caseRow.id,
      taskId: req.task_id,
      targetRef: `review:${req.id}`,
      payload: {
        requestId: req.id,
        decisionId,
        auditorUserId: actor.userId,
        proposalVersion: currentProposalVersion,
        reason: reasonToStore,
      },
    });

    if (req.action === 'issue_coupon') {
      const compIdParam =
        typeof req.params['compensationId'] === 'string' ? req.params['compensationId'] : null;
      const compRows = compIdParam
        ? await tx<
            {
              id: string;
              value_minor: string;
              value_currency: string;
              policy_id: string;
              policy_version: number;
              status: string;
              code: string | null;
            }[]
          >`
            select id, value_minor::text, value_currency, policy_id, policy_version, status, code
            from public.compensations
            where id = ${compIdParam}::uuid
              and case_id = ${caseRow.id}::uuid
              and organization_id = ${org}::uuid
            for update
          `
        : await tx<
            {
              id: string;
              value_minor: string;
              value_currency: string;
              policy_id: string;
              policy_version: number;
              status: string;
              code: string | null;
            }[]
          >`
            select id, value_minor::text, value_currency, policy_id, policy_version, status, code
            from public.compensations
            where approval_request_id = ${req.id}::uuid
              and organization_id = ${org}::uuid
            limit 1
            for update
          `;

      const comp = compRows[0];
      if (!comp) {
        return {
          kind: 'conflict',
          currentCaseVersion,
          reason: 'Approved compensation record no longer exists on this case',
        };
      }
      if (
        typeof req.params['amountMinor'] === 'number' &&
        Number(comp.value_minor) !== req.params['amountMinor']
      ) {
        return {
          kind: 'conflict',
          currentCaseVersion,
          reason: `Compensation amount mismatch: proposal has ${req.params['amountMinor']}, record has ${comp.value_minor}`,
        };
      }
      if (
        typeof req.params['currency'] === 'string' &&
        comp.value_currency !== req.params['currency']
      ) {
        return {
          kind: 'conflict',
          currentCaseVersion,
          reason: `Compensation currency mismatch: proposal has ${req.params['currency']}, record has ${comp.value_currency}`,
        };
      }
      if (!['issued', 'delivered', 'redeemed', 'expired'].includes(comp.status)) {
        const validityDays =
          typeof req.params['validityDays'] === 'number' && req.params['validityDays'] > 0
            ? req.params['validityDays']
            : 90;
        const code = generateCouponCode();
        const expiresAt = new Date(Date.now() + validityDays * 86_400_000).toISOString();

        await tx`
          update public.compensations
          set status = 'issued',
              code = ${code},
              expires_at = ${expiresAt}::timestamptz,
              approval_request_id = ${req.id}::uuid
          where id = ${comp.id}::uuid
            and organization_id = ${org}::uuid
        `;

        await tx`
          update public.cases
          set commercial_status = 'executed',
              operational_status = case when operational_status = 'awaiting_review' then 'in_progress' else operational_status end,
              waiting_reason = case when operational_status = 'awaiting_review' then null else waiting_reason end,
              waiting_on = case when operational_status = 'awaiting_review' then null else waiting_on end
          where id = ${caseRow.id}::uuid
            and organization_id = ${org}::uuid
        `;

        const amountMinor = Number(comp.value_minor);
        ctx.emitEvent({
          type: 'compensation.issued',
          conversationId: caseRow.conversation_id,
          caseId: caseRow.id,
          taskId: req.task_id,
          targetRef: `compensation:${comp.id}`,
          publicSummary: {
            key: 'guest.updates.compensation_issued',
            params: { amount: (amountMinor / 100).toFixed(2), currency: comp.value_currency },
          },
          payload: {
            compensationId: comp.id,
            value: { amountMinor, currency: comp.value_currency },
            policyId: comp.policy_id,
            policyVersion: Number(comp.policy_version),
            approvalRequestId: req.id,
          },
        });
        executed = true;
      }
    } else if (req.action === 'request_refund') {
      const refundIdParam =
        typeof req.params['refundRequestId'] === 'string' ? req.params['refundRequestId'] : null;
      const paymentRecordIdParam =
        typeof req.params['paymentRecordId'] === 'string' ? req.params['paymentRecordId'] : null;
      const amountMinorParam =
        typeof req.params['amountMinor'] === 'number' && Number.isInteger(req.params['amountMinor'])
          ? req.params['amountMinor']
          : null;
      const currencyParam =
        typeof req.params['currency'] === 'string' ? req.params['currency'] : null;

      if (!paymentRecordIdParam || amountMinorParam === null || amountMinorParam <= 0 || !currencyParam) {
        return {
          kind: 'invalid',
          issues: ['Refund approval proposal is missing exact amountMinor, currency, or paymentRecordId'],
        };
      }

      // Verify the target payment record belongs to this reservation and covers the approved refund amount/currency.
      const payRows = await tx<{ amount_minor: string; amount_currency: string }[]>`
        select amount_minor::text, amount_currency
        from public.payment_records
        where id = ${paymentRecordIdParam}::uuid
          and reservation_id = ${caseRow.reservation_id}::uuid
          and organization_id = ${org}::uuid
        limit 1
      `;
      const payRec = payRows[0];
      if (!payRec) {
        return {
          kind: 'conflict',
          currentCaseVersion,
          reason: 'Approved paymentRecordId does not belong to this case reservation',
        };
      }
      if (payRec.amount_currency !== currencyParam || amountMinorParam > Number(payRec.amount_minor)) {
        return {
          kind: 'conflict',
          currentCaseVersion,
          reason: 'Approved refund amount/currency exceeds or disagrees with the payment record',
        };
      }

      const existingRefunds = refundIdParam
        ? await tx<
            {
              id: string;
              payment_record_id: string;
              amount_minor: string;
              amount_currency: string;
              status: string;
              provider_refund_ref: string | null;
            }[]
          >`
            select id, payment_record_id, amount_minor::text, amount_currency, status, provider_refund_ref
            from public.refund_requests
            where id = ${refundIdParam}::uuid
              and case_id = ${caseRow.id}::uuid
              and organization_id = ${org}::uuid
            for update
          `
        : await tx<
            {
              id: string;
              payment_record_id: string;
              amount_minor: string;
              amount_currency: string;
              status: string;
              provider_refund_ref: string | null;
            }[]
          >`
            select id, payment_record_id, amount_minor::text, amount_currency, status, provider_refund_ref
            from public.refund_requests
            where case_id = ${caseRow.id}::uuid
              and organization_id = ${org}::uuid
              and (
                approval_request_id = ${req.id}::uuid
                or payment_record_id = ${paymentRecordIdParam}::uuid
              )
            order by created_at asc
            limit 1
            for update
          `;

      let refund = existingRefunds[0];
      if (refund) {
        // Exact binding check (ARCH_VALIDATION B3): stored refund_request must match approved params.
        if (
          refund.payment_record_id !== paymentRecordIdParam ||
          Number(refund.amount_minor) !== amountMinorParam ||
          refund.amount_currency !== currencyParam
        ) {
          return {
            kind: 'conflict',
            currentCaseVersion,
            reason: `Refund record (${refund.payment_record_id}, ${refund.amount_minor} ${refund.amount_currency}) does not match approved proposal (${paymentRecordIdParam}, ${amountMinorParam} ${currencyParam})`,
          };
        }
      } else {
        const simJson = tx.json(SIMULATED_PAYMENT_MARKER as unknown as postgres.JSONValue);
        const uniquenessKey = `${caseRow.id}:${paymentRecordIdParam}`;
        const inserted = await tx<
          {
            id: string;
            payment_record_id: string;
            amount_minor: string;
            amount_currency: string;
            status: string;
            provider_refund_ref: string | null;
          }[]
        >`
          insert into public.refund_requests (
            organization_id, case_id, reservation_id, payment_record_id,
            amount_minor, amount_currency, status, approval_request_id, uniqueness_key, simulation
          )
          values (
            ${org}::uuid,
            ${caseRow.id}::uuid,
            ${caseRow.reservation_id}::uuid,
            ${paymentRecordIdParam}::uuid,
            ${amountMinorParam},
            ${currencyParam},
            'pending_approval',
            ${req.id}::uuid,
            ${uniquenessKey},
            ${simJson}
          )
          on conflict (organization_id, uniqueness_key) do nothing
          returning id, payment_record_id, amount_minor::text, amount_currency, status, provider_refund_ref
        `;
        refund = inserted[0];
      }

      if (refund && !['requested', 'provider_accepted', 'completed'].includes(refund.status)) {
        const providerRefundRef = `sim_ref_${refund.id.replace(/-/g, '').slice(0, 10)}`;
        await tx`
          update public.refund_requests
          set status = 'provider_accepted',
              approval_request_id = ${req.id}::uuid,
              provider_refund_ref = ${providerRefundRef}
          where id = ${refund.id}::uuid
            and organization_id = ${org}::uuid
        `;

        // D-06: Clear any parallel pending/proposed compensation record superseded by this
        // approved refund so the guest Compensation chip never stays stuck on "Being assessed".
        const linkedCompId =
          typeof req.params['compensationId'] === 'string' && req.params['compensationId'].length > 0
            ? req.params['compensationId']
            : null;
        if (linkedCompId) {
          await tx`
            update public.compensations
            set status = 'cancelled',
                blocked_reason = 'Superseded by approved refund request'
            where organization_id = ${org}::uuid
              and case_id = ${caseRow.id}::uuid
              and status in ('proposed', 'pending_approval', 'approved')
              and (id = ${linkedCompId}::uuid or approval_request_id = ${req.id}::uuid)
          `;
        } else {
          await tx`
            update public.compensations
            set status = 'cancelled',
                blocked_reason = 'Superseded by approved refund request'
            where organization_id = ${org}::uuid
              and case_id = ${caseRow.id}::uuid
              and status in ('proposed', 'pending_approval', 'approved')
              and approval_request_id = ${req.id}::uuid
          `;
        }

        await tx`
          update public.cases
          set commercial_status = 'executed',
              operational_status = case when operational_status = 'awaiting_review' then 'in_progress' else operational_status end,
              waiting_reason = case when operational_status = 'awaiting_review' then null else waiting_reason end,
              waiting_on = case when operational_status = 'awaiting_review' then null else waiting_on end
          where id = ${caseRow.id}::uuid
            and organization_id = ${org}::uuid
        `;

        const refundPayload = {
          refundRequestId: refund.id,
          amount: { amountMinor: Number(refund.amount_minor), currency: refund.amount_currency },
          providerRefundRef,
          simulated: true as const,
        };
        ctx.emitEvent({
          type: 'refund.requested',
          conversationId: caseRow.conversation_id,
          caseId: caseRow.id,
          taskId: req.task_id,
          targetRef: `refund:${refund.id}`,
          payload: refundPayload,
        });
        ctx.emitEvent({
          type: 'refund.accepted',
          conversationId: caseRow.conversation_id,
          caseId: caseRow.id,
          taskId: req.task_id,
          targetRef: `refund:${refund.id}`,
          publicSummary: {
            key: 'guest.updates.refund_requested',
            params: { reference: providerRefundRef },
          },
          payload: refundPayload,
        });
        executed = true;
      }
    } else if (req.action === 'resolve_case') {
      if (req.evidence_ids.length === 0) {
        return {
          kind: 'conflict',
          currentCaseVersion,
          reason: 'Cannot resolve case without linked evidence',
        };
      }
      await tx`
        update public.cases
        set operational_status = 'resolved',
            resolved_at = now(),
            waiting_reason = null,
            waiting_on = null
        where id = ${caseRow.id}::uuid
          and organization_id = ${org}::uuid
      `;
      ctx.emitEvent({
        type: 'case.resolved',
        conversationId: caseRow.conversation_id,
        caseId: caseRow.id,
        taskId: req.task_id,
        targetRef: `case:${caseRow.id}`,
        publicSummary: { key: 'guest.updates.case_resolved', params: { reference: caseRow.reference } },
        payload: { approvalRequestId: req.id, evidenceIds: req.evidence_ids },
      });
      executed = true;
    } else if (req.action === 'apply_stay_change') {
      const caps = await detectV2Schema(tx);
      const stayChangeId =
        typeof req.params['stayChangeId'] === 'string' ? req.params['stayChangeId'] : null;
      if (caps.hasStayChangeProposals && stayChangeId) {
        const scRows = await tx<{ id: string; kind: string; status: string; target_unit_external_ref: string | null }[]>`
          select id, kind, status, target_unit_external_ref
          from public.stay_change_proposals
          where id = ${stayChangeId}::uuid
            and case_id = ${caseRow.id}::uuid
            and organization_id = ${org}::uuid
          for update
        `;
        const sc = scRows[0];
        if (!sc) {
          return {
            kind: 'conflict',
            currentCaseVersion,
            reason: 'Approved stay change proposal no longer exists on this case',
          };
        }
        if (typeof req.params['kind'] === 'string' && sc.kind !== req.params['kind']) {
          return {
            kind: 'conflict',
            currentCaseVersion,
            reason: `Stay change kind mismatch: proposal has ${req.params['kind']}, record has ${sc.kind}`,
          };
        }
        if (
          typeof req.params['targetUnitExternalRef'] === 'string' &&
          sc.target_unit_external_ref !== req.params['targetUnitExternalRef']
        ) {
          return {
            kind: 'conflict',
            currentCaseVersion,
            reason: 'Stay change target unit no longer matches approved proposal',
          };
        }
      }
      await tx`
        update public.cases
        set operational_status = case when operational_status = 'awaiting_review' then 'in_progress' else operational_status end,
            waiting_reason = case when operational_status = 'awaiting_review' then null else waiting_reason end,
            waiting_on = case when operational_status = 'awaiting_review' then null else waiting_on end
        where id = ${caseRow.id}::uuid
          and organization_id = ${org}::uuid
      `;
    } else {
      await tx`
        update public.cases
        set operational_status = case when operational_status = 'awaiting_review' then 'in_progress' else operational_status end,
            waiting_reason = case when operational_status = 'awaiting_review' then null else waiting_reason end,
            waiting_on = case when operational_status = 'awaiting_review' then null else waiting_on end
        where id = ${caseRow.id}::uuid
          and organization_id = ${org}::uuid
      `;
    }
  } else if (input.decision === 'request_changes') {
    await tx`
      update public.cases
      set operational_status = case when operational_status = 'awaiting_review' then 'in_progress' else operational_status end,
          commercial_status = case when commercial_status = 'pending_approval' then 'assessing' else commercial_status end,
          waiting_reason = null,
          waiting_on = null
      where id = ${caseRow.id}::uuid
        and organization_id = ${org}::uuid
    `;
    ctx.emitEvent({
      type: 'review.changes_requested',
      conversationId: caseRow.conversation_id,
      caseId: caseRow.id,
      taskId: req.task_id,
      targetRef: `review:${req.id}`,
      payload: {
        requestId: req.id,
        decisionId,
        auditorUserId: actor.userId,
        proposalVersion: currentProposalVersion,
        reason: reasonToStore,
      },
    });
  } else if (input.decision === 'reject') {
    await tx`
      update public.compensations
      set status = 'rejected'
      where approval_request_id = ${req.id}::uuid
        and organization_id = ${org}::uuid
        and status in ('proposed', 'pending_approval')
    `;
    await tx`
      update public.refund_requests
      set status = 'rejected'
      where approval_request_id = ${req.id}::uuid
        and organization_id = ${org}::uuid
        and status in ('proposed', 'pending_approval')
    `;
    await tx`
      update public.cases
      set operational_status = case when operational_status = 'awaiting_review' then 'in_progress' else operational_status end,
          commercial_status = case when commercial_status = 'pending_approval' then 'rejected' else commercial_status end,
          waiting_reason = null,
          waiting_on = null
      where id = ${caseRow.id}::uuid
        and organization_id = ${org}::uuid
    `;
    ctx.emitEvent({
      type: 'review.rejected',
      conversationId: caseRow.conversation_id,
      caseId: caseRow.id,
      taskId: req.task_id,
      targetRef: `review:${req.id}`,
      payload: {
        requestId: req.id,
        decisionId,
        auditorUserId: actor.userId,
        proposalVersion: currentProposalVersion,
        reason: reasonToStore,
      },
    });
  } else {
    // escalate
    const queue =
      typeof req.params['queue'] === 'string' && req.params['queue'].length > 0
        ? req.params['queue']
        : 'guest_experience';
    const insertedTask = await tx<{ id: string }[]>`
      insert into public.human_tasks (
        organization_id, case_id, reason, queue, created_by_user_id
      )
      values (
        ${org}::uuid,
        ${caseRow.id}::uuid,
        ${(reasonToStore ?? 'Escalated from review').slice(0, 500)},
        ${queue},
        ${actor.userId}::uuid
      )
      returning id
    `;
    const humanTaskId = insertedTask[0]?.id ?? null;

    await tx`
      update public.cases
      set operational_status = 'waiting_human',
          waiting_reason = ${(reasonToStore ?? 'Escalated from review').slice(0, 300)},
          waiting_on = ${queue.slice(0, 120)}
      where id = ${caseRow.id}::uuid
        and organization_id = ${org}::uuid
    `;
    ctx.emitEvent({
      type: 'human.escalated',
      conversationId: caseRow.conversation_id,
      caseId: caseRow.id,
      taskId: req.task_id,
      targetRef: `review:${req.id}`,
      status: 'waiting',
      publicSummary: { key: 'guest.updates.escalated_to_team', params: {} },
      payload: {
        requestId: req.id,
        decisionId,
        humanTaskId,
        queue,
        reason: reasonToStore,
      },
    });
  }

  // Increment case version explicitly (envelope.caseId is null on record_review_decision).
  const bumped = await tx<{ version: number }[]>`
    update public.cases
    set version = version + 1
    where id = ${caseRow.id}::uuid
      and organization_id = ${org}::uuid
    returning version
  `;
  const newCaseVersion = Number(bumped[0]?.version ?? currentCaseVersion + 1);

  // Durable resume signal for the playbook engine worker.
  ctx.enqueueOutbox({
    caseId: caseRow.id,
    destination: 'playbook_engine',
    dedupeKey: `review-decided:${decisionId}`,
    payload: {
      kind: 'review_decided',
      caseId: caseRow.id,
      requestId: req.id,
      decisionId,
      action: req.action,
      decision: input.decision,
      auditorUserId: actor.userId,
      proposalVersion: currentProposalVersion,
      reason: reasonToStore,
      executed,
      caseVersion: newCaseVersion,
    },
  });

  return {
    kind: 'ok',
    output: { requestStatus: nextStatus, executed },
    caseId: caseRow.id,
    caseVersion: newCaseVersion,
  };
};

/**
 * `take_conversation_control` (AC16).
 * Runs under the `conversations` FOR UPDATE row lock acquired by the tool executor,
 * guaranteeing that concurrent take-control attempts produce strictly one winner.
 * Suspends pending agent publications by dropping stale-version outbox rows and flipping
 * `conversation_controls.mode = 'human'`.
 */
export const takeConversationControlHandler: ToolHandler<'take_conversation_control'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  if (actor.type !== 'user') {
    return { kind: 'denied', reason: 'Only a human auditor may take conversation control' };
  }

  const parsedExtra = ControlCaseExtra.safeParse(ctx.envelope.input);
  const requestedCaseId = parsedExtra.success ? (parsedExtra.data.caseId ?? null) : null;

  if (requestedCaseId) {
    const ownedCase = await tx<{ id: string; version: number }[]>`
      select id, version
      from public.cases
      where id = ${requestedCaseId}::uuid
        and conversation_id = ${input.conversationId}::uuid
        and organization_id = ${org}::uuid
      limit 1
    `;
    if (ownedCase.length === 0) {
      return { kind: 'denied', reason: 'Case not found in conversation' };
    }
  }

  await tx`
    insert into public.conversation_controls (conversation_id, organization_id)
    values (${input.conversationId}::uuid, ${org}::uuid)
    on conflict (conversation_id) do nothing
  `;

  const ctrlRows = await tx<
    {
      mode: 'agents' | 'human';
      owner_user_id: string | null;
      control_version: number;
      lease_expires_at: Date | null;
    }[]
  >`
    select mode, owner_user_id, control_version, lease_expires_at
    from public.conversation_controls
    where conversation_id = ${input.conversationId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const ctrl = ctrlRows[0];
  if (!ctrl) {
    return { kind: 'denied', reason: 'Conversation not found in organization' };
  }

  const nowMs = Date.now();
  const leaseActive =
    ctrl.mode === 'human' &&
    (ctrl.lease_expires_at === null || new Date(ctrl.lease_expires_at).getTime() > nowMs);

  if (leaseActive) {
    return {
      kind: 'conflict',
      currentCaseVersion: null,
      reason:
        ctrl.owner_user_id === actor.userId
          ? 'Conversation is already under your human control'
          : 'Conversation is already under human control by another auditor',
    };
  }

  const leaseExpiresAt = new Date(nowMs + TAKEOVER_LEASE_MINUTES * 60_000).toISOString();
  const updatedCtrl = await tx<{ control_version: number }[]>`
    update public.conversation_controls
    set mode = 'human',
        owner_user_id = ${actor.userId}::uuid,
        control_version = control_version + 1,
        lease_expires_at = ${leaseExpiresAt}::timestamptz,
        handback_summary = null
    where conversation_id = ${input.conversationId}::uuid
      and organization_id = ${org}::uuid
    returning control_version
  `;
  const newControlVersion = Number(updatedCtrl[0]?.control_version ?? Number(ctrl.control_version) + 1);

  // D-01/D-02: When an explicit caseId is given, bind takeover strictly to that case.
  // When omitted (legacy single-case clients), reflect takeover on all open cases of this conversation
  // and emit public updates for every affected case so no guest view misses live takeover state.
  const updatedCases = requestedCaseId
    ? await tx<{ id: string; version: number }[]>`
        update public.cases
        set control_mode = 'human',
            version = version + 1
        where id = ${requestedCaseId}::uuid
          and conversation_id = ${input.conversationId}::uuid
          and organization_id = ${org}::uuid
        returning id, version
      `
    : await tx<{ id: string; version: number }[]>`
        update public.cases
        set control_mode = 'human',
            version = version + 1
        where conversation_id = ${input.conversationId}::uuid
          and organization_id = ${org}::uuid
          and operational_status <> 'resolved'
        returning id, version
      `;
  const primaryCase = updatedCases[0] ?? null;

  // Drop in-flight / pending agent publications carrying an older controlVersion (AC16).
  if (updatedCases.length > 0) {
    const caseIds = updatedCases.map((c) => c.id);
    await tx`
      update public.outbox_messages
      set status = 'dropped',
          last_error = 'conversation_takeover'
      where organization_id = ${org}::uuid
        and case_id = any(${caseIds}::uuid[])
        and status in ('pending', 'in_flight')
        and (control_version is null or control_version < ${newControlVersion})
    `;
  }

  // Stop any active automatic voice call on takeover.
  await tx`
    update public.call_sessions
    set status = 'ended',
        ended_at = now(),
        end_reason = 'takeover'
    where conversation_id = ${input.conversationId}::uuid
      and organization_id = ${org}::uuid
      and status in ('connecting', 'active', 'muted')
  `;

  // Public system message & PublicUpdate event for each taken-over case (or conversation-level if none).
  const targetCases: Array<{ id: string; version: number } | null> =
    updatedCases.length > 0 ? updatedCases : [null];
  for (const target of targetCases) {
    const msgRows = await tx<{ id: string }[]>`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, channel, visibility,
        body, delivery_status, seq
      )
      values (
        ${org}::uuid,
        ${input.conversationId}::uuid,
        ${target?.id ?? null}::uuid,
        'system',
        'chat',
        'public',
        'A member of our support team has taken over this conversation and will assist you directly.',
        'sent',
        0
      )
      returning id
    `;
    const systemMessageId = msgRows[0]?.id;

    if (systemMessageId) {
      ctx.emitEvent({
        type: 'message.sent',
        conversationId: input.conversationId,
        caseId: target?.id ?? null,
        targetRef: target ? `case:${target.id}` : `conversation:${input.conversationId}`,
        payload: { messageId: systemMessageId, channel: 'chat', visibility: 'public' },
      });
    }

    ctx.emitEvent({
      type: 'conversation.takeover_started',
      conversationId: input.conversationId,
      caseId: target?.id ?? null,
      targetRef: target ? `case:${target.id}` : `conversation:${input.conversationId}`,
      publicSummary: { key: 'guest.updates.human_takeover_started', params: {} },
      payload: {
        auditorUserId: actor.userId,
        controlVersion: newControlVersion,
        summary: null,
      },
    });
  }

  return {
    kind: 'ok',
    output: {
      mode: 'human',
      controlVersion: newControlVersion,
      ownerUserId: actor.userId,
    },
    caseId: primaryCase?.id ?? null,
    caseVersion: primaryCase ? Number(primaryCase.version) : null,
  };
};

/**
 * `release_conversation_control` (AC16).
 * Requires a non-empty handbackSummary, releases the human lease, bumps `control_version`,
 * records the handback summary internally, notifies the guest, and resumes agent automation.
 */
export const releaseConversationControlHandler: ToolHandler<'release_conversation_control'> = async (
  ctx,
) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  if (actor.type !== 'user') {
    return { kind: 'denied', reason: 'Only a human auditor may release conversation control' };
  }

  const summary = input.handbackSummary.trim();
  if (summary.length === 0) {
    return { kind: 'invalid', issues: ['handbackSummary is required when handing back control'] };
  }

  const parsedExtra = ControlCaseExtra.safeParse(ctx.envelope.input);
  const requestedCaseId = parsedExtra.success ? (parsedExtra.data.caseId ?? null) : null;

  if (requestedCaseId) {
    const ownedCase = await tx<{ id: string; version: number }[]>`
      select id, version
      from public.cases
      where id = ${requestedCaseId}::uuid
        and conversation_id = ${input.conversationId}::uuid
        and organization_id = ${org}::uuid
      limit 1
    `;
    if (ownedCase.length === 0) {
      return { kind: 'denied', reason: 'Case not found in conversation' };
    }
  }

  const ctrlRows = await tx<
    {
      mode: 'agents' | 'human';
      owner_user_id: string | null;
      control_version: number;
    }[]
  >`
    select mode, owner_user_id, control_version
    from public.conversation_controls
    where conversation_id = ${input.conversationId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const ctrl = ctrlRows[0];
  if (!ctrl || ctrl.mode !== 'human') {
    return {
      kind: 'conflict',
      currentCaseVersion: null,
      reason: 'Conversation is not currently under human control',
    };
  }

  if (ctrl.owner_user_id !== actor.userId && ctx.actorRole !== 'admin') {
    return {
      kind: 'conflict',
      currentCaseVersion: null,
      reason: 'Conversation is held by another auditor',
    };
  }

  const updatedCtrl = await tx<{ control_version: number }[]>`
    update public.conversation_controls
    set mode = 'agents',
        owner_user_id = null,
        control_version = control_version + 1,
        lease_expires_at = null,
        handback_summary = ${summary}
    where conversation_id = ${input.conversationId}::uuid
      and organization_id = ${org}::uuid
    returning control_version
  `;
  const newControlVersion = Number(updatedCtrl[0]?.control_version ?? Number(ctrl.control_version) + 1);

  let primaryCase: { id: string; version: number } | null = null;
  let releasedCases: Array<{ id: string; version: number }> = [];

  if (requestedCaseId) {
    const primaryRows = await tx<{ id: string; version: number }[]>`
      update public.cases
      set control_mode = 'agents',
          version = version + 1
      where id = ${requestedCaseId}::uuid
        and conversation_id = ${input.conversationId}::uuid
        and organization_id = ${org}::uuid
      returning id, version
    `;
    primaryCase = primaryRows[0] ?? null;

    // Also release any other open case on this conversation still marked 'human' so none is orphaned.
    const siblingHumanRows = await tx<{ id: string; version: number }[]>`
      update public.cases
      set control_mode = 'agents',
          version = version + 1
      where conversation_id = ${input.conversationId}::uuid
        and organization_id = ${org}::uuid
        and id <> ${requestedCaseId}::uuid
        and control_mode = 'human'
      returning id, version
    `;
    releasedCases = [
      ...(primaryCase ? [primaryCase] : []),
      ...siblingHumanRows.filter((r) => r.id !== primaryCase?.id),
    ];
  } else {
    const humanRows = await tx<{ id: string; version: number }[]>`
      update public.cases
      set control_mode = 'agents',
          version = version + 1
      where conversation_id = ${input.conversationId}::uuid
        and organization_id = ${org}::uuid
        and control_mode = 'human'
      returning id, version
    `;
    if (humanRows.length > 0) {
      releasedCases = humanRows;
    } else {
      releasedCases = await tx<{ id: string; version: number }[]>`
        update public.cases
        set control_mode = 'agents',
            version = version + 1
        where conversation_id = ${input.conversationId}::uuid
          and organization_id = ${org}::uuid
          and operational_status <> 'resolved'
        returning id, version
      `;
    }
    primaryCase = releasedCases[0] ?? null;
  }

  // Store internal handback note for the agent runtime on the primary case.
  await tx`
    insert into public.messages (
      organization_id, conversation_id, case_id, author_type, author_user_id,
      channel, visibility, body, delivery_status, seq
    )
    values (
      ${org}::uuid,
      ${input.conversationId}::uuid,
      ${primaryCase?.id ?? null}::uuid,
      'auditor',
      ${actor.userId}::uuid,
      'chat',
      'internal',
      ${`[Handback summary] ${summary}`},
      'sent',
      0
    )
  `;

  // Public resume notice & PublicUpdate event on every released case so guest views update live.
  const notifyCases: Array<{ id: string; version: number } | null> =
    releasedCases.length > 0 ? releasedCases : [null];
  for (const target of notifyCases) {
    const publicMsgRows = await tx<{ id: string }[]>`
      insert into public.messages (
        organization_id, conversation_id, case_id, author_type, channel, visibility,
        body, delivery_status, seq
      )
      values (
        ${org}::uuid,
        ${input.conversationId}::uuid,
        ${target?.id ?? null}::uuid,
        'system',
        'chat',
        'public',
        'Our support assistant has resumed the conversation with your latest context.',
        'sent',
        0
      )
      returning id
    `;
    const publicMessageId = publicMsgRows[0]?.id;

    if (publicMessageId) {
      ctx.emitEvent({
        type: 'message.sent',
        conversationId: input.conversationId,
        caseId: target?.id ?? null,
        targetRef: target ? `case:${target.id}` : `conversation:${input.conversationId}`,
        payload: { messageId: publicMessageId, channel: 'chat', visibility: 'public' },
      });
    }

    ctx.emitEvent({
      type: 'conversation.takeover_ended',
      conversationId: input.conversationId,
      caseId: target?.id ?? null,
      targetRef: target ? `case:${target.id}` : `conversation:${input.conversationId}`,
      publicSummary: { key: 'guest.updates.human_takeover_ended', params: {} },
      payload: {
        auditorUserId: actor.userId,
        controlVersion: newControlVersion,
        summary,
      },
    });
  }

  ctx.enqueueOutbox({
    caseId: primaryCase?.id ?? null,
    destination: 'playbook_engine',
    dedupeKey: `takeover-released:${input.conversationId}:${newControlVersion}`,
    controlVersion: newControlVersion,
    payload: {
      kind: 'takeover_released',
      conversationId: input.conversationId,
      caseId: primaryCase?.id ?? null,
      handbackSummary: summary,
      controlVersion: newControlVersion,
    },
  });

  return {
    kind: 'ok',
    output: {
      mode: 'agents',
      controlVersion: newControlVersion,
      ownerUserId: null,
    },
    caseId: primaryCase?.id ?? null,
    caseVersion: primaryCase ? Number(primaryCase.version) : null,
  };
};

/**
 * `escalate_to_human` (supports both auditor/admin and agent actors + optional v2 `decisionCard`).
 */
export const auditEscalateToHumanHandler: ToolHandler<'escalate_to_human'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  const createdByAgent = actor.type === 'agent' ? actor.agentId : null;
  const createdByUser = actor.type === 'user' ? actor.userId : null;

  const caps = await detectV2Schema(tx);
  const decisionCardJson =
    input.decisionCard !== undefined && input.decisionCard !== null
      ? tx.json(input.decisionCard as unknown as postgres.JSONValue)
      : null;

  const inserted = caps.humanTasksHasDecisionCard
    ? await tx<{ id: string }[]>`
        insert into public.human_tasks (
          organization_id, case_id, reason, queue, created_by_agent, created_by_user_id, decision_card
        )
        values (
          ${org}::uuid,
          ${input.caseId}::uuid,
          ${input.reason.slice(0, 500)},
          ${input.queue},
          ${createdByAgent},
          ${createdByUser}::uuid,
          ${decisionCardJson}
        )
        returning id
      `
    : await tx<{ id: string }[]>`
        insert into public.human_tasks (
          organization_id, case_id, reason, queue, created_by_agent, created_by_user_id
        )
        values (
          ${org}::uuid,
          ${input.caseId}::uuid,
          ${input.reason.slice(0, 500)},
          ${input.queue},
          ${createdByAgent},
          ${createdByUser}::uuid
        )
        returning id
      `;

  const humanTaskId = inserted[0]?.id;
  if (!humanTaskId) {
    return { kind: 'failed', errorCode: 'human_task_insert_failed', message: 'Insert failed', retryable: true };
  }

  await tx`
    update public.cases
    set operational_status = 'waiting_human',
        waiting_reason = ${input.reason.slice(0, 300)},
        waiting_on = ${input.queue.slice(0, 120)}
    where id = ${input.caseId}::uuid
      and organization_id = ${org}::uuid
  `;

  ctx.emitEvent({
    type: 'human.escalated',
    targetRef: `case:${input.caseId}`,
    status: 'waiting',
    publicSummary: { key: 'guest.updates.escalated_to_team', params: {} },
    payload: {
      humanTaskId,
      queue: input.queue,
      reason: input.reason,
      ...(input.decisionCard ? { decisionCard: input.decisionCard } : {}),
    },
  });

  ctx.enqueueOutbox({
    caseId: input.caseId,
    destination: 'staff_notification',
    dedupeKey: `human-task:${humanTaskId}`,
    payload: {
      humanTaskId,
      caseId: input.caseId,
      queue: input.queue,
      reason: input.reason,
    },
  });

  return { kind: 'ok', output: { humanTaskId } };
};

/**
 * `record_service_acceptance` (AC07).
 * Sole write path that produces `service.accepted` / `service.completed` / `service.failed`
 * and links human or labelled simulated-provider evidence.
 */
export const auditRecordServiceAcceptanceHandler: ToolHandler<'record_service_acceptance'> = async (
  ctx,
) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  if (actor.type !== 'user') {
    return { kind: 'denied', reason: 'Only a human operator or auditor may record service acceptance' };
  }

  // Lock parent case first, then service_request.
  const caseRows = await tx<
    { id: string; conversation_id: string; version: number; operational_status: string }[]
  >`
    select c.id, c.conversation_id, c.version, c.operational_status
    from public.cases c
    where c.organization_id = ${org}::uuid
      and c.id = (
        select sr.case_id
        from public.service_requests sr
        where sr.id = ${input.serviceRequestId}::uuid
          and sr.organization_id = ${org}::uuid
      )
    for update
  `;
  const caseRow = caseRows[0];
  if (!caseRow) {
    return { kind: 'denied', reason: 'Service request not found in organization' };
  }

  const srRows = await tx<
    {
      id: string;
      case_id: string;
      task_id: string;
      status: string;
      provider_ref: string;
      scheduled_for: Date | null;
      accepted_at: Date | null;
      simulation: SimulatedMarkerValue | null;
    }[]
  >`
    select id, case_id, task_id, status, provider_ref, scheduled_for, accepted_at, simulation
    from public.service_requests
    where id = ${input.serviceRequestId}::uuid
      and organization_id = ${org}::uuid
    for update
  `;
  const sr = srRows[0];
  if (!sr) {
    return { kind: 'denied', reason: 'Service request not found in organization' };
  }

  if (sr.status === 'completed' || sr.status === 'cancelled') {
    return {
      kind: 'conflict',
      currentCaseVersion: Number(caseRow.version),
      reason: `Service request is already "${sr.status}"`,
    };
  }

  let newStatus: string;
  let scheduledFor: string | null = input.scheduledFor;
  let setAcceptedAt = false;

  if (input.outcome === 'accepted') {
    newStatus = input.scheduledFor ? 'scheduled' : 'accepted';
    setAcceptedAt = true;
  } else if (input.outcome === 'declined') {
    newStatus = 'failed';
    scheduledFor = null;
  } else {
    newStatus = 'completed';
    setAcceptedAt = true;
    scheduledFor = input.scheduledFor ?? (sr.scheduled_for ? new Date(sr.scheduled_for).toISOString() : null);
  }

  await tx`
    update public.service_requests
    set status = ${newStatus},
        scheduled_for = ${scheduledFor}::timestamptz,
        accepted_at = case when ${setAcceptedAt} then coalesce(accepted_at, now()) else accepted_at end
    where id = ${sr.id}::uuid
      and organization_id = ${org}::uuid
  `;

  const evidenceKind = input.outcome === 'completed' ? 'operator_report' : 'provider_acceptance';
  const evidenceSource =
    sr.simulation !== null
      ? { type: 'simulated_provider' as const, simulation: sr.simulation }
      : { type: 'human' as const, userId: actor.userId };
  const evidenceSummary = (input.note?.trim() || `Service request ${input.outcome} (${sr.provider_ref})`).slice(0, 500);
  const evidenceData = {
    serviceRequestId: sr.id,
    outcome: input.outcome,
    scheduledFor,
    providerRef: sr.provider_ref,
  };

  const insertedEvidence = await tx<{ id: string }[]>`
    insert into public.evidence (
      organization_id, case_id, task_id, kind, source, summary, data, guest_visible
    )
    values (
      ${org}::uuid,
      ${sr.case_id}::uuid,
      ${sr.task_id}::uuid,
      ${evidenceKind},
      ${tx.json(evidenceSource as unknown as postgres.JSONValue)},
      ${evidenceSummary},
      ${tx.json(evidenceData as unknown as postgres.JSONValue)},
      true
    )
    returning id
  `;
  const evidenceId = insertedEvidence[0]?.id ?? null;

  let transitionToVerifying = false;
  if (input.outcome === 'completed' && caseRow.operational_status !== 'resolved') {
    const openServices = await tx<{ ok: number }[]>`
      select 1 as ok
      from public.service_requests
      where case_id = ${sr.case_id}::uuid
        and organization_id = ${org}::uuid
        and status in ('requested', 'accepted', 'scheduled')
      limit 1
    `;
    const pendingApprovals =
      openServices.length === 0
        ? await tx<{ ok: number }[]>`
            select 1 as ok
            from public.approval_requests
            where case_id = ${sr.case_id}::uuid
              and organization_id = ${org}::uuid
              and status = 'pending'
            limit 1
          `
        : [];
    transitionToVerifying = openServices.length === 0 && pendingApprovals.length === 0;
  }

  const bumped = transitionToVerifying
    ? await tx<{ version: number }[]>`
        update public.cases
        set operational_status = 'verifying',
            waiting_reason = null,
            waiting_on = null,
            version = version + 1
        where id = ${sr.case_id}::uuid
          and organization_id = ${org}::uuid
        returning version
      `
    : await tx<{ version: number }[]>`
        update public.cases
        set version = version + 1
        where id = ${sr.case_id}::uuid
          and organization_id = ${org}::uuid
        returning version
      `;
  const newCaseVersion = Number(bumped[0]?.version ?? Number(caseRow.version) + 1);

  if (input.outcome === 'accepted') {
    ctx.emitEvent({
      type: 'service.accepted',
      conversationId: caseRow.conversation_id,
      caseId: sr.case_id,
      taskId: sr.task_id,
      targetRef: `service_request:${sr.id}`,
      publicSummary: { key: 'guest.updates.service_accepted', params: {} },
      payload: {
        serviceRequestId: sr.id,
        providerRef: sr.provider_ref,
        scheduledFor,
        simulated: sr.simulation !== null,
      },
    });
  } else if (input.outcome === 'declined') {
    ctx.emitEvent({
      type: 'service.failed',
      conversationId: caseRow.conversation_id,
      caseId: sr.case_id,
      taskId: sr.task_id,
      targetRef: `service_request:${sr.id}`,
      status: 'failed',
      payload: {
        serviceRequestId: sr.id,
        providerRef: sr.provider_ref,
        note: input.note,
      },
    });
  } else {
    ctx.emitEvent({
      type: 'service.completed',
      conversationId: caseRow.conversation_id,
      caseId: sr.case_id,
      taskId: sr.task_id,
      targetRef: `service_request:${sr.id}`,
      publicSummary: { key: 'guest.updates.service_completed', params: {} },
      payload: {
        serviceRequestId: sr.id,
        providerRef: sr.provider_ref,
        note: input.note,
      },
    });
  }

  if (evidenceId) {
    ctx.emitEvent({
      type: 'evidence.recorded',
      conversationId: caseRow.conversation_id,
      caseId: sr.case_id,
      taskId: sr.task_id,
      targetRef: `evidence:${evidenceId}`,
      payload: { evidenceId, kind: evidenceKind },
    });
  }

  return {
    kind: 'ok',
    output: { serviceRequestId: sr.id, status: newStatus },
    caseId: sr.case_id,
    caseVersion: newCaseVersion,
  };
};

/** `record_evidence` handler for auditors/admins. */
export const auditRecordEvidenceHandler: ToolHandler<'record_evidence'> = async (ctx) => {
  const { tx, input, organizationId: org } = ctx;
  const actor = ctx.envelope.actor;
  if (actor.type !== 'user') {
    return { kind: 'denied', reason: 'Only a human operator may record evidence directly' };
  }

  const source = tx.json({ type: 'human', userId: actor.userId });
  const inserted = await tx<{ id: string }[]>`
    insert into public.evidence (
      organization_id, case_id, task_id, kind, source, summary, storage_path, guest_visible
    )
    values (
      ${org}::uuid,
      ${input.caseId}::uuid,
      ${input.taskId}::uuid,
      ${input.kind},
      ${source},
      ${input.summary},
      ${input.storagePath},
      ${input.guestVisible}
    )
    returning id
  `;
  const evidenceId = inserted[0]?.id;
  if (!evidenceId) {
    return { kind: 'failed', errorCode: 'evidence_insert_failed', message: 'Insert failed', retryable: true };
  }

  ctx.emitEvent({
    type: 'evidence.recorded',
    taskId: input.taskId,
    targetRef: `evidence:${evidenceId}`,
    payload: { evidenceId, kind: input.kind },
  });

  return { kind: 'ok', output: { evidenceId } };
};

/** Registers all WP-B7 auditor tool handlers on the shared `ToolRegistry`. */
export function registerAuditTools(registry: ToolRegistry): void {
  registry.register('record_review_decision', recordReviewDecisionHandler);
  registry.register('take_conversation_control', takeConversationControlHandler);
  registry.register('release_conversation_control', releaseConversationControlHandler);
  registry.register('escalate_to_human', auditEscalateToHumanHandler);
  registry.register('record_service_acceptance', auditRecordServiceAcceptanceHandler);
  registry.register('record_evidence', auditRecordEvidenceHandler);
}

# Resolution Engine — LangGraph.js Graph Topology

Generated directly from `renderPlaybookGraphMermaid()` (`(await graph.getGraphAsync()).drawMermaid()`) in [`apps/api/src/engine/graph.ts`](src/engine/graph.ts).

## Graph Diagram

```mermaid
%%{init: {'flowchart': {'curve': 'linear'}}}%%
graph TD;
	__start__([<p>__start__</p>]):::first
	router_supervisor(router_supervisor)
	human_handoff_prep(human_handoff_prep)
	operations(operations)
	compensation(compensation)
	stays_fact_check(stays_fact_check)
	verifier(verifier)
	approval_prepare(approval_prepare)
	approval_gate(approval_gate)
	post_approval(post_approval)
	concierge_finalize(concierge_finalize)
	__end__([<p>__end__</p>]):::last
	__start__ --> router_supervisor;
	approval_gate --> post_approval;
	approval_prepare --> approval_gate;
	compensation --> verifier;
	concierge_finalize --> __end__;
	human_handoff_prep --> verifier;
	operations --> verifier;
	post_approval --> concierge_finalize;
	stays_fact_check --> verifier;
	router_supervisor -.-> human_handoff_prep;
	router_supervisor -.-> operations;
	router_supervisor -.-> compensation;
	router_supervisor -.-> stays_fact_check;
	verifier -.-> approval_prepare;
	verifier -.-> concierge_finalize;
	classDef default fill:#f2f0ff,line-height:1.2;
	classDef first fill-opacity:0;
	classDef last fill:#bfb6fc;
```

## Runtime Architecture

| Layer | Implementation | Guarantee |
|---|---|---|
| **Pre-graph Fast Lane** | `runTriageFastPath` (`apps/api/src/triage/engine.ts`) | Single-round-trip Postgres CTE (`loadCaseContextInOneRoundTrip`), zero-model deterministic rules first (model fallback ≤ 20 s), honest localized first reply (`cases.first_reply_at` + `case.first_reply_sent`) within ≤ 60 s (45 s deterministic template sweeper + 60 s failsafe). Patches `CaseContext` in memory (no second CTE reload). |
| **Checkpointer** | `@langchain/langgraph-checkpoint-postgres` (`PostgresSaver`, schema `langgraph`, `thread_id = caseId`) | Durable execution state across worker restarts; isolated from `public` domain tables. |
| **Parallel Fan-Out** | `router_supervisor` → `[operations, compensation, stays_fact_check]` | Data-driven interpretation of `playbook.steps` (zero `switch (caseType)` or tenant hardcodes). Each branch executes under a real `AbortController` (`AbortSignal` checked before every mutation) and shares `LLM_MAX_CONCURRENCY` semaphore with 1 jitter-backoff retry on 429/503. |
| **B2 Safe Handoff** | `router_supervisor` → `human_handoff_prep` | Cases with `human_escalation`, `caseType === null`, missing playbook, or no autonomous steps NEVER end in `A_closed`; they escalate to the organization's `defaultQueueRef` with a structured `DecisionCard` and `C_needs_person`. |
| **Verifier Gate** | `verifier` | Deterministic gate before money, before `mark_case_handled`, and before closing: checks triage SLA, payment state, channel refund rules, `routing.doNotContact`, and real stale-KB leak detection (`detectStaleKbLeak`). |
| **Human-in-the-Loop Pause** | `approval_prepare` → `approval_gate` (`interrupt()`) → `post_approval` | `approval_prepare` commits `approval_requests`, `human_tasks`, `followup_timers`, honest guest update with `nextUpdateBy`, and `case.handled` (`C_needs_person`) BEFORE checkpointing. `approval_gate` calls LangGraph `interrupt(...)` and waits durably until `onReviewDecided` / `playbook_engine` outbox invokes `Command({ resume })`, resuming directly into `post_approval` without re-running prior branches. |
| **Concierge Finalize** | `concierge_finalize` | Issues verified L1 direct coupon (if eligible), escalates on branch timeout/failure, schedules `followup_timers`, publishes honest localized guest update with `nextUpdateBy`, and emits `case.handled` (`A_closed` / `B_handled_fix_pending` / `C_needs_person`). |
| **All Side Effects** | `ToolExecutor` (`apps/api/src/tools/executor.ts`) | Every DB write and external simulated provider call executes exclusively through server-side tools with deterministic idempotency keys, optimistic `cases.version` locking, and `action_events` audit telemetry (no third-party LangSmith telemetry). |

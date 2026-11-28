# Arbio Resolution Engine — Live Demo Timings (LangGraph.js + PostgresSaver)

Measured end-to-end on **2026-11-28T17:19:56.522Z** against real local Supabase Postgres (`langgraph` schema checkpointer) and real Gemini (`TRIAGE_MODEL=gemini-3.5-flash-lite`, `AGENT_MODEL=gemini-3.8-flash`).
Every scenario creates a real case via `submit_guest_intake` as seeded guest `guest.dev@example.com`, runs the zero-model triage fast path + honest localized first reply (`cases.first_reply_at`), executes parallel LangGraph specialist nodes (`operations || compensation || stays_fact_check`) with real `AbortSignal` timeouts, runs the deterministic Verifier gate, persists `followup_timers` + `mark_case_handled`, and publishes an honest localized guest update with `nextUpdateBy`.

## After Optimization (Production Default — LangGraph.js)

| Scenario | Ref | Triage Decision | Decided By | ms to Triage | ms to First Reply | ms to Handled/Ready | Model Calls | Handling Class | Follow-up Timer | ≤60s / ≤5m | Details |
|---|---|---|---|---:|---:|---:|---:|:---:|:---:|:---:|---|
| **S04** | ARB-1109 | `autonomous` (`building_outage`) | `rules` | 31 ms | 31 ms | 3900 ms | 1 | `B_handled_fix_pending` | YES | PASS | srv=1, approval_requested, verifier=PASS |
| **S09** | ARB-1110 | `autonomous` (`wifi_outage`) | `rules` | 7 ms | 7 ms | 2545 ms | 1 | `B_handled_fix_pending` | YES | PASS | srv=1, coupon=COUPON-TEST-6834-F1F7-D8B7, verifier=PASS |
| **S02** | ARB-1111 | `autonomous` (`access_lock_failure`) | `rules` | 7 ms | 7 ms | 2695 ms | 1 | `B_handled_fix_pending` | YES | PASS | srv=1, verifier=PASS |
| **S12** | ARB-1112 | `auditor_approval` (`compensation_followup`) | `rules` | 7 ms | 7 ms | 3049 ms | 1 | `C_needs_person` | YES | PASS | approval_requested, langgraph_interrupted, human_escalated, verifier=PASS |
| **S01** | ARB-1113 | `human_escalation` (`unit_heating_failure`) | `rules` | 10 ms | 10 ms | 3460 ms | 1 | `C_needs_person` | YES | PASS | human_escalated, verifier=PASS |

- **Average time to handled / approval-ready**: **3130 ms** (vs 6225 ms baseline — **50% faster**)
- **Total Gemini model calls across 5 scenarios**: **5** (vs 9 baseline)
- **Follow-up timers scheduled (`followup_timers` + `nextUpdateBy`)**: **5/5 (100%)**
- **LangGraph `interrupt()` → `Command({ resume })` approval round-trip (S12)**: **PASS (24 ms)**
- **Guest status-inquiry fast path ("Any update?" on S04, 0 new cases)**: **PASS (7 ms)**
- **Crash-resume idempotency check (S04 re-run)**: **PASS (0 duplicate rows)**
- **SLA compliance**: **5/5 PASS** on ≤ 60 s first reply AND **5/5 PASS** on ≤ 5 min handled / approval-ready.

## Before Optimization (Baseline Profile)

| Scenario | Ref | Triage Decision | Decided By | ms to Triage | ms to First Reply | ms to Handled/Ready | Model Calls | Handling Class | Follow-up Timer | ≤60s / ≤5m | Details |
|---|---|---|---|---:|---:|---:|---:|:---:|:---:|:---:|---|
| **S04** | ARB-1104 | `autonomous` (`building_outage`) | `rules` | 26 ms | 26 ms | 7233 ms | 2 | `B_handled_fix_pending` | YES | PASS | srv=1, approval_requested, verifier=PASS |
| **S09** | ARB-1105 | `autonomous` (`wifi_outage`) | `rules` | 11 ms | 11 ms | 7362 ms | 2 | `B_handled_fix_pending` | YES | PASS | srv=1, coupon=COUPON-TEST-9ADD-BDDE-05E0, verifier=PASS |
| **S02** | ARB-1106 | `autonomous` (`access_lock_failure`) | `rules` | 9 ms | 9 ms | 6651 ms | 2 | `B_handled_fix_pending` | YES | PASS | srv=1, verifier=PASS |
| **S12** | ARB-1107 | `auditor_approval` (`compensation_followup`) | `rules` | 13 ms | 13 ms | 7243 ms | 2 | `C_needs_person` | YES | PASS | approval_requested, human_escalated, verifier=PASS |
| **S01** | ARB-1108 | `human_escalation` (`unit_heating_failure`) | `rules` | 9 ms | 9 ms | 2636 ms | 1 | `C_needs_person` | YES | PASS | human_escalated, verifier=PASS |

## Bottlenecks Identified & Removed

1. **Eliminated redundant post-triage context reload (N1)**: Triage patches `CaseContext` in memory instead of executing a second 12-CTE Postgres query before invoking the LangGraph `StateGraph`.
2. **Skipped redundant Operations LLM call when trusted KB + deterministic routing already identify the root cause**: Saved ~3–4 s per case while keeping Operations model fallback for cases without trusted KB matches.
3. **Warm 60 s per-org knowledge cache**: Avoided re-fetching 55 JSONB rows from `knowledge_documents` on every case while keeping cold-start strictly 1 Postgres round trip.
4. **Parallel LangGraph fan-out with real `AbortSignal` budgets + dual-lane worker concurrency (20 fast / 15 playbook)**: `operations`, `compensation`, and `stays_fact_check` execute concurrently, with optimistic `cases.version` conflict retry and shared LLM concurrency semaphore.

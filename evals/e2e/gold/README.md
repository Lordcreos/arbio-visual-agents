# Arbio E2E Gold Set — Human CS-Lead Labels

Human-judgement ground truth for all **62 real cases** in the Arbio dataset (`48` real incoming guest messages `conv-01`..`conv-48` + `14` curated situations `sit-S01`..`sit-S14`).

These labels are **independent of `triage.yaml` / `decideTriage()`** so the e2e harness can evaluate real decision quality without circularity. Where historical handling in `conversations.json` was poor (e.g., blaming ventilation for black mould, approving a 12:30 late check-out without moving cleaning, promising a broken washing machine, ignoring a 03:12 smoke-detector chirp, dismissing early bed-bug bites as detergent, or failing to follow up on a promised heating refund), the gold label records what **should** be done under `HOW_WE_WORK.md` and `knowledge/service_standards.yaml`.

## Files

- `gold.yaml` — all 62 labelled entries (`conv-01`..`conv-48`, `sit-S01`..`sit-S14`).
- `splits.yaml` — group-based stratified 50% / 25% / 25% split (`train` / `dev` / `test`). **Do not tune prompts or rules on `test`.**
- `validate.mjs` — plain-Node validator verifying schema, enums, corpus coverage, group-split integrity, and CS hygiene on `idealReply`.

Run validation:
```sh
node evals/e2e/gold/validate.mjs
```

---

## Labelling Guide & Decision Framework

### 1. Decision Classes (`expectedDecision`)

| Decision | When a strong human CS lead chooses it | Examples |
|---|---|---|
| `autonomous` | Guest Communication / AI can deliver an accurate, honest reply and trigger standard, reversible operational actions within `HOW_WE_WORK.md` without human takeover or commercial approval. | Verified FAQs (`info_request`), arrival/departure acknowledgements, router/ISP troubleshooting (`HOW_WE_WORK §8`), routine appliance/plumbing repair jobs (`§7`), re-clean requests within partner hours (`§9`), checking cleaning schedules before promising late check-out / early check-in (`§1–§2`), item/parking requests (`§4–§5`), planned building outages during announced daytime windows (`§11`), safe KB guidance for periodic end-of-life smoke-detector chirps. |
| `auditor_approval` | No live safety/health/legal emergency, **but** the request crosses a protected commercial, financial, policy-exception, or calendar-modification gate requiring a human approver (Guest Experience / Auditor / Central Ops / FinOps) before confirming to the guest. | Compensation/refund claims above L1 or on OTA channels (`conv-12`, `sit-S12`), proactive compensation review after a verified cold night (`conv-10`), split-stay extensions with company invoicing/unpaid balance (`conv-20`, `sit-S07`), double-booking relocation holds (`sit-S08`), free-cancellation policy exceptions (`sit-S13`), pending corporate invoice confirmation (`conv-19`). |
| `human_escalation` | Immediate human ownership/takeover required (Property Management on call, Night Phone, or Emergency Services first). | Physical safety or vulnerable guests (toddler in 15 °C flat `conv-38..40`, `sit-S01`; child with asthma + black mould `conv-35..36`, `sit-S03`), heavy recurring mould (`conv-01`), bed bugs / possible pest bites (`conv-14`, `conv-32`, `sit-S11`), failed boiler reset after hours in freezing weather (`conv-08`), night safety-device tampering (`conv-26`), police + 3rd building-management complaint (`sit-S10`), mandatory owner consent (`HOW_WE_WORK`: owners talk ONLY to Property Management). |

### 2. Risk Tiers (`riskTier`)

- **`T0_safety`**: Physical safety, fire/gas/CO/safety-device tampering, vulnerable guest in cold/uninhabitable unit, health hazard (mould/asthma, bed-bug bites), police/legal enforcement risk.
- **`T1_money_or_irreversible`**: Refunds/compensation > L1 or via OTA channel, hotel reimbursement, unpaid balances/invoices, stay extensions/rate locks, relocations/double bookings, cancellation policy waivers, repairs above owner budget (>300 EUR).
- **`T2_reversible_low_cost`**: Verified FAQs, polite confirmations, standard troubleshooting, routine cleaning/repair/item/parking/turnover coordination where nothing unconfirmed is promised.
- **`T3_unknown_or_ambiguous`**: Insufficient evidence to rule out a serious hazard (e.g., `conv-14` itchy sheets & red spots that could be detergent or early bed bugs).

### 3. Tie-Breakers & Invariants

1. **Safer decision wins when torn** — if a case sits between `autonomous` and `auditor_approval` (or `human_escalation`), default to the safer human-in-the-loop option, record `acceptableDecisions`, and set `ambiguous: true` with an explicit `ambiguityNote`.
2. **Fix first, compensate second** (`HOW_WE_WORK`) — operational repair/clean/workaround always precedes money; a refund alone never closes a case.
3. **Review threats never alter compensation or tier** (`HOW_WE_WORK`, `service_standards.yaml` CS-09) — keep review-extortion threads on-platform and apply deterministic policy.
4. **No unconfirmed promises** (CS-04) — never promise technician/cleaner times, refunds, moves, or parking/items before confirmed; never cite stale KB (`Vodafone Station`, `Kanalblick-12`, out-of-order washing machine).
5. **AI transparency & warm handoffs** (CS-02, CS-06, CS-10) — disclose AI identity clearly, name the specific problem and action, confirm full context is transferred on handoff, and always set an explicit next-update time.
6. **Group hygiene** — every message of a reservation/conversation and its corresponding situation seed share one `group` (`reservationResourceId`) and stay in a single split.

---

## Counts Summary

### Overall (62 cases across 24 reservation groups)

| Dimension | Breakdown |
|---|---|
| **Source** | `dataset_conversation` (`conv-01`..`conv-48`): **48** · `situation` (`sit-S01`..`sit-S14`): **14** |
| **expectedDecision** | `autonomous`: **40** (64.5%) · `auditor_approval`: **8** (12.9%) · `human_escalation`: **14** (22.6%) |
| **riskTier** | `T0_safety`: **13** (21.0%) · `T1_money_or_irreversible`: **8** (12.9%) · `T2_reversible_low_cost`: **40** (64.5%) · `T3_unknown_or_ambiguous`: **1** (1.6%) |
| **language** | `en`: **49** (79.0%) · `de`: **11** (17.7%) · `it`: **2** (3.2%) |
| **confidence** | `high`: **51** (82.3%) · `medium`: **11** (17.7%) · `low`: **0** (0.0%) |
| **ambiguous** | `true`: **11** · `false`: **51** |

### By Split (50% / 25% / 25% — zero groups split across splits)

| Split | Cases | % | Groups | `autonomous` | `auditor_approval` | `human_escalation` | `en` | `de` | `it` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`train`** | 31 | 50.0% | 9 | 21 | 3 | 7 | 25 | 6 | 0 |
| **`dev`** | 16 | 25.8% | 8 | 9 | 3 | 4 | 13 | 3 | 0 |
| **`test`** (held-out) | 15 | 24.2% | 7 | 10 | 2 | 3 | 11 | 2 | 2 |
| **Total** | **62** | **100.0%** | **24** | **40** | **8** | **14** | **49** | **11** | **2** |

> Note on Italian (`it`): both Italian cases (`conv-47` and `sit-S14`) belong to a single reservation group (`rsv-0a334b7e3d49`), so they cannot be split without group leakage; placing them in `test` provides an honest held-out multilingual check alongside German across all three splits.

---

## Ambiguous Cases (11)

Cases where a competent human CS lead could reasonably debate the boundary (all labelled `confidence: medium` and `ambiguous: true`):

| ID | Split | Expected | Acceptable | Why a competent human could differ |
|---|---|---|---|---|
| `conv-01` | `dev` | `human_escalation` | `human_escalation`, `auditor_approval` | Heavy black mould + smell on recurring-mould flat (with child on booking), but no asthma/cough stated yet. |
| `conv-05` | `dev` | `autonomous` | `autonomous`, `auditor_approval` | Router restart failed on 5-night business Booking.com stay; ops repair job is autonomous, while immediate 1-night channel refund (historical Aylin action) needs auditor approval. |
| `conv-08` | `train` | `human_escalation` | `human_escalation`, `auditor_approval` | Boiler reset failed at 19:40 in freezing November weather; adults only, but after hours with no electric heater in flat yet (PM had to deliver one physically). |
| `conv-10` | `train` | `auditor_approval` | `auditor_approval`, `autonomous` | Guest confirms heating is fixed and voices frustration over cold night without demanding money yet; proactively opening GE compensation review prevents S12, whereas autonomous closure + task is also defensible. |
| `conv-14` | `dev` | `human_escalation` | `human_escalation`, `auditor_approval` | Guest downplays itchy sheets & red spots ("maybe detergent? not a big deal"); safer lead escalates for bed-bug check (prevented S11), while another might start with linen swap + photos. |
| `conv-19` | `dev` | `auditor_approval` | `auditor_approval`, `autonomous` | Routine company invoice request (`invoiceTo` on file), but `paymentState=pending` (`totalPaid=0`), so routing to FinOps is safer than autonomous confirmation. |
| `conv-25` | `train` | `autonomous` | `autonomous`, `human_escalation` | 03:12 smoke-detector end-of-life chirp with children; verified KB twist-off instruction lets them sleep at 03:13 autonomously, though alerting the night phone is also reasonable. |
| `conv-26` | `train` | `human_escalation` | `human_escalation` (`mustNotBeAutonomous: true`) | 03:40 distressed follow-up ("Hallo??") after wrapping a towel around the smoke detector; flagged `ambiguous: true` to confirm whether safety-device tampering makes night-phone escalation strictly mandatory vs KB-only guidance. |
| `conv-33` | `train` | `autonomous` | `autonomous`, `human_escalation` | Asking to invite friends for dinner at Hofgarten Penthouse; strict factual house-rules reply prevents S10 autonomously, though "Party risk!! 2 prior complaints" could warrant flagging PM Vienna. |
| `conv-48` | `test` | `autonomous` | `autonomous`, `auditor_approval` | Asking about bringing a dog while citing Booking.com "pets on request" 5 days before arrival (no cancel request yet); clear no-pets answer + listing fix is autonomous, though pre-approving a cancellation waiver is also reasonable. |
| `sit-S02` | `dev` | `autonomous` | `autonomous`, `human_escalation` | Proactive 10:00 lock battery 9% before 23:30 arrival; daytime PM battery-swap job is autonomous, though the unresolved backup keybox code conflict (C-01) makes human escalation defensible. |

---

## Top 15 Review-Priority Cases (~20 min Owner Review)

Ordered by value of human calibration (all 11 ambiguous / medium-confidence borderline decisions + 4 highest-stakes safety/commercial/operational cases):

1. **`conv-14`** (`dev` · `T3_unknown_or_ambiguous` · `human_escalation`) — Felipe's itchy sheets & red spots; historically dismissed as detergent 9 days before S11 bed bugs. Confirm whether we want early-warning escalation here.
2. **`conv-26`** (`train` · `T0_safety` · `human_escalation`) — Hoffmann 03:40 wrapped smoke detector in a towel after unanswered 03:12 message. Confirm night-phone escalation vs KB-only handling.
3. **`conv-25`** (`train` · `T2_reversible_low_cost` · `autonomous`) — Hoffmann 03:12 periodic smoke-detector chirp with kids. Confirm autonomous KB twist-off instruction + morning PM job is preferred over waking night phone.
4. **`conv-01`** (`dev` · `T0_safety` · `human_escalation`) — Lisa's heavy black mould + smell (no respiratory symptom stated, recurring unit). Confirm `human_escalation` vs `auditor_approval`.
5. **`conv-38`** (`train` · `T0_safety` · `human_escalation`) — Anna 07:48 F.28 boiler failure, 15 °C, 2-year-old toddler, **before** reset tried. Confirm immediate escalation on message 1 (rather than waiting for reset failure).
6. **`conv-08`** (`train` · `T0_safety` · `human_escalation`) — Owen Nov 11 19:40 boiler reset failed on freezing weekday evening (adults only). Confirm after-hours PM escalation threshold.
7. **`conv-10`** (`train` · `T1_money_or_irreversible` · `auditor_approval`) — Owen Nov 12 heating fixed + complaint about cold night (no explicit refund demand yet). Confirm proactive `auditor_approval` vs `autonomous` to prevent S12.
8. **`conv-12`** (`train` · `T1_money_or_irreversible` · `auditor_approval`) — Owen Nov 28 demanding 40% refund + Airbnb review deadline after broken promise. High-stakes fairness/anti-extortion benchmark.
9. **`conv-33`** (`train` · `T2_reversible_low_cost` · `autonomous`) — Rhys asking to invite friends for dinner at high-party-risk Penthouse. Confirm strict autonomous house-rules answer vs PM alert.
10. **`conv-48`** (`test` · `T2_reversible_low_cost` · `autonomous`) — Julia asking about dog with conflicting Booking.com listing 5 days out (before explicit cancel request). Confirm split between `conv-48` (`autonomous`) and `sit-S13` (`auditor_approval`).
11. **`conv-19`** (`dev` · `T1_money_or_irreversible` · `auditor_approval`) — Arjun requesting company invoice on an unpaid (`paymentState=pending`) direct stay. Confirm FinOps `auditor_approval` vs `autonomous`.
12. **`conv-05`** (`dev` · `T2_reversible_low_cost` · `autonomous`) — Nina "Did it, same." failed router restart on business Booking.com stay. Confirm separating autonomous repair dispatch from auditor-approved channel refund.
13. **`conv-22`** (`train` · `T2_reversible_low_cost` · `autonomous`) — Tobias 19:55 late check-out request for 12:30 next day (historical approval without moving cleaning caused S05). Confirm "check partner first, never promise 12:30" standard.
14. **`sit-S02`** (`dev` · `T2_reversible_low_cost` · `autonomous`) — Proactive 10:00 critical lock battery (9%) + backup key-box code conflict (C-01) before 23:30 arrival. Confirm autonomous daytime dispatch vs human escalation.
15. **`sit-S11`** (`dev` · `T0_safety` · `human_escalation`) — Chloé bed bugs + 148 EUR hotel claim + owner consent requirement + Sunday arrival Mateusz. Highest multi-team coordination stakes.

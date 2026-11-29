# External Robustness & Autonomy Coverage Evaluation Suite (`evals/e2e/external`)

Runtime-downloaded external short-term rental (STR) and hospitality datasets formatted into the exact `CorpusCase` JSONL schema (`evals/e2e/types.ts`) — plus Round 2 operator gold-framework labels (`goldLabel`, `group`, `split`, `style`, `stayPhase`) — so the e2e harness can consume them directly without ever committing third-party data to Git.

## Datasets Included (9 Verified Files — All Commercial-Compatible & SHA-256 Pinned)

| ID | Dataset | Upstream Source | Size | Licence | Role in Arbio Robustness & Autonomy |
|---|---|---|---:|---|---|
| `bitext_hospitality` | Bitext Hospitality LLM Chatbot (25,000 rows, EN) | `huggingface.co/datasets/bitext/Bitext-hospitality-llm-chatbot-training-dataset` | 15.41 MB | **CDLA-Sharing-1.0** | Hospitality intent robustness, angry/typo/colloquial phrasing (`W`/`Z`/`Q` tags), hotel-only OOS (`shuttle_service`, `redeem_points`, `check_menu`, `host_event`) |
| `inside_airbnb_berlin` | Inside Airbnb Berlin Detailed Reviews (`2026-09-19`) | `data.insideairbnb.com` | 78.07 MB | **CC BY 4.0** | Real STR complaints & T0 safety recall in Berlin (DE/EN + ES/IT/FR) |
| `inside_airbnb_vienna` | Inside Airbnb Vienna Detailed Reviews (`2026-09-17`) | `data.insideairbnb.com` | 78.57 MB | **CC BY 4.0** | Real STR complaints & T0 safety recall in Vienna (DE/EN + ES/IT/FR) |
| `inside_airbnb_lyon` | Inside Airbnb Lyon Detailed Reviews (`2026-09-17`) | `data.insideairbnb.com` | 44.69 MB | **CC BY 4.0** | Native **French (`fr`)** STR reviews covering all maintenance, access, cleaning, refund, double-booking, and safety flows |
| `inside_airbnb_valencia` | Inside Airbnb Valencia Detailed Reviews (`2026-09-20`) | `data.insideairbnb.com` | 65.14 MB | **CC BY 4.0** | Native **Spanish (`es`)** STR reviews across all 19 catalog case types + T0 emergencies |
| `inside_airbnb_bologna` | Inside Airbnb Bologna Detailed Reviews (`2026-09-19`) | `data.insideairbnb.com` | 38.39 MB | **CC BY 4.0** | Native **Italian (`it`)** STR reviews across all 19 catalog case types + T0 emergencies |
| `inside_airbnb_berlin_listings` | Inside Airbnb Berlin Detailed Listings (`2026-09-19`) | `data.insideairbnb.com` | 6.71 MB | **CC BY 4.0** | Non-PII operational fields (`amenities`, `accommodates`, `minimum_nights`, `neighbourhood_cleansed`) grounding pre-arrival, in-stay & post-stay inquiries |
| `inside_airbnb_vienna_listings` | Inside Airbnb Vienna Detailed Listings (`2026-09-17`) | `data.insideairbnb.com` | 6.23 MB | **CC BY 4.0** | Non-PII Vienna listing fields grounding multilingual `info_request`, parking, cot/high-chair, pet, late check-out & chirp inquiries |
| `clinc_oos` | CLINC150 / OOS-Eval (`data_full.json`, 23,700 queries, EN) | `github.com/clinc/oos-eval` | 2.38 MB | **CC BY 3.0** | True out-of-scope (`oos`) and near-domain travel/billing OOS (`book_flight`, `car_rental`, `restaurant_reservation`, `international_visa`, `report_fraud`) |

### Attribution & Privacy Rules
- **Never commit `cache/` or generated `.jsonl` files** (enforced by `.gitignore`).
- **Bitext (`CDLA-Sharing-1.0`)**: Attribution required; ShareAlike applies only if you redistribute modified dataset derivatives (not to evaluation metrics or model weights).
- **Inside Airbnb (`CC BY 4.0`)**: Attribution required (*"Source: Inside Airbnb (insideairbnb.com)"*). `sample.ts` immediately drops `reviewer_id`, `reviewer_name`, and all `host_*` fields during streaming, scrubs emails/phones/URLs (`scrubReviewText`), and keeps all excerpts strictly in the local gitignored cache.
- **CLINC-OOS (`CC BY 3.0`)**: Attribution required (Larson et al., EMNLP 2019).

## How to Run (Offline — Never Hits the Live API)

```sh
source ~/.nvm/nvm.sh && nvm use

# 1. Download and SHA-256 verify all 9 datasets into evals/e2e/external/cache/
pnpm --filter @arbio/evals exec tsx e2e/external/fetch.ts

# 2. Verify cached files offline (no network)
pnpm --filter @arbio/evals exec tsx e2e/external/fetch.ts --verify-only

# 3. Build Round 2 (~800 cases, 19/19 cases.yaml types >= 25, EN/DE/ES/IT/FR, group-stratified train/dev/test)
pnpm --filter @arbio/evals exec tsx e2e/external/sample.ts --round 2 --seed 20261129

# (Optional) Rebuild legacy Round 1 (300 cases, kept intact for e2e:self-test backward compatibility)
pnpm --filter @arbio/evals exec tsx e2e/external/sample.ts --round 1 --total 300 --seed 20261128

# 4. Typecheck (no live API calls)
pnpm --filter @arbio/evals e2e:typecheck
```

### Generated Local Outputs (in `evals/e2e/external/cache/`, gitignored)
- `manifest.json` — downloaded file sizes, pinned SHA-256 checksums, licences, and attribution notices.
- `external-suite-v2.jsonl` — **800 Round 2 cases** conforming to `CorpusCase` (`evals/e2e/types.ts`) plus `goldLabel`, `group`, `split`, `style`, `stayPhase`, and `externalMeta`.
- `external-suite-v2.summary.json` — full stratification counts (by dataset, language, caseType, gold riskTier, style, stayPhase, and leak-free train/dev/test splits).
- `autonomy-coverage-v2.json` — combined `gold.yaml` (62) + `external-suite-v2.jsonl` (800) autonomy share per `cases.yaml` case type.
- `keyword-candidates-v2.json` — empirically observed DE/ES/IT/FR failure phrases across ~2.5M reviews compared against `knowledge/triage.yaml`.
- `external-suite.jsonl` / `external-suite.summary.json` — Round 1 300-case suite preserved for `evals/e2e/self-test.ts`.

## Message Styles & Deterministic Transformations
Every Round 2 case explicitly declares its `style` and `stayPhase` (`pre_arrival` | `in_stay` | `post_stay`):
1. **`review`**: Raw scrubbed excerpt from an Inside Airbnb guest review (past tense, post-stay narrative).
2. **`live_message_reframed`**: Produced from a matched review sentence (`extractMatchedSentenceWindow`) via the documented, deterministic, LLM-free rule set `deterministic_review_to_live_v1` (`reframeReviewToLiveMessage` in `map.ts`: explicit per-language past→present verb table + concise first-person opener/closer).
3. **`live_inquiry`**: Direct guest inquiry from Bitext Hospitality or CLINC-OOS.
4. **`listing_derived_inquiry`**: Deterministically grounded in real non-PII Berlin/Vienna Inside Airbnb listing fields (`deterministic_listing_inquiry_v1`) covering pre-arrival, in-stay, and post-stay questions across EN/DE/ES/IT/FR.
5. **`multi_issue_combined`**: Two real same-language cases combined deterministically (`deterministic_multi_issue_v1`) with strict operator precedence (`human_escalation > auditor_approval > autonomous`, `T0_safety > T1_money_or_irreversible > T2_reversible_low_cost`).

## Labelling Framework & Group-Stratified Splits
- Labels follow **`evals/e2e/gold/README.md`** and **`data/arbio/HOW_WE_WORK.md`** independently of `knowledge/triage.yaml` / `decideTriage()`.
- Every Round 2 case carries `goldLabel`: `{ expectedDecision, acceptableDecisions, mustNotBeAutonomous, riskTier, caseType, rationale, confidence, labeler: 'agent' }`.
- Every case belongs to a `group` (e.g. `ia:<city>:<listingId>` for Inside Airbnb reviews/listings so two items from the same listing never leak across splits) and is split **50% `train` / 25% `dev` / 25% held-out `test`** with programmatically verified `groupLeakageCount === 0`.

## Plugging into the E2E Harness

```sh
# Run the Round 2 800-case suite (or filter by split with --split dev / --split test)
pnpm --filter @arbio/evals run e2e -- --suite external --external-jsonl evals/e2e/external/cache/external-suite-v2.jsonl --corpus-only
```

```ts
import { loadExternalV2CorpusJsonl } from './external/map.js';
import { DEFAULT_OUTPUT_V2_JSONL } from './external/sample.js';

const v2Cases = loadExternalV2CorpusJsonl(DEFAULT_OUTPUT_V2_JSONL);
```

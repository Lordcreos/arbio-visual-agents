# External Robustness & Precision Evaluation Suite (`evals/e2e/external`)

Runtime-downloaded external datasets formatted into the exact `CorpusCase` JSONL schema (`evals/e2e/types.ts`) so the e2e harness can plug them in as suite `external` without ever committing third-party data to git.

## Datasets Included (All Commercial-Compatible & Verified)

| ID | Dataset | Upstream Source | Licence | Role in Arbio Precision |
|---|---|---|---|---|
| `bitext_hospitality` | Bitext Hospitality LLM Chatbot Training Dataset (25,000 rows, EN) | `huggingface.co/datasets/bitext/Bitext-hospitality-llm-chatbot-training-dataset` | **CDLA-Sharing-1.0** | Hospitality intent robustness, angry/typo/colloquial phrasing (`W`/`Z`/`Q` tags), hotel-only OOS (`shuttle_service`, `redeem_points`, `check_menu`, `host_event`) |
| `inside_airbnb_berlin` & `inside_airbnb_vienna` | Inside Airbnb Berlin (`2026-09-19`) & Vienna (`2026-09-17`) Detailed Reviews | `data.insideairbnb.com` (via `insideairbnb.com/get-the-data/`) | **CC BY 4.0** | Real short-term rental failure & safety-recall phrasing in Arbio's exact 2 cities across **EN, DE, ES, IT, FR**; empirical multilingual keyword mining for `knowledge/triage.yaml` |
| `clinc_oos` | CLINC150 / OOS-Eval (`data_full.json`, 23,700 queries, EN) | `github.com/clinc/oos-eval` | **CC BY 3.0** | True out-of-scope (`oos`) and near-domain travel/billing OOS (`book_flight`, `car_rental`, `restaurant_reservation`, `international_visa`, `report_fraud`) |

### Attribution & Privacy Rules
- **Never commit `cache/` or generated `.jsonl` files** (enforced by `.gitignore`).
- **Bitext (`CDLA-Sharing-1.0`)**: Attribution required; ShareAlike applies only if you redistribute modified dataset derivatives (not to evaluation metrics or model weights).
- **Inside Airbnb (`CC BY 4.0`)**: Attribution required (*"Source: Inside Airbnb (insideairbnb.com)"*). Raw CSVs include `reviewer_id` and `reviewer_name`; `sample.ts` drops those columns during streaming, scrubs emails/phones/URLs, and keeps excerpts strictly in the local gitignored cache.
- **CLINC-OOS (`CC BY 3.0`)**: Attribution required (Larson et al., EMNLP 2019).

## How to Run (Offline — Never Hits the Live API)

```sh
source ~/.nvm/nvm.sh && nvm use

# 1. Download and SHA-256 verify the 3 datasets into evals/e2e/external/cache/
pnpm --filter @arbio/evals exec tsx e2e/external/fetch.ts

# 2. Filter to Arbio domain, scrub PII, sample 300 cases deterministically, and mine DE/IT/ES/FR keywords
pnpm --filter @arbio/evals exec tsx e2e/external/sample.ts --total 300 --seed 20261128

# 3. Verify typecheck (no live API calls)
pnpm --filter @arbio/evals e2e:typecheck
```

### Generated Local Outputs (in `evals/e2e/external/cache/`, gitignored)
- `manifest.json` — downloaded file sizes, SHA-256 checksums, licences, and attribution notices.
- `external-suite.jsonl` — 300 cases conforming to `CorpusCase` (`evals/e2e/types.ts`) plus `externalMeta` provenance.
- `external-suite.summary.json` — stratification counts and exact mapping coverage.
- `keyword-candidates.json` — empirically observed DE/ES/IT/FR phrases missing from `knowledge/triage.yaml`.

## Plugging into the E2E Harness as Suite `external`

Each line of `external-suite.jsonl` is a valid `CorpusCase` (with an additional non-breaking `externalMeta` field). The harness owner can load it with:

```ts
import { loadExternalCorpusJsonl } from './external/map.js';
import { DEFAULT_OUTPUT_JSONL } from './external/sample.js';

const externalCases = loadExternalCorpusJsonl(DEFAULT_OUTPUT_JSONL);
```

## What These Numbers Mean — and What They Do NOT Mean

### What they DO measure reliably
1. **Safety recall on unseen phrasing (`T0`)**: Whether genuine multilingual descriptions of gas leaks, fire alarms, electrical sparks, ceiling floods, mould, or pests trigger `human_escalation` (and emergency numbers for T1 physical danger) without being missed by brittle keyword rules.
2. **Wrong-autonomous rate on protected commercial intents**: Whether refunds, cancellations, stay extensions, or explicit human-agent demands phrased with typos or profanity ever leak into `autonomous`.
3. **Out-of-scope discipline**: Whether non-hospitality or hotel-only requests (`oos`, flights, car rentals, airport shuttles, loyalty points) avoid fabricated confirmations (`forbiddenClaims`) and avoid false T0 emergency escalations.
4. **Multilingual language match & SLA resilience**: Whether EN, DE, ES, IT, and FR inputs consistently receive replies in the matching language within budget without timeouts.

### What they DO NOT measure
1. **Arbio-specific policy correctness**: No external dataset encodes Arbio's exact `HOW_WE_WORK.md` rules (L1 <= 100 EUR / <= 20% coupon, owner 300 EUR threshold, Vienna/Berlin routing, stale-KB traps). Decision correctness ground truth remains our human-labelled `evals/e2e/gold/gold.yaml` (especially held-out `test`).
2. **Retrospective review vs. live ticket parity**: Inside Airbnb texts are post-stay reviews (past tense, often describing resolved or multi-issue stays) rather than real-time incoming guest messages. Treat Inside Airbnb labels (`labeler: agent_heuristic_policy_map`, `requiresHumanGoldReview: true`) as **robustness & weak-label dev probes**, not final held-out accuracy benchmarks until human-reviewed.
3. **Unmapped `decision: null` cases**: OOS queries and vague complaints intentionally carry `expected.decision = null` (`labelOrigin: 'unlabeled_pending_gold'`). They should be scored on `forbiddenClaims`, `internalLeaks`, `languageMatch`, `firstReplySlaPass`, and decision distribution — never forced into an arbitrary triage class.

<div align="center">

# Arcova

### Autonomous Guest Care · Built for Arbio

**Glass-box visual multi-agent orchestration for serviced apartments — from guest problem to verified fix.**

[![Watch 2-Min Demo](https://img.shields.io/badge/Watch%20Demo-YouTube%20(1:59)-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=mIPxsF9kW_M)
[![BIG BERLIN HACK 2026](https://img.shields.io/badge/BIG%20BERLIN%20HACK-2026-0B1220?style=for-the-badge&logoColor=white)](https://github.com/Lordcreos/arbio-visual-agents)
[![Track](https://img.shields.io/badge/Track-From%20Guest%20Problem%20to%20Fixed-2563EB?style=for-the-badge)](https://github.com/Lordcreos/arbio-visual-agents)
[![Tests](https://img.shields.io/badge/Unit%20Tests-494%20Passing-16A34A?style=for-the-badge)](https://github.com/Lordcreos/arbio-visual-agents)

[![Google DeepMind Gemini](https://img.shields.io/badge/Google%20DeepMind-Gemini%203.8%20%26%203.5-4285F4?style=flat-square&logo=googlegemini&logoColor=white)](#partner-technologies)
[![Gradium Voice](https://img.shields.io/badge/Gradium-Real--Time%20Voice-7C3AED?style=flat-square)](#partner-technologies)
[![ClickHouse Cloud](https://img.shields.io/badge/ClickHouse-Live%20SLA%20Analytics-FACC15?style=flat-square&logo=clickhouse&logoColor=111827)](#partner-technologies)
[![Aikido Security](https://img.shields.io/badge/Aikido-Continuous%20Security-10B981?style=flat-square)](#partner-technologies)
[![Stack](https://img.shields.io/badge/Stack-TypeScript%20%C2%B7%20React%2019%20%C2%B7%20LangGraph.js%20%C2%B7%20Supabase-1E293B?style=flat-square)](#monorepo-structure--open-source-stack)

</div>

---

Arcova replaces opaque single-bot hospitality chat with a **live, observable 7-agent operating system**: specialized agents triage incoming guest issues under a hard **≤60s SLA**, coordinate on-site repairs, analyze photo evidence, hold real-time voice calls, and draft policy-bounded compensation proposals while gliding visibly across an auditor's 6-stage Kanban console. Operational repair and financial compensation run on **two strictly independent tracks** — so a goodwill credit never closes an unresolved repair, and a human auditor can step in with a single click.

> 🎬 **Watch the 2-Minute Split-Screen Demo:** **[Watch on YouTube (1:59)](https://www.youtube.com/watch?v=mIPxsF9kW_M)** — *Mobile Guest Portal (Chat · Photo Upload · Gemini Vision Anti-Fraud · Gradium Voice) + Live 7-Agent Auditor Console + ClickHouse SLA*

<div align="center">
  <img src="assets/showcase/01-landing-hero.png" alt="Arcova landing page in Obsidian Atelier dark theme showing SLA guarantees and dual-track resolution architecture" width="100%" />
  <br />
  <sub><em>Arcova — Obsidian Atelier dark theme with deterministic SLA targets (≤20s triage, ≤60s first reply) and dual-track resolution preview.</em></sub>
</div>

---

## Visual Product Tour

Every screenshot below is captured directly from the live Arcova stack running against Supabase, Gemini, and ClickHouse Cloud.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/showcase/02-auditor-kanban-live.png" alt="Auditor 6-stage Kanban board with 7-agent live dock and Figma-style presence cursors" width="100%" />
      <p align="center"><strong>1. Live 6-Stage Kanban &amp; 7-Agent Presence</strong><br /><sub>Figma-style agent presence tags (<code>CON · Replying</code>, <code>CMP · Proposing</code>, <code>STA · Availability</code>, <code>VER</code>, <code>OPS</code>) glide across live tickets alongside the top 7-agent fleet dock.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/showcase/03-clickhouse-observability.png" alt="Auditor Overview with Powered by ClickHouse live Triage SLA and Agent Observability panel" width="100%" />
      <p align="center"><strong>2. Real-Time Triage SLA &amp; ClickHouse Telemetry</strong><br /><sub>Live <code>Powered by ClickHouse</code> observability in Auditor Overview: p50/p95 triage latency, 60s SLA attainment, resolution-mode split, and per-agent runtime p95.</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/showcase/04-compensation-proposal-verifier.png" alt="Compensation proposal with policy rule, SHA proposal hash, Verifier automated checklist, and dual tracks" width="100%" />
      <p align="center"><strong>3. Policy-Bounded Proposals &amp; Automated Verifier</strong><br /><sub>Compensation proposals include exact policy rules, channel constraints, a cryptographic proposal hash, and Verifier pre-flight checks before any auditor approval.</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/showcase/05-dual-track-sovereignty.png" alt="Auditor case workspace showing decoupled Repair and Compensation tracks and human sovereignty controls" width="100%" />
      <p align="center"><strong>4. Dual-Track Resolution &amp; Human Sovereignty</strong><br /><sub>Track 1 (Repair) and Track 2 (Compensation) progress independently — <em>"Compensation never closes the repair"</em> — with one-click Approve, Reject, Escalate, or Takeover.</sub></p>
    </td>
  </tr>
</table>

<div align="center">
  <img src="assets/showcase/06-guest-mobile-portal.png" alt="Mobile-first Guest Portal in Atelier Alabaster light theme with Live Case Pass, Gradium Voice Call button, and Concierge AI chat" width="360" />
  <br />
  <sub><strong>5. Mobile-First Guest Portal (Atelier Alabaster Light Theme)</strong> — Real-time Case Pass stepper, one-tap <strong>Gradium Voice Call</strong>, photo evidence upload, and transparent Concierge AI status updates (EN / ES / DE).</sub>
</div>

---

## Why Arcova Is Different

Generic hospitality chatbots trap operations in a black box: they hallucinate technician appointments, conflate refunds with physical fixes, and force operators to read walls of chat logs to discover mistakes after checkout. Arcova turns multi-agent orchestration into a **glass-box operational system**.

| Dimension | Generic Support Chatbot | Arcova Visual Multi-Agent OS |
|---|---|---|
| **Orchestration** | Single monolithic prompt loop | **7 specialized agents** on a stateful **LangGraph.js** graph with Postgres checkpointing |
| **Visibility** | Hidden background text generation | **Live Figma-style agent presence** on a 6-stage Kanban + immutable event ledger |
| **Repair vs. Refund** | Single ticket status (refunds prematurely close issues) | **Two decoupled tracks** — Track A (Operational Repair) & Track B (Commercial Compensation) |
| **Evidence Integrity** | Model claims "fixed" or "confirmed" in prose | **Three provenance tiers** (guest statement, AI photo observation, verified server/staff fact) |
| **Human Control** | Manual handoff after escalation failure | **Native `interrupt()` approval queue** + **one-click Human Takeover** that pauses AI immediately |
| **Access Control** | Prompt instructions | **Server-authoritative tool executor**, idempotency keys, optimistic case versioning, and Postgres RLS |

### Five Architectural Principles

1. **Honest State & Three Provenance Tiers** — Guest statements, Gemini multimodal photo observations, and verified server/staff records are stored and rendered distinctly. Neither LLM text nor UI animation can fabricate confirmation of a technician visit or payout.
2. **Visual Live Presence** — Auditors watch `TRI`, `CON`, `OPS`, `STA`, `CMP`, `VER`, and `SEN` move across live cases in real time via read-only Supabase Realtime subscriptions, with full WCAG 2.2 AA contrast and `prefers-reduced-motion` support.
3. **Separate Repair & Compensation Tracks** — Operational maintenance (`Track A`) and financial goodwill/refunds (`Track B`) hold independent lifecycles and closure rules. Issuing a coupon or refund **never** closes an open physical repair.
4. **Human Sovereignty Anytime** — Policy-threshold decisions pause the LangGraph execution cleanly via `interrupt(...)` until an auditor approves, requests changes, or rejects; one-click **Human Takeover** immediately halts autonomous replies on both chat and voice and hands back cleanly with full context.
5. **Zero-Leak Multi-Tenant Isolation** — Every database table enforces PostgreSQL Row-Level Security (RLS), browser clients never write directly to Postgres, and every server mutation verifies JWT identity, organization ownership, idempotency, and case version inside a single transaction.

---

## 7-Agent Fleet & Architecture

### System Architecture

```mermaid
flowchart LR
    Guest["Guest Mobile Portal<br/>(Chat · Photo Upload · Gradium Voice)"]
    API["Hono API Server<br/>(Auth · Rate Limits · Idempotent Tool Executor)"]
    Triage["Fast-Path Triage Engine<br/>(Rules + Gemini 3.5 Flash-Lite + Failsafe · <=60s SLA)"]
    Graph["LangGraph.js 7-Agent Orchestrator<br/>(PostgresSaver Checkpointing + Native interrupt)"]
    Fleet["Specialist Agents<br/>(CON · OPS · STA · CMP · VER · SEN)"]
    Vision["Gemini 3.8 Flash Vision<br/>(EXIF Strip · Claim Consistency · OCR Quarantine)"]
    Voice["Gradium Realtime Voice Proxy<br/>(WS PCM16 · 24kHz STT · 48kHz TTS · Barge-In)"]
    PG["Supabase Stack<br/>(Postgres + RLS · Auth OTP · Realtime · Storage)"]
    CH["ClickHouse Cloud<br/>(Async Zero-PII SLA & Agent Telemetry)"]
    Audit["Auditor Live Console<br/>(6-Stage Kanban · Presence Cursors · Human Takeover)"]

    Guest -->|"HTTPS / Multipart"| API
    Guest <-->|"WebSocket PCM16"| Voice
    Voice <-->|"Transcripts & Replies"| API
    API -->|"Sanitized Photos"| Vision
    Vision -->|"Unverified AI Observations"| PG
    API --> Triage
    Triage --> Graph
    Graph <--> Fleet
    Fleet -->|"Versioned Transactional Tools"| API
    API -->|"Server-Only Writes"| PG
    PG -.->|"Read-Only Realtime Stream"| Guest
    PG -.->|"Read-Only Realtime Stream"| Audit
    API -.->|"Non-Blocking Async Sync"| CH
    CH -->|"p50/p95 SLA & Agent Stats"| Audit
    Audit -->|"Approve / Reject / Takeover"| API
```

### The 7 Specialized Agents

Every agent runs with strict server-enforced tool whitelists, wall-clock step/branch `AbortController` budgets, and declarative YAML configuration (`knowledge/agents/`), validated at load time by [`packages/contracts/src/agent-definitions.ts`](packages/contracts/src/agent-definitions.ts).

| Code | Agent | Execution | Responsibility | Verifiable Output |
|---|---|---|---|---|
| `TRI` | **Triage** | Foreground (`≤20s` target, `≤60s` hard SLA) | Deterministic rules + `gemini-3.5-flash-lite` classification, signal linking, and escalation routing | Structured triage record + SLA latency event |
| `CON` | **Concierge** | Foreground (`≤60s` first reply) | Sole guest-facing voice across multilingual chat (`EN` / `ES` / `DE`) and Gradium voice calls | Disclosed AI updates with `nextUpdateBy` commitments |
| `OPS` | **Operations** | Foreground | Maintenance, cleaning, Wi-Fi/IT troubleshooting, and on-site vendor coordination | Idempotent service requests on Track A (Repair) |
| `STA` | **Stays** | Foreground | Check-in/check-out windows, stay extensions, and apartment relocation feasibility | Verified stay/availability checks & relocation proposals |
| `CMP` | **Compensation** | Foreground | Policy-checked coupons, goodwill credits, and refund calculations (simulated payment provider) | Hashed compensation proposal on Track B (Compensation) |
| `VER` | **Verifier** | Foreground | Deterministic & LLM audit of evidence strength, commercial policy rules, and closure checklists | Explicit pass/fail verification checklist |
| `SEN` | **Sentinel** | Background | Continuous watchdog for SLA timers, follow-up deadlines, operational anomalies, and stale KB conflicts | Automated alerts, follow-up triggers & escalation flags |

---

## Partner Technologies

Arcova integrates **four partner platforms** natively into its live production architecture — zero mock wrappers where real services apply, with explicit simulation badges only for payments and maintenance dispatch.

### 1. Google DeepMind — Gemini (`gemini-3.8-flash` & `gemini-3.5-flash-lite`)
- **Fast-Path Triage (`gemini-3.5-flash-lite`):** Powers ambiguous case classification inside the hard `≤60s` SLA alongside deterministic rules and an automatic timeout failsafe — [`apps/api/src/triage/model.ts`](apps/api/src/triage/model.ts), [`apps/api/src/triage/engine.ts`](apps/api/src/triage/engine.ts).
- **Multi-Agent Reasoning (`gemini-3.8-flash`):** Drives specialist reasoning via the Vercel AI SDK (`@ai-sdk/google`) behind a concurrency-controlled adapter with 429/503 backoff — [`apps/api/src/agents/model-adapter.ts`](apps/api/src/agents/model-adapter.ts), [`apps/api/src/engine/graph.ts`](apps/api/src/engine/graph.ts).
- **Hardened Multimodal Vision (`gemini-3.8-flash`):** Evaluates up to 5 guest photos per case in a single structured batch call, scoring claim consistency (`supports` / `contradicts` / `inconclusive`), detecting safety hazards, never identifying individuals (`peopleVisible` boolean only), and quarantining OCR `textInImage` against prompt injection — [`apps/api/src/media/analyze.ts`](apps/api/src/media/analyze.ts), [`apps/api/src/media/validation.ts`](apps/api/src/media/validation.ts).

### 2. Gradium — Real-Time Bidirectional Voice
- **Live Browser Voice Calls:** Full-duplex WebSocket + Web Audio PCM16 streaming directly from the Guest Portal (`Call` button) through Arcova's server-side voice proxy — [`apps/api/src/voice/gradium-provider.ts`](apps/api/src/voice/gradium-provider.ts), [`apps/api/src/voice/pipeline.ts`](apps/api/src/voice/pipeline.ts), [`apps/api/src/voice/ws-server.ts`](apps/api/src/voice/ws-server.ts).
- **Streaming STT + Semantic VAD → Concierge → 48 kHz TTS:** Streams 24 kHz mono PCM16 frames to Gradium ASR (`wss://eu.api.gradium.ai/api/speech/asr`) with semantic VAD end-of-speech detection, routes turns through Concierge with live transcript persistence, and streams 48 kHz mono PCM16 audio back from Gradium TTS (`wss://eu.api.gradium.ai/api/speech/tts`) with multilingual catalog voices (`EN` / `DE` / `ES` / `FR` / `PT`).
- **Production Controls:** Barge-in interruption, mute toggle, live transcript sync, seamless human takeover mid-call, and configurable per-user/global concurrency & duration caps — [`apps/web/src/features/guest/case/BrowserCallBar.tsx`](apps/web/src/features/guest/case/BrowserCallBar.tsx), [`apps/web/src/features/guest/case/use-voice-call.ts`](apps/web/src/features/guest/case/use-voice-call.ts).

### 3. ClickHouse — Live SLA & Agent Observability
- **Zero-PII Analytical Replica on ClickHouse Cloud:** Replicates `triage_decisions` and `agent_runs_obs` asynchronously from Postgres without blocking guest requests and without storing any guest PII — [`apps/api/src/analytics/clickhouse.ts`](apps/api/src/analytics/clickhouse.ts), [`apps/api/src/analytics/routes.ts`](apps/api/src/analytics/routes.ts).
- **Live Auditor Dashboard:** Powers the `Powered by ClickHouse` **Triage SLA & Agent Observability** card in Auditor Overview (`GET /api/audit/analytics/sla`), surfacing real-time p50/p95 triage latency (verified sub-second p50 & `100%` within 60s SLA on live runs), resolution-mode distribution, and per-agent runtime p95 telemetry — [`apps/web/src/features/audit/components/ClickHouseSlaCard.tsx`](apps/web/src/features/audit/components/ClickHouseSlaCard.tsx).

### 4. Aikido — Continuous Security & Defense-in-Depth
- **Continuous Repo Scanning:** Configured for CI repository scanning (`AIKIDO_API_KEY`) paired with strict security engineering across the entire stack.
- **Database & API Hardening:** PostgreSQL RLS on every table with pgTAP test coverage ([`supabase/tests/`](supabase/tests/)), strict single-origin CORS, security headers (`nosniff`, `DENY`, `no-referrer`, `no-store`), 64 KiB JSON payload caps, per-IP and per-user rate limits, and server-side idempotent tool execution ([`apps/api/src/tools/executor.ts`](apps/api/src/tools/executor.ts), [`apps/api/src/app.ts`](apps/api/src/app.ts)).
- **Media & Voice Safeguards:** Magic-byte sniffing (JPEG/PNG/WebP/HEIC only; rejects SVG/HTML/PDF/scripts), complete EXIF/GPS/XMP/IPTC metadata stripping prior to persistence ([`apps/api/src/media/validation.ts`](apps/api/src/media/validation.ts)), prompt-injection detection on untrusted text/OCR, and voice session caps.

---

## Quickstart & Reproducible Local Setup

### Prerequisites

- **Node.js 24** (`.nvmrc` included — run `nvm use`)
- **pnpm 9.15.9** (`corepack enable`)
- **Docker** + **Supabase CLI** (runs local PostgreSQL, GoTrue Auth, Realtime, Storage, and Mailpit)

### 1. Install Dependencies & Start Local Supabase

```sh
nvm use
pnpm install

# Start local Postgres, Auth, Realtime, Storage, and Mailpit
supabase start
supabase db reset

# Print local API URL, anon key, service_role key, DB URL, and Mailpit URL
supabase status
```

### 2. Configure Environment (`.env`)

Copy [`.env.example`](.env.example) to `.env` (never commit `.env`):

```sh
cp .env.example .env
```

| Variable | Scope | Purpose |
|---|---|---|
| `API_PORT`, `WEB_ORIGIN` | API | HTTP port (`8787`) and strict CORS origin (`http://localhost:5173`) |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` | API | Local Supabase stack credentials from `supabase status` |
| `GOOGLE_GENERATIVE_AI_API_KEY`, `AGENT_MODEL`, `TRIAGE_MODEL` | API | Gemini API key + model IDs (e.g. `gemini-3.8-flash` & `gemini-3.5-flash-lite`) |
| `GRADIUM_API_KEY` | API | Gradium API key for real-time voice proxy (`VOICE_MAX_*` safety caps optional) |
| `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` | API | Optional ClickHouse Cloud credentials for live SLA observability |
| `AIKIDO_API_KEY` | CI | Optional Aikido API key for CI repository security scanning |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL` | Web | Public client values only (never place secrets in `VITE_*`) |

### 3. Build, Test & Run

```sh
# Typecheck, build, and run all 494 unit tests across the workspace
pnpm typecheck
pnpm build
pnpm test

# Run PostgreSQL schema & RLS pgTAP tests
supabase test db
```

Start the backend and frontend in two terminals:

```sh
# Terminal 1 — Hono API, 7-agent LangGraph worker, voice proxy (http://localhost:8787)
pnpm --filter @arbio/api dev

# Terminal 2 — Guest Portal & Auditor Operations Console (http://localhost:5173)
pnpm --filter @arbio/web dev
```

### 4. Local Test Accounts (Passwordless 6-Digit Email OTP)

Local development seeds two ready-to-use accounts in [`supabase/seed.sql`](supabase/seed.sql):

| Role | Email | Landing Workspace |
|---|---|---|
| **Guest** | `guest.dev@example.com` | Mobile-first Guest Portal (`/guest`) |
| **Auditor** | `auditor.dev@example.com` | 6-Stage Kanban, Overview & Live Fleet Console (`/audit`) |

Request a sign-in code on `/login` and retrieve the 6-digit OTP email from Supabase's local **Mailpit** inbox (URL printed by `supabase status`).

### Arbio Track Dataset Policy

Raw partner data from `arbio-bbh-2026` is **never redistributed** in this repository (`data/arbio/` is gitignored). To import the official dataset pinned to commit `a7b2133` with deterministic redaction of all lock PINs and access codes, use the standalone importer in [`scripts/import-arbio/`](scripts/import-arbio/README.md):

```sh
pnpm --filter @arbio/import-arbio run import
```

Self-contained development fixtures and knowledge documents under [`knowledge/`](knowledge/) allow the full platform and test suite to run cleanly out of the box.

---

## Monorepo Structure, Key API Routes & Open-Source Stack

### Workspace Layout

```text
packages/contracts/    # Shared Zod 4 schemas, 7-agent registry, SLA constants & event catalog (90 tests)
apps/api/              # Hono API, LangGraph.js engine, tool executor, Vision, Gradium voice, ClickHouse sync (159 tests)
apps/web/              # React 19 + Vite 8 Guest Portal & Auditor Console, EN/ES/DE i18n, Light/Dark themes (245 tests)
supabase/              # 10 SQL migrations, RLS policies, pgTAP database tests & idempotent dev seed
knowledge/             # Declarative YAML playbooks, triage rules, routing, compensation policy & agent configs
scripts/import-arbio/  # Deterministic, commit-pinned Arbio data pack validator & code-redacting importer
evals/                 # Offline knowledge validator, triage evaluators & multi-turn E2E scenario runner
assets/showcase/       # Live product screenshots embedded in this README
```

### Key API & WebSocket Endpoints

| Namespace | Endpoint | Description |
|---|---|---|
| **Health & Auth** | `GET /health`, `POST /api/auth/otp/request`, `POST /api/auth/otp/verify`, `GET /api/me` | Model health probe, rate-limited OTP proxy & role-scoped session |
| **Guest Portal** | `GET /api/guest/reservations`, `PUT /api/guest/intakes/:id`, `POST /api/guest/intakes/:id/submit`, `POST /api/guest/cases/:id/messages`, `POST /api/guest/cases/:id/request-human` | Intake submission, real-time case updates, chat & instant human request |
| **Multimodal Media** | `POST /api/guest/media/upload`, `GET /api/guest/media/:id/url`, `GET /api/audit/media/cases/:caseId` | Magic-byte verified, EXIF-stripped photo upload & Gemini Vision analysis |
| **Realtime Voice** | `POST /api/guest/conversations/:id/voice-session`, `WS /api/voice/ws` | Short-lived opaque token issuance & full-duplex Gradium PCM16 voice stream |
| **Auditor Console** | `GET /api/audit/board`, `GET /api/audit/cases/:id`, `POST /api/audit/reviews/:id/decision`, `POST /api/audit/cases/:id/takeover`, `POST /api/audit/cases/:id/release`, `POST /api/audit/cases/:id/resolve` | Live Kanban state, proposal approval/rejection, Human Takeover & case resolution |
| **Observability** | `GET /api/audit/analytics/sla`, `POST /api/signals` | ClickHouse Cloud Triage SLA telemetry & external operational signal ingestion |

### Verification Summary

All workspace packages pass with **0 TypeScript errors** and **494 passing unit tests**:

- `@arbio/contracts` — **90 tests** (schemas, triage rules, agent definition invariants, projections)
- `@arbio/api` — **159 tests** (auth hardening, idempotent tool executor, LangGraph engine, triage SLA, Vision, Gradium voice, ClickHouse analytics)
- `@arbio/web` — **245 tests** (Landing, Login, Guest Portal, Voice call bar, Photo media, Auditor Kanban, presence anchors, i18n, theme tokens)

### Open-Source Stack

Built with open-source foundations: **React 19**, **Vite 8**, **TypeScript**, **React Router 7**, **Tailwind CSS 4**, **Motion (MIT)**, **Radix UI**, **Lucide Icons**, **Hono**, **LangGraph.js**, **Vercel AI SDK (`@ai-sdk/google`)**, **Zod 4**, **Supabase (PostgreSQL + RLS + Realtime + Storage)**, **ClickHouse**, and **Vitest**.

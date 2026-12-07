# LeadFlow

**Multi-agent e-commerce lead processing pipeline on n8n — schema-validated, guardrail-checked, eval-gated, with Telegram human-in-the-loop and DLQ replay.**

> **Stack:** n8n (10 sub-workflows) · TypeScript (`n8n-nodes-llm-guard`) · Node.js · Ajv JSON Schema · Shopify GraphQL · Gmail & HMAC Webhooks · Telegram Bot API · LangFuse · Docker Compose

Leads arrive via Gmail or an HMAC-SHA256 signed webhook, are classified by intent and language (`uk` / `ru` / `en`), enriched from Shopify GraphQL, drafted with deterministic guardrails, and routed either to gated auto-send or one-tap human review over Telegram.

---

## At a Glance & Verified Checks

| Area | Verified Implementation |
| --- | --- |
| **Schema Contract** | Versioned JSON Schema Draft-07 (`schema/lead.schema.json`) verified with `npm run validate` (valid fixtures + negative test catching 24 schema errors) |
| **Offline Simulation Suite** | `npm run test:sim` — **9/9 milestone simulations green (`M1`–`M9`)** covering HMAC intake, LLM repair loop, Shopify backoff, deterministic guardrails, routing parity, DLQ replay, daily digest, and community node |
| **Custom n8n Node** | `node/` (`n8n-nodes-llm-guard`, TypeScript) — builds cleanly with `tsc`, **15/15 unit tests passing** (`cd node && npm test`) |
| **Eval & Benchmark Harness** | 50-lead multilingual golden set (`eval/`) with shared pure routing gate (`eval/gate.js`) + 500-lead deterministic synthetic generator (`seed 42`) |
| **Failure Taxonomy** | **Degraded** (Shopify down → continues with `enrichment: null`), **Repaired** (malformed LLM JSON → max 2 repair loops), **Dead-lettered** (Sheets DLQ row + Telegram alert + replay CLI) |

*(Offline validation, simulations, and community node tests are verified locally; live store traffic metrics and public npm publishing require a connected store environment.)*

---

## Architecture

```mermaid
flowchart LR
  GM[Gmail Trigger] --> IN[01 Intake<br/>normalize + validate]
  WH[Webhook<br/>HMAC-SHA256] --> IN
  IN --> Q[02 Qualifier<br/>LLM + repair loop]
  Q -->|spam| X[discard]
  Q --> EN[03 Enrichment<br/>Shopify GraphQL<br/>backoff 2/4/8s]
  EN --> DR[04 Drafter<br/>deterministic guardrails<br/>LangFuse traces]
  DR --> RT[05 Router<br/>confidence gate + kill switch]
  RT -->|auto ≥ threshold| GS[Gmail reply]
  RT -->|review| TG[Telegram card<br/>✅ ✏️ ❌ from phone<br/>Wait-node resume]
  RT --> LOG[(shadow sheet)]
  EH[00 Error Handler<br/>any unhandled error] --> DLQ[07 DLQ Handoff<br/>row + alert + replay]
  IN -.failures.-> DLQ
  Q -.exhausted.-> DLQ
  DR -.exhausted.-> DLQ
  SCH[06 Daily Digest] --> TG2[Telegram digest<br/>volume · auto-resolve % · p95<br/>per-agent latency]
```

Each agent is an independent n8n sub-workflow sharing one versioned [lead schema](schema/lead.schema.json) — agents append only to their own namespace.

---

## Production Discipline

- **Eval gate:** prompt changes are checked against a 50-lead multilingual golden set (`uk`/`ru`/`en`, deliberate hard cases), 6 metrics, and a confusion matrix. The routing gate is one pure function ([eval/gate.js](eval/gate.js)) mirrored in the Router — parity is machine-tested over a 32-lead grid.
- **Shadow mode → data-driven threshold:** auto-send kill switch defaults **OFF**; gate decisions are logged against human outcomes, and [analyze-shadow.js](scripts/analyze-shadow.js) computes the recommended confidence threshold (`≥95%` agreement, `≥10` support).
- **Deterministic guardrails (code, not vibes):** discount promises, unverified stock/delivery claims, language mismatch (including shared-alphabet `uk`/`ru` detection), length, and tone force `send_confidence = 0`.
- **Observability & DLQ:** LangFuse trace per draft, daily Telegram digest with per-agent latency from n8n executions API, and one-command DLQ replay (`scripts/replay-dlq.js`).

---

## Quick Start (Offline Verification — No API Keys Needed)

```bash
npm install
npm run validate               # Ajv schema gate (valid + negative fixtures)
npm run test:sim               # 9 offline simulations (M1–M9), all checks
cd node && npm i && npm test   # n8n-nodes-llm-guard: tsc build + 15 unit tests
```

Full live n8n deployment (Docker Compose, credentials, import order, manual wiring table, smoke sequence): **[docs/import-guide.md](docs/import-guide.md)**.

```bash
npm run eval                                 # golden-set regression eval (live n8n)
npm run bench                                # 500-lead deterministic benchmark
node scripts/analyze-shadow.js shadow.csv    # threshold recommendation
node scripts/replay-dlq.js dlq.csv --list    # DLQ replay
```

---

## Repository Map

```text
workflows/   10 n8n exports: 00 error handler · 01–05 pipeline · 06 digest · 07 DLQ · 90 eval · 91 node demo
schema/      lead contract (draft-07) + Ajv validator + sample fixtures
eval/        50-lead golden set · gate · scorer · runner · thresholds · 500-lead synthetic generator
node/        n8n-nodes-llm-guard (TypeScript community node, built, 15 unit tests)
scripts/     9 offline simulations · webhook tester · benchmark · shadow analyzer · DLQ replay
docs/        per-milestone design notes — start with docs/import-guide.md
deploy/      docker-compose.yml
```

---

## Related Projects

- **[Voice Fleet](https://github.com/Maksym322/voice_agent)** ([Live Demo](https://voice.wakslab.xyz)) — Self-hosted real-time Voice AI support platform (LiveKit + FastAPI + Strict Tool Boundary).
- **[EvalCore + TicketPilot](https://github.com/Maksym322/evalcore)** — Generalized pip-installable LLM evaluation framework + 4-stage RAG engine (`pgvector` + RRF).

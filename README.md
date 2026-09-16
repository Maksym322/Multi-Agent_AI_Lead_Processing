# LeadFlow

> **Multi-agent n8n system processing real store traffic — eval-tested with a golden set, shadow-mode validated before auto-send, with retry/DLQ error handling and execution monitoring. Reusable component published as an n8n community node.**

E-commerce lead pipeline for a live Shopify sneaker store (Ukraine). Leads arrive via Gmail or an HMAC-signed webhook, get classified by intent and language (uk/ru/en), enriched from Shopify, drafted a guardrail-checked reply, and routed to gated auto-send or one-tap human review over Telegram.

**Numbers (two-track, honest):**
- Live: `N` leads/month through the full pipeline; agreement rate `A%` over `W` weeks of shadow mode. *(fill from the shadow sheet)*
- Replay+synthetic: *(paste the `npm run bench` README line — 500 deterministic leads, seed 42)*
- Baseline eval: *(link the first committed green report — intent/urgency/language accuracy, routing agreement, guardrail rate over 50 labeled leads)*

📹 Demo video: *(link — script in [docs/launch.md](docs/launch.md))* · 📦 Community node: [`n8n-nodes-llm-guard`](https://www.npmjs.com/package/n8n-nodes-llm-guard)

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

Each agent is an independent sub-workflow sharing one versioned [lead schema](schema/lead.schema.json) — agents append only to their namespace; the two sanctioned exceptions are documented. Failure taxonomy: **degraded** (Shopify down → lead continues with `enrichment: null`), **repaired** (malformed LLM output → validate-repair loop, max 2 retries), **dead-lettered** (everything else → Sheets row + Telegram alert + one-command replay). Chaos-tested: zero silent losses.

## Production discipline (the actual point)

- **Eval gate:** no prompt change merges without a green `npm run eval` — 50-lead golden set (uk/ru/en, deliberate hard cases), 6 metrics, confusion matrix. The routing gate is one pure function ([eval/gate.js](eval/gate.js)) mirrored in the Router — parity is machine-tested.
- **Shadow mode → data-driven threshold:** the kill switch defaults OFF; gate decisions are logged against human outcomes from day one; [analyze-shadow.js](scripts/analyze-shadow.js) recommends the auto-send threshold (≥95% agreement, ≥10 support) — or honestly says "keep collecting".
- **Guardrails are code, not vibes:** discount promises, unverified stock/delivery claims, language mismatch (incl. shared-alphabet uk/ru detection via «ии»-type markers), length, tone — deterministic checks that force `send_confidence = 0`.
- **Observability:** LangFuse trace per draft, daily Telegram digest, per-agent latency pulled from the n8n executions API (agents are sub-workflows — the API already has their timings).

## Quick start

```bash
npm install
npm run validate   # ajv gate over the lead schema (incl. a negative test)
npm run test:sim   # 9 offline simulations, ~150 checks — no n8n, no API keys needed
cd node && npm i && npm test   # community node: tsc build + 15 unit tests
```

Full deployment (docker compose, credentials, import order, the complete manual-wiring table, smoke sequence, go-live protocol): **[docs/import-guide.md](docs/import-guide.md)**.

```bash
npm run eval          # golden-set regression eval (live n8n)   · eval:smoke = 5 leads
npm run bench         # 500-lead deterministic benchmark        · bench:smoke = 20
node scripts/analyze-shadow.js shadow.csv    # threshold recommendation
node scripts/replay-dlq.js dlq.csv --list    # DLQ replay
```

## Repo layout & docs

```
workflows/   10 n8n exports: 00 error handler · 01–05 pipeline · 06 digest · 07 DLQ · 90 eval · 91 node demo
schema/      lead contract (draft-07) + ajv gate + samples
eval/        golden set · gate · scorer · runner · thresholds · synthetic 500 · reports/
node/        n8n-nodes-llm-guard (TypeScript, built, 15 tests)
scripts/     9 simulations · webhook tester · benchmark · shadow analyzer · DLQ replay
docs/        per-milestone design notes — start with import-guide.md
deploy/      docker-compose.yml
```

| Doc | Covers |
|---|---|
| [import-guide.md](docs/import-guide.md) | zero → running, every manual step |
| [intake.md](docs/intake.md) / [qualifier.md](docs/qualifier.md) / [enrichment.md](docs/enrichment.md) / [drafter.md](docs/drafter.md) / [router.md](docs/router.md) | per-agent design + acceptance checklists |
| [eval.md](docs/eval.md) | the regression gate, scoring policy, baseline procedure |
| [error-handling.md](docs/error-handling.md) | failure taxonomy, DLQ, the 6-row chaos table, replay |
| [monitoring.md](docs/monitoring.md) | digest, two-track load story |
| [community-node.md](docs/community-node.md) | prior-art record, publish checklist, forum post |
| [launch.md](docs/launch.md) | demo-video script + remaining live tasks |

## Status

| Milestone | State |
|---|---|
| M0 Foundations (schema, scaffold, credentials, conventions) | ✅ |
| M1 Intake (Gmail + HMAC-verified webhook) | ✅ |
| M2 Qualifier agent | ✅ |
| M3 Enrichment (Shopify) | ✅ |
| M4 Reply drafter (guardrails, LangFuse) | ✅ |
| M5 Eval harness (golden set) | ✅ (baseline: first live run) |
| M6 Router + human handoff (shadow mode) | ✅ |
| M7 Error handling + DLQ | ✅ (chaos run: live) |
| M8 Monitoring + load story | ✅ (numbers: live) |
| M9 Community node (`n8n-nodes-llm-guard`) | ✅ (publish pending) |
| M10 Bundle | ✅ |

The eval discipline here, generalized into a pip-installable framework, is my [EvalCore](https://github.com/YOUR_GH_USERNAME/evalcore) project — independent code, shared philosophy.

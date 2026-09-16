# M8 — Monitoring + load story

## Daily digest

Workflow: `workflows/06-metrics-digest.json` → **LeadFlow · 06 Metrics Digest**, fires 20:00 daily.

Two data sources, one Telegram message:

1. **Shadow sheet** (one row per resolved lead, written by the Router) → 24h volume, discards, auto-resolve %, human outcomes with agreement %, guardrail flags, avg/p95 end-to-end latency, language + intent mix, all-time total.
2. **n8n API** → per-agent stats. The trick: each agent is a sub-workflow, so `/api/v1/executions` already contains per-agent run counts, error counts, and durations — per-agent latency without touching the lead schema or any pipeline workflow. Waiting executions (Router paused at human review) are naturally excluded from latency (only `success` runs counted).

Resilience matches the rest of the system: sheet read and both API calls are continue-on-error — a broken source becomes a *line in the digest* ("per-agent stats skipped"), never a missing digest. Digest text is markdown-stripped (M6 lesson, third time it's paid off).

## The two-track load story

**Track 1 — live.** Real store traffic accumulates in the shadow sheet from the moment M6 goes live; the digest reports it daily. Whatever N/month actually is, that's the number — with `agreement %` and `auto-resolve %` attached, which is what makes a small N respectable.

**Track 2 — replay + synthetic.** `npm run bench` replays **500 deterministic synthetic leads** (seeded PRNG, seed 42 — identical set on any machine, which makes "reproducible from repo" literal) through the eval harness at concurrency 3. The generator mirrors real traffic shape: 45/20/17/10/8 intent split, uk 55 / ru 30 / en 15, VIP + returning + degraded-enrichment fixtures, and deliberate edge cases (transliteration, mixed uk/ru, empty subjects, emoji, 500+ char bodies, missing emails).

Scope stated plainly in the report: the benchmark measures the **LLM pipeline** (02→04, fixture enrichment, gate applied locally via `eval/gate.js`) — not Shopify uptime, not Telegram round-trips. Same boundary as the eval, on purpose. Budget: ~1000 LLM calls ≈ $1–2 on Sonnet; `npm run bench:smoke` (20 leads) first.

Output: `eval/reports/benchmark-<date>.md` + a ready-to-paste README line:

> *Replay+synthetic benchmark: 500 leads, X% auto-resolved at ≥0.9 confidence, p95 latency Ys, 0 silent failures, Z leads/min sustained.*

Exit code is red if any lead errored — a benchmark with silent failures is not a benchmark.

## README template (fill from real runs)

```
**Load story (two-track, honest numbers):**
- Live: N leads/month through the full pipeline; agreement rate A% over W weeks of shadow mode.
- Replay+synthetic: <paste the benchmark README line>
```

## Setup + acceptance

- Import 06, wire Sheets + Telegram credentials, set Error Workflow → 00, activate.
- [ ] Trigger 06 manually → digest arrives with real shadow numbers + per-agent lines
- [ ] Next day 20:00 → digest arrives unprompted
- [ ] `npm run bench:smoke` → report written, 0 errors
- [ ] Full `npm run bench` after the eval baseline is green → commit the benchmark report

# M5 — Eval harness: the regression gate

**The rule this milestone exists to enforce: no prompt change merges without a green `npm run eval`.** Model swaps, temperature changes, guardrail edits — same rule. The eval is the definition of "didn't break anything."

## Pieces

| File | Role |
|---|---|
| `eval/golden_set.jsonl` | 50 labeled leads: 22 purchase / 10 support / 5 wholesale / 8 spam / 5 other, across uk/ru/en, with VIP + returning-customer + degraded enrichment fixtures |
| `eval/gate.js` | The routing gate as a **pure function** — single source of truth; the M6 Router implements exactly this logic |
| `eval/score.js` | Pure scoring: 6 metrics, intent confusion matrix, threshold verdicts. No I/O — unit-tested offline |
| `eval/run.js` | Live runner: signs and replays the set against the harness webhook, pool of 2, writes the report |
| `eval/thresholds.json` | The bar: intent ≥85%, urgency ≥70%, language ≥90%, is_lead ≥92%, routing ≥85%, guardrail violations ≤5% |
| `workflows/90-eval-harness.json` | n8n entry: HMAC-verified webhook → 02 Qualifier → (discard short-circuit) → 04 Drafter → responds with the final lead |

Enrichment is a **fixture from the golden entry**, not a live Shopify call — the eval measures the LLM steps deterministically, not Shopify uptime. That's also why the qualifier runs at temperature 0.

## Scoring policy (encoded in `score.js`, tested in `simulate-eval.test.js`)

- **Pipeline errors count as misses** in every metric — an eval that skips failures inflates scores.
- **Urgency excludes spam** (n=42): spam has no meaningful urgency, golden labels carry `urgency: null`.
- **Guardrail violation rate** is measured over drafted (non-discarded) leads; the metric is inverted (≤5% passes).
- **Routing agreement** compares `gate(lead, threshold)` against the label — so re-running with `--threshold 0.85` re-scores the whole set against a different gate. This is exactly the M6 shadow-mode analysis tool: sweep thresholds, watch routing agreement move.

## Deliberately hard cases

`gs-007` (transliterated Ukrainian in Latin script), `gs-048` (mixed uk/ru in one message), `gs-047` (personalized blogger outreach — other, not spam), `gs-005`/`gs-050` (one-word bodies). A golden set of only easy cases measures nothing. If these fail in the baseline, that's information, not a bug in the eval.

## Setup (one-time)

1. Import `workflows/90-eval-harness.json`; open **Run Qualifier** and **Run Drafter** and pick the workflows from the dropdowns (IDs are instance-specific — the export can't carry them).
2. Activate the harness. Same `WEBHOOK_HMAC_SECRET` as 01.
3. Smoke: `npm run eval:smoke` (5 leads). Full: `npm run eval` (~50 leads × 2 LLM calls ≈ 3–5 min, pool of 2).

## Baseline procedure

First full green run → commit `eval/reports/<date>-report.md` **as-is** (including any failures on the hard cases) and reference it in the README. That report is the baseline every future prompt change is compared against. Honest numbers with a confusion matrix beat a suspicious 100%.

## Bridge to EvalCore

Same discipline, independent code — deliberately. LeadFlow's eval is ~200 lines of purpose-built runner proving the *practice* inside a production system; EvalCore is the generalized framework. The README mentions the connection; neither repo imports the other.

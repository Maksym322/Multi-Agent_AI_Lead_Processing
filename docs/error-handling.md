# M7 — Error handling + DLQ: zero silent losses

## The failure taxonomy (three classes, three treatments)

| Class | Example | Treatment | Where |
|---|---|---|---|
| **Degraded** | Shopify down after backoff | Lead **continues** with `enrichment: null` + `pipeline.errors` entry | 03 (by design — NOT a DLQ case) |
| **Repaired** | Malformed LLM JSON | Retry with error feedback ×2, then dead-letter | 02, 04 |
| **Dead-lettered** | Everything else: malformed payload, contract violation, repair exhaustion, any unhandled workflow error | DLQ row + Telegram alert + replay path | 07 via direct calls + 00 globally |

## Architecture

**`07 DLQ Handoff`** is the single dead-letter implementation. Its `Build DLQ Row` node classifies the caller *by payload shape* (five shapes, all tested), so the four in-workflow call sites (01 ×2, 02, 04) just call it — no context ceremony. The 02-vs-04 disambiguation is a nice detail: repair-exhausted leads from the Qualifier have `qualification.intent === null` (never merged); from the Drafter it's filled.

**`00 Error Handler`** catches anything unhandled: Error Trigger → fetches the failed execution via the n8n API (`N8N_API_KEY`) → walks `runData` for the freshest lead-shaped json (meta keys stripped) → hands to 07 with workflow/node/error/execution-URL context. No API key? Rows still land, just without snapshots.

**Zero-silent-loss chain inside 07:** Sheets append is continue-on-error → Telegram alert retries ×3 then continues → `Verify Logged` **throws if both failed** — the failed execution in the n8n list is itself the alarm. Loop bound: 00's call into 07 is continue-on-error, so a dead Sheets+Telegram costs at most two visible handler runs per original failure, never a cascade.

**Retry coverage across external calls:** LLM (02/04) node-retry ×3; Shopify (03) custom exponential 2/4/8s; Telegram review card + Gmail send (05) node-retry ×3, Gmail additionally falls back to the review path; Sheets writes everywhere continue-on-error with lead restoration; LangFuse continue-on-error. Honest note: n8n node-level retry is fixed-interval — true exponential backoff exists where it matters most (Shopify, the flakiest dependency); the LLM endpoint handles 429s with its own retry-after semantics.

## Setup (after importing 00 + 07 and re-importing patched 01/02/04/05)

1. `dlq` tab in the spreadsheet, header row: `ts, lead_id, agent, node, reason, error, replayable, execution_url, snapshot`
2. Wire five Execute Workflow dropdowns to `LeadFlow · 07 DLQ Handoff`: in 01 (two nodes), 02, 04, and 00
3. In **each** pipeline workflow (01–05, 90): Settings → Error Workflow → `LeadFlow · 00 Error Handler`
4. Credentials on 07: Sheets + Telegram. Env: `N8N_API_KEY`, `TELEGRAM_ALERT_CHAT_ID`

## Chaos test (the acceptance run — do this and screenshot it)

| # | Chaos | Expected | Silent loss? |
|---|---|---|---|
| 1 | `node scripts/send-test-webhook.js --malformed` | 400 response, `dlq` row `reason: malformed_json` (no snapshot), Telegram alert | No |
| 2 | Break the Shopify credential, send a valid lead | Lead **completes** (~14s), `enrichment: null`, `pipeline.errors` populated — degraded path, no DLQ by design | No |
| 3 | Point `LLM_MODEL` at a nonsense model name (or block api.anthropic.com) | Node retries ×3 → workflow error → 00 fires → `dlq` row `reason: workflow_error` **with lead snapshot** + alert with execution URL | No |
| 4 | Temporarily make the Qualifier prompt demand prose (forces repair exhaustion) | 3 LLM calls → `dlq` row `reason: llm_repair_exhausted`, snapshot present, `replayable: true` | No |
| 5 | Break the Sheets credential, then repeat #1 | Alert still arrives (`sheets_ok: false` in 07's output) | No |
| 6 | Break Sheets **and** Telegram, repeat #1 | 07's execution FAILS loudly (`DLQ TOTAL FAILURE`) — visible in executions list | No |

After each: `node scripts/replay-dlq.js dlq.csv --list` → pick the row → `--row N` → expect `202`, lead re-enters the pipeline with a fresh `lead_id` (traceable via `raw_ref` in the snapshot).

## Replay semantics (documented decision)

Replay = **reprocess from intake**, not resume-from-failed-node. Rationale: the pipeline is cheap and stateless per lead, agents are idempotent from a fresh start, and resume-mid-pipeline would need per-agent entry points for a system that processes tens of leads a month. Pre-lead rejections (class B) carry the raw sample instead of a snapshot; those are fix-and-resend by hand. Truncated snapshots (>45k, Sheets cell limit) are flagged and refused by the script rather than replayed corrupt.

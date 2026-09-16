# Import guide — zero to running

Every instance-specific step from all milestones, in one place, in order. Budget ~90 minutes for a first-time setup (most of it is credential creation in external consoles).

## 0. Prerequisites

Node 18+, Docker, and accounts/apps for: Google Cloud project (Gmail + Sheets OAuth), a Telegram bot (@BotFather), a Shopify custom app on your store (`read_customers`, `read_orders` — no write scopes), an Anthropic API key, and optionally LangFuse (free tier).

## 1. Prove the repo green before touching n8n

```bash
git clone <repo> && cd leadflow
npm install
npm run validate      # schema gate
npm run test:sim      # 9 offline simulations, ~150 checks
cd node && npm install && npm test && cd ..   # community node: build + 15 tests
```

All green? The logic works. Everything after this is wiring.

## 2. Configure `.env`

`cp .env.example .env` and fill it. Where each value comes from:

| Var | Source |
|---|---|
| `N8N_ENCRYPTION_KEY` | `openssl rand -hex 24` — set BEFORE first credential is saved, back it up |
| `WEBHOOK_HMAC_SECRET` | `openssl rand -hex 32` |
| `LLM_MODEL`, `DRAFT_MAX_CHARS`, `VIP_LTV_THRESHOLD` | defaults fine |
| `SHOPIFY_SHOP_SUBDOMAIN`, `SHOPIFY_API_VERSION` | your store; version default fine |
| `TELEGRAM_REVIEW_CHAT_ID`, `TELEGRAM_ALERT_CHAT_ID` | message your bot, then `https://api.telegram.org/bot<TOKEN>/getUpdates` → chat.id |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | from the sheet URL (step 4) |
| `AUTO_SEND_ENABLED=false` | shadow mode — leave false until the threshold decision |
| `N8N_BASE_URL`, `N8N_API_KEY` | API key from n8n Settings → API after step 3 |

Full credential inventory with scopes: `docs/credentials.md`.

## 3. Start n8n

```bash
docker compose -f deploy/docker-compose.yml --env-file .env up -d
# open http://localhost:5678, create the owner account
```

Create the n8n API key (Settings → API) and put it in `.env`, then `docker compose ... up -d` again to pass it in.

## 4. Google Sheet

One spreadsheet, two tabs, exact header rows:

- `shadow`: `ts, lead_id, channel, language, intent, urgency, qual_confidence, send_confidence, guardrail_flags, gate_decision, outcome, duration_ms`
- `dlq`: `ts, lead_id, agent, node, reason, error, replayable, execution_url, snapshot`

## 5. n8n credentials

Create in n8n (Credentials → Add): **Gmail OAuth2** (readonly + send), **Anthropic API**, **Shopify Access Token**, **Telegram** (bot token), **Google Sheets** (OAuth2 or service account shared on the sheet), **Basic Auth** for LangFuse (username = public key, password = secret key).

## 6. Import workflows

**Option A — single file via CLI (recommended):** `deploy/leadflow-all-workflows.json` contains all 9 core workflows with fixed IDs — every Execute Workflow dropdown and every Error Workflow setting is pre-wired. Only credentials remain manual.

```bash
docker cp deploy/leadflow-all-workflows.json $(docker ps -qf name=n8n):/tmp/lf.json
docker exec -u node $(docker ps -qf name=n8n) n8n import:workflow --input=/tmp/lf.json
```

Refresh the n8n UI — all 9 appear. With Option A, skip the dropdown and Error Workflow rows in the wiring table below; only credential assignments remain.

**Option B — one by one via UI:** Workflows → Import from File, in this order: `07 → 00 → 01 → 02 → 03 → 04 → 05 → 06 → 90`. Then do the FULL wiring table below.

Either way: `91-llm-guard-demo.json` is separate — install the community node first (Settings → Community Nodes → `n8n-nodes-llm-guard`), then import it via UI.

## 7. Manual wiring (exports can't carry instance IDs — this table is the whole list)

| Workflow | Do |
|---|---|
| 07 DLQ Handoff | Sheets credential on **Append DLQ Row**; Telegram credential on **Send Alert** |
| 00 Error Handler | **Execute DLQ Handoff** dropdown → `07 DLQ Handoff` |
| 01 Intake | Gmail credential on **Gmail Trigger**; both **DLQ Handoff** dropdowns → 07 |
| 02 Qualifier | Anthropic credential on **Call LLM**; **DLQ Handoff** dropdown → 07 |
| 03 Enrichment | Shopify credential on **Call Shopify** |
| 04 Drafter | Anthropic on **Call LLM**; LangFuse Basic Auth on **Log to LangFuse**; **DLQ Handoff** dropdown → 07 |
| 05 Router | Telegram on **Send Review Card**; Gmail on **Send Reply**; Sheets on **Append Log Row**; **Wait for Decision** → Limit Wait Time ≈ 48h |
| 06 Digest | Sheets on **Read Shadow Rows**; Telegram on **Send Digest**; verify schedule fires 20:00 |
| 90 Eval Harness | **Run Qualifier** dropdown → 02; **Run Drafter** dropdown → 04 |
| ALL of 01–06 + 90 | Settings → **Error Workflow** → `00 Error Handler` |

**Activate:** 01, 06, 90 (they have triggers). Sub-workflows (00, 02–05, 07) are invoked directly — no activation needed.

## 8. Smoke sequence (run in order, each proves a layer)

```bash
npm run webhook:test                       # 202 — intake + HMAC live
node scripts/send-test-webhook.js --tamper # 401 — signature verification live
node scripts/send-test-webhook.js --malformed  # 400 + dlq row + Telegram alert — DLQ live
```

Then: email yourself → green execution in 01. Pin samples from `schema/samples/` onto 02/03/04 triggers per each agent's doc checklist. Send a real lead end-to-end → Telegram card → tap ✅ from your phone → `shadow` row appears.

```bash
npm run eval:smoke      # 5 leads through 90
npm run eval            # full 50 — commit the first green report as baseline
npm run bench:smoke     # 20 synthetic leads
```

## 9. Go-live protocol

Two weeks of shadow mode (work the cards honestly) → export `shadow` tab → `node scripts/analyze-shadow.js shadow.csv` → write `docs/threshold-decision.md` with the output pasted verbatim → set the threshold, re-run `npm run eval -- --threshold <T>` → flip `AUTO_SEND_ENABLED=true`. Full protocol: `docs/router.md`. Chaos test before or after go-live: `docs/error-handling.md`.

# Credentials inventory

Every external credential the pipeline touches, where it lives, its minimal scope, and which milestone first needs it. Rule: **narrowest scope that works**. All n8n credentials are stored in n8n's encrypted credential store; `.env` covers script-level and config values only.

| # | Credential | Lives in | Scope (minimum) | Needed from | Rotation note |
|---|---|---|---|---|---|
| 1 | Gmail OAuth2 | n8n credential store | `gmail.readonly` (Trigger) + `gmail.send` (reply, M6) | M1 | Google Cloud project, OAuth consent = internal/testing is fine for own mailbox |
| 2 | Webhook HMAC secret | `.env` → n8n via expression | n/a (shared secret) | M1 | `openssl rand -hex 32`; rotate = update both ends, no downtime if you accept old+new for 24h |
| 3 | Anthropic API key | n8n credential store | default | M2 | Separate key per environment if you ever split dev/prod |
| 4 | Shopify Admin API token | n8n credential store | `read_customers`, `read_orders` — **no write scopes** | M3 | Custom app in Shopify admin; token shown once, store immediately. Used against the GraphQL Admin API (version pinned via `SHOPIFY_API_VERSION`) |
| 5 | Telegram bot token | n8n credential store | bot in review + alert chats only | M6 | One bot serves review, alerts, digest |
| 6 | n8n API key | `.env` | REST access for eval runner | M5 | Only the eval script uses it; not needed by workflows |
| 7 | Google Sheets OAuth2 / service account | n8n credential store | edit access to the one metrics spreadsheet | M7 | Service account + share the sheet with its email = simplest |
| 8 | LangFuse keys | n8n credential store / `.env` | project-level pub+secret | M4 | Free tier fine; self-host later if desired |

## Explicit non-credentials

- `AUTO_SEND_ENABLED`, `AUTO_SEND_CONFIDENCE_THRESHOLD` — config, not secrets, but env-controlled so the kill switch never requires a workflow edit.
- `LLM_MODEL` — pinned in `.env` so model swaps are a one-line diff with an eval run (M5 rule) behind them.

## Red lines

1. No secret ever appears inside a workflow JSON export. Before committing any `workflows/*.json`: `git grep -iE 'sk-|shpat_|bot[0-9]+:' workflows/` must return nothing.
2. `.env` is gitignored; only `.env.example` is committed.
3. Shopify token has zero write scopes — the pipeline reads customers, it never mutates the store.

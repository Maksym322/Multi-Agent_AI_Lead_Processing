# M1 — Intake: setup & acceptance

Workflow: `workflows/01-intake.json` → imports as **LeadFlow · 01 Intake**.

Two channels converge on one `Init Lead` node, so Gmail and webhook leads are structurally identical by construction — there is no second normalization path to drift.

```
Gmail Trigger ──► Normalize Gmail ──────────────┐
                                                ├─► Generate Lead ID ─► Init Lead ─► Validate Contract ─► Handoff (M2)
Webhook ─► Raw ─► HMAC ─► Hash ─► Verify&Parse ─┘                                          └─► DLQ stub
              (401 / 400 / 429 rejects respond before this point)
```

## Setup

1. **Import** `workflows/01-intake.json` via n8n → Workflows → Import from File.
2. **Gmail Trigger:** assign your Gmail OAuth2 credential (scopes per `docs/credentials.md` #1). Polls every minute.
3. **Env vars** (n8n process env, e.g. docker-compose `environment:`):
   - `WEBHOOK_HMAC_SECRET` — `openssl rand -hex 32`
   - `WEBHOOK_MAX_PAYLOAD_KB` — default 64
   - `WEBHOOK_RATE_LIMIT_PER_MIN` — default 60
   - Self-hosted note: `$env` access in expressions requires `N8N_BLOCK_ENV_ACCESS_IN_NODE` unset/false (default on self-host).
4. **Activate** the workflow. Production URL: `{N8N_BASE_URL}/webhook/leadflow-intake`.

## Webhook contract (for senders)

- `POST` JSON: `{ "email": "", "name": "", "subject": "", "body": "<required, non-empty>" }`
- Header: `x-leadflow-signature: sha256=<hex HMAC-SHA256 of the RAW request body>` (bare hex also accepted)
- Responses: `202` accepted · `401` missing/invalid signature · `400` malformed/oversize (goes to DLQ) · `429` rate limited

## Security model (honest version)

| Layer | Mechanism | Limits |
|---|---|---|
| Authenticity | HMAC-SHA256 over raw body, timing-safe compare in a Code node | Plain-JS compare because the Code node sandbox blocks `require('crypto')` by default; constant-time XOR loop over fixed-length hex is equivalent here |
| Payload cap | Soft check vs `WEBHOOK_MAX_PAYLOAD_KB` + n8n's own `N8N_PAYLOAD_SIZE_MAX` hard cap | Soft check counts chars, not bytes — fine at this granularity |
| Rate limit | Sliding 60s window in workflow static data | **Best-effort**: static data persists only for production executions and concurrent writes can race. It's a tripwire. The real rate limit belongs at the reverse proxy (nginx `limit_req`, Caddy `rate_limit`, or Cloudflare) — say exactly this in the interview, it lands better than pretending n8n does it natively |
| Replay | Not mitigated in MVP | Documented gap: add a signed timestamp header + tolerance window if this ever fronts anything critical |

## Acceptance checklist (maps to project plan)

Run with n8n up and the workflow **active** (`npm install` first if fresh clone):

```bash
npm run webhook:test                      # valid signed lead        → 202, PASS
node scripts/send-test-webhook.js --tamper     # bad signature       → 401, PASS
node scripts/send-test-webhook.js --unsigned   # no signature        → 401, PASS
node scripts/send-test-webhook.js --malformed  # signed broken JSON  → 400, PASS (lands on DLQ stub, not a crash)
node scripts/send-test-webhook.js --oversize   # signed oversize     → 400, PASS
```

Then send yourself an email → within a minute the Gmail path should show a green execution ending at `Handoff → 02 Qualifier (M2)`.

- [ ] Both channels end at Handoff with a schema-valid lead (spot-check: copy execution output JSON into `schema/samples/tmp.json`, run `npm run validate`, delete)
- [ ] Invalid HMAC → 401 and the execution log shows the rejection reason
- [ ] Malformed payload → 400 via the DLQ stub node — the workflow never errors out
- [ ] `x-leadflow-signature` accepted with and without `sha256=` prefix

## Known stubs (by design)

- `Handoff → 02 Qualifier (M2)` — NoOp, becomes `Execute Sub-workflow` in M2.
- Two `Log to DLQ (M7 stub)` NoOps — become the real DLQ handoff in M7.
- Runtime contract check in `Validate Lead Contract` is a lightweight guard; authoritative validation stays in the repo (`npm run validate`), keeping ajv out of the n8n sandbox.

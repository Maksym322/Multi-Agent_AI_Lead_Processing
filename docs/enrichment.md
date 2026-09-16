# M3 — Enrichment: design & acceptance

Workflow: `workflows/03-enrichment.json` → imports as **LeadFlow · 03 Enrichment**.

```
Receive ─► has email? ─no─► Skip Lookup ─────────────────────────┐
              │yes                                               ▼
        Build Query ─► Call Shopify ─► Parse ─► ok? ─yes─► Merge Enrichment ─► Return
              ▲             │ (http err)   │no
              │             ▼              ▼
        Wait 2^n s ◄─yes─ backoff left? ◄─ Note Failure
                              │no
                              ▼
                    Degrade (enrichment: null) ─► Return
```

## Deviation from the plan (and why)

The plan says "native Shopify node". Two problems: the native node covers **orders and products, not customer search**, and the REST Admin API it wraps is legacy for new apps. So this uses one HTTP call to the **GraphQL Admin API**, which returns everything the schema needs — `numberOfOrders`, `amountSpent`, `tags` (as a real array), and `lastOrder.createdAt` — in a single round trip. REST would have needed a second call just for the last-order date. API version is env-pinned (`SHOPIFY_API_VERSION`, default `2025-07`) because Shopify sunsets versions quarterly; bumping it is a one-line change plus a live smoke test.

Two Shopify-specific traps handled explicitly:
- **200-with-errors:** GraphQL returns HTTP 200 even for failures — including throttling. `Parse` treats `errors[]` as a failure and feeds the backoff loop; trusting the status code alone would silently merge garbage.
- **String-typed numbers:** `numberOfOrders` and `amountSpent.amount` arrive as strings; parsed to int/float before they touch the schema.

Email lands in GraphQL **variables** (never interpolated into the document), and quotes/backslashes are stripped since it's embedded in Shopify's search-query syntax.

## Failure policy

Backoff is a custom loop — n8n's node-level retry only does fixed intervals, and the acceptance criterion says backoff. Initial call + 3 retries at 2s/4s/8s (`2^attempt` via a Wait node). Both failure sources (HTTP node error output and GraphQL `errors[]`) converge on one `Note Failure` node, which recovers the lead from the last `Build Shopify Query` run because HTTP error item shapes vary across n8n versions.

After exhaustion: `enrichment: null`, an entry appended to `pipeline.errors` (agent, node, message, timestamp), `pipeline.retries += calls − 1`, and **the lead continues** — the Drafter treats `null` as unknown customer. A sneaker inquiry must never die because a CRM lookup was down. Unknown email is not a failure at all: clean `is_customer: false`, zero retries.

This backoff pattern is the prototype for M7's generalized error strategy.

## Offline gate

`scripts/simulate-enrichment.test.js` (in `npm run test:sim`): 19 checks — sanitization, GraphQL-variables discipline, type mapping, unknown-email and no-email paths, both failure shapes, exactly 4 calls with 2/4/8s waits on exhaustion, retries accounting (`calls − 1` degraded, `failed calls` on recovery), and ajv validation of every terminal lead including the degraded one.

## Live acceptance checklist

Needs n8n + Shopify custom-app token (`read_customers`, `read_orders` — **no write scopes**). Pin sample leads on **Receive Lead**:

- [ ] Lead with an email that exists in your store → `is_customer: true`, real orders_count/ltv/tags, ends at Return
- [ ] Lead with unknown email → `is_customer: false`, zero retries, **green execution** (not an error)
- [ ] Lead with empty email → skip path, zero enrichment
- [ ] Chaos: break the Shopify credential → execution takes ~14s (2+4+8), ends green with `enrichment: null` and one `pipeline.errors` entry — this is the M7 chaos-test preview
- [ ] `pipeline.retries` after the chaos run reads 3

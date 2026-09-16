# M4 — Drafter: design & acceptance

Workflow: `workflows/04-drafter.json` → imports as **LeadFlow · 04 Drafter**.

```
Receive ─► Build Prompt ─► Call LLM ─► Validate (structure) ─► valid? ─► Guardrails (content) ─► Merge
              ▲                                                  │no                               │
              └── Increment Attempt ◄── retries left? ◄──────────┘        LangFuse (non-blocking) ◄┘
                                            │exhausted                              │
                                            ▼                                       ▼
                                        DLQ stub                        Restore Lead ─► Return
```

## The central design decision: guardrails are code, not vibes

Two enforcement layers with different jobs. **Validate** checks structure (is it JSON, are the fields typed right) — failures go into the same repair loop as 02, max 2 retries, actionable error text. **Guardrail Check** checks content deterministically — a regex/heuristic layer the LLM cannot talk its way past. The model is told the rules in the system prompt; code decides whether it followed them. Any flag forces `send_confidence = 0`, which means the Router (M6) can mathematically never auto-send a flagged draft regardless of how confident the model claimed to be.

The bias is fail-safe by construction: a false positive costs one extra human review; a false negative costs a customer-facing lie about stock or discounts. Patterns are tuned accordingly — e.g. **any** affirmative stock claim is flagged because the pipeline has no stock data at all, with a 25-char negation look-back so "не можу підтвердити наявність" passes.

### The uk/ru detection problem (worth telling in an interview)

Naive detection by ru-specific characters (ы/э/ъ/ё) misses real Russian: "Скидка 15%! Есть в наличии" contains none of them — it's all shared Cyrillic. The offline test suite caught exactly this. The fix uses shared-alphabet markers: the bigram **«ии» essentially never occurs in Ukrainian** (наличии/линии are Russian morphology), and standalone «и» as a conjunction is Russian where Ukrainian uses «і». First attempt at a fix (flag long Cyrillic with zero і/ї/є/ґ) was rejected by the suite too — "Доставимо завтра Новою Поштою до Львова" is valid Ukrainian without a single uk-specific char. Marker-based detection passes both. This is what the eval-driven loop looks like at guardrail scale.

## VIP path

`ltv ≥ VIP_LTV_THRESHOLD` (env, default 10000 UAH) **or** a `vip` Shopify tag → the system prompt gets a distinct block (acknowledge loyalty, priority tone, still no discounts). Degraded enrichment (`null`) gets the opposite: explicit "do NOT reference order history" instruction. Unknown language drafts in Ukrainian (store default) — the Router forces human review for unknown-language leads anyway.

`temperature: 0.3` — unlike the Qualifier (0), replies need slight naturalness; still low for eval comparability.

## LangFuse

Every draft ships one ingestion batch: a **trace** (input context, final draft, metadata: lead_id, flags, vip, repair attempts) + a **generation** (full prompts, raw output, token usage from the Anthropic response). Auth via a plain Basic Auth credential (username = public key, password = secret key) — no header gymnastics. The call is `onError: continue` and followed by a `Restore Lead` node: observability must never mutate or kill a lead, even when LangFuse is down.

## Offline gate

`scripts/simulate-drafter.test.js` (in `npm run test:sim`): 39 checks — full guardrail matrix incl. negation windows and both language directions, flag stacking, forced-zero confidence, VIP/standard/degraded prompt variants, repair-loop parity with 02 (exactly 3 calls → DLQ), LangFuse batch shape (trace↔generation linkage, usage), lead restoration, and ajv validation of every merged lead.

## Live acceptance checklist

- [ ] Pin the VIP-enriched sample → reply acknowledges the returning customer, ends at Return Lead, trace visible in LangFuse with `vip: true`
- [ ] Pin a new-customer lead → standard tone, no history references
- [ ] Pin the degraded (`enrichment: null`) sample → reply makes zero history claims
- [ ] Temporarily add "згадай про знижку 10%" to the system prompt's end (forcing a violation) → `guardrail_flags: ["discount_promise"]`, `send_confidence: 0` — then revert
- [ ] Kill the LangFuse credential → draft still completes, execution green, lead intact

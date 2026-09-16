# M6 — Router: shadow mode, human handoff, gated rollout

Workflow: `workflows/05-router.json` → imports as **LeadFlow · 05 Router**.

```
Receive ─► Apply Gate ─► discard? ─► Mark Discarded ────────────────────┐
                            │no                                          ▼
                        auto path? ─yes─► has email? ─► Send Reply ─► Mark Auto-Sent ─► Finalize Row ─► Sheets ─► Restore ─► Return
                            │no              │no email     │gmail error                      ▲
                            ▼                ▼             ▼                                 │
                     Prep Review Card ◄──────┴─────────────┘                                 │
                            ▼                                                                │
                     Send Review Card (Telegram, 3 resume-URL buttons)                       │
                            ▼                                                                │
                     Wait for Decision (execution pauses) ─► Record Outcome ─────────────────┘
```

## Gate + kill switch

`Apply Gate` embeds an **exact mirror of `eval/gate.js`**, and "exact" is machine-enforced: `scripts/simulate-router.test.js` runs both against a 32-lead grid (discard × language × flags × confidence) and fails on any divergence. If you change gate policy, you change it in `eval/gate.js`, copy into the Router, and the parity test tells you if you botched the copy.

The kill switch (`AUTO_SEND_ENABLED`, default **false**) sits *outside* the gate: the gate decision is always computed and always logged — it just doesn't take effect until the switch flips. That's what makes shadow mode free: the log accumulates *"gate would have auto-sent this"* against *"human approved/edited/rejected it"* pairs from day one, with zero workflow changes at rollout time.

## The Wait-node round trip (the fiddly part)

The review card is **plain text with all markdown chars stripped** from interpolated content — including the pipeline's own enum values (`human_review`, `discount_promise`): one unbalanced `*` or `_` makes the Telegram API return 400, the card never sends, and the execution strands before the Wait node. The offline suite caught the template itself violating this.

Three inline URL buttons carry `{{ $execution.resumeUrl }}?outcome=approved|edited|rejected`. Tapping opens the browser for a second and resumes the paused execution with the outcome in the query. Missing/garbage outcome → `expired`.

Operational notes:
- Resume URLs only exist for **production executions** (active workflow, triggered by a real lead) — manual editor runs won't produce working buttons.
- Set **Limit Wait Time ≈ 48h** on the Wait node in the UI (the JSON shape for this option varies across n8n versions, so verify after import). Timeout resumes with no query → `expired` → lead logged, nothing lost.
- Gmail failure on the auto path routes to the review card (error output wiring), and the Sheets append is `onError: continue` with a `Restore Lead` node after it — logging and sending failures degrade, never kill.

## Shadow → threshold → rollout (the production narrative)

1. **Weeks 1–2, shadow:** `AUTO_SEND_ENABLED=false`. Work the review cards from your phone honestly — *approved* strictly means "I sent the draft without touching it".
2. **Analysis:** export the `shadow` tab as CSV → `node scripts/analyze-shadow.js shadow.csv`. It buckets by `send_confidence`, prints per-bucket and cumulative agreement, and recommends the lowest threshold where cumulative agreement ≥ 95% with ≥ 10 supporting leads. Flagged drafts are excluded from the math (the gate bars them from auto-send anyway). **"No threshold qualifies yet" is a legitimate output** — auto-send stays off, and that decision is as documentable as any threshold.
3. **Rollout:** set `AUTO_SEND_CONFIDENCE_THRESHOLD` to the recommendation, keep the switch off one more day as a sanity window, run `npm run eval -- --threshold <T>` (routing agreement re-scores against the new gate), then flip `AUTO_SEND_ENABLED=true`. Anything below threshold keeps flowing to review. Rollback = flip the env var.
4. **Document it:** commit `docs/threshold-decision.md` with the analyzer output pasted verbatim and the date the switch flipped. That file + the shadow sheet is the interview artifact.

## Shadow sheet columns

`ts, lead_id, channel, language, intent, urgency, qual_confidence, send_confidence, guardrail_flags, gate_decision, outcome, duration_ms` — one row per resolved lead, all three paths (`auto_sent`, `discarded`, and the human outcomes). Create the header row in the `shadow` tab before first run.

## Live acceptance checklist

- [ ] Pin a drafted lead → execution pauses at Wait, card arrives in Telegram with context + draft + 3 buttons
- [ ] Tap ✅ from a phone → execution resumes, `shadow` row appears with `outcome: approved`, routing `decided_by: human`
- [ ] Repeat for ✏️ and ❌
- [ ] Pin a discarded (spam) lead → no Telegram card, row logged with `outcome: discarded`
- [ ] With `AUTO_SEND_ENABLED=true` + a 0.95-confidence lead → reply lands in the inbox, row shows `outcome: auto_sent`
- [ ] Break the Gmail credential on the auto path → lead falls back to a review card instead of erroring

# Demo video script (3 minutes, screen recording + phone)

Record after go-live so the numbers on screen are real. OBS for screen, phone screen-record for the Telegram tap. No voice needed if you overlay captions — but a short voiceover in English is stronger for the portfolio.

| Time | Shot | Say/show |
|---|---|---|
| 0:00–0:15 | README hero: positioning line + numbers | "Multi-agent lead pipeline on n8n, processing real traffic for my Shopify store. Eval-tested, shadow-validated, zero silent failures." |
| 0:15–0:35 | n8n canvas: 01 Intake, zoom the HMAC chain | "Two channels. The webhook is HMAC-signed — unsigned requests get a 401 before anything is parsed." Run `webhook:test` in a terminal split → 202. |
| 0:35–1:05 | Send a real lead (email or signed webhook). Show the execution flow through 02 → 03 → 04 | "Qualifier classifies intent and language with a validate-repair loop; enrichment pulls the customer from Shopify GraphQL; the drafter writes a reply in the lead's language — and deterministic guardrails check it. Any flag forces confidence to zero." |
| 1:05–1:30 | **Phone**: Telegram card arrives → tap ✅ → back to screen: execution resumes, shadow row appears in Sheets | "Human review from my phone. The execution literally pauses mid-flight and resumes on the tap. Every decision is logged — this is the shadow-mode data." |
| 1:30–1:55 | Terminal: `npm run eval` (pre-recorded full run, or show the committed baseline report + confusion matrix) | "50-lead golden set gates every prompt change. Intent, urgency, language, routing agreement, guardrail rate — no green run, no merge." |
| 1:55–2:20 | Chaos: break the Shopify credential live, send a lead → green execution, `enrichment: null`; then `--malformed` → DLQ row + phone alert | "Failures degrade or dead-letter — never vanish. Every DLQ row is replayable with one command." Show `replay-dlq.js --row 1` → 202. |
| 2:20–2:45 | Threshold decision doc + `analyze-shadow.js` output; flip `AUTO_SEND_ENABLED`, show an auto-sent reply landing in an inbox | "Two weeks of shadow data picked the auto-send threshold — 95% agreement bar. Rollback is one env var." |
| 2:45–3:00 | npm page of `n8n-nodes-llm-guard` + the 91 demo loop | "The repair loop is published as a community node — dogfooded here first. Links in the README." |

Export 1080p, ≤3:10. Thumbnail: the n8n canvas of the router with the Telegram card beside it.

---

# Launch checklist (what's left is yours — everything here needs a live system)

**Built and verified in-repo (done):** all 10 workflows import-clean; 9 offline simulations (~150 checks) green; community node compiled + 15 unit tests green; eval/bench/replay/analyzer tooling green on synthetic data; all docs written.

**Your live runs (in order):**

- [ ] Import + wire per `docs/import-guide.md`; smoke sequence green (§8)
- [ ] Per-agent pin-test checklists (docs/qualifier.md, enrichment.md, drafter.md, router.md)
- [ ] `npm run eval` → commit first green report as **baseline**, link from README
- [ ] Chaos table, all 6 rows (docs/error-handling.md) → screenshots
- [ ] `npm run bench` full 500 → commit report, paste README line into the load story
- [ ] 2 weeks shadow mode → `analyze-shadow.js` → commit `docs/threshold-decision.md` → flip kill switch
- [ ] Fill README load-story placeholders with live N + agreement %
- [ ] Split `node/` to its own repo → GIF → `npm publish` → forum post (docs/community-node.md)
- [ ] Digest screenshot + LangFuse trace screenshot into README
- [ ] Record the demo video (script above), link in README
- [ ] Replace all `YOUR_GH_USERNAME` placeholders (`git grep YOUR_GH_USERNAME`)

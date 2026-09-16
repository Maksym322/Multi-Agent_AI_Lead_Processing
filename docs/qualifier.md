# M2 — Qualifier: design & acceptance

Workflow: `workflows/02-qualifier.json` → imports as **LeadFlow · 02 Qualifier**.

```
Receive Lead ─► Build Prompt ─► Call LLM ─► Validate Output ─► valid? ─► Merge ─► spam? ─► Mark Discard ─► sink
                    ▲                                            │ no                └─no─► Return Lead
                    └── Increment Attempt (feedback) ◄── retries left? ── exhausted ──► DLQ stub
```

## Why an explicit repair loop instead of n8n's auto-fixing output parser

Two reasons. First, the loop **is the M9 community node** (`n8n-nodes-llm-guard`) — building it as visible workflow logic means the extraction later is honest dogfooding, not a story. Second, n8n's auto-fix parser is a black box in the execution log; the explicit loop shows every repair attempt, its exact errors, and the corrected response as separate node executions — which is what you actually want when debugging prompt regressions.

The contract of the loop: validation errors are written to be **actionable by the model**, because the error text is injected into the repair prompt verbatim. `intent "buy" not in [purchase, support, wholesale, spam, other]` repairs itself; `validation failed` doesn't.

Budget: initial call + max 2 repairs = 3 LLM calls, then DLQ. HTTP-level failures (429/5xx/timeout) are a separate concern handled by node-level retry (×3, 3s wait) — those are transport problems, not output problems, and feeding an HTTP 500 back into a prompt would be nonsense.

## LLM call

Plain HTTP Request to `POST /v1/messages` with the predefined **Anthropic API** credential type. `temperature: 0` — the Qualifier is a classifier, and M5's golden-set eval needs reproducibility more than it needs creativity. Model pinned via `LLM_MODEL` env (defaults `claude-sonnet-4-6`), so a provider/model swap is a one-line env change followed by a mandatory eval run (M5 rule).

Structured output is enforced by prompt + validation loop rather than tool-calling, deliberately: the loop must handle arbitrary text output anyway (that's its job), and keeping the call primitive makes it provider-agnostic.

## Namespace exception (documented)

The Qualifier writes `qualification.*` **and** `message.language` — language detection is an LLM task and lives here, not at intake. It also writes `routing.*` in exactly one case: spam short-circuit (`decision: discard, decided_by: gate`), so anything downstream can check `routing.decision === null` to know the pipeline is still live. These are the only two cross-namespace writes in the system; both are listed in `docs/naming-conventions.md`.

## Offline gate

`npm run test:sim` runs `scripts/simulate-qualifier.test.js`: extracts the actual jsCode from the workflow JSON and drives the full repair loop against mocked LLM responses — 24 checks covering the validation matrix, fence/preamble tolerance, feedback injection, retry exhaustion (exactly 3 calls → DLQ), namespace discipline, spam short-circuit, and **ajv validation of merged output against the canonical schema**.

## Live acceptance checklist

Needs n8n + Anthropic credential. Pin a sample lead from `schema/samples/` onto **Receive Lead** and execute:

- [ ] uk lead (`01-fresh-intake-gmail.json`) → `intent: purchase`, `language: uk`, ends at Return Lead
- [ ] ru lead (body from `02-resolved-webhook.json`) → `language: ru`
- [ ] en wholesale lead (body from `03-degraded-enrichment.json`) → `intent: wholesale`
- [ ] obvious spam body ("SEO services, first page of Google, special offer") → ends at Spam Sink with `routing.decision: discard`
- [ ] execution log shows zero repair iterations on normal leads (if repairs are common on clean input, the prompt is broken — fix the prompt, don't lean on the loop)

## Cost note

~700 tokens in / ~120 out per lead at temperature 0 — fractions of a cent per lead on Sonnet; the repair loop at worst triples that for the rare malformed case. Not a budget line worth optimizing yet.

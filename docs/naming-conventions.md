# Naming conventions

Boring and consistent beats clever. These rules make the repo greppable and the n8n instance readable in a demo video.

## Repo layout

```
leadflow/
├── workflows/            # n8n workflow exports (JSON), numbered by pipeline order
│   ├── 00-error-handler.json
│   ├── 01-intake.json
│   ├── 02-qualifier.json
│   ├── 03-enrichment.json
│   ├── 04-drafter.json
│   ├── 05-router.json
│   ├── 06-metrics-digest.json
│   ├── 07-dlq-handoff.json   # shared DLQ implementation (called by 00/01/02/04)
│   └── templates/        # reusable node snippets (copy-paste into editor)
├── schema/
│   ├── lead.schema.json  # the contract; single source of truth
│   ├── validate.js       # ajv gate: npm run validate
│   └── samples/          # NN-description.json; *must-fail* = negative tests
├── eval/                 # M5: golden_set.jsonl, runner, reports/
├── node/                 # M9: n8n-nodes-llm-guard source
└── docs/
```

## Workflow files & n8n workflow names

- File: `NN-kebab-name.json`. Number = pipeline position; `00` reserved for the global error handler; `90+` for tooling workflows outside the pipeline (eval harness etc.).
- Workflow name inside n8n: `LeadFlow · NN Name` (e.g. `LeadFlow · 02 Qualifier`) — sorts correctly, screenshots well.
- One workflow file = one agent. Orchestrator calls agents via `Execute Sub-workflow` only.

## Node names inside workflows

- Rename every node — no `HTTP Request1` allowed in a committed export.
- Pattern: `Verb + Object` — `Verify HMAC`, `Normalize Lead`, `Lookup Shopify Customer`, `Score Intent`, `Gate Confidence`, `Log to DLQ`.
- Sticky notes: every workflow gets one top-left sticky with purpose, input contract, output contract.

## Lead schema namespaces

- Each agent writes ONLY to its namespace: Qualifier → `qualification.*`, Enrichment → `enrichment.*`, Drafter → `draft.*`, Router → `routing.*`.
- **Sanctioned exceptions (the only two):** Qualifier also writes `message.language` (detection is an LLM task) and writes `routing.*` solely for the spam short-circuit (`decision: discard, decided_by: gate`).
- Any agent may append to `pipeline.errors` and increment `pipeline.retries` — never overwrite them.
- Enum values: lowercase snake_case (`human_review`, `unverified_stock_claim`).

## Schema versioning

- `schema_version` is `MAJOR.MINOR` as a string.
- MINOR = additive (new optional field, new enum value). MAJOR = breaking (rename, removal, type change).
- Every bump: update `const` in schema, add a migration note in `docs/schema-changelog.md`, re-run `npm run validate`.

## Git

- Branches: `mN-short-desc` (e.g. `m1-intake`, `m5-eval-harness`).
- Commits: conventional-ish — `feat(m2): qualifier structured output`, `fix(m3): backoff on 429`, `docs(m0): credentials inventory`.
- A milestone is merged only when its acceptance criteria in the project plan pass.

## Google Sheets tabs (M7/M8)

- `metrics` — one row per execution.
- `dlq` — one row per dead-lettered lead (lead snapshot JSON, failed node, error, timestamp).
- `shadow` — one row per human review decision during shadow mode (used_as_is | edited | rejected).

# M9 — Community node: `n8n-nodes-llm-guard`

Source: `node/` (own repo when publishing — split it out, the package.json repository field expects that).

## Prior-art check (done BEFORE writing code, per plan — keep this record)

Searched npm + n8n community + docs, found:
1. **Native Structured Output Parser + Auto-Fixing Output Parser** — schema enforcement and LLM-assisted retry exist natively, but only as sub-nodes inside AI Agent / Basic LLM Chain; they throw on final failure, don't support `$ref`, and the retry is invisible in the execution log.
2. **`@iamfj/n8n-nodes-schema-validation`** (and similar validators) — JSON Schema validation with error-output routing, but no LLM-awareness (fences/preamble), no repair prompt, no loop contract.
3. **`n8n-nodes-advanced-output-parser`** — auto-fix retry, but again an AI-ecosystem sub-node.

**Scope adjusted to the gap:** a *regular* node for **HTTP-Request-based LLM flows** (plain Anthropic/OpenAI/local calls — how LeadFlow and countless real workflows are built). Three outputs — Valid / Repair / Failed — where Repair carries a ready-to-inject repair prompt and attempt counter; wiring Repair back to your own LLM node builds the retry loop declaratively. Credential-free, provider-agnostic, never throws, `$ref` supported (full ajv), every attempt a visible execution step. This differentiation table lives in the node README — leading with honest prior art is itself the signal.

## What's built and verified

- `nodes/LlmGuard/guard.ts` — pure core (extraction, ajv with actionable error formatting, repair-prompt builder, attempt state machine). **15 unit tests green** via `node:test`, run against the actual compiled `dist/`.
- `nodes/LlmGuard/LlmGuard.node.ts` — the n8n node: 3 outputs, options (max retries, attempt/output fields, salvage/strict extraction, custom repair instruction, passthrough). **Compiles clean against n8n-workflow.**
- Design detail worth defending: a broken *schema* is a config error and fails immediately with the compile message — config mistakes must never burn LLM calls in a repair loop.
- Dogfooding: `workflows/91-llm-guard-demo.json` (credential-free mock-LLM loop demo) + the hand-rolled originals in 02/04 whose stickies point at the node.

## Publish checklist (your machine)

1. Split `node/` into its own repo `n8n-nodes-llm-guard`; fill `YOUR_GH_USERNAME` / author email in package.json + README.
2. `npm i && npm test` → 15/15. Optionally add n8n's community-node linter (`eslint-plugin-n8n-nodes-base`) — the verified-badge path wants it.
3. Record the demo GIF: run workflow 91, capture the Repair→Valid loop in the log → `docs/demo.gif`.
4. `npm login` → `npm publish` (prepublishOnly runs the tests).
5. Install into your own n8n via Settings → Community Nodes → run workflow 91 for real → screenshot for both READMEs.
6. Forum post (below) in **Built with n8n**; link it from the LeadFlow README.

## Forum post draft

> **Title:** LLM Guard — JSON Schema validation + repair loop for HTTP-based LLM workflows
>
> If you call LLMs via HTTP Request nodes (Anthropic/OpenAI/local) rather than the AI Agent ecosystem, you've probably hand-rolled the same Code node three times: strip the markdown fences, JSON.parse, check the fields, and re-prompt the model when it disobeys.
>
> I extracted that pattern from a production lead-processing pipeline into `n8n-nodes-llm-guard`. It's a regular node with three outputs: **Valid** (parsed, ajv-validated data), **Repair** (a ready-to-inject repair prompt with the exact schema errors — wire it back to your LLM node and you have a visible retry loop), and **Failed** (retries exhausted → your DLQ). Errors are formatted for the *model*, not just for you: `/intent: value not in allowed set [purchase, support, spam]`.
>
> How it differs from the native Structured Output Parser + auto-fix: works outside AI chains, never throws (error output instead), supports `$ref`, and every repair attempt is a separate step in the execution log — which is what you want when debugging prompt regressions.
>
> npm: `n8n-nodes-llm-guard` · repo + credential-free demo workflow inside. Feedback very welcome — especially failure shapes from other providers.

## Verified-badge / hygiene notes

- Runtime deps are just `ajv` + `ajv-formats` (bundled); no credentials, no network calls from the node itself — good standing for cloud verification later.
- Keep `n8n-workflow` as peerDependency (already set); the devDependency pin is only for compiling.

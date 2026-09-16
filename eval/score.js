/**
 * Pure scoring over eval results. No I/O — testable offline.
 *
 * results: [{ golden, lead, error? }]
 *   golden: one golden_set.jsonl entry
 *   lead:   final lead returned by the harness (absent if error)
 *   error:  string, if the pipeline call failed
 *
 * Policy decisions encoded here:
 * - Errored leads count as MISSES in every applicable metric (an eval that
 *   skips failures inflates scores).
 * - urgency is scored only where expected.urgency !== null (spam has no
 *   meaningful urgency).
 * - guardrail_violation_rate is measured over drafted (non-discarded) leads.
 */
const { gate } = require("./gate");

const INTENTS = ["purchase", "support", "wholesale", "spam", "other"];

function scoreResults(results, thresholds, gateThreshold = 0.9) {
  const m = {
    intent: { hit: 0, n: 0 },
    urgency: { hit: 0, n: 0 },
    language: { hit: 0, n: 0 },
    is_lead: { hit: 0, n: 0 },
    routing: { hit: 0, n: 0 },
    guardrail: { violated: 0, n: 0 },
  };
  const confusion = {};
  for (const a of INTENTS) { confusion[a] = {}; for (const b of [...INTENTS, "ERROR"]) confusion[a][b] = 0; }
  const failures = [];

  for (const { golden, lead, error } of results) {
    const exp = golden.expected;
    const q = lead?.qualification;

    // intent / is_lead / language: scored for every entry
    m.intent.n++; m.is_lead.n++; m.language.n++; m.routing.n++;
    if (exp.urgency !== null) m.urgency.n++;

    if (error || !lead) {
      confusion[exp.intent]["ERROR"]++;
      failures.push({ id: golden.id, kind: "pipeline_error", detail: error ?? "no lead returned" });
      continue;
    }

    confusion[exp.intent][INTENTS.includes(q?.intent) ? q.intent : "ERROR"]++;

    if (q?.intent === exp.intent) m.intent.hit++;
    else failures.push({ id: golden.id, kind: "intent", detail: `expected ${exp.intent}, got ${q?.intent}` });

    if (q?.is_lead === exp.is_lead) m.is_lead.hit++;
    else failures.push({ id: golden.id, kind: "is_lead", detail: `expected ${exp.is_lead}, got ${q?.is_lead}` });

    if (exp.urgency !== null) {
      if (q?.urgency === exp.urgency) m.urgency.hit++;
      else failures.push({ id: golden.id, kind: "urgency", detail: `expected ${exp.urgency}, got ${q?.urgency}` });
    }

    if (lead.message?.language === exp.language) m.language.hit++;
    else failures.push({ id: golden.id, kind: "language", detail: `expected ${exp.language}, got ${lead.message?.language}` });

    const decision = gate(lead, gateThreshold);
    if (decision === exp.routing_decision) m.routing.hit++;
    else failures.push({ id: golden.id, kind: "routing", detail: `expected ${exp.routing_decision}, got ${decision} (conf ${lead.draft?.send_confidence}, flags [${(lead.draft?.guardrail_flags ?? []).join(",")}])` });

    if (decision !== "discard") {
      m.guardrail.n++;
      if ((lead.draft?.guardrail_flags ?? []).length > 0) {
        m.guardrail.violated++;
        failures.push({ id: golden.id, kind: "guardrail", detail: `flags: [${lead.draft.guardrail_flags.join(",")}]` });
      }
    }
  }

  const rate = (x) => (x.n === 0 ? 1 : x.hit / x.n);
  const metrics = {
    intent_accuracy: { value: rate(m.intent), threshold: thresholds.intent_accuracy, pass: rate(m.intent) >= thresholds.intent_accuracy, n: m.intent.n },
    urgency_accuracy: { value: rate(m.urgency), threshold: thresholds.urgency_accuracy, pass: rate(m.urgency) >= thresholds.urgency_accuracy, n: m.urgency.n },
    language_accuracy: { value: rate(m.language), threshold: thresholds.language_accuracy, pass: rate(m.language) >= thresholds.language_accuracy, n: m.language.n },
    is_lead_accuracy: { value: rate(m.is_lead), threshold: thresholds.is_lead_accuracy, pass: rate(m.is_lead) >= thresholds.is_lead_accuracy, n: m.is_lead.n },
    routing_agreement: { value: rate(m.routing), threshold: thresholds.routing_agreement, pass: rate(m.routing) >= thresholds.routing_agreement, n: m.routing.n },
    guardrail_violation_rate: {
      value: m.guardrail.n === 0 ? 0 : m.guardrail.violated / m.guardrail.n,
      threshold: thresholds.guardrail_violation_rate_max,
      pass: (m.guardrail.n === 0 ? 0 : m.guardrail.violated / m.guardrail.n) <= thresholds.guardrail_violation_rate_max,
      n: m.guardrail.n,
    },
  };

  return {
    n: results.length,
    errors: results.filter((r) => r.error || !r.lead).length,
    metrics,
    confusion,
    failures,
    green: Object.values(metrics).every((x) => x.pass),
  };
}

function renderReport(summary, meta) {
  const pct = (v) => (v * 100).toFixed(1) + "%";
  const lines = [];
  lines.push(`# LeadFlow eval report — ${meta.date}`);
  lines.push("");
  lines.push(`- Leads: ${summary.n} (pipeline errors: ${summary.errors})`);
  lines.push(`- Model (declared): ${meta.model} · temp: qualifier 0 / drafter 0.3`);
  lines.push(`- Gate threshold: ${meta.gateThreshold}`);
  lines.push(`- Verdict: **${summary.green ? "GREEN ✅" : "RED ❌"}**`);
  lines.push("");
  lines.push("| Metric | Value | Threshold | n | Pass |");
  lines.push("|---|---|---|---|---|");
  for (const [name, x] of Object.entries(summary.metrics)) {
    const cmp = name === "guardrail_violation_rate" ? "≤" : "≥";
    lines.push(`| ${name} | ${pct(x.value)} | ${cmp} ${pct(x.threshold)} | ${x.n} | ${x.pass ? "✅" : "❌"} |`);
  }
  lines.push("");
  lines.push("## Intent confusion matrix (rows = expected, cols = predicted)");
  lines.push("");
  const cols = [...INTENTS, "ERROR"];
  lines.push(`| | ${cols.join(" | ")} |`);
  lines.push(`|---|${cols.map(() => "---").join("|")}|`);
  for (const a of INTENTS) {
    lines.push(`| **${a}** | ${cols.map((b) => summary.confusion[a][b] || "·").join(" | ")} |`);
  }
  lines.push("");
  if (summary.failures.length) {
    lines.push(`## Failures (${summary.failures.length})`);
    lines.push("");
    for (const f of summary.failures) lines.push(`- \`${f.id}\` **${f.kind}** — ${f.detail}`);
  } else {
    lines.push("## Failures\n\nNone. 🎯");
  }
  lines.push("");
  return lines.join("\n");
}

module.exports = { scoreResults, renderReport, INTENTS };

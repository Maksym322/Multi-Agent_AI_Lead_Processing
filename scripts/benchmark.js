#!/usr/bin/env node
/**
 * M8 load benchmark: replays N synthetic leads (deterministic, seed 42)
 * through the eval harness (02 Qualifier -> 04 Drafter, fixture enrichment)
 * and reports throughput, latency percentiles, auto-resolve %, and errors.
 *
 * Scope note (honest): this measures the LLM pipeline, not Shopify or the
 * Telegram handoff — same boundary as the eval, on purpose. The router gate
 * is applied locally via eval/gate.js at the configured threshold.
 *
 * Usage:
 *   npm run bench                    # 500 leads (~2×500 LLM calls, budget $1–2)
 *   npm run bench:smoke              # 20 leads
 *   node scripts/benchmark.js --limit 100 --concurrency 3 --threshold 0.9
 *
 * Writes eval/reports/benchmark-<date>.md + benchmark-latest.json.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { generate } = require("./generate-synthetic-leads");
const { gate } = require("../eval/gate");

// --- pure helpers (unit-tested offline) ---
function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  return sortedAsc[Math.max(0, Math.ceil(p * sortedAsc.length) - 1)];
}

function summarize(results, threshold) {
  const ok = results.filter((r) => r.lead && !r.error);
  const errors = results.length - ok.length;
  const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
  const decisions = ok.map((r) => gate(r.lead, threshold));
  const count = (d) => decisions.filter((x) => x === d).length;
  const discarded = count("discard");
  const auto = count("auto_send");
  const nonDiscard = ok.length - discarded;
  const flagged = ok.filter((r) => (r.lead.draft?.guardrail_flags ?? []).length > 0 && gate(r.lead, threshold) !== "discard").length;
  return {
    n: results.length,
    errors,
    discarded,
    auto_send: auto,
    human_review: count("human_review"),
    auto_resolve_pct: nonDiscard ? +((auto / nonDiscard) * 100).toFixed(1) : 0,
    guardrail_violation_pct: nonDiscard ? +((flagged / nonDiscard) * 100).toFixed(1) : 0,
    latency_ms: { avg: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0, p50: percentile(lat, 0.5), p95: percentile(lat, 0.95), max: lat.length ? lat[lat.length - 1] : 0 },
    threshold,
  };
}

function buildReadmeLine(s, wallSecs) {
  return `Replay+synthetic benchmark: ${s.n} leads, ${s.auto_resolve_pct}% auto-resolved at ≥${s.threshold} confidence, p95 latency ${(s.latency_ms.p95 / 1000).toFixed(1)}s, ${s.errors} silent failures, ${(s.n / (wallSecs / 60)).toFixed(1)} leads/min sustained.`;
}

module.exports = { percentile, summarize, buildReadmeLine };
if (require.main !== module) return;

// --- tiny .env loader ---
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i !== -1 && argv[i + 1] ? argv[i + 1] : dflt; };
const limit = parseInt(opt("--limit", "500"), 10);
const concurrency = Math.max(1, parseInt(opt("--concurrency", "3"), 10));
const threshold = parseFloat(opt("--threshold", process.env.AUTO_SEND_CONFIDENCE_THRESHOLD || "0.9"));
const seed = parseInt(opt("--seed", "42"), 10);

const secret = process.env.WEBHOOK_HMAC_SECRET;
if (!secret) { console.error("WEBHOOK_HMAC_SECRET not set (.env)"); process.exit(1); }
const base = (process.env.N8N_BASE_URL || "http://localhost:5678").replace(/\/$/, "");
const url = `${base}/webhook/leadflow-eval`;

const leads = generate(500, seed).slice(0, limit);

async function runOne(g) {
  const { _intended, ...payload } = { golden_id: g.id, channel: g.channel, contact: g.contact, message: g.message, enrichment: g.enrichment ?? { is_customer: false, orders_count: 0, ltv: 0, last_order_at: null, tags: [] }, _intended: g._intended };
  const body = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
  const t0 = Date.now();
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-leadflow-signature": `sha256=${sig}` }, body });
    const text = await res.text();
    const ms = Date.now() - t0;
    if (!res.ok) return { id: g.id, ms, error: `HTTP ${res.status}` };
    try { return { id: g.id, ms, lead: JSON.parse(text) }; }
    catch { return { id: g.id, ms, error: "non-JSON response" }; }
  } catch (e) {
    return { id: g.id, ms: Date.now() - t0, error: e.message };
  }
}

(async () => {
  console.log(`benchmark: ${leads.length} synthetic leads (seed ${seed}) -> ${url}`);
  console.log(`concurrency ${concurrency} · gate threshold ${threshold}\n`);
  const t0 = Date.now();
  const results = new Array(leads.length);
  let next = 0;
  async function worker() {
    while (next < leads.length) {
      const i = next++;
      results[i] = await runOne(leads[i]);
      if ((i + 1) % 10 === 0 || i === leads.length - 1) process.stdout.write(`\r  ${i + 1}/${leads.length} done   `);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const wallSecs = (Date.now() - t0) / 1000;
  process.stdout.write("\n\n");

  const s = summarize(results, threshold);
  const line = buildReadmeLine(s, wallSecs);
  const date = new Date().toISOString().slice(0, 10);

  const report = [
    `# LeadFlow benchmark — ${date}`,
    ``,
    `> ${line}`,
    ``,
    `- Synthetic set: ${leads.length} leads, seed ${seed} (deterministic — regenerate with \`npm run bench:gen\`)`,
    `- Scope: 02 Qualifier -> 04 Drafter via eval harness, fixture enrichment; gate applied locally at ${threshold}`,
    `- Model (declared): ${process.env.LLM_MODEL || "claude-sonnet-4-6"}`,
    ``,
    `| Metric | Value |`,
    `|---|---|`,
    `| Total / errors | ${s.n} / ${s.errors} |`,
    `| Discarded (spam) | ${s.discarded} |`,
    `| Auto-send @ ≥${threshold} | ${s.auto_send} (${s.auto_resolve_pct}% of non-spam) |`,
    `| Human review | ${s.human_review} |`,
    `| Guardrail violation rate | ${s.guardrail_violation_pct}% |`,
    `| Latency avg / p50 / p95 / max | ${(s.latency_ms.avg / 1000).toFixed(1)}s / ${(s.latency_ms.p50 / 1000).toFixed(1)}s / ${(s.latency_ms.p95 / 1000).toFixed(1)}s / ${(s.latency_ms.max / 1000).toFixed(1)}s |`,
    `| Wall time / throughput | ${wallSecs.toFixed(0)}s / ${(s.n / (wallSecs / 60)).toFixed(1)} leads/min |`,
    ``,
  ].join("\n");

  const dir = path.join(__dirname, "..", "eval", "reports");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `benchmark-${date}.md`), report);
  fs.writeFileSync(path.join(dir, "benchmark-latest.json"), JSON.stringify({ date, wallSecs, summary: s }, null, 2));

  console.log(report);
  console.log(`\nREADME line:\n${line}`);
  process.exit(s.errors === 0 ? 0 : 1);
})();

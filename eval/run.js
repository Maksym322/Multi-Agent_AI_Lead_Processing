#!/usr/bin/env node
/**
 * M5 eval runner: replays the golden set through the n8n eval harness
 * (workflows/90-eval-harness.json) and scores the results.
 *
 * Usage:
 *   npm run eval                    # full 50-lead run
 *   npm run eval:smoke              # first 5 leads only
 *   node eval/run.js --limit 10
 *   node eval/run.js --dry          # validate golden set, no HTTP
 *   node eval/run.js --threshold 0.85   # score routing at a different gate
 *
 * Exit code 0 = all metrics green, 1 = any metric red or pipeline errors.
 * RULE: no prompt change merges without a green run of this script.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { scoreResults, renderReport } = require("./score");

// --- tiny .env loader ---
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

// --- args ---
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : dflt;
};
const limit = parseInt(opt("--limit", "0"), 10);
const dry = flag("--dry");
const gateThreshold = parseFloat(opt("--threshold", process.env.AUTO_SEND_CONFIDENCE_THRESHOLD || "0.9"));

// --- load + validate golden set ---
const goldenPath = path.join(__dirname, "golden_set.jsonl");
const lines = fs.readFileSync(goldenPath, "utf8").split("\n").filter((l) => l.trim());
let golden = lines.map((l, i) => {
  try { return JSON.parse(l); }
  catch (e) { console.error(`golden_set.jsonl line ${i + 1}: invalid JSON — ${e.message}`); process.exit(1); }
});
const ids = new Set();
for (const g of golden) {
  if (ids.has(g.id)) { console.error(`duplicate golden id: ${g.id}`); process.exit(1); }
  ids.add(g.id);
}
console.log(`golden set: ${golden.length} leads`);
if (limit > 0) golden = golden.slice(0, limit);
if (dry) { console.log("--dry: golden set parses clean, no HTTP performed"); process.exit(0); }

// --- HTTP setup ---
const secret = process.env.WEBHOOK_HMAC_SECRET;
if (!secret) { console.error("WEBHOOK_HMAC_SECRET not set (.env)"); process.exit(1); }
const base = (process.env.N8N_BASE_URL || "http://localhost:5678").replace(/\/$/, "");
const url = `${base}/webhook/leadflow-eval`;

async function runOne(g) {
  const payload = {
    golden_id: g.id,
    channel: g.channel,
    contact: g.contact,
    message: g.message,
    enrichment: g.enrichment ?? { is_customer: false, orders_count: 0, ltv: 0, last_order_at: null, tags: [] },
  };
  const body = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-leadflow-signature": `sha256=${sig}` },
      body,
    });
    const text = await res.text();
    if (!res.ok) return { golden: g, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    let lead;
    try { lead = JSON.parse(text); } catch { return { golden: g, error: `non-JSON response: ${text.slice(0, 200)}` }; }
    return { golden: g, lead };
  } catch (e) {
    return { golden: g, error: e.message };
  }
}

// --- pool of 2, small stagger (be kind to the LLM rate limits) ---
async function runAll() {
  const results = new Array(golden.length);
  let next = 0;
  async function worker() {
    while (next < golden.length) {
      const i = next++;
      process.stdout.write(`\r  running ${i + 1}/${golden.length} (${golden[i].id})   `);
      results[i] = await runOne(golden[i]);
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  await Promise.all([worker(), worker()]);
  process.stdout.write("\n");
  return results;
}

(async () => {
  console.log(`POST ${url} · gate threshold ${gateThreshold}`);
  const t0 = Date.now();
  const results = await runAll();
  const secs = ((Date.now() - t0) / 1000).toFixed(0);

  const thresholds = JSON.parse(fs.readFileSync(path.join(__dirname, "thresholds.json"), "utf8"));
  const summary = scoreResults(results, thresholds, gateThreshold);

  const date = new Date().toISOString().slice(0, 10);
  const meta = { date, model: process.env.LLM_MODEL || "claude-sonnet-4-6", gateThreshold };
  const report = renderReport(summary, meta) + `\n_Run time: ${secs}s over ${results.length} leads._\n`;

  const reportsDir = path.join(__dirname, "reports");
  fs.mkdirSync(reportsDir, { recursive: true });
  const reportPath = path.join(reportsDir, `${date}-report.md`);
  fs.writeFileSync(reportPath, report);
  fs.writeFileSync(path.join(reportsDir, "latest.json"), JSON.stringify({ meta, summary }, null, 2));

  console.log("");
  for (const [name, x] of Object.entries(summary.metrics)) {
    const cmp = name === "guardrail_violation_rate" ? "<=" : ">=";
    console.log(`  ${x.pass ? "PASS" : "FAIL"}  ${name}: ${(x.value * 100).toFixed(1)}% (${cmp} ${(x.threshold * 100).toFixed(0)}%, n=${x.n})`);
  }
  console.log(`\n  pipeline errors: ${summary.errors}`);
  console.log(`  report: ${path.relative(process.cwd(), reportPath)}`);
  console.log(`\nEVAL: ${summary.green && summary.errors === 0 ? "GREEN" : "RED"}`);
  process.exit(summary.green && summary.errors === 0 ? 0 : 1);
})();

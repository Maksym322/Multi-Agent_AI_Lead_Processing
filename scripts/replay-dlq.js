#!/usr/bin/env node
/**
 * DLQ replay: takes a row from the exported `dlq` tab and re-injects the
 * lead through the normal intake webhook (fresh lead_id, full pipeline —
 * traceable to the original via raw_ref in the snapshot).
 *
 * Usage:
 *   node scripts/replay-dlq.js dlq.csv --list
 *   node scripts/replay-dlq.js dlq.csv --row 3          # 1-based data row
 *   node scripts/replay-dlq.js dlq.csv --lead-id <id>
 *
 * Rows without a snapshot (payload rejected before lead creation) can't be
 * auto-replayed — the script prints the stored raw sample and says so.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// minimal CSV parser (quoted fields, embedded commas/newlines)
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQ = false;
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); if (row.some((f) => f !== "")) rows.push(row); }
  return rows;
}

function buildReplayPayload(snapshotJson) {
  const lead = JSON.parse(snapshotJson);
  if (!lead?.message?.body) throw new Error("snapshot has no message.body — not replayable");
  return {
    email: lead.contact?.email ?? "",
    name: lead.contact?.name ?? "",
    subject: lead.message?.subject ?? "",
    body: lead.message.body,
  };
}

module.exports = { parseCsv, buildReplayPayload };
if (require.main !== module) return;

// --- tiny .env loader ---
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const opt = (name) => { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : null; };
if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/replay-dlq.js dlq.csv [--list | --row N | --lead-id X]");
  process.exit(1);
}

const rows = parseCsv(fs.readFileSync(file, "utf8"));
const header = rows[0].map((h) => h.trim().toLowerCase());
const col = (n) => header.indexOf(n);
const data = rows.slice(1);

if (args.includes("--list")) {
  console.log(`# | ts | lead_id | agent | reason | replayable`);
  data.forEach((r, i) => console.log(`${i + 1} | ${r[col("ts")]} | ${r[col("lead_id")]} | ${r[col("agent")]} | ${r[col("reason")]} | ${r[col("replayable")]}`));
  process.exit(0);
}

let idx = -1;
if (opt("--row")) idx = parseInt(opt("--row"), 10) - 1;
else if (opt("--lead-id")) idx = data.findIndex((r) => r[col("lead_id")] === opt("--lead-id"));
if (idx < 0 || idx >= data.length) { console.error("row not found — try --list"); process.exit(1); }

const row = data[idx];
const snapshot = row[col("snapshot")];
console.log(`replaying: lead_id=${row[col("lead_id")]} agent=${row[col("agent")]} reason=${row[col("reason")]}`);

if (!snapshot || snapshot.includes("…TRUNCATED")) {
  console.error(snapshot ? "snapshot was TRUNCATED — replay manually from the stored fields" : "no snapshot on this row (rejected before lead creation).");
  if (col("error") !== -1) console.error(`stored error/context:\n${row[col("error")]}`);
  console.error("Manual replay: fix the original payload and re-send via scripts/send-test-webhook.js semantics.");
  process.exit(1);
}

let payload;
try { payload = buildReplayPayload(snapshot); }
catch (e) { console.error(e.message); process.exit(1); }

const secret = process.env.WEBHOOK_HMAC_SECRET;
if (!secret) { console.error("WEBHOOK_HMAC_SECRET not set"); process.exit(1); }
const base = (process.env.N8N_BASE_URL || "http://localhost:5678").replace(/\/$/, "");
const body = JSON.stringify(payload);
const sig = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");

(async () => {
  const res = await fetch(`${base}/webhook/leadflow-intake`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-leadflow-signature": `sha256=${sig}` },
    body,
  });
  console.log(`-> HTTP ${res.status} ${await res.text()}`);
  console.log(res.status === 202 ? "REPLAY: ACCEPTED (fresh lead_id, watch the pipeline)" : "REPLAY: FAILED");
  process.exit(res.status === 202 ? 0 : 1);
})();

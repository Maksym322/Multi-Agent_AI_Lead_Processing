#!/usr/bin/env node
/**
 * Shadow-mode analysis: reads the `shadow` tab exported as CSV and
 * recommends the auto-send confidence threshold.
 *
 * Usage: node scripts/analyze-shadow.js path/to/shadow.csv [--agreement 0.95] [--support 10]
 *
 * Method: bucket human-reviewed leads by send_confidence (width 0.05);
 * agreement = approved / (approved + edited + rejected) per bucket.
 * Recommended threshold = the LOWEST bucket floor such that the cumulative
 * agreement of that bucket and everything above it stays >= target with
 * enough supporting samples. Everything below stays human-reviewed.
 *
 * Expected columns (header row): ts, lead_id, channel, language, intent,
 * urgency, qual_confidence, send_confidence, guardrail_flags, gate_decision,
 * outcome, duration_ms
 */
const fs = require("fs");

function parseCsv(text) {
  // minimal CSV parser: handles quoted fields with commas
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

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? parseFloat(args[i + 1]) : dflt;
};
const targetAgreement = opt("--agreement", 0.95);
const minSupport = opt("--support", 10);

if (!file || !fs.existsSync(file)) {
  console.error("Usage: node scripts/analyze-shadow.js shadow.csv [--agreement 0.95] [--support 10]");
  process.exit(1);
}

const rows = parseCsv(fs.readFileSync(file, "utf8"));
const header = rows[0].map((h) => h.trim().toLowerCase());
const col = (name) => header.indexOf(name);
const iConf = col("send_confidence"), iOutcome = col("outcome"), iFlags = col("guardrail_flags");
if (iConf === -1 || iOutcome === -1) {
  console.error(`missing required columns; found: ${header.join(", ")}`);
  process.exit(1);
}

const HUMAN = ["approved", "edited", "rejected"];
const reviewed = rows.slice(1)
  .map((r) => ({ conf: parseFloat(r[iConf]), outcome: (r[iOutcome] || "").toLowerCase(), flags: iFlags !== -1 ? (r[iFlags] || "") : "" }))
  .filter((r) => HUMAN.includes(r.outcome) && !Number.isNaN(r.conf))
  // flagged drafts can never auto-send (gate rule) — exclude from threshold math
  .filter((r) => r.flags === "");

if (!reviewed.length) {
  console.error("no human-reviewed, unflagged rows found — is this the shadow tab export?");
  process.exit(1);
}

// buckets [0.50,0.55) ... [0.95,1.00]
const floors = [];
for (let f = 0.5; f < 0.999; f += 0.05) floors.push(Math.round(f * 100) / 100);

console.log(`shadow rows analyzed: ${reviewed.length} (human-reviewed, unflagged)`);
console.log(`target agreement >= ${(targetAgreement * 100).toFixed(0)}%, min support ${minSupport}\n`);
console.log("bucket        n   approved  edited  rejected  agreement   cumulative>=floor");
console.log("-".repeat(78));

const cum = (floor) => {
  const set = reviewed.filter((r) => r.conf >= floor);
  const a = set.filter((r) => r.outcome === "approved").length;
  return { n: set.length, agr: set.length ? a / set.length : 0 };
};

for (const f of floors) {
  const hi = Math.round((f + 0.05) * 100) / 100;
  const inB = reviewed.filter((r) => r.conf >= f && (f === 0.95 ? r.conf <= 1 : r.conf < hi));
  const cnt = (o) => inB.filter((r) => r.outcome === o).length;
  const agr = inB.length ? cnt("approved") / inB.length : 0;
  const c = cum(f);
  console.log(
    `[${f.toFixed(2)},${f === 0.95 ? "1.00]" : hi.toFixed(2) + ")"}  ${String(inB.length).padStart(4)}  ${String(cnt("approved")).padStart(8)}  ${String(cnt("edited")).padStart(6)}  ${String(cnt("rejected")).padStart(8)}  ${inB.length ? (agr * 100).toFixed(1).padStart(8) + "%" : "       —"}  ${(c.agr * 100).toFixed(1)}% (n=${c.n})`
  );
}

let recommendation = null;
for (const f of floors) {
  const c = cum(f);
  if (c.n >= minSupport && c.agr >= targetAgreement) { recommendation = { floor: f, ...c }; break; }
}

console.log("");
if (recommendation) {
  console.log(`RECOMMENDATION: AUTO_SEND_CONFIDENCE_THRESHOLD=${recommendation.floor.toFixed(2)}`);
  console.log(`  cumulative agreement at >= ${recommendation.floor.toFixed(2)}: ${(recommendation.agr * 100).toFixed(1)}% over ${recommendation.n} leads`);
  console.log(`  next steps: set the env var, KEEP AUTO_SEND_ENABLED=false one more day as a sanity window,`);
  console.log(`  re-run npm run eval -- --threshold ${recommendation.floor.toFixed(2)}, then flip the kill switch.`);
} else {
  console.log("NO THRESHOLD QUALIFIES yet — either agreement is too low or support too thin.");
  console.log("Keep collecting shadow data; auto-send stays off. That is a valid, documented outcome.");
}

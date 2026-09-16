#!/usr/bin/env node
/**
 * M1 acceptance tester: sends a signed lead to the intake webhook.
 *
 * Modes:
 *   node scripts/send-test-webhook.js              # valid signed lead -> expect 202
 *   node scripts/send-test-webhook.js --tamper     # broken signature  -> expect 401
 *   node scripts/send-test-webhook.js --unsigned   # no signature      -> expect 401
 *   node scripts/send-test-webhook.js --malformed  # signed garbage    -> expect 400 (+ DLQ path)
 *   node scripts/send-test-webhook.js --oversize   # signed, too big   -> expect 400
 *   node scripts/send-test-webhook.js --test       # hit /webhook-test/ (n8n editor "Listen" mode)
 *
 * Reads WEBHOOK_HMAC_SECRET, N8N_BASE_URL, WEBHOOK_MAX_PAYLOAD_KB from .env.
 * Requires Node 18+ (global fetch).
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// --- tiny .env loader (no dotenv dependency) ---
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

const args = new Set(process.argv.slice(2));
const secret = process.env.WEBHOOK_HMAC_SECRET;
if (!secret) {
  console.error("WEBHOOK_HMAC_SECRET is not set (create .env from .env.example)");
  process.exit(1);
}

const base = (process.env.N8N_BASE_URL || "http://localhost:5678").replace(/\/$/, "");
const hook = args.has("--test") ? "webhook-test" : "webhook";
const url = `${base}/${hook}/leadflow-intake`;

// --- build payload per mode ---
let body;
let expected;
if (args.has("--malformed")) {
  body = '{"email": "broken@example.com", "body": '; // truncated JSON
  expected = 400;
} else if (args.has("--oversize")) {
  const kb = parseInt(process.env.WEBHOOK_MAX_PAYLOAD_KB || "64", 10);
  body = JSON.stringify({ email: "big@example.com", body: "x".repeat((kb + 8) * 1024) });
  expected = 400;
} else {
  body = JSON.stringify({
    email: "test.lead@example.com",
    name: "Test Lead",
    subject: "Наявність Jordan 4",
    body: "Добрий день! Чи є Jordan 4 Thunder у 43 розмірі? Скільки доставка до Львова?",
  });
  expected = args.has("--tamper") || args.has("--unsigned") ? 401 : 202;
}

// --- sign ---
let signature = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
if (args.has("--tamper")) {
  signature = signature.slice(0, -4) + (signature.endsWith("0000") ? "1111" : "0000");
}

const headers = { "content-type": "application/json" };
if (!args.has("--unsigned")) headers["x-leadflow-signature"] = `sha256=${signature}`;

// --- send ---
(async () => {
  console.log(`POST ${url}`);
  console.log(`mode: ${[...args].join(" ") || "valid"} | expecting HTTP ${expected}`);
  try {
    const res = await fetch(url, { method: "POST", headers, body });
    const text = await res.text();
    const ok = res.status === expected;
    console.log(`-> HTTP ${res.status} ${text}`);
    console.log(ok ? "RESULT: PASS" : `RESULT: FAIL (expected ${expected})`);
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.error(`Request failed: ${e.message}`);
    console.error("Is n8n running and the workflow ACTIVE? (test mode: use --test after clicking 'Listen for test event')");
    process.exit(1);
  }
})();

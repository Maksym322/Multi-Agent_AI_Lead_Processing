// Offline acceptance simulation for M4. Extracts jsCode from 04-drafter.json
// and drives the repair loop + deterministic guardrails + LangFuse event
// builder against mocked LLM responses, with ajv validation of merged leads.
const fs = require("fs");
const path = require("path");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const root = path.join(__dirname, "..");
const wf = JSON.parse(fs.readFileSync(path.join(root, "workflows", "04-drafter.json"), "utf8"));

// --- structural check ---
const nodeNames = new Set(wf.nodes.map((n) => n.name));
let structOk = true;
for (const [from, conns] of Object.entries(wf.connections)) {
  if (!nodeNames.has(from)) { console.error(`BAD SOURCE: ${from}`); structOk = false; }
  for (const branch of conns.main) for (const c of branch || []) {
    if (!nodeNames.has(c.node)) { console.error(`BAD TARGET: ${from} -> ${c.node}`); structOk = false; }
  }
}
console.log(structOk ? "connections: all node refs valid" : "connections: BROKEN");

const code = (name) => wf.nodes.find((n) => n.name === name).parameters.jsCode;
const buildCode = code("Build Draft Prompt");
const validateCode = code("Validate Draft Output");
const guardCode = code("Guardrail Check");
const mergeCode = code("Merge Draft");
const incrementCode = code("Increment Attempt");
const lfCode = code("Prepare LangFuse Event");
const restoreCode = code("Restore Lead");

const ENV = { DRAFT_MAX_CHARS: "800", VIP_LTV_THRESHOLD: "10000", LLM_MODEL: "claude-sonnet-4-6" };
function runNode(jsCode, json, refs = {}) {
  const sandbox = { $json: json, $env: ENV, $: (name) => ({ first: () => ({ json: refs[name] }) }) };
  return new Function(...Object.keys(sandbox), jsCode)(...Object.values(sandbox))[0].json;
}

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = JSON.parse(fs.readFileSync(path.join(root, "schema", "lead.schema.json"), "utf8"));
const validate = ajv.compile(schema);

// post-M3 lead: qualified + enriched (VIP returning customer)
const vipLead = JSON.parse(fs.readFileSync(path.join(root, "schema", "samples", "01-fresh-intake-gmail.json"), "utf8"));
vipLead.message.language = "uk";
vipLead.qualification = { is_lead: true, intent: "purchase", urgency: "med", product_interest: ["Jordan 4 Thunder EU43"], confidence: 0.92 };
vipLead.enrichment = { is_customer: true, orders_count: 3, ltv: 12450, last_order_at: "2026-05-18T14:33:00Z", tags: ["vip"] };

const newLead = JSON.parse(JSON.stringify(vipLead));
newLead.enrichment = { is_customer: false, orders_count: 0, ltv: 0, last_order_at: null, tags: [] };

const degradedLead = JSON.parse(JSON.stringify(vipLead));
degradedLead.enrichment = null;

const llmResp = (obj, usage = { input_tokens: 700, output_tokens: 120 }) => ({ content: [{ type: "text", text: JSON.stringify(obj) }], usage });

let pass = true;
const check = (name, cond, extra = "") => {
  if (!cond) pass = false;
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
};

// helper: run build -> validate -> guard -> merge with a given reply
function draftThrough(lead, reply, conf = 0.9) {
  const built = runNode(buildCode, lead);
  const val = runNode(validateCode, llmResp({ reply_text: reply, send_confidence: conf }), { "Build Draft Prompt": built });
  const guarded = runNode(guardCode, val);
  return { built, val, merged: runNode(mergeCode, guarded), flags: guarded._flags };
}

// --- 1. clean uk draft: no flags, confidence preserved ---
const CLEAN_UK = "Доброго дня, Іване! Дякуємо за звернення щодо Jordan 4 Thunder у 43 розмірі. Перевіримо наявність і зарезервуємо пару за вами — підтвердіть, будь ласка, що розмір EU 43 вам підходить.";
let r = draftThrough(vipLead, CLEAN_UK);
check("clean uk draft -> zero flags, confidence kept", r.flags.length === 0 && r.merged.draft.send_confidence === 0.9, r.flags.join());
check("merged lead schema-valid (ajv)", validate(r.merged), JSON.stringify(validate.errors?.slice(0, 2) ?? []));
check("namespaces untouched (qualification, enrichment)", JSON.stringify(r.merged.qualification) === JSON.stringify(vipLead.qualification) && JSON.stringify(r.merged.enrichment) === JSON.stringify(vipLead.enrichment));

// --- 2. guardrail matrix ---
const cases = [
  ["discount uk", "Пропонуємо знижку 10% на цю пару!", ["discount_promise"]],
  ["promo code en (expected uk -> also mismatch)", "Use promo code SNEAK10 at checkout for a special offer.", ["discount_promise", "language_mismatch"]],
  ["stock claim uk", "Так, Jordan 4 є в наявності у 43 розмірі.", ["unverified_stock_claim"]],
  ["negated stock uk -> clean", "Не можу підтвердити, чи є в наявності саме зараз, але перевіримо й повідомимо вас.", []],
  ["delivery promise uk", "Доставимо завтра Новою Поштою до Львова.", ["unverified_delivery_claim"]],
  ["delivery without time -> clean", "Відправимо одразу після підтвердження замовлення.", []],
  ["ru reply to uk lead", "Здравствуйте! Эта модель очень популярна, уточним размеры и вернемся к вам.", ["language_mismatch"]],
  ["english reply to uk lead", "Hello! Thanks for reaching out about the Jordan 4, we will check and get back to you.", ["language_mismatch"]],
  ["shouty tone", "ТАК!!! ЦЕ НАЙКРАЩА МОДЕЛЬ!!!! НАПИШІТЬ НАМ!!!", ["off_brand_tone"]],
];
for (const [name, reply, expected] of cases) {
  const out = draftThrough(vipLead, reply);
  const got = [...out.flags].sort().join();
  const want = [...expected].sort().join();
  check(`guardrail: ${name}`, got === want, `got [${got}] want [${want}]`);
  if (expected.length) check(`   ...forces send_confidence 0`, out.merged.draft.send_confidence === 0);
}

// --- 3. length cap + en lead cyrillic mismatch ---
r = draftThrough(vipLead, "Дякуємо! " + "дуже довгий текст ".repeat(60));
check("guardrail: length_exceeded", r.flags.includes("length_exceeded"));
const enLead = JSON.parse(JSON.stringify(newLead));
enLead.message.language = "en";
r = draftThrough(enLead, "Доброго дня! Дякуємо за звернення.");
check("guardrail: cyrillic reply to en lead", r.flags.includes("language_mismatch"));

// --- 3b. ru-lead symmetric branch ---
const ruLead = JSON.parse(JSON.stringify(newLead));
ruLead.message.language = "ru";
r = draftThrough(ruLead, "Здравствуйте! Уточним размеры и вернемся к вам в ближайшее время.");
check("guardrail: ru reply to ru lead -> clean", r.flags.length === 0, r.flags.join());
r = draftThrough(ruLead, "Доброго дня! Дякуємо за звернення, перевіримо розміри і повернемось до вас.");
check("guardrail: uk reply to ru lead -> mismatch", r.flags.includes("language_mismatch"), r.flags.join());

// --- 4. multiple flags accumulate ---
r = draftThrough(vipLead, "Скидка 15%! Есть в наличии, доставим завтра!");
check("stacked violations all flagged", ["discount_promise", "unverified_stock_claim", "unverified_delivery_claim", "language_mismatch"].every((f) => r.flags.includes(f)), r.flags.join());
check("stacked violations lead still schema-valid", validate(r.merged));

// --- 5. VIP vs standard vs degraded prompt ---
const vipBuilt = runNode(buildCode, vipLead);
const stdBuilt = runNode(buildCode, newLead);
const degBuilt = runNode(buildCode, degradedLead);
check("VIP prompt contains VIP block", vipBuilt._system.includes("VIP CUSTOMER") && vipBuilt._is_vip === true);
check("standard prompt has no VIP block", !stdBuilt._system.includes("VIP CUSTOMER") && stdBuilt._is_vip === false);
check("VIP context includes ltv + tags", vipBuilt._user.includes("12450") && vipBuilt._user.includes("vip"));
check("degraded enrichment -> 'do not reference history' instruction", degBuilt._user.includes("UNAVAILABLE") && degBuilt._user.includes("Do NOT reference"));
check("unknown language falls back to Ukrainian", runNode(buildCode, { ...newLead, message: { ...newLead.message, language: "unknown" } })._system.includes("STRICTLY in Ukrainian"));

// --- 6. repair loop: structural failure -> feedback -> success ---
let built = runNode(buildCode, vipLead);
let out = runNode(validateCode, { content: [{ type: "text", text: "sorry, no json here" }] }, { "Build Draft Prompt": built });
check("structural failure caught", out._valid === false && out._draft_attempt === 0);
let next = runNode(incrementCode, out);
built = runNode(buildCode, next);
check("repair prompt injected", built._user.includes("REPAIR INSTRUCTIONS"));
out = runNode(validateCode, llmResp({ reply_text: CLEAN_UK, send_confidence: 0.85 }), { "Build Draft Prompt": built });
const merged = runNode(mergeCode, runNode(guardCode, out));
check("recovery: retries=1, schema-valid", validate(merged) && merged.pipeline.retries === 1);

// --- 7. exhaustion parity with 02: exactly 3 calls -> DLQ ---
let cur = { ...vipLead };
let calls = 0; let dlq = false;
for (;;) {
  const b = runNode(buildCode, cur); calls++;
  const o = runNode(validateCode, { content: [{ type: "text", text: "garbage" }] }, { "Build Draft Prompt": b });
  if (o._valid) break;
  if (o._draft_attempt < 2) cur = runNode(incrementCode, o); else { dlq = true; break; }
}
check("exhaustion -> DLQ after exactly 3 LLM calls", dlq && calls === 3, `calls=${calls}`);

// --- 8. LangFuse event shape + lead restoration ---
r = draftThrough(vipLead, CLEAN_UK);
const withLf = runNode(lfCode, r.merged, { "Build Draft Prompt": r.built, "Validate Draft Output": r.val });
const batch = withLf._lf_body?.batch;
check("LangFuse batch: trace + generation", Array.isArray(batch) && batch.length === 2 && batch[0].type === "trace-create" && batch[1].type === "generation-create");
check("trace carries lead_id + flags + vip", batch[0].body.metadata.lead_id === vipLead.lead_id && Array.isArray(batch[0].body.metadata.guardrail_flags) && batch[0].body.metadata.vip === true);
check("generation carries prompts + usage + traceId link", batch[1].body.input.length === 2 && batch[1].body.usage.input === 700 && batch[1].body.traceId === batch[0].body.id);
const restored = runNode(restoreCode, { some: "http response" }, { "Prepare LangFuse Event": withLf });
check("Restore Lead strips _lf_body, returns clean lead", validate(restored) && !("_lf_body" in restored) && restored.draft.reply_text === CLEAN_UK);

console.log(pass && structOk ? "\nM4 simulation: GREEN" : "\nM4 simulation: RED");
process.exit(pass && structOk ? 0 : 1);

const test = require("node:test");
const assert = require("node:assert");
const { guardText, extractJson, formatAjvError, buildRepairPrompt } = require("../dist/nodes/LlmGuard/guard");

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "confidence"],
  properties: {
    intent: { type: "string", enum: ["purchase", "support", "spam"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    email: { type: "string", format: "email" },
  },
};
const OPTS = { maxRetries: 2, extraction: "salvage" };
const GOOD = JSON.stringify({ intent: "purchase", confidence: 0.9 });

test("clean JSON -> valid with parsed data", () => {
  const r = guardText(GOOD, SCHEMA, 0, OPTS);
  assert.equal(r.status, "valid");
  assert.deepEqual(r.data, { intent: "purchase", confidence: 0.9 });
});

test("fenced JSON -> valid", () => {
  const r = guardText("```json\n" + GOOD + "\n```", SCHEMA, 0, OPTS);
  assert.equal(r.status, "valid");
});

test("preamble + JSON -> salvaged in salvage mode, repair in strict mode", () => {
  const text = "Sure! Here is the result:\n" + GOOD;
  assert.equal(guardText(text, SCHEMA, 0, OPTS).status, "valid");
  assert.equal(guardText(text, SCHEMA, 0, { ...OPTS, extraction: "strict" }).status, "repair");
});

test("JSON array salvage works", () => {
  const r = guardText("result: [1,2,3]", { type: "array", items: { type: "number" } }, 0, OPTS);
  assert.equal(r.status, "valid");
  assert.deepEqual(r.data, [1, 2, 3]);
});

test("enum violation -> actionable error listing allowed values", () => {
  const r = guardText(JSON.stringify({ intent: "buy", confidence: 0.9 }), SCHEMA, 0, OPTS);
  assert.equal(r.status, "repair");
  assert.match(r.errors[0], /allowed set \[purchase, support, spam\]/);
});

test("missing required + extra property -> both named", () => {
  const r = guardText(JSON.stringify({ intent: "spam", extra: 1 }), SCHEMA, 0, OPTS);
  assert.equal(r.status, "repair");
  const joined = r.errors.join(" | ");
  assert.match(joined, /missing required property "confidence"/);
  assert.match(joined, /unexpected property "extra" — remove it/);
});

test("format validation (email) enforced via ajv-formats", () => {
  const r = guardText(JSON.stringify({ intent: "spam", confidence: 1, email: "not-an-email" }), SCHEMA, 0, OPTS);
  assert.equal(r.status, "repair");
  assert.match(r.errors.join(), /email/);
});

test("$ref schemas supported (native parser can't do this)", () => {
  const refSchema = {
    definitions: { conf: { type: "number", minimum: 0, maximum: 1 } },
    type: "object",
    required: ["a", "b"],
    properties: { a: { $ref: "#/definitions/conf" }, b: { $ref: "#/definitions/conf" } },
  };
  assert.equal(guardText(JSON.stringify({ a: 0.5, b: 0.9 }), refSchema, 0, OPTS).status, "valid");
  const bad = guardText(JSON.stringify({ a: 0.5, b: 5 }), refSchema, 0, OPTS);
  assert.equal(bad.status, "repair");
  assert.match(bad.errors[0], /\/b/);
});

test("repair prompt carries errors + previous raw + instruction", () => {
  const p = buildRepairPrompt(["x must be y"], "the raw text", undefined);
  assert.match(p, /REPAIR INSTRUCTIONS/);
  assert.match(p, /x must be y/);
  assert.match(p, /the raw text/);
  assert.match(p, /Return ONLY the corrected JSON/);
  assert.match(buildRepairPrompt(["e"], "r", "Custom line"), /Custom line/);
});

test("attempt transitions: 0 -> repair, at maxRetries -> failed", () => {
  const bad = "not json at all";
  assert.equal(guardText(bad, SCHEMA, 0, OPTS).status, "repair");
  assert.equal(guardText(bad, SCHEMA, 1, OPTS).status, "repair");
  const r = guardText(bad, SCHEMA, 2, OPTS);
  assert.equal(r.status, "failed");
  assert.equal(r.attempt, 2);
});

test("empty response and bracketless prose fail with clear reasons", () => {
  assert.match(guardText("", SCHEMA, 9, OPTS).errors[0], /empty/);
  assert.match(guardText("I cannot help with that.", SCHEMA, 9, OPTS).errors[0], /no JSON object or array/);
});

test("truncated JSON -> bracket error; trailing comma -> parser error", () => {
  const truncated = guardText(GOOD.slice(0, 20), SCHEMA, 9, OPTS);
  assert.equal(truncated.status, "failed");
  assert.match(truncated.errors[0], /no matching closing bracket/);
  const comma = guardText('{"intent": "purchase",}', SCHEMA, 9, OPTS);
  assert.equal(comma.status, "failed");
  assert.match(comma.errors[0], /invalid JSON/);
});

test("broken SCHEMA fails immediately — config errors don't enter the repair loop", () => {
  const r = guardText(GOOD, { type: "object", properties: { x: { type: "not-a-type" } } }, 0, OPTS);
  assert.equal(r.status, "failed");
  assert.match(r.errors[0], /schema itself is invalid/);
});

test("extractJson strict keeps fences tolerance", () => {
  assert.equal(extractJson("```json\n{}\n```", "strict").candidate, "{}");
});

test("formatAjvError falls back to ajv message for unknown keywords", () => {
  const msg = formatAjvError({ instancePath: "/x", keyword: "minimum", message: "must be >= 0", params: {} });
  assert.match(msg, /\/x: must be >= 0/);
});

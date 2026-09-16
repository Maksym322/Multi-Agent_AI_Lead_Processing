#!/usr/bin/env node
/**
 * M0 acceptance gate: validate all sample leads against lead.schema.json.
 *
 * Convention: files matching *must-fail* are NEGATIVE tests — they must be
 * rejected by the schema. Everything else must pass.
 *
 * Usage: node schema/validate.js   (or: npm run validate)
 * Exit code 0 = all green, 1 = any unexpected result.
 */
const fs = require("fs");
const path = require("path");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);

const schemaPath = path.join(__dirname, "lead.schema.json");
const samplesDir = path.join(__dirname, "samples");

const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const validate = ajv.compile(schema);

let failed = false;

for (const file of fs.readdirSync(samplesDir).sort()) {
  if (!file.endsWith(".json")) continue;
  const expectFail = file.includes("must-fail");
  const data = JSON.parse(fs.readFileSync(path.join(samplesDir, file), "utf8"));
  const valid = validate(data);

  if (valid && !expectFail) {
    console.log(`  PASS  ${file}`);
  } else if (!valid && expectFail) {
    console.log(`  PASS  ${file} (correctly rejected, ${validate.errors.length} schema errors)`);
  } else if (!valid && !expectFail) {
    failed = true;
    console.error(`  FAIL  ${file} — expected valid, got errors:`);
    for (const e of validate.errors) {
      console.error(`          ${e.instancePath || "/"} ${e.message}`);
    }
  } else {
    failed = true;
    console.error(`  FAIL  ${file} — negative test unexpectedly PASSED validation`);
  }
}

if (failed) {
  console.error("\nSchema validation: RED");
  process.exit(1);
}
console.log("\nSchema validation: GREEN");

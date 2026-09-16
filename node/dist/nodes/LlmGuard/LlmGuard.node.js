"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LlmGuard = void 0;
const guard_1 = require("./guard");
class LlmGuard {
    constructor() {
        this.description = {
            displayName: 'LLM Guard',
            name: 'llmGuard',
            icon: 'file:llmGuard.svg',
            group: ['transform'],
            version: 1,
            subtitle: 'validate · repair · fail',
            description: 'Validates LLM text output against a JSON Schema (ajv). Invalid output routes to a Repair output with a ready-to-inject repair prompt — wire it back to your LLM node to build a visible retry loop. Never throws.',
            defaults: { name: 'LLM Guard' },
            inputs: ['main'],
            outputs: ['main', 'main', 'main'],
            outputNames: ['Valid', 'Repair', 'Failed'],
            properties: [
                {
                    displayName: 'LLM Output Text',
                    name: 'text',
                    type: 'string',
                    default: '',
                    required: true,
                    typeOptions: { rows: 3 },
                    placeholder: '={{ $json.content[0].text }}',
                    description: 'The raw text the LLM returned. For the Anthropic Messages API: {{ $json.content[0].text }}. For OpenAI Chat Completions: {{ $json.choices[0].message.content }}.',
                },
                {
                    displayName: 'JSON Schema',
                    name: 'schema',
                    type: 'json',
                    default: '{\n  "type": "object",\n  "properties": {},\n  "required": []\n}',
                    required: true,
                    description: 'Draft-07 JSON Schema. Full ajv: enums, formats, $ref — all supported.',
                },
                {
                    displayName: 'Options',
                    name: 'options',
                    type: 'collection',
                    placeholder: 'Add option',
                    default: {},
                    options: [
                        {
                            displayName: 'Max Repair Retries',
                            name: 'maxRetries',
                            type: 'number',
                            default: 2,
                            description: 'Repair attempts after the first failure. 3 LLM calls total at the default of 2.',
                        },
                        {
                            displayName: 'Attempt Field',
                            name: 'attemptField',
                            type: 'string',
                            default: '_guard_attempt',
                            description: 'Item JSON field used to count repair attempts across loop iterations',
                        },
                        {
                            displayName: 'Parsed Data Field',
                            name: 'outputField',
                            type: 'string',
                            default: 'guarded',
                            description: 'Field on the Valid output that receives the parsed, schema-valid data',
                        },
                        {
                            displayName: 'Extraction',
                            name: 'extraction',
                            type: 'options',
                            options: [
                                { name: 'Salvage (strip fences + preamble)', value: 'salvage' },
                                { name: 'Strict (fences only)', value: 'strict' },
                            ],
                            default: 'salvage',
                        },
                        {
                            displayName: 'Repair Instruction',
                            name: 'repairInstruction',
                            type: 'string',
                            default: '',
                            description: 'Optional override for the final line of the generated repair prompt',
                        },
                        {
                            displayName: 'Keep Input Data',
                            name: 'keepInput',
                            type: 'boolean',
                            default: true,
                            description: 'Whether to merge the input item’s fields into the outputs (pipeline passthrough)',
                        },
                    ],
                },
            ],
        };
    }
    async execute() {
        const items = this.getInputData();
        const valid = [];
        const repair = [];
        const failed = [];
        for (let i = 0; i < items.length; i++) {
            const text = this.getNodeParameter('text', i);
            const schemaRaw = this.getNodeParameter('schema', i);
            const o = this.getNodeParameter('options', i, {});
            const maxRetries = o.maxRetries ?? 2;
            const attemptField = o.attemptField || '_guard_attempt';
            const outputField = o.outputField || 'guarded';
            const keepInput = o.keepInput ?? true;
            const opts = {
                maxRetries,
                extraction: (o.extraction || 'salvage'),
                repairInstruction: o.repairInstruction || undefined,
            };
            let schema;
            try {
                schema = typeof schemaRaw === 'string' ? JSON.parse(schemaRaw) : schemaRaw;
            }
            catch (e) {
                failed.push({
                    json: { ...(keepInput ? items[i].json : {}), _guard_errors: [`node configuration: JSON Schema parameter is not valid JSON: ${e.message}`] },
                    pairedItem: { item: i },
                });
                continue;
            }
            const attempt = Number(items[i].json[attemptField] ?? 0) || 0;
            const result = (0, guard_1.guardText)(text, schema, attempt, opts);
            const base = keepInput ? { ...items[i].json } : {};
            if (result.status === 'valid') {
                delete base[attemptField];
                delete base.repairPrompt;
                valid.push({
                    json: { ...base, [outputField]: result.data, _guard_attempts_used: result.attempt },
                    pairedItem: { item: i },
                });
            }
            else if (result.status === 'repair') {
                repair.push({
                    json: { ...base, [attemptField]: result.attempt + 1, repairPrompt: result.repairPrompt, _guard_errors: result.errors },
                    pairedItem: { item: i },
                });
            }
            else {
                failed.push({
                    json: { ...base, [attemptField]: result.attempt, _guard_errors: result.errors, _guard_raw: result.rawText.slice(0, 2000) },
                    pairedItem: { item: i },
                });
            }
        }
        return [valid, repair, failed];
    }
}
exports.LlmGuard = LlmGuard;

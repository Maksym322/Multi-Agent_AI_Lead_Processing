/**
 * The routing gate as a pure function — single source of truth.
 * The M6 Router workflow implements EXACTLY this logic; the eval scores
 * against it so a threshold change re-scores the whole golden set.
 *
 * Order matters and encodes policy:
 *   1. discard sticks (spam short-circuit from the Qualifier)
 *   2. unknown language  -> human (we can't verify the reply's language)
 *   3. any guardrail flag -> human (flags force send_confidence 0 anyway,
 *      but the explicit check keeps the gate correct even if that invariant
 *      ever breaks upstream)
 *   4. confidence >= threshold -> auto_send, else human
 */
function gate(lead, threshold = 0.9) {
  if (lead?.routing?.decision === "discard") return "discard";
  if (!lead?.draft || typeof lead.draft.send_confidence !== "number") return "human_review";
  if ((lead.message?.language ?? "unknown") === "unknown") return "human_review";
  if ((lead.draft.guardrail_flags ?? []).length > 0) return "human_review";
  return lead.draft.send_confidence >= threshold ? "auto_send" : "human_review";
}

module.exports = { gate };

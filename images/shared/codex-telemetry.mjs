// Implements codex telemetry.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
/** Returns codex Step Limit. */
export function codexStepLimit(label) {
  if (/^enterprise-wave-\d+-patch-\d+-(?:compile-only|file-scoped)$/.test(label)) return 12;
  if (/^enterprise-wave-\d+-patch-\d+$/.test(label)) return 8;
  return /^enterprise-generate-\d+$/.test(label) ? 16 : 0;
}

const toolTypes = new Set([
  "function_call", "custom_tool_call", "local_shell_call", "tool_search_call", "web_search_call", "image_generation_call",
]);
const toolNames = new Set(["exec_command", "write_stdin", "apply_patch", "update_plan", "view_image"]);
const count = value => Number.isSafeInteger(value) && value >= 0;

/** Returns codex Telemetry. */
export function codexTelemetry(lines) {
  const events = [];
  const responses = new Set();
  const calls = new Set();
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const { type, payload } = row ?? {};
    if (type === "token_usage_record" && typeof payload?.response_id === "string" &&
        payload.response_id && !responses.has(payload.response_id)) {
      const { input_tokens: input, cached_input_tokens: cached, output_tokens: output,
        reasoning_output_tokens: reasoning } = payload.usage ?? {};
      if (![input, cached, output, reasoning].every(count) || cached > input || reasoning > output) continue;
      responses.add(payload.response_id);
      events.push({ kind: "request", input, cached, output, reasoning });
    } else if (type === "response_item" && toolTypes.has(payload?.type)) {
      const id = payload.call_id ?? payload.id;
      if (typeof id === "string" && id) {
        if (calls.has(id)) continue;
        calls.add(id);
      }
      events.push({ kind: "tool", tool: toolNames.has(payload.name) ? payload.name : payload.type });
    }
  }
  return events;
}

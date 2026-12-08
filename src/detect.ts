import { isObject } from "./adapters/shared.js";
import type { TranscriptTrajectorySource } from "./types.js";

const OPENHANDS_KINDS = new Set([
  "MessageEvent",
  "ActionEvent",
  "ObservationEvent",
  "AgentErrorEvent",
  "UserRejectObservation",
  "SystemPromptEvent",
]);

const CODEX_TYPES = new Set([
  "session_meta",
  "turn_context",
  "response_item",
  "event_msg",
  "compacted",
]);

const COPILOT_CLI_TYPES = new Set([
  "session.start",
  "session.resume",
  "user.message",
  "assistant.message",
  "assistant.turn_start",
  "assistant.turn_end",
  "tool.execution_start",
  "tool.execution_complete",
  "hook.start",
  "hook.end",
]);

const LETTA_CODE_KINDS = new Set([
  "user",
  "assistant",
  "reasoning",
  "tool_call",
  "system",
]);

const PI_HEADER_TYPES = new Set([
  "session",
  "model_change",
  "thinking_level_change",
  "custom",
  "compaction",
  "branch_summary",
]);

const ACP_TYPES = new Set([
  "user_message",
  "agent_message",
  "agent_thought",
  "tool_call",
]);

const HERMES_ROLES = new Set(["system", "user", "assistant", "tool"]);

/**
 * Identify the native transcript source from raw transcript text.
 *
 * Returns `null` when the input does not match any supported source format
 * (including already-normalized trajectory JSON arrays).
 *
 * Note: `pi`, `openclaw`, and `omp` share the same pi-agent session JSONL wire
 * format and cannot be distinguished from transcript content alone; this helper
 * returns `"pi"` for that family.
 */
export function detectSource(
  transcript: string,
): TranscriptTrajectorySource | null {
  if (typeof transcript !== "string") return null;
  const trimmed = transcript.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const jsonSource = detectWholeJsonDocument(trimmed);
    if (jsonSource !== null) return jsonSource;
  }

  return detectJsonLines(transcript);
}

function detectWholeJsonDocument(
  trimmed: string,
): TranscriptTrajectorySource | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return null;
    if (isNormalizedRecordArray(parsed)) return null;
    if (isOpenHandsEventArray(parsed)) return "openhands";
    if (isHermesMessageArray(parsed)) return "hermes";
    return null;
  }

  if (!isObject(parsed)) return null;

  if (
    typeof parsed.schema_version === "string" &&
    parsed.schema_version.startsWith("ATIF") &&
    Array.isArray(parsed.steps)
  ) {
    return "atif";
  }
  if (isObject(parsed.info) && Array.isArray(parsed.messages)) {
    return "opencode";
  }
  if (isObject(parsed.session) && Array.isArray(parsed.messages)) {
    return "hermes";
  }
  if (Array.isArray(parsed.items) && isOpenHandsEventArray(parsed.items)) {
    return "openhands";
  }
  if (Array.isArray(parsed.messages) && looksLikeGeminiDocument(parsed)) {
    return "gemini-cli";
  }
  return null;
}

function isNormalizedRecordArray(items: unknown[]): boolean {
  const first = items[0];
  return (
    isObject(first) &&
    first.role === "meta" &&
    typeof first.source === "string" &&
    first.source.length > 0
  );
}

function isOpenHandsEventArray(items: unknown[]): boolean {
  return items.some(
    (item) =>
      isObject(item) &&
      typeof item.kind === "string" &&
      OPENHANDS_KINDS.has(item.kind),
  );
}

function isHermesMessageArray(items: unknown[]): boolean {
  let matched = false;
  for (const item of items) {
    if (!isObject(item)) continue;
    if (typeof item.kind === "string") return false;
    if (typeof item.role === "string" && HERMES_ROLES.has(item.role)) {
      matched = true;
    } else if (typeof item.role === "string") {
      return false;
    }
  }
  return matched;
}

function looksLikeGeminiDocument(document: Record<string, unknown>): boolean {
  if (
    typeof document.sessionId === "string" ||
    typeof document.projectHash === "string"
  ) {
    return true;
  }
  const messages = document.messages;
  if (!Array.isArray(messages)) return false;
  return messages.some(
    (msg) =>
      isObject(msg) &&
      (msg.type === "gemini" ||
        msg.type === "user" ||
        msg.type === "info"),
  );
}

function detectJsonLines(
  transcript: string,
): TranscriptTrajectorySource | null {
  let hasCodex = false;
  let hasCopilotCli = false;
  let hasLettaCode = false;
  let hasClaudeCode = false;
  let hasDroidHeader = false;
  let hasDroidMessage = false;
  let hasPiHeader = false;
  let hasPiMessage = false;
  let hasGenericMessageRow = false;
  let hasCursor = false;
  let hasAcp = false;

  for (const raw of transcript.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed || !trimmed.startsWith("{")) continue;
    let row: unknown;
    try {
      row = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isObject(row)) continue;

    const rowType = row.type;
    if (
      typeof rowType === "string" &&
      CODEX_TYPES.has(rowType) &&
      isObject(row.payload)
    ) {
      hasCodex = true;
      break;
    }
    if (
      typeof rowType === "string" &&
      COPILOT_CLI_TYPES.has(rowType) &&
      isObject(row.data)
    ) {
      hasCopilotCli = true;
      break;
    }
    if (
      rowType === undefined &&
      typeof row.kind === "string" &&
      LETTA_CODE_KINDS.has(row.kind) &&
      !isObject(row.llm_message)
    ) {
      hasLettaCode = true;
      continue;
    }
    if (
      (rowType === "user" || rowType === "assistant") &&
      isObject(row.message)
    ) {
      hasClaudeCode = true;
      continue;
    }
    if (rowType === "session_start") {
      hasDroidHeader = true;
      continue;
    }
    if (typeof rowType === "string" && PI_HEADER_TYPES.has(rowType)) {
      hasPiHeader = true;
      continue;
    }
    if (rowType === "message" && isObject(row.message)) {
      hasGenericMessageRow = true;
      if (row.message.role === "toolResult") {
        hasPiMessage = true;
      } else if (Array.isArray(row.message.content)) {
        for (const block of row.message.content) {
          if (!isObject(block)) continue;
          if (block.type === "toolCall") hasPiMessage = true;
          if (block.type === "tool_use" || block.type === "tool_result") {
            hasDroidMessage = true;
          }
        }
      }
      continue;
    }
    if (
      rowType === undefined &&
      (row.role === "user" || row.role === "assistant") &&
      isObject(row.message)
    ) {
      hasCursor = true;
      continue;
    }
    if (typeof rowType === "string" && ACP_TYPES.has(rowType)) {
      hasAcp = true;
    }
  }

  if (hasCodex) return "codex";
  if (hasCopilotCli) return "copilot-cli";
  if (hasLettaCode) return "letta-code";
  if (hasClaudeCode) return "claude-code";
  if (hasDroidHeader || (hasDroidMessage && !hasPiHeader && !hasPiMessage)) {
    return "droid";
  }
  if (hasPiHeader || hasPiMessage || hasGenericMessageRow) return "pi";
  if (hasCursor) return "cursor";
  if (hasAcp) return "acp";
  return null;
}

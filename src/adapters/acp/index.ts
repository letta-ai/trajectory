import type {
  DecodedEvent,
  DecodedSession,
  SourceAdapter,
} from "../../internal.js";
import type { Diagnostic } from "../../types.js";
import { NormalizationError } from "../../types.js";
import {
  blocksText,
  contentBlockKind,
  isObject,
  jsonString,
  nonemptyString,
  parseJsonLines,
  parseTimestamp,
} from "../shared.js";

const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed"]);

/** Decode ACP trajectory JSONL (`user_message`, `agent_thought`, `agent_message`, `tool_call`). */
export const acpAdapter: SourceAdapter = {
  source: "acp",

  decode(transcript: string): DecodedSession {
    const diagnostics: Diagnostic[] = [];
    const events: DecodedEvent[] = [];
    let recognizedRows = 0;

    for (const { value: row, line, byteOffset } of parseJsonLines(
      transcript,
      diagnostics,
    )) {
      const eventType = row.type;
      if (
        eventType !== "user_message" &&
        eventType !== "agent_message" &&
        eventType !== "agent_thought" &&
        eventType !== "tool_call"
      ) {
        diagnostics.push({
          code: "noise_record_dropped",
          message: `Skipped unsupported ACP event ${JSON.stringify(eventType)} on line ${line}.`,
          inputLine: line,
        });
        continue;
      }

      recognizedRows += 1;
      const timestamp = parseTimestamp(row.timestamp);
      const model = nonemptyString(row.model);
      let componentIndex = 0;
      const emit = (event: DecodedEvent): void => {
        events.push({
          ...event,
          sourceOffset: byteOffset,
          sourceAnchorKind: "byte",
          sourceSequence: line - 1,
          componentIndex: componentIndex++,
          inputLine: line,
        });
      };

      if (eventType === "user_message") {
        emit({
          type: "message",
          role: "user",
          content: blocksText(row.text),
          ...(timestamp ? { timestamp } : {}),
        });
        continue;
      }

      if (eventType === "agent_message") {
        emit({
          type: "message",
          role: "assistant",
          content: blocksText(row.text),
          ...(timestamp ? { timestamp } : {}),
          ...(model ? { model } : {}),
        });
        continue;
      }

      if (eventType === "agent_thought") {
        emit({
          type: "reasoning",
          content: blocksText(row.text),
          ...(timestamp ? { timestamp } : {}),
          ...(model ? { model } : {}),
        });
        continue;
      }

      const callId = nonemptyString(row.tool_call_id) ?? `acp_${line}`;
      const name = nonemptyString(row.kind) ?? nonemptyString(row.name);
      const title = nonemptyString(row.title);
      const args = toolCallArgs(row.rawInput, title);

      emit({
        type: "tool_call",
        id: callId,
        args,
        ...(name ? { name } : {}),
        ...(timestamp ? { timestamp } : {}),
        ...(model ? { model } : {}),
      });

      const status = nonemptyString(row.status);
      const outputs = toolCallOutputs(row.content, row.rawOutput);
      if (
        outputs.length === 0 &&
        (!status || !TERMINAL_TOOL_STATUSES.has(status))
      ) {
        continue;
      }
      emit({
        type: "tool_result",
        callId,
        content: outputs.join("\n"),
        ...(status === "completed"
          ? { ok: true }
          : status === "failed"
            ? { ok: false }
            : {}),
        ...(timestamp ? { timestamp } : {}),
        ...(model ? { model } : {}),
      });
    }

    if (recognizedRows === 0) throw invalidAcpTranscript();
    return {
      events,
      context: { source: "acp", sourceGroupRequired: true },
      diagnostics,
    };
  },
};

function toolCallArgs(rawInput: unknown, title: string | undefined): string {
  if (rawInput !== undefined) {
    return typeof rawInput === "string" ? rawInput : jsonString(rawInput);
  }
  return title ? jsonString({ title }) : "{}";
}

function toolCallOutputs(content: unknown, rawOutput: unknown): string[] {
  const parts: string[] = [];
  if (typeof content === "string") {
    if (content.length > 0) parts.push(content);
  } else if (Array.isArray(content)) {
    for (const item of content) {
      const text = toolContentItemText(item);
      if (text !== undefined) parts.push(text);
    }
  }
  if (parts.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    parts.push(typeof rawOutput === "string" ? rawOutput : jsonString(rawOutput));
  }
  return parts;
}

function toolContentItemText(item: unknown): string | undefined {
  if (typeof item === "string") return item.length > 0 ? item : undefined;
  if (!isObject(item)) return undefined;

  if (item.type === "content") {
    return contentBlockText(item.content);
  }
  if (item.type === "diff") {
    return renderDiff(item);
  }
  if (item.type === "terminal") {
    const terminalId = nonemptyString(item.terminalId);
    return terminalId ? `[terminal: ${terminalId}]` : undefined;
  }
  return contentBlockText(item);
}

function contentBlockText(block: unknown): string | undefined {
  if (typeof block === "string") return block.length > 0 ? block : undefined;
  if (Array.isArray(block)) {
    const text = blocksText(block);
    return text.length > 0 ? text : undefined;
  }
  if (!isObject(block)) return undefined;

  const kind = contentBlockKind(block);
  if (kind === "text" || (block.type === undefined && typeof block.text === "string")) {
    return typeof block.text === "string" && block.text.length > 0
      ? block.text
      : undefined;
  }
  if (kind === "image") return "[image]";
  if (block.type === "audio") return "[audio]";
  if (block.type === "resource" && isObject(block.resource)) {
    if (typeof block.resource.text === "string" && block.resource.text.length > 0) {
      return block.resource.text;
    }
    const uri = nonemptyString(block.resource.uri);
    return uri ? `[resource: ${uri}]` : undefined;
  }
  if (block.type === "resource_link") {
    const target = nonemptyString(block.uri) ?? nonemptyString(block.name);
    return target ? `[resource: ${target}]` : undefined;
  }
  return undefined;
}

function renderDiff(item: Record<string, unknown>): string {
  const path = nonemptyString(item.path);
  const parts = [path ? `diff ${path}` : "diff"];
  if (typeof item.oldText === "string") {
    parts.push(`--- old\n${item.oldText}`);
  }
  if (typeof item.newText === "string") {
    parts.push(`+++ new\n${item.newText}`);
  }
  return parts.join("\n");
}

function invalidAcpTranscript(): NormalizationError {
  return new NormalizationError(
    "invalid_input",
    "ACP transcript must be JSONL with user_message, agent_message, agent_thought, or tool_call records.",
  );
}

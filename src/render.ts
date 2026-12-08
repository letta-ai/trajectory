import { isObject } from "./adapters/shared.js";
import { truncateText } from "./text.js";
import type {
  MetaRecord,
  NormalizedRecord,
  ToolResultTruncationStrategy,
} from "./types.js";
import { NormalizationError } from "./types.js";

export interface RenderOptions {
  /** Maximum Unicode code points per tool-call args string. Default: 400. `null` disables truncation. */
  maxToolArgChars?: number | null;
  /** Maximum Unicode code points per tool result or observation body. Default: 600. `null` disables truncation. */
  maxToolResultChars?: number | null;
  /** Maximum Unicode code points per user, assistant, reasoning, or system message. Default: `null` (untruncated). */
  maxMessageChars?: number | null;
  /** Truncation strategy for bounded fields. Default: `"head-tail"`. */
  strategy?: ToolResultTruncationStrategy;
  /** Omit `reasoning` records. Default: `false`. */
  omitReasoning?: boolean;
  /** Omit tool calls, tool results, and observations (dialog-only view). Default: `false`. */
  omitTools?: boolean;
  /** Omit `system` message records. Default: `false`. */
  omitSystem?: boolean;
}

export interface ResolvedRenderOptions {
  readonly maxToolArgChars: number | null;
  readonly maxToolResultChars: number | null;
  readonly maxMessageChars: number | null;
  readonly strategy: ToolResultTruncationStrategy;
  readonly omitReasoning: boolean;
  readonly omitTools: boolean;
  readonly omitSystem: boolean;
}

export const DEFAULT_RENDER_OPTIONS: Readonly<ResolvedRenderOptions> =
  Object.freeze({
    maxToolArgChars: 400,
    maxToolResultChars: 600,
    maxMessageChars: null,
    strategy: "head-tail",
    omitReasoning: false,
    omitTools: false,
    omitSystem: false,
  });

const KNOWN_RENDER_OPTION_KEYS = [
  "maxToolArgChars",
  "maxToolResultChars",
  "maxMessageChars",
  "strategy",
  "omitReasoning",
  "omitTools",
  "omitSystem",
] as const;

export function resolveRenderOptions(
  options: RenderOptions | undefined,
): ResolvedRenderOptions {
  if (options === undefined) return { ...DEFAULT_RENDER_OPTIONS };
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw invalidRenderOption("render options must be an object.");
  }
  const unknown = Object.keys(options).find(
    (key) =>
      !(KNOWN_RENDER_OPTION_KEYS as readonly string[]).includes(key),
  );
  if (unknown !== undefined) {
    throw invalidRenderOption(
      `render options contain unknown option ${JSON.stringify(unknown)}.`,
    );
  }

  const maxToolArgChars = resolveCharLimit(
    options.maxToolArgChars,
    DEFAULT_RENDER_OPTIONS.maxToolArgChars,
    "maxToolArgChars",
  );
  const maxToolResultChars = resolveCharLimit(
    options.maxToolResultChars,
    DEFAULT_RENDER_OPTIONS.maxToolResultChars,
    "maxToolResultChars",
  );
  const maxMessageChars = resolveCharLimit(
    options.maxMessageChars,
    DEFAULT_RENDER_OPTIONS.maxMessageChars,
    "maxMessageChars",
  );
  const strategy = options.strategy ?? DEFAULT_RENDER_OPTIONS.strategy;
  if (strategy !== "head" && strategy !== "head-tail") {
    throw invalidRenderOption(
      'strategy must be either "head" or "head-tail".',
    );
  }
  const omitReasoning = resolveBoolean(
    options.omitReasoning,
    DEFAULT_RENDER_OPTIONS.omitReasoning,
    "omitReasoning",
  );
  const omitTools = resolveBoolean(
    options.omitTools,
    DEFAULT_RENDER_OPTIONS.omitTools,
    "omitTools",
  );
  const omitSystem = resolveBoolean(
    options.omitSystem,
    DEFAULT_RENDER_OPTIONS.omitSystem,
    "omitSystem",
  );

  return {
    maxToolArgChars,
    maxToolResultChars,
    maxMessageChars,
    strategy,
    omitReasoning,
    omitTools,
    omitSystem,
  };
}

/**
 * Render normalized trajectory records into a compact, human- and
 * model-readable text view.
 */
export function renderTranscript(
  records: readonly NormalizedRecord[],
  options?: RenderOptions,
): string {
  if (!Array.isArray(records)) {
    throw invalidRenderOption("records must be an array of normalized records.");
  }
  const items: readonly NormalizedRecord[] = records;
  const resolved = resolveRenderOptions(options);
  const blocks: { text: string; attachToPrevious?: boolean }[] = [];
  let previousKind: string | undefined;

  for (const record of items) {
    if (!record || typeof record !== "object") continue;

    if (record.role === "meta") {
      blocks.push({ text: formatMetaHeader(record) });
      previousKind = "meta";
      continue;
    }

    if (record.role === "system") {
      if (resolved.omitSystem) continue;
      blocks.push({
        text: `[SYSTEM]\n${applyLimit(record.content, resolved.maxMessageChars, resolved.strategy)}`,
      });
      previousKind = "system";
      continue;
    }

    if (record.role === "user") {
      blocks.push({
        text: `[USER]\n${applyLimit(record.content, resolved.maxMessageChars, resolved.strategy)}`,
      });
      previousKind = "user";
      continue;
    }

    if (record.role === "reasoning") {
      if (resolved.omitReasoning) continue;
      blocks.push({
        text: `[REASONING]\n${applyLimit(record.content, resolved.maxMessageChars, resolved.strategy)}`,
      });
      previousKind = "reasoning";
      continue;
    }

    if (record.role === "observation") {
      if (resolved.omitTools) continue;
      blocks.push({
        text: `[OBS]\n${applyLimit(record.content, resolved.maxToolResultChars, resolved.strategy)}`,
      });
      previousKind = "observation";
      continue;
    }

    if (record.role === "assistant") {
      if (record.content === null) {
        if (resolved.omitTools) continue;
        const lines = record.tool_calls.map(
          (call) =>
            `-> ${call.name}(${applyLimit(call.args, resolved.maxToolArgChars, resolved.strategy)})`,
        );
        blocks.push({ text: lines.join("\n") });
        previousKind = "tool_call";
        continue;
      }
      blocks.push({
        text: `[ASST]\n${applyLimit(record.content, resolved.maxMessageChars, resolved.strategy)}`,
      });
      previousKind = "assistant";
      continue;
    }

    if (record.role === "tool") {
      if (resolved.omitTools) continue;
      const prefix = record.ok === false ? "<= [ERR]" : "<=";
      const body =
        record.content === ""
          ? "(empty)"
          : applyLimit(
              record.content,
              resolved.maxToolResultChars,
              resolved.strategy,
            );
      blocks.push({
        text: `${prefix} ${body}`,
        attachToPrevious:
          previousKind === "tool_call" || previousKind === "tool",
      });
      previousKind = "tool";
    }
  }

  let output = "";
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block === undefined) continue;
    if (index > 0) {
      output += block.attachToPrevious ? "\n" : "\n\n";
    }
    output += block.text;
  }
  return output;
}

function formatMetaHeader(meta: MetaRecord): string {
  const parts = [meta.source];
  if (meta.model) parts.push(`model=${meta.model}`);
  if (meta.cwd) parts.push(`cwd=${meta.cwd}`);
  if (meta.git_branch) parts.push(`branch=${meta.git_branch}`);
  return `# ${parts.join(" | ")}`;
}

function applyLimit(
  text: string,
  limit: number | null,
  strategy: ToolResultTruncationStrategy,
): string {
  return limit === null ? text : truncateText(text, limit, strategy);
}

function resolveCharLimit(
  value: number | null | undefined,
  fallback: number | null,
  name: string,
): number | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw invalidRenderOption(
      `${name} must be a positive safe integer or null.`,
    );
  }
  return value;
}

function resolveBoolean(
  value: boolean | undefined,
  fallback: boolean,
  name: string,
): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw invalidRenderOption(`${name} must be a boolean.`);
  }
  return value;
}

function invalidRenderOption(message: string): NormalizationError {
  return new NormalizationError("invalid_input", message);
}

/**
 * Parse a JSON string that already holds a normalized trajectory (either a
 * `NormalizedRecord[]` array or a `{ records: NormalizedRecord[] }` envelope).
 * Returns `null` for raw transcripts or unrecognized JSON.
 */
export function extractNormalizedRecords(raw: string): NormalizedRecord[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (isMetaRecordArray(parsed)) return parsed;
  if (isObject(parsed) && isMetaRecordArray(parsed.records)) {
    return parsed.records;
  }
  return null;
}

function isMetaRecordArray(value: unknown): value is NormalizedRecord[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const first = value[0];
  return (
    isObject(first) &&
    first.role === "meta" &&
    typeof first.source === "string" &&
    first.source.length > 0
  );
}

#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { detectSource } from "./detect.js";
import { normalizeTranscript } from "./index.js";
import {
  extractNormalizedRecords,
  renderTranscript,
  type RenderOptions,
} from "./render.js";
import type {
  AutoTrajectorySource,
  NormalizationBounds,
  NormalizationFilters,
  ToolResultTruncationStrategy,
} from "./types.js";
import { NormalizationError } from "./types.js";

const USAGE = `Usage: trajectory <command> [options]

Commands:
  render <path>     Render a normalized or raw transcript as compact text
  normalize <path>  Normalize a raw transcript to JSON
  detect <path>     Detect the transcript source format

Pass "-" as <path> to read from stdin.

Render options:
  --source <src>            Explicit source or "auto" (default: auto for raw input)
  --args <n>                Max tool-arg chars, 0 = unlimited (default: 400)
  --obs <n>                 Max tool-result/observation chars, 0 = unlimited (default: 600)
  --msg <n>                 Max message/reasoning chars, 0 = unlimited (default: 0)
  --strategy <head|head-tail>  Truncation strategy (default: head-tail)
  --omit-reasoning          Omit reasoning records
  --omit-tools              Omit tool calls, tool results, and observations
  --omit-system             Omit system message records

Normalize options:
  --source <src>            Explicit source or "auto" (default: auto)
  --args <n>                Max tool-arg chars, 0 = unlimited
  --obs <n>                 Max tool-result chars, 0 = unlimited
  --strategy <head|head-tail>  Tool-result truncation strategy
  --omit-tool-results       Omit tool result records
  --include-system          Include system message records
  --records-only            Output only the NormalizedRecord[] array
`;

export function runCli(argv: readonly string[]): {
  exitCode: number;
  stdout: string;
  stderr: string;
} {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    return { exitCode: 0, stdout: USAGE, stderr: "" };
  }

  const [command, ...rest] = argv;
  if (rest.includes("-h") || rest.includes("--help")) {
    return { exitCode: 0, stdout: USAGE, stderr: "" };
  }

  try {
    if (command === "detect") return handleDetect(rest);
    if (command === "normalize") return handleNormalize(rest);
    if (command === "render") return handleRender(rest);
    return {
      exitCode: 2,
      stdout: "",
      stderr: `Unknown command ${JSON.stringify(command)}.\n\n${USAGE}`,
    };
  } catch (error) {
    const message =
      error instanceof NormalizationError
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    return { exitCode: 1, stdout: "", stderr: `${message}\n` };
  }
}

function handleDetect(args: readonly string[]): {
  exitCode: number;
  stdout: string;
  stderr: string;
} {
  if (args.length !== 1 || !args[0] || (args[0].startsWith("-") && args[0] !== "-")) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "Usage: trajectory detect <path>\n",
    };
  }
  const raw = readInput(args[0]);
  const source = detectSource(raw);
  if (!source) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: "Could not detect a supported trajectory source.\n",
    };
  }
  return { exitCode: 0, stdout: `${source}\n`, stderr: "" };
}

function handleNormalize(args: readonly string[]): {
  exitCode: number;
  stdout: string;
  stderr: string;
} {
  let path: string | undefined;
  let source: AutoTrajectorySource = "auto";
  let maxArgs: number | null | undefined;
  let maxObs: number | null | undefined;
  let strategy: ToolResultTruncationStrategy | undefined;
  let omitToolResults = false;
  let includeSystem = false;
  let recordsOnly = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--source") {
      source = requireValue(args, ++i, "--source") as AutoTrajectorySource;
    } else if (arg === "--args") {
      maxArgs = parseNonNegativeIntOrNull(requireValue(args, ++i, "--args"), "--args");
    } else if (arg === "--obs") {
      maxObs = parseNonNegativeIntOrNull(requireValue(args, ++i, "--obs"), "--obs");
    } else if (arg === "--strategy") {
      strategy = parseStrategy(requireValue(args, ++i, "--strategy"));
    } else if (arg === "--omit-tool-results") {
      omitToolResults = true;
    } else if (arg === "--include-system") {
      includeSystem = true;
    } else if (arg === "--records-only") {
      recordsOnly = true;
    } else if (arg.startsWith("-") && arg !== "-") {
      return { exitCode: 2, stdout: "", stderr: `Unknown option ${arg}\n` };
    } else if (path === undefined) {
      path = arg;
    } else {
      return { exitCode: 2, stdout: "", stderr: `Unexpected argument ${arg}\n` };
    }
  }

  if (path === undefined) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "Usage: trajectory normalize <path> [options]\n",
    };
  }

  const bounds: NormalizationBounds = {};
  if (maxArgs !== undefined) bounds.toolArguments = { maxCharacters: maxArgs };
  if (maxObs !== undefined || strategy !== undefined) {
    bounds.toolResults = {
      ...(maxObs !== undefined ? { maxCharacters: maxObs } : {}),
      ...(strategy !== undefined ? { strategy } : {}),
    };
  }
  const filters: NormalizationFilters = {};
  if (omitToolResults) filters.toolResults = "omit";
  if (includeSystem) filters.systemMessages = "include";

  const raw = readInput(path);
  const result = normalizeTranscript({
    source,
    transcript: raw,
    ...(Object.keys(bounds).length > 0 ? { bounds } : {}),
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
  });
  const payload = recordsOnly ? result.records : result;
  return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: "" };
}

function handleRender(args: readonly string[]): {
  exitCode: number;
  stdout: string;
  stderr: string;
} {
  let path: string | undefined;
  let explicitSource: AutoTrajectorySource | undefined;
  const options: RenderOptions = {};

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--source") {
      explicitSource = requireValue(args, ++i, "--source") as AutoTrajectorySource;
    } else if (arg === "--args") {
      options.maxToolArgChars = parseNonNegativeIntOrNull(
        requireValue(args, ++i, "--args"),
        "--args",
      );
    } else if (arg === "--obs") {
      options.maxToolResultChars = parseNonNegativeIntOrNull(
        requireValue(args, ++i, "--obs"),
        "--obs",
      );
    } else if (arg === "--msg") {
      options.maxMessageChars = parseNonNegativeIntOrNull(
        requireValue(args, ++i, "--msg"),
        "--msg",
      );
    } else if (arg === "--strategy") {
      options.strategy = parseStrategy(requireValue(args, ++i, "--strategy"));
    } else if (arg === "--omit-reasoning") {
      options.omitReasoning = true;
    } else if (arg === "--omit-tools") {
      options.omitTools = true;
    } else if (arg === "--omit-system") {
      options.omitSystem = true;
    } else if (arg.startsWith("-") && arg !== "-") {
      return { exitCode: 2, stdout: "", stderr: `Unknown option ${arg}\n` };
    } else if (path === undefined) {
      path = arg;
    } else {
      return { exitCode: 2, stdout: "", stderr: `Unexpected argument ${arg}\n` };
    }
  }

  if (path === undefined) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "Usage: trajectory render <path> [options]\n",
    };
  }

  const raw = readInput(path);
  const preNormalized =
    explicitSource === undefined ? extractNormalizedRecords(raw) : null;
  const records =
    preNormalized ??
    normalizeTranscript({
      source: explicitSource ?? "auto",
      transcript: raw,
      // Disable normalization bounds so render-time --args 0 / --obs 0 shows full content.
      bounds: {
        toolArguments: { maxCharacters: null },
        toolResults: { maxCharacters: null },
      },
    }).records;

  const rendered = renderTranscript(records, options);
  return {
    exitCode: 0,
    stdout: rendered ? `${rendered}\n` : "",
    stderr: "",
  };
}

function readInput(path: string): string {
  return path === "-" ? readFileSync(0, "utf8") : readFileSync(path, "utf8");
}

function requireValue(
  args: readonly string[],
  index: number,
  flag: string,
): string {
  const value = args[index];
  if (value === undefined) {
    throw new NormalizationError("invalid_input", `Missing value for ${flag}.`);
  }
  return value;
}

function parseNonNegativeIntOrNull(raw: string, flag: string): number | null {
  if (!/^\d+$/.test(raw)) {
    throw new NormalizationError(
      "invalid_input",
      `${flag} must be a non-negative integer (0 = unlimited).`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value)) {
    throw new NormalizationError(
      "invalid_input",
      `${flag} must be a safe non-negative integer.`,
    );
  }
  return value === 0 ? null : value;
}

function parseStrategy(raw: string): ToolResultTruncationStrategy {
  if (raw !== "head" && raw !== "head-tail") {
    throw new NormalizationError(
      "invalid_input",
      '--strategy must be "head" or "head-tail".',
    );
  }
  return raw;
}

function isDirectEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  const result = runCli(process.argv.slice(2));
  if (result.stderr) process.stderr.write(result.stderr);
  // Pipe writes are asynchronous; exiting before the flush truncates the output.
  process.stdout.write(result.stdout, () => process.exit(result.exitCode));
}

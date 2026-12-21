import { describe, expect, test } from "bun:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_NORMALIZATION_BOUNDS,
  DEFAULT_NORMALIZATION_FILTERS,
  normalizeToCanonical,
  normalizeTranscript,
  validateTranscript,
} from "../src/index.js";
import type { NormalizeResult, TrajectorySource } from "../src/index.js";

const fixtures = [
  { source: "acp", name: "acp/tool-calls" },
  { source: "acp", name: "acp/cleanup" },
  { source: "atif", name: "atif/tool-calls" },
  { source: "atif", name: "atif/cleanup" },
  { source: "claude-code", name: "claude-code/tool-call" },
  { source: "claude-code", name: "claude-code/cleanup" },
  { source: "claude-code", name: "claude-code/subagent" },
  { source: "codex", name: "codex/tool-calls" },
  { source: "codex", name: "codex/cleanup" },
  { source: "copilot-cli", name: "copilot-cli/tool-calls" },
  { source: "copilot-cli", name: "copilot-cli/cleanup" },
  { source: "cursor", name: "cursor/tool-calls" },
  { source: "cursor", name: "cursor/cleanup" },
  { source: "droid", name: "droid/happy-path" },
  { source: "gemini-cli", name: "gemini-cli/tool-calls" },
  { source: "gemini-cli", name: "gemini-cli/cleanup" },
  { source: "hermes", name: "hermes/tool-calls" },
  { source: "hermes", name: "hermes/cleanup" },
  { source: "letta-code", name: "letta-code/tool-calls" },
  { source: "letta-code", name: "letta-code/cleanup" },
  { source: "omp", name: "omp/tool-calls" },
  { source: "omp", name: "omp/cleanup" },
  { source: "openclaw", name: "openclaw/tool-calls" },
  { source: "openclaw", name: "openclaw/cleanup" },
  { source: "opencode", name: "opencode/tool-calls" },
  { source: "opencode", name: "opencode/cleanup" },
  { source: "openhands", name: "openhands/tool-calls" },
  { source: "openhands", name: "openhands/cleanup" },
  { source: "pi", name: "pi/tool-calls" },
  { source: "pi", name: "pi/cleanup" },
] as const satisfies ReadonlyArray<{ source: TrajectorySource; name: string }>;

const toolFixtures = fixtures.filter(
  (fixture) => fixture.name.endsWith("tool-call") || fixture.name.endsWith("tool-calls"),
);

const schema = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../schema/trajectory-v1.schema.json", import.meta.url)),
    "utf8",
  ),
) as object;
const validateSchema = new Ajv2020().compile(schema);

describe("golden fixtures", () => {
  for (const fixture of fixtures) {
    test(fixture.name, () => {
      const input = fixtureText(
        fixture.name,
        fixture.source === "atif" ||
          fixture.source === "openhands" ||
          fixture.source === "hermes" ||
          fixture.source === "gemini-cli" ||
          fixture.source === "opencode"
          ? "input.json"
          : "input.jsonl",
      );
      const expected = JSON.parse(
        fixtureText(fixture.name, "expected.json"),
      ) as NormalizeResult;

      const result = normalizeTranscript({ source: fixture.source, transcript: input });
      const schemaValid = validateSchema(result.records) as boolean;

      expect(result).toEqual(expected);
      expect(schemaValid).toBe(true);
      expect(() => validateTranscript(result.records)).not.toThrow();
    });
  }
});

describe("source-native tool result status", () => {
  test("maps Pi isError", () => {
    const result = normalizeTranscript({
      source: "pi",
      transcript: fixtureText("pi/cleanup", "input.jsonl"),
    });
    const tool = result.records.find(
      (record) => record.role === "tool" && record.tool_call_id === "toolu_pi_err",
    );
    expect(tool?.role === "tool" ? tool.ok : undefined).toBe(false);
  });

  test("maps Claude Code is_error", () => {
    const transcript = [
      JSON.stringify({
        type: "user",
        uuid: "u1",
        message: { role: "user", content: "run tests" },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "call-1", name: "Bash", input: { command: "bun test" } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        uuid: "u2",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call-1",
              content: "passed",
              is_error: false,
            },
          ],
        },
      }),
    ].join("\n");
    const result = normalizeTranscript({ source: "claude-code", transcript });
    const tool = result.records.find((record) => record.role === "tool");
    expect(tool?.role === "tool" ? tool.ok : undefined).toBe(true);
  });

  test("keeps messages typed while Claude Code is working", () => {
    const queued = (uuid: string, attachment: Record<string, unknown>) =>
      JSON.stringify({
        type: "attachment",
        uuid,
        timestamp: "2026-01-01T00:00:02.000Z",
        attachment: { type: "queued_command", ...attachment },
      });
    const transcript = [
      JSON.stringify({
        type: "user",
        uuid: "u1",
        timestamp: "2026-01-01T00:00:00.000Z",
        message: { role: "user", content: "run the tests" },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-01-01T00:00:01.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "Running." }] },
      }),
      queued("q1", {
        commandMode: "prompt",
        origin: { kind: "human" },
        prompt: "skip the slow ones",
      }),
      queued("q2", {
        commandMode: "prompt",
        prompt: [{ type: "text", text: "see this" }, { type: "image", source: {} }],
      }),
      queued("q3", {
        commandMode: "task-notification",
        origin: { kind: "task-notification" },
        prompt: "background task finished",
      }),
      queued("q4", {
        commandMode: "prompt",
        origin: { kind: "peer" },
        isMeta: true,
        prompt: "message from another agent",
      }),
      JSON.stringify({
        type: "attachment",
        uuid: "x1",
        attachment: { type: "edited_text_file", filename: "a.ts" },
      }),
    ].join("\n");

    const { records } = normalizeTranscript({ source: "claude-code", transcript });
    expect(
      records.filter((record) => record.role === "user").map((record) => record.content),
    ).toEqual(["run the tests", "skip the slow ones", "see this\n[image]"]);
  });

  test("normalizes a resumed Claude Code export with multiple session ids", () => {
    const transcript = [
      JSON.stringify({
        type: "user",
        uuid: "u1",
        sessionId: "parent-session",
        message: { role: "user", content: "continue the task" },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        sessionId: "resumed-session",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Continuing." }],
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({ source: "claude-code", transcript });

    expect(result.records.map((record) => record.role)).toEqual([
      "meta",
      "user",
      "assistant",
    ]);
  });

  test("maps Letta Code resultOk", () => {
    const result = normalizeTranscript({
      source: "letta-code",
      transcript: fixtureText("letta-code/cleanup", "input.jsonl"),
    });
    const tool = result.records.find((record) => record.role === "tool");
    expect(tool?.role === "tool" ? tool.ok : undefined).toBe(false);
  });

  test("does not infer Codex status from output text", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexToolTranscript("PASS"),
    });
    const tool = result.records.find((record) => record.role === "tool");
    expect(tool?.role).toBe("tool");
    expect(tool?.role === "tool" ? tool.ok : undefined).toBeUndefined();
  });
});

describe("public API", () => {
  test("normalizes Droid tool-only messages and drops transport rows", () => {
    const transcript = [
      JSON.stringify({ type: "session_start", id: "droid-session", cwd: "/tmp/droid" }),
      JSON.stringify({ type: "todo_state", todos: [] }),
      JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [{ type: "text", text: "Run a command." }],
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "call_only", name: "Bash", input: { cmd: "pwd" } }],
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_only", is_error: true, content: "permission denied" }],
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "The command failed." }],
        },
      }),
      JSON.stringify({ type: "session_end" }),
      JSON.stringify({ type: "compaction_state" }),
    ].join("\n");

    const result = normalizeTranscript({ source: "droid", transcript });

    expect(result.records).toEqual(
      expect.arrayContaining([
        { role: "meta", source: "droid", cwd: "/tmp/droid" },
        expect.objectContaining({
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_only", name: "Bash", args: '{"cmd":"pwd"}' }],
        }),
        expect.objectContaining({
          role: "tool",
          tool_call_id: "call_only",
          content: "Error: permission denied",
        }),
      ]),
    );
    expect(result.records.filter((record) => record.role === "assistant")).toHaveLength(2);
    expect(result.diagnostics).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({ code: "noise_record_dropped" }),
      ]),
    );
  });

  test("decodes Droid text-block tool results and prefixes failed results once", () => {
    const transcript = [
      JSON.stringify({ type: "session_start", id: "droid-session", cwd: "/tmp/droid" }),
      JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [{ type: "text", text: "Run both commands." }],
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "call_ok", name: "Bash", input: { cmd: "pwd" } },
            { type: "tool_use", id: "call_error", name: "Bash", input: { cmd: "false" } },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_ok",
              is_error: false,
              content: [
                { type: "text", text: "first" },
                { type: "text", text: "second" },
              ],
            },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_error",
              is_error: true,
              content: [{ type: "text", text: "Error: permission denied" }],
            },
          ],
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({ source: "droid", transcript });

    expect(result.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "tool",
          tool_call_id: "call_ok",
          content: "first\nsecond",
        }),
        expect.objectContaining({
          role: "tool",
          tool_call_id: "call_error",
          content: "Error: permission denied",
        }),
      ]),
    );
  });

  test("always returns diagnostics", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexMessages("hello", "hi"),
    });

    expect(Array.isArray(result.records)).toBe(true);
    expect(Array.isArray(result.diagnostics)).toBe(true);
  });

  test("emits system messages only when explicitly requested", () => {
    const transcript = [
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-08-19T09:00:00Z",
        payload: {
          type: "message",
          role: "system",
          content: [{ type: "input_text", text: "Follow the project instructions." }],
        },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-08-19T09:00:01Z",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Inspect the project." }],
        },
      }),
      JSON.stringify({
        type: "response_item",
        timestamp: "2026-08-19T09:00:02Z",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "I inspected it." }],
        },
      }),
    ].join("\n");

    const defaultResult = normalizeTranscript({ source: "codex", transcript });
    expect(defaultResult.records.map((record) => record.role)).toEqual([
      "meta",
      "user",
      "assistant",
    ]);

    const included = normalizeTranscript({
      source: "codex",
      transcript,
      filters: { systemMessages: "include" },
    });
    expect(included.records).toContainEqual({
      role: "system",
      content: "Follow the project instructions.",
      timestamp: "2026-08-19T09:00:00.000Z",
    });
    expect(validateSchema(included.records)).toBe(true);
    expect(() => validateTranscript(included.records)).not.toThrow();
  });

  test("rejects an unknown source", () => {
    expect(() =>
      normalizeTranscript({
        source: "langsmith" as TrajectorySource,
        transcript: "{}",
      }),
    ).toThrow(
      expect.objectContaining({
        code: "unknown_source",
      }),
    );
  });

  test("rejects malformed or unsupported ATIF documents", () => {
    for (const transcript of [
      "not json",
      JSON.stringify({ schema_version: "ATIF-v1.8", agent: {}, steps: [] }),
      JSON.stringify({
        schema_version: "ATIF-v1.7",
        agent: { name: "agent", version: "1" },
        steps: [],
      }),
      JSON.stringify({
        schema_version: "ATIF-v1.7",
        agent: { name: "agent", version: "1" },
        steps: [{ step_id: 2, source: "user", message: "out of order" }],
      }),
    ]) {
      expect(() => normalizeTranscript({ source: "atif", transcript })).toThrow(
        expect.objectContaining({ code: "invalid_input" }),
      );
    }
  });

  test("accepts every published ATIF v1 schema version", () => {
    for (let minor = 0; minor <= 7; minor += 1) {
      const result = normalizeTranscript({
        source: "atif",
        transcript: JSON.stringify({
          schema_version: `ATIF-v1.${minor}`,
          session_id: `atif-v1.${minor}`,
          agent: { name: "agent", version: "1" },
          steps: [
            { step_id: 1, source: "user", message: "hello" },
            { step_id: 2, source: "agent", message: "hi" },
          ],
        }),
      });

      expect(result.records.map((record) => record.role)).toEqual([
        "meta",
        "user",
        "assistant",
      ]);
    }
  });

  test("preserves ATIF system and unlinked observation semantics", () => {
    const transcript = fixtureText("atif/cleanup", "input.json");
    const defaultResult = normalizeTranscript({ source: "atif", transcript });
    expect(defaultResult.records.some((record) => record.role === "system")).toBe(
      false,
    );
    expect(defaultResult.records).toContainEqual({
      role: "observation",
      content: "Environment reset complete.",
      timestamp: "2026-08-18T11:00:02.000Z",
    });

    const included = normalizeTranscript({
      source: "atif",
      transcript,
      filters: { systemMessages: "include" },
    });
    expect(included.records).toContainEqual({
      role: "system",
      content: "Use the provided tools.",
      timestamp: "2026-08-18T11:00:00.000Z",
    });
  });

  test("rejects a transcript without a user turn", () => {
    const transcript = JSON.stringify({
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "hello" }],
      },
    });

    expect(() => normalizeTranscript({ source: "codex", transcript })).toThrow(
      expect.objectContaining({
        code: "missing_user_records",
      }),
    );
  });

  test("rejects an invalid Hermes document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "hermes",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid OpenClaw document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "openclaw",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid pi document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "pi",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid OpenHands document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "openhands",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid gemini-cli document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "gemini-cli",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("normalizes a Gemini CLI messages-only export", () => {
    const result = normalizeTranscript({
      source: "gemini-cli",
      transcript: JSON.stringify({
        messages: [
          { type: "user", content: "Inspect the failure." },
          { type: "gemini", content: "I will inspect it." },
        ],
      }),
    });

    expect(result.records.map((record) => record.role)).toEqual([
      "meta",
      "user",
      "assistant",
    ]);
  });

  test("rejects an invalid opencode document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "opencode",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid copilot-cli document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "copilot-cli",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid cursor document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "cursor",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects an invalid acp document shape", () => {
    expect(() =>
      normalizeTranscript({
        source: "acp",
        transcript: "{}",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("synthesizes Cursor tool-call ids when the capture omits them", () => {
    const transcript = [
      JSON.stringify({
        role: "user",
        message: { content: [{ type: "text", text: "Create the file." }] },
      }),
      JSON.stringify({
        role: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "write",
              input: { path: "note.txt" },
            },
          ],
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({ source: "cursor", transcript });
    const call = result.records.find(
      (record) => record.role === "assistant" && record.content === null,
    );
    expect(call?.role === "assistant" && call.content === null
      ? call.tool_calls[0]?.id
      : undefined).toBe("call_2");
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "tool_call_id_synthesized",
    );
  });

  test("rejects Letta API message arrays", () => {
    expect(() =>
      normalizeTranscript({
        source: "letta-code",
        transcript: '[{"message_type":"user_message","seq_id":1}]',
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects local-backend native messages", () => {
    expect(() =>
      normalizeTranscript({
        source: "letta-code",
        transcript: '{"type":"message","message":{"role":"user","content":"hello"}}',
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects generated reflection payloads", () => {
    expect(() =>
      normalizeTranscript({
        source: "letta-code",
        transcript: '[{"role":"user","content":"hello"}]',
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("reports tool-result truncation", () => {
    const transcript = codexToolTranscript(
      `BEGIN:${"x".repeat(3_000)}:END`,
    );

    const result = normalizeTranscript({ source: "codex", transcript });
    const tool = result.records.find((record) => record.role === "tool");

    expect(Array.from(tool?.content ?? "")).toHaveLength(2_500);
    expect(tool?.content).toStartWith("BEGIN:");
    expect(tool?.content).toEndWith(":END");
    expect(tool?.content).toMatch(/\[truncated, \d+ more chars\]/);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "tool_result_truncated",
    );
  });

  for (const fixture of toolFixtures) {
    test(`omits tool results while retaining calls for ${fixture.source}`, () => {
      const input = fixtureText(
        fixture.name,
        fixture.source === "atif" ||
          fixture.source === "openhands" ||
          fixture.source === "hermes" ||
          fixture.source === "gemini-cli" ||
          fixture.source === "opencode"
          ? "input.json"
          : "input.jsonl",
      );
      const result = normalizeTranscript({
        source: fixture.source,
        transcript: input,
        filters: { toolResults: "omit" },
      });

      expect(result.records.some((record) => record.role === "tool")).toBe(false);
      expect(
        result.records.some(
          (record) => record.role === "assistant" && record.content === null,
        ),
      ).toBe(true);
    });
  }

  test("does not truncate tool results that are omitted", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexToolTranscript(`BEGIN:${"x".repeat(3_000)}:END`),
      filters: { toolResults: "omit" },
    });

    expect(result.records.some((record) => record.role === "tool")).toBe(false);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      "tool_result_truncated",
    );
  });

  test("keeps generic observations when tool results are omitted", () => {
    const result = normalizeTranscript({
      source: "openhands",
      transcript: fixtureText("openhands/cleanup", "input.json"),
      filters: { toolResults: "omit" },
    });

    expect(result.records.some((record) => record.role === "tool")).toBe(false);
    expect(result.records).toContainEqual({
      role: "observation",
      content: "Environment ready.",
      timestamp: "2026-07-04T08:00:05.000Z",
    });
  });

  test("supports head-only tool-result truncation", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexToolTranscript(`BEGIN:${"x".repeat(200)}:END`),
      bounds: {
        toolResults: { maxCharacters: 80, strategy: "head" },
      },
    });
    const tool = result.records.find((record) => record.role === "tool");

    expect(Array.from(tool?.content ?? "")).toHaveLength(80);
    expect(tool?.content).toStartWith("BEGIN:");
    expect(tool?.content).not.toEndWith(":END");
  });

  test("counts bounds in Unicode code points", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexToolTranscript(`BEGIN:${"😀".repeat(100)}:END`),
      bounds: {
        toolResults: { maxCharacters: 50 },
      },
    });
    const tool = result.records.find((record) => record.role === "tool");

    expect(Array.from(tool?.content ?? "")).toHaveLength(50);
    expect(tool?.content).toStartWith("BEGIN:");
    expect(tool?.content).toEndWith(":END");
    expect(tool?.content).not.toContain("�");
  });

  test("allows individual bounds to be disabled", () => {
    const output = "x".repeat(3_000);
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexToolTranscript(output),
      bounds: {
        toolResults: { maxCharacters: null },
      },
    });
    const tool = result.records.find((record) => record.role === "tool");

    expect(tool?.content).toBe(output);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      "tool_result_truncated",
    );
  });

  test("applies a custom tool-argument bound", () => {
    const transcript = [
      codexMessage("user", "process the content"),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "function_call",
          name: "large_tool",
          call_id: "call_custom_bound",
          arguments: JSON.stringify({ content: "😀".repeat(1_000) }),
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({
      source: "codex",
      transcript,
      bounds: { toolArguments: { maxCharacters: 500 } },
    });
    const assistant = result.records.find(
      (record) => record.role === "assistant" && record.content === null,
    );
    const args = assistant?.tool_calls[0]?.args ?? "";

    expect(Array.from(args).length).toBeLessThanOrEqual(500);
    expect(JSON.parse(args)).toBeObject();
  });

  test("publishes immutable defaults", () => {
    expect(DEFAULT_NORMALIZATION_BOUNDS).toEqual({
      toolArguments: { maxCharacters: 20_000 },
      toolResults: { maxCharacters: 2_500, strategy: "head-tail" },
    });
    expect(Object.isFrozen(DEFAULT_NORMALIZATION_BOUNDS)).toBe(true);
    expect(Object.isFrozen(DEFAULT_NORMALIZATION_BOUNDS.toolResults)).toBe(true);
    expect(DEFAULT_NORMALIZATION_FILTERS).toEqual({
      toolResults: "include",
      systemMessages: "omit",
    });
    expect(Object.isFrozen(DEFAULT_NORMALIZATION_FILTERS)).toBe(true);
  });

  test("rejects invalid bounds", () => {
    expect(() =>
      normalizeTranscript({
        source: "codex",
        transcript: codexMessages("hello", "hi"),
        bounds: { toolResults: { maxCharacters: 0 } },
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));

    expect(() =>
      normalizeTranscript({
        source: "codex",
        transcript: codexMessages("hello", "hi"),
        filters: { systemMessages: true } as never,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));

    expect(() =>
      normalizeTranscript({
        source: "codex",
        transcript: codexMessages("hello", "hi"),
        bounds: {
          toolResults: { strategy: "middle" },
        } as never,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("rejects invalid filters", () => {
    expect(() =>
      normalizeTranscript({
        source: "codex",
        transcript: codexMessages("hello", "hi"),
        filters: { toolResults: "drop" } as never,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));

    expect(() =>
      normalizeTranscript({
        source: "codex",
        transcript: codexMessages("hello", "hi"),
        filters: { unknown: true } as never,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  test("terminates when many argument strings cannot fit at the preferred floor", () => {
    const argumentsObject = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`field_${index}`, "x".repeat(2_500)]),
    );
    const transcript = [
      codexMessage("user", "process the fields"),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "function_call",
          name: "large_tool",
          call_id: "call_large",
          arguments: JSON.stringify(argumentsObject),
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({ source: "codex", transcript });
    const assistant = result.records.find(
      (record) => record.role === "assistant" && record.content === null,
    );
    const args = assistant?.tool_calls[0]?.args;

    expect(args?.length).toBeLessThanOrEqual(20_000);
    expect(JSON.parse(args ?? "null")).toBeObject();
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "tool_arguments_truncated",
    );
  });

  test("enforces the cap when many individually small argument strings overflow it", () => {
    const argumentsObject = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`field_${index}`, "x".repeat(1_000)]),
    );
    const transcript = [
      codexMessage("user", "process the fields"),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "function_call",
          name: "large_tool",
          call_id: "call_many_small",
          arguments: JSON.stringify(argumentsObject),
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({ source: "codex", transcript });
    const assistant = result.records.find(
      (record) => record.role === "assistant" && record.content === null,
    );
    const args = assistant?.tool_calls[0]?.args;

    expect(args?.length).toBeLessThanOrEqual(20_000);
    expect(JSON.parse(args ?? "null")).toBeObject();
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "tool_arguments_truncated",
    );
  });

  test("preserves legacy truncation output when the legacy algorithm fits", () => {
    const original = "x".repeat(40_000);
    const firstKeep = 20_000;
    const first =
      original.slice(0, firstKeep) +
      `\n… [truncated, ${original.length - firstKeep} more chars]`;
    const secondKeep = Math.floor(first.length / 2);
    const expectedValue =
      first.slice(0, secondKeep) +
      `\n… [truncated, ${first.length - secondKeep} more chars]`;
    const transcript = [
      codexMessage("user", "process the content"),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "function_call",
          name: "large_tool",
          call_id: "call_legacy",
          arguments: JSON.stringify({ content: original }),
        },
      }),
    ].join("\n");

    const result = normalizeTranscript({ source: "codex", transcript });
    const assistant = result.records.find(
      (record) => record.role === "assistant" && record.content === null,
    );

    expect(assistant?.tool_calls[0]?.args).toBe(
      JSON.stringify({ content: expectedValue }),
    );
  });

  test("interpolates missing timestamps and reports the repair", () => {
    const transcript = [
      JSON.stringify({
        timestamp: "2026-07-01T12:00:00Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "hello" }],
        },
      }),
      codexMessage("assistant", "hi"),
    ].join("\n");

    const result = normalizeTranscript({ source: "codex", transcript });
    const assistant = result.records.find((record) => record.role === "assistant");

    expect(assistant?.timestamp).toBe("2026-07-01T12:00:01.000Z");
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "timestamps_interpolated", count: 1 }),
    );
  });
});

describe("partial transcript fragments", () => {
  for (const role of ["user", "assistant"] as const) {
    test(`accepts an explicitly partial ${role}-only fragment`, () => {
      const result = normalizeTranscript({
        source: "codex",
        transcript: codexMessage(role, `${role} fragment`),
        sourceContext: { partial: true },
      });

      expect(result.records.map((record) => record.role)).toEqual(["meta", role]);
      expect(() => validateTranscript(result.records, { partial: true })).not.toThrow();
    });
  }

  test("keeps strict whole-transcript validation by default", () => {
    expect(() =>
      normalizeTranscript({
        source: "codex",
        transcript: codexMessage("user", "unanswered question"),
      }),
    ).toThrow(expect.objectContaining({ code: "missing_assistant_records" }));
  });

  test("treats a non-zero source offset as partial", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexMessage("assistant", "continued answer"),
      sourceContext: { baseByteOffset: 4096 },
    });

    expect(result.records.map((record) => record.role)).toEqual(["meta", "assistant"]);
  });

  test("keeps a tool result whose call is outside the fragment", () => {
    const result = normalizeTranscript({
      source: "codex",
      transcript: codexFunctionOutput("call_earlier", "command output"),
      sourceContext: { partial: true },
    });
    const tool = result.records.find((record) => record.role === "tool");

    expect(tool?.tool_call_id).toBe("call_earlier");
    expect(tool?.content).toBe("command output");
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      "orphan_tool_result",
    );
  });
});

describe("validation", () => {
  test("rejects tool arguments that do not encode an object", () => {
    const invalid = [
      { role: "meta", source: "codex" },
      {
        role: "user",
        content: "hello",
        timestamp: "2026-01-01T00:00:00.000Z",
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", name: "tool", args: "[]" }],
        timestamp: "2026-01-01T00:00:01.000Z",
      },
    ];

    expect(() => validateTranscript(invalid)).toThrow(
      "tool-call args must encode a JSON object",
    );
  });
});

describe("content blocks", () => {
  test("decodes Codex reasoning summaries without repeating agent_reasoning events", () => {
    const transcript = [
      JSON.stringify({ type: "session_meta", payload: { id: "codex-session" } }),
      codexMessage("user", "list the tools"),
      // Older writers emit each summary as an event and as a response item.
      JSON.stringify({
        type: "event_msg",
        payload: { type: "agent_reasoning", text: "**Listing tools**" },
      }),
      codexReasoning(["**Listing tools**", "Checking which tools exist."]),
      // Newer writers repeat the summary in an item_completed event.
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: { type: "Reasoning", id: "rs_2", summary_text: ["Picking one."] },
        },
      }),
      codexReasoning(["Picking one."]),
      codexReasoning([]),
      codexMessage("assistant", "done"),
    ].join("\n");

    const result = normalizeTranscript({ source: "codex", transcript });
    expect(
      result.records.flatMap((record) =>
        record.role === "reasoning" ? [record.content] : [],
      ),
    ).toEqual(["**Listing tools**", "Checking which tools exist.", "Picking one."]);

    const canonical = normalizeToCanonical({ source: "codex", transcript });
    const reasoningIds = canonical.records
      .filter((record) => record.record_type === "reasoning")
      .map((record) => record.record_id);
    expect(new Set(reasoningIds).size).toBe(3);
  });

  test("renders Codex image blocks as [image]", () => {
    const image = { type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=" };
    const toolContent = (output: unknown): unknown =>
      normalizeTranscript({ source: "codex", transcript: codexToolTranscript(output) })
        .records.find((record) => record.role === "tool")?.content;

    expect(toolContent([{ type: "input_text", text: "Screenshot saved" }, image])).toBe(
      "Screenshot saved\n[image]",
    );
    expect(toolContent([image])).toBe("[image]");

    const transcript = [
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "What is this?" }, image],
        },
      }),
      codexMessage("assistant", "A chart."),
    ].join("\n");
    const user = normalizeTranscript({ source: "codex", transcript }).records.find(
      (record) => record.role === "user",
    );
    expect(user?.content).toBe("What is this?\n[image]");
  });

  test("renders serialized ATIF image blocks as [image]", () => {
    const contents = [
      // Python repr of an OpenAI-style block list.
      "[{'type': 'input_text', 'text': 'it\\'s \"done\"\\n\\ttab é \\x00 😀'}, {'type': 'input_image', 'image_url': 'data:image/png;base64,iVBORw0KGgo='}]",
      // Python repr of an Anthropic image block.
      `{'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': '/9j/4AAQ'}}`,
      // JSON block list and JSON image block.
      JSON.stringify([
        { type: "text", text: "Done" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      ]),
      JSON.stringify({ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }),
      // A block list its writer cut off still loses the inline base64.
      `[{'type': 'input_image', 'image_url': 'data:image/png;base64,iVBORw0KGgo='}, {'type': 'input_te`,
      // Strings that are not serialized image blocks pass through unchanged.
      `const logo = "data:image/png;base64,iVBORw0KGgo=";`,
      JSON.stringify([{ type: "text", text: "no images here" }]),
      JSON.stringify([{ type: "image", url: "https://example.com/a.png" }, { id: 1 }]),
    ];

    const result = normalizeTranscript({ source: "atif", transcript: atifWithResults(contents) });
    expect(
      result.records.flatMap((record) => (record.role === "tool" ? [record.content] : [])),
    ).toEqual([
      `it's "done"\n\ttab é \u0000 😀\n[image]`,
      "[image]",
      "Done\n[image]",
      "[image]",
      `[{'type': 'input_image', 'image_url': '[image]'}, {'type': 'input_te`,
      ...contents.slice(5),
    ]);
  });

  test("renders Claude Code tool_reference blocks", () => {
    const transcript = [
      JSON.stringify({
        type: "user",
        uuid: "u1",
        message: { role: "user", content: "find the cron tools" },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "toolu_1", name: "ToolSearch", input: { query: "cron" } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        uuid: "u2",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: [
                { type: "tool_reference", tool_name: "CronList" },
                { type: "tool_reference", tool_name: "CronCreate" },
              ],
            },
          ],
        },
      }),
    ].join("\n");

    const tool = normalizeTranscript({ source: "claude-code", transcript }).records.find(
      (record) => record.role === "tool",
    );
    expect(tool?.content).toBe("tool_reference: CronList\ntool_reference: CronCreate");
  });
});

function fixtureText(name: string, file: string): string {
  const url = new URL(`../fixtures/${name}/${file}`, import.meta.url);
  return readFileSync(fileURLToPath(url), "utf8");
}

function codexMessages(user: string, assistant: string): string {
  return [codexMessage("user", user), codexMessage("assistant", assistant)].join("\n");
}

function codexMessage(role: "user" | "assistant", text: string): string {
  return JSON.stringify({
    type: "response_item",
    payload: {
      type: "message",
      role,
      content: [
        {
          type: role === "user" ? "input_text" : "output_text",
          text,
        },
      ],
    },
  });
}

function codexToolTranscript(output: unknown): string {
  return [
    codexMessage("user", "run the command"),
    JSON.stringify({
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: "call_1",
        arguments: "{}",
      },
    }),
    JSON.stringify({
      type: "response_item",
      payload: {
        type: "function_call_output",
        call_id: "call_1",
        output,
      },
    }),
  ].join("\n");
}

function codexFunctionOutput(callId: string, output: string): string {
  return JSON.stringify({
    type: "response_item",
    payload: {
      type: "function_call_output",
      call_id: callId,
      output,
    },
  });
}

function codexReasoning(summaries: string[]): string {
  return JSON.stringify({
    type: "response_item",
    payload: {
      type: "reasoning",
      summary: summaries.map((text) => ({ type: "summary_text", text })),
      encrypted_content: "opaque",
    },
  });
}

function atifWithResults(contents: string[]): string {
  const ids = contents.map((_, index) => `call_${index}`);
  return JSON.stringify({
    schema_version: "ATIF-v1.6",
    session_id: "atif-images",
    agent: { name: "agent", version: "1" },
    steps: [
      { step_id: 1, source: "user", message: "take screenshots" },
      {
        step_id: 2,
        source: "agent",
        message: "",
        tool_calls: ids.map((id) => ({ tool_call_id: id, function_name: "shot", arguments: {} })),
        observation: {
          results: contents.map((content, index) => ({ source_call_id: ids[index], content })),
        },
      },
    ],
  });
}

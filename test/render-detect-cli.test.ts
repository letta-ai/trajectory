import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/cli.js";
import {
  detectSource,
  normalizeToCanonical,
  normalizeTranscript,
  renderTranscript,
  type CanonicalNormalizeInput,
  type NormalizedRecord,
  type TrajectorySource,
} from "../src/index.js";

function fixturePath(name: string, filename: string): string {
  return fileURLToPath(
    new URL(`../fixtures/${name}/${filename}`, import.meta.url),
  );
}

function fixtureText(name: string, filename: string): string {
  return readFileSync(fixturePath(name, filename), "utf8");
}

const detectionFixtures: ReadonlyArray<{
  expected: TrajectorySource;
  name: string;
  file: string;
}> = [
  { expected: "acp", name: "acp/tool-calls", file: "input.jsonl" },
  { expected: "acp", name: "acp/cleanup", file: "input.jsonl" },
  { expected: "atif", name: "atif/tool-calls", file: "input.json" },
  { expected: "atif", name: "atif/cleanup", file: "input.json" },
  { expected: "claude-code", name: "claude-code/tool-call", file: "input.jsonl" },
  { expected: "claude-code", name: "claude-code/cleanup", file: "input.jsonl" },
  { expected: "claude-code", name: "claude-code/subagent", file: "input.jsonl" },
  { expected: "codex", name: "codex/tool-calls", file: "input.jsonl" },
  { expected: "codex", name: "codex/cleanup", file: "input.jsonl" },
  { expected: "copilot-cli", name: "copilot-cli/tool-calls", file: "input.jsonl" },
  { expected: "copilot-cli", name: "copilot-cli/cleanup", file: "input.jsonl" },
  { expected: "cursor", name: "cursor/tool-calls", file: "input.jsonl" },
  { expected: "cursor", name: "cursor/cleanup", file: "input.jsonl" },
  { expected: "droid", name: "droid/happy-path", file: "input.jsonl" },
  { expected: "gemini-cli", name: "gemini-cli/tool-calls", file: "input.json" },
  { expected: "gemini-cli", name: "gemini-cli/cleanup", file: "input.json" },
  { expected: "hermes", name: "hermes/tool-calls", file: "input.json" },
  { expected: "hermes", name: "hermes/cleanup", file: "input.json" },
  { expected: "letta-code", name: "letta-code/tool-calls", file: "input.jsonl" },
  { expected: "letta-code", name: "letta-code/cleanup", file: "input.jsonl" },
  { expected: "pi", name: "omp/tool-calls", file: "input.jsonl" },
  { expected: "pi", name: "openclaw/tool-calls", file: "input.jsonl" },
  { expected: "opencode", name: "opencode/tool-calls", file: "input.json" },
  { expected: "opencode", name: "opencode/cleanup", file: "input.json" },
  { expected: "openhands", name: "openhands/tool-calls", file: "input.json" },
  { expected: "openhands", name: "openhands/cleanup", file: "input.json" },
  { expected: "pi", name: "pi/tool-calls", file: "input.jsonl" },
  { expected: "pi", name: "pi/cleanup", file: "input.jsonl" },
];

describe("detectSource", () => {
  for (const fixture of detectionFixtures) {
    test(`detects ${fixture.name} as ${fixture.expected}`, () => {
      expect(detectSource(fixtureText(fixture.name, fixture.file))).toBe(
        fixture.expected,
      );
    });
  }

  test("prefers claude-code when a Claude Code transcript ends with a non-native user_message line", () => {
    const transcript =
      fixtureText("claude-code/tool-call", "input.jsonl") +
      '\n{"type":"user_message","role":"user","text":"not what I wanted"}\n';
    expect(detectSource(transcript)).toBe("claude-code");
  });

  test("returns null for already-normalized trajectories and unknown input", () => {
    const normalized = JSON.stringify([
      { role: "meta", source: "codex" },
      { role: "user", content: "hi", timestamp: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(detectSource(normalized)).toBeNull();
    expect(detectSource("")).toBeNull();
    expect(detectSource("{}\n")).toBeNull();
    expect(detectSource("not json at all")).toBeNull();
  });

  test("normalizeTranscript accepts source: auto and rejects unknown blobs", () => {
    const transcript = fixtureText("acp/tool-calls", "input.jsonl");
    expect(normalizeTranscript({ source: "auto", transcript })).toEqual(
      normalizeTranscript({ source: "acp", transcript }),
    );
    expect(() =>
      normalizeTranscript({ source: "auto", transcript: "{}" }),
    ).toThrow(expect.objectContaining({ code: "unknown_source" }));
  });

  test("normalizeToCanonical rejects source: auto", () => {
    const transcript = fixtureText("acp/tool-calls", "input.jsonl");
    expect(() =>
      normalizeToCanonical({
        source: "auto",
        transcript,
      } as unknown as CanonicalNormalizeInput),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });
});

describe("renderTranscript", () => {
  const sampleRecords: NormalizedRecord[] = [
    {
      role: "meta",
      source: "claude-code",
      model: "claude-opus-4-6",
      cwd: "/workspace/demo",
      git_branch: "main",
    },
    {
      role: "system",
      content: "Be concise.",
      timestamp: "2026-01-01T00:00:00.000Z",
    },
    {
      role: "user",
      content: "Run the test suite.",
      timestamp: "2026-01-01T00:00:01.000Z",
    },
    {
      role: "reasoning",
      content: "Let's invoke pytest first.",
      timestamp: "2026-01-01T00:00:02.000Z",
    },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", name: "Bash", args: '{"cmd":"pytest"}' }],
      timestamp: "2026-01-01T00:00:03.000Z",
    },
    {
      role: "tool",
      tool_call_id: "c1",
      content: "AssertionError: expected 30",
      ok: false,
      timestamp: "2026-01-01T00:00:04.000Z",
    },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c2", name: "Bash", args: '{"cmd":"true"}' }],
      timestamp: "2026-01-01T00:00:05.000Z",
    },
    {
      role: "tool",
      tool_call_id: "c2",
      content: "",
      ok: true,
      timestamp: "2026-01-01T00:00:06.000Z",
    },
    {
      role: "observation",
      content: "background job exited 0",
      timestamp: "2026-01-01T00:00:07.000Z",
    },
    {
      role: "assistant",
      content: "pytest failed on the timeout assertion.",
      timestamp: "2026-01-01T00:00:08.000Z",
    },
  ];

  test("renders compact text pairing tool calls with results and preserving [ERR]", () => {
    expect(renderTranscript(sampleRecords)).toBe(
      [
        "# claude-code | model=claude-opus-4-6 | cwd=/workspace/demo | branch=main",
        "",
        "[SYSTEM]",
        "Be concise.",
        "",
        "[USER]",
        "Run the test suite.",
        "",
        "[REASONING]",
        "Let's invoke pytest first.",
        "",
        '-> Bash({"cmd":"pytest"})',
        "<= [ERR] AssertionError: expected 30",
        "",
        '-> Bash({"cmd":"true"})',
        "<= (empty)",
        "",
        "[OBS]",
        "background job exited 0",
        "",
        "[ASST]",
        "pytest failed on the timeout assertion.",
      ].join("\n"),
    );
  });

  test("keeps user/assistant messages untruncated by default while bounding tool results head-tail", () => {
    const longUser = "U".repeat(2000) + " VERDICT_TAIL";
    const longOutput = "START " + "x".repeat(1200) + " TRACEBACK_END";
    const records: NormalizedRecord[] = [
      { role: "meta", source: "acp" },
      { role: "user", content: longUser, timestamp: "2026-01-01T00:00:00.000Z" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", name: "execute", args: '{"cmd":"run"}' }],
        timestamp: "2026-01-01T00:00:01.000Z",
      },
      {
        role: "tool",
        tool_call_id: "c1",
        content: longOutput,
        ok: false,
        timestamp: "2026-01-01T00:00:02.000Z",
      },
    ];

    const rendered = renderTranscript(records);
    expect(rendered).toContain(longUser);
    expect(rendered).toContain("START");
    expect(rendered).toContain("TRACEBACK_END");
    expect(rendered).toContain("truncated,");

    const headOnly = renderTranscript(records, {
      maxToolResultChars: 120,
      strategy: "head",
    });
    expect(headOnly).toContain("START");
    expect(headOnly).not.toContain("TRACEBACK_END");

    const unlimited = renderTranscript(records, {
      maxToolArgChars: null,
      maxToolResultChars: null,
    });
    expect(unlimited).toContain(longOutput);
    expect(unlimited).not.toContain("truncated,");
  });

  test("supports omitReasoning, omitTools, omitSystem, and maxMessageChars", () => {
    const dialogOnly = renderTranscript(sampleRecords, {
      omitReasoning: true,
      omitTools: true,
      omitSystem: true,
    });
    expect(dialogOnly).toBe(
      [
        "# claude-code | model=claude-opus-4-6 | cwd=/workspace/demo | branch=main",
        "",
        "[USER]",
        "Run the test suite.",
        "",
        "[ASST]",
        "pytest failed on the timeout assertion.",
      ].join("\n"),
    );

    const clipped = renderTranscript(
      [
        { role: "meta", source: "claude-code" },
        {
          role: "user",
          content: "A".repeat(80),
          timestamp: "2026-01-01T00:00:00.000Z",
        },
      ],
      { maxMessageChars: 50 },
    );
    expect(clipped).toContain("truncated,");
  });

  test("rejects invalid render options", () => {
    expect(() =>
      renderTranscript(sampleRecords, { maxToolResultChars: 0 }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() =>
      renderTranscript(sampleRecords, {
        unknownFlag: true,
      } as unknown as Parameters<typeof renderTranscript>[1]),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });
});

describe("CLI", () => {
  test("detect, normalize, and render raw or normalized files including --obs 0 beyond default normalization cap", () => {
    const dir = mkdtempSync(join(tmpdir(), "trajectory-cli-"));
    try {
      const longOutput = "BEGIN_" + "z".repeat(3500) + "_END";
      const rawPath = join(dir, "raw.jsonl");
      writeFileSync(
        rawPath,
        [
          JSON.stringify({ type: "user_message", text: "Run check" }),
          JSON.stringify({ type: "agent_thought", text: "Think privately" }),
          JSON.stringify({
            type: "tool_call",
            tool_call_id: "t1",
            kind: "execute",
            title: "run-check",
            status: "completed",
            content: [{ type: "content", content: { type: "text", text: longOutput } }],
          }),
          JSON.stringify({ type: "agent_message", text: "Done." }),
        ].join("\n") + "\n",
      );

      const detected = runCli(["detect", rawPath]);
      expect(detected.exitCode).toBe(0);
      expect(detected.stdout).toBe("acp\n");

      const normalized = runCli(["normalize", rawPath, "--obs", "0", "--records-only"]);
      expect(normalized.exitCode).toBe(0);
      const normPath = join(dir, "norm.json");
      writeFileSync(normPath, normalized.stdout);

      // Rendering raw with --obs 0 must not clip at the 2500-char default normalization bound.
      const renderedFull = runCli(["render", rawPath, "--obs", "0", "--omit-reasoning"]);
      expect(renderedFull.exitCode).toBe(0);
      expect(renderedFull.stdout).toContain(longOutput);
      expect(renderedFull.stdout).not.toContain("[REASONING]");

      // Rendering already-normalized JSON directly produces identical text.
      const renderedFromNorm = runCli(["render", normPath, "--obs", "0", "--omit-reasoning"]);
      expect(renderedFromNorm.exitCode).toBe(0);
      expect(renderedFromNorm.stdout).toBe(renderedFull.stdout);

      // Dialog-only mode omits tools and reasoning.
      const dialog = runCli(["render", normPath, "--omit-tools", "--omit-reasoning"]);
      expect(dialog.exitCode).toBe(0);
      expect(dialog.stdout).not.toContain("-> execute");
      expect(dialog.stdout).toContain("[USER]\nRun check");
      expect(dialog.stdout).toContain("[ASST]\nDone.");

      const unknownPath = join(dir, "unknown.txt");
      writeFileSync(unknownPath, "hello world\n");
      expect(runCli(["detect", unknownPath]).exitCode).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

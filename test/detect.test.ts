import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  detectSource,
  normalizeToCanonical,
  normalizeTranscript,
  type CanonicalNormalizeInput,
  type TrajectorySource,
} from "../src/index.js";

function fixtureText(name: string, filename: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/${name}/${filename}`, import.meta.url)),
    "utf8",
  );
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

# trajectory

Normalize agent transcripts from different runtimes into one validated,
model-ready record format.

Agent tools represent the same concepts—messages, reasoning, tool calls, and
tool results—in incompatible native formats. `trajectory` provides one
TypeScript API that turns those formats into deterministic,
structured records for training, evaluation, analysis, and inference.

The caller supplies a transcript string and its source. The one exception is
Deep Agents, whose sessions `normalizeCheckpoint` reads from its local
LangGraph SQLite store by thread ID; see
[`src/adapters/deepagents/`](src/adapters/deepagents/).

## Installation

The TypeScript package is published as
[`@letta-ai/trajectory`](https://www.npmjs.com/package/@letta-ai/trajectory):

```sh
npm install @letta-ai/trajectory
```

The Python wrapper is published as
[`agent-trajectory`](https://pypi.org/project/agent-trajectory/) and imports as
`trajectory`:

```sh
pip install agent-trajectory
```

If publishing fails after the version tag was pushed, run **Publish existing
release tag** on that tag (`gh workflow run publish-existing-tag.yml --ref vX.Y.Z`).
It rebuilds and publishes missing npm/PyPI distributions without another bump
or tag. The retry requires a tag containing this workflow, so it cannot recover
older tags. Do not rerun the bump workflow after a tag was pushed.

## Quick start

```ts
import { normalizeTranscript } from "@letta-ai/trajectory";

const { records, diagnostics } = normalizeTranscript({
  source: "codex",
  transcript: rawJsonl,
});
```

`records` contains the normalized trajectory. `diagnostics` is always present
and is empty when the transcript required no recoverable cleanup.

```json
{
  "records": [
    { "role": "meta", "source": "codex" },
    {
      "role": "user",
      "content": "Check the current directory.",
      "timestamp": "2026-07-10T12:00:00.000Z"
    },
    {
      "role": "assistant",
      "content": null,
      "tool_calls": [
        {
          "id": "call_1",
          "name": "exec_command",
          "args": "{\"cmd\":\"pwd\"}"
        }
      ],
      "timestamp": "2026-07-10T12:00:01.000Z"
    },
    {
      "role": "tool",
      "tool_call_id": "call_1",
      "content": "/workspace",
      "timestamp": "2026-07-10T12:00:02.000Z"
    }
  ],
  "diagnostics": []
}
```

## Supported sources

| `source` | Accepted input format | Normalized `meta.source` |
| --- | --- | --- |
| [`acp`](src/adapters/acp/) | ACP trajectory JSONL (`user_message`, `agent_thought`, `agent_message`, `tool_call`) | `acp` |
| [`atif`](src/adapters/atif/) | ATIF-v1.0 through ATIF-v1.7 whole-trajectory JSON | `atif` |
| [`claude-code`](src/adapters/claude-code/) | Native Claude Code JSONL | `claude-code` |
| [`codex`](src/adapters/codex/) | Native Codex rollout JSONL | `codex` |
| [`copilot-cli`](src/adapters/copilot-cli/) | Native GitHub Copilot CLI event JSONL | `copilot-cli` |
| [`cursor`](src/adapters/cursor/) | Cursor role/message content-block JSONL capture | `cursor` |
| [`droid`](src/adapters/droid/) | Native Droid session JSONL | `droid` |
| [`gemini-cli`](src/adapters/gemini-cli/) | Native Gemini CLI whole-session JSON | `gemini-cli` |
| [`hermes`](src/adapters/hermes/) | Session-store message-row array or a `{ "session": {...}, "messages": [...] }` envelope | `hermes` |
| [`letta-code`](src/adapters/letta-code/) | Letta Code client `transcript.jsonl` | `letta-code` |
| [`omp`](src/adapters/omp/) | Native OMP (Oh My Pi) coding-agent session JSONL (pi-agent session format) | `omp` |
| [`openclaw`](src/adapters/openclaw/) | Native OpenClaw session JSONL (pi-agent session format) | `openclaw` |
| [`opencode`](src/adapters/opencode/) | Native OpenCode `{ "info": ..., "messages": [...] }` session JSON | `opencode` |
| [`openhands`](src/adapters/openhands/) | JSON event array or an events-API `{ "items": [...] }` envelope | `openhands` |
| [`pi`](src/adapters/pi/) | Native pi-coding-agent session JSONL | `pi` |
| [`deepagents`](src/adapters/deepagents/) | Deep Agents CLI LangGraph SQLite store plus `threadId` | `deepagents` |

Tool result records may include `ok: boolean` when the source exposes an
authoritative structured outcome, such as Pi/OpenClaw `isError`, Claude Code
`is_error`, Letta Code `resultOk`, OpenHands/Cursor `is_error`,
ACP/OpenCode/Gemini terminal state, or Copilot CLI `success`. The field is omitted
when the source does not expose a reliable status; result text is never
interpreted as success or failure.

Each adapter lives in its own folder under [`src/adapters/`](src/adapters/)
with a README documenting the exact input contract, decoding behavior, and
what the adapter drops.

## Listing local trajectories

`listTrajectories()` enumerates the sessions in a source's standard local
store, newest first, with cursor pagination. It is a discovery layer beside
normalization — `normalizeTranscript()` itself never touches the filesystem.
ACP, ATIF, Copilot CLI, Cursor, Gemini CLI, and OpenCode are export-only input
contracts and intentionally return `listing_unavailable`; callers locate and
read the exports themselves.

```ts
import { listTrajectories } from "@letta-ai/trajectory";

let cursor: string | undefined;
do {
  const page = await listTrajectories({ source: "claude-code", limit: 100, cursor });
  for (const item of page.items) {
    // item.id, item.path, item.updatedAt?, item.title?, item.sizeBytes?
  }
  cursor = page.nextCursor;
} while (cursor);
```

## Normalized records

A trajectory is an ordered array containing:

- One leading `meta` record identifying the source and available session
  metadata.
- Optional system message records when `filters.systemMessages` is explicitly
  set to `"include"`; system messages are omitted by default.
- Generic `observation` records for environment feedback that cannot be
  attributed to one specific tool call, such as merged terminal output.
- `user` and assistant prose records.
- Optional `reasoning` records when the source exposes reasoning.
- Assistant tool-call records with stable IDs and stringified JSON-object
  arguments.
- `tool` records linked to earlier calls by `tool_call_id`.

Every conversational record has an ISO timestamp. The complete contract is
available as both runtime validation and
[`schema/trajectory-v1.schema.json`](schema/trajectory-v1.schema.json).

The public function is:

```ts
normalizeTranscript(input: NormalizeInput): NormalizeResult
```

## Source detection, compact rendering, and CLI

`detectSource(transcript)` (Python: `detect_source(transcript)`) identifies a
supported transcript source from raw content, or returns `null` / `None` when
unrecognized. `pi`, `openclaw`, and `omp` share the same pi-agent session wire
format and detect as `"pi"`. `normalizeTranscript` (and Python
`normalize_transcript` / `normalize_many`) also accept `source: "auto"`;
`normalizeToCanonical` requires an explicit source so canonical record
identities never depend on format sniffing.

`renderTranscript(records, options?)` (Python: `render_records(records, ...)`)
projects `NormalizedRecord[]` into compact, readable text (`[USER]`, `[ASST]`,
`[REASONING]`, `-> tool(args)`, `<= output`, `[OBS]`). By default, messages
stay untruncated (`maxMessageChars: null`), while tool arguments (400 chars)
and tool results (600 chars) are bounded using `head-tail` truncation. Set a
limit to `null` (or `0` on the CLI) for unlimited output, or pass
`omitReasoning` / `omitTools` / `omitSystem`.

Both packages ship a `trajectory` CLI (also runnable as `python3 -m trajectory`):

```sh
trajectory detect raw.jsonl
trajectory normalize raw.jsonl --records-only > normalized.json
trajectory render normalized.json --args 400 --obs 600 --omit-reasoning
trajectory render raw.jsonl --obs 0
```

## Imported conversations (separate API)

Slack channels are multi-party conversations, not agent execution traces. They use
an independent [conversation schema](schema/conversation-v1.schema.json) and API:

```ts
import { normalizeConversation } from "@letta-ai/trajectory/conversations";

const { records, diagnostics } = normalizeConversation({
  source: "slack",
  transcript: rawJsonl, // one channel's messages, as fetched
  channel: "C0AB…",
  channelName: "eng-deploys", // optional
  users, // optional users.list rows, for display names and bot flags
});
```

One channel is one conversation: a leading `meta` with a participants table,
then top-level posts in time order with thread replies nested once under their
root. Python exposes `normalize_conversation` from `trajectory.conversations`.
The format does not extend `NormalizedRecord`, `normalizeTranscript`, or
`normalizeToCanonical`; agent schemas and canonical schema version remain
unchanged.

See [CONVERSATIONS.md](CONVERSATIONS.md) for the contract and
[Slack](src/adapters/slack/) for thread assembly and supported content. Slack is
the only conversation adapter in V0. Speaker names, reaction counts, and file
placeholders are supported; recipients, file contents, and other message metadata
remain deferred.

## Adding a source

Each native format is implemented as a focused adapter that decodes source
events into the shared internal message/tool contract. Common validation,
linking, repair, timestamp handling, and bounds remain in the normalization
core.

Use [`prompts/add-source.md`](prompts/add-source.md) with a coding agent to add
a source from a local transcript corpus. The prompt covers privacy-safe corpus
inspection, sanitized fixtures, compatibility checks, and the transcript-only
API boundary.

## Development

Requires Node.js 20+ and [Bun](https://bun.sh/) for development:

```sh
bun install
bun run check
```

`bun run check` runs typechecking, the complete test suite, and the package
build. It also regenerates the JavaScript runtime embedded in the Python wheel
and fails if the committed bundle was stale. Run the Python parity suite with:

```sh
PYTHONPATH=python/src python3 -m unittest discover -s python/tests -v
```

See [`PARITY.md`](PARITY.md) for compatibility checks performed against real
transcript corpora and production source adapters.
See [`SOURCE_VERSION_AUDIT.md`](SOURCE_VERSION_AUDIT.md) for the privacy-safe
source-version inventory, observed format families, and current decoder gaps.

## License

Apache-2.0. See [`LICENSE`](LICENSE).

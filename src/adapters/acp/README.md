# acp

ACP (Agent Client Protocol) trajectory JSONL export (`acp_trajectory.jsonl`),
one JSON event object per line.

Recognized event types:

- `user_message` — decoded as a `user` message from `text`.
- `agent_message` — decoded as an `assistant` message from `text`.
- `agent_thought` — decoded as a `reasoning` record from `text`.
- `tool_call` — decoded as an assistant `tool_call` (using `tool_call_id` or a
  deterministic `acp_<line>` fallback, `kind` or `name` as the tool name, and
  `rawInput` or `{ "title": ... }` as arguments) paired with a `tool` result when
  the event carries output or a terminal `status` (`completed` → `ok: true`,
  `failed` → `ok: false`). Non-terminal calls (`pending`, `in_progress`) with no
  output emit only the tool call.

Tool-call `content` items support ACP `content` wrappers (`text`, `image` →
`[image]`, `audio` → `[audio]`, `resource`, `resource_link`), `diff` entries
(`path`, `oldText`, `newText`), `terminal` entries (`terminalId`), and direct
text blocks, falling back to `rawOutput` when `content` yields no text.

ACP trajectory exports carry no native session-group identifier or per-row
record id, so canonical normalization anchors records by UTF-8 JSONL byte
offset (`location` identity) and requires `sourceContext.groupId`.

Dropped input:

- Malformed or non-object JSON lines (`invalid_json_line` /
  `non_object_json_line`).
- Unknown ACP event types (`noise_record_dropped`).
- Empty or whitespace-only message/thought text (omitted by core).

## Listing

ACP trajectories are export-only inputs with no standard local session store;
`listTrajectories({ source: "acp" })` throws `listing_unavailable`.

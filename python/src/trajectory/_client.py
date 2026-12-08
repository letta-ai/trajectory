"""Subprocess transport for the bundled trajectory runtime."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from collections.abc import Iterable, Mapping, Sequence
from functools import lru_cache
from pathlib import Path
from typing import cast

from ._errors import NodeUnavailableError, NormalizationError, TrajectoryRuntimeError
from ._types import (
    AnyTrajectorySource,
    AutoTrajectorySource,
    ListTrajectoriesResult,
    NormalizationBounds,
    NormalizationFilters,
    NormalizationErrorCode,
    NormalizedRecord,
    NormalizeInput,
    NormalizeRequest,
    NormalizeResult,
    RenderOptions,
    SourceContext,
    ToolResultTruncationStrategy,
    TrajectorySource,
)

_PROTOCOL_VERSION = 1
_MINIMUM_NODE_MAJOR = 20
_CLI_PATH = Path(__file__).parent / "_vendor" / "trajectory-cli.mjs"
_UNSET = object()


def detect_source(transcript: str) -> TrajectorySource | None:
    """Identify the native transcript source from raw transcript text.

    Returns ``None`` when the input does not match a supported source format.
    """

    result = cast(
        dict[str, object],
        normalize_many([cast(NormalizeRequest, {"detect": {"transcript": transcript}})])[0],
    )
    source = result.get("source")
    return cast(TrajectorySource, source) if isinstance(source, str) else None


def render_records(
    records: Sequence[NormalizedRecord],
    *,
    max_tool_arg_chars: int | None | object = _UNSET,
    max_tool_result_chars: int | None | object = _UNSET,
    max_message_chars: int | None | object = _UNSET,
    strategy: ToolResultTruncationStrategy | None = None,
    omit_reasoning: bool = False,
    omit_tools: bool = False,
    omit_system: bool = False,
) -> str:
    """Render normalized trajectory records as compact, readable text."""

    options: RenderOptions = {}
    if max_tool_arg_chars is not _UNSET:
        options["maxToolArgChars"] = cast(int | None, max_tool_arg_chars)
    if max_tool_result_chars is not _UNSET:
        options["maxToolResultChars"] = cast(int | None, max_tool_result_chars)
    if max_message_chars is not _UNSET:
        options["maxMessageChars"] = cast(int | None, max_message_chars)
    if strategy is not None:
        options["strategy"] = strategy
    if omit_reasoning:
        options["omitReasoning"] = True
    if omit_tools:
        options["omitTools"] = True
    if omit_system:
        options["omitSystem"] = True

    payload: dict[str, object] = {"records": list(records)}
    if options:
        payload["options"] = options
    result = cast(
        dict[str, object],
        normalize_many([cast(NormalizeRequest, {"render": payload})])[0],
    )
    text = result.get("text")
    if not isinstance(text, str):
        raise TrajectoryRuntimeError("The trajectory runtime returned invalid rendered text.")
    return text


def _render_raw_input(
    raw: str,
    *,
    source: AutoTrajectorySource | None = None,
    options: RenderOptions | None = None,
) -> str:
    payload: dict[str, object] = {"raw": raw}
    if source is not None:
        payload["source"] = source
    if options:
        payload["options"] = options
    result = cast(
        dict[str, object],
        normalize_many([cast(NormalizeRequest, {"renderInput": payload})])[0],
    )
    text = result.get("text")
    if not isinstance(text, str):
        raise TrajectoryRuntimeError("The trajectory runtime returned invalid rendered text.")
    return text


def normalize_transcript(
    *,
    source: AutoTrajectorySource,
    transcript: str,
    bounds: NormalizationBounds | None = None,
    filters: NormalizationFilters | None = None,
    source_context: SourceContext | None = None,
) -> NormalizeResult:
    """Normalize one native transcript or an explicitly partial fragment.

    ``source_context`` mirrors the TypeScript ``sourceContext`` input. Set
    ``{"partial": True}`` for an offset-zero fragment; a non-zero
    ``baseByteOffset`` also implies partial mode.
    """

    request: NormalizeInput = {"source": source, "transcript": transcript}
    if bounds is not None:
        request["bounds"] = bounds
    if filters is not None:
        request["filters"] = filters
    if source_context is not None:
        request["sourceContext"] = source_context
    return normalize_many([request])[0]


def normalize_checkpoint(
    *,
    thread_id: str,
    path: str | Path | None = None,
    bounds: NormalizationBounds | None = None,
    filters: NormalizationFilters | None = None,
    python_executable: str | None = None,
) -> NormalizeResult:
    """Normalize one Deep Agents thread from its LangGraph SQLite store.

    ``path`` defaults to the Deep Agents CLI store, ``~/.deepagents/sessions.db``.
    """

    checkpoint: dict[str, str] = {
        "threadId": thread_id,
        "pythonExecutable": python_executable or sys.executable,
    }
    if path is not None:
        checkpoint["path"] = str(path)
    request: NormalizeRequest = {
        "source": "deepagents",
        "checkpoint": checkpoint,
    }
    if bounds is not None:
        request["bounds"] = bounds
    if filters is not None:
        request["filters"] = filters
    return normalize_many([request])[0]


def list_trajectories(
    *,
    source: AnyTrajectorySource,
    root: str | Path | None = None,
    cursor: str | None = None,
    limit: int | None = None,
) -> ListTrajectoriesResult:
    """List the trajectories in a source's local store, newest first.

    Returns ``{"items": [...], "nextCursor": ...}``; ``nextCursor`` is present
    exactly when more items remain. ``root`` overrides the source's standard
    store location.
    """

    query: dict[str, object] = {"source": source}
    if root is not None:
        query["root"] = str(root)
    if cursor is not None:
        query["cursor"] = cursor
    if limit is not None:
        query["limit"] = limit
    result = normalize_many([cast(NormalizeRequest, {"list": query})])[0]
    return cast(ListTrajectoriesResult, result)


def normalize_many(inputs: Iterable[NormalizeRequest]) -> list[NormalizeResult]:
    """Normalize multiple transcript or checkpoint requests in one Node.js subprocess.

    Results preserve input order. If a transcript fails, ``NormalizationError``
    identifies its zero-based ``input_index``.
    """

    raw_requests = list(inputs)
    if not raw_requests:
        return []
    requests: list[dict[str, object]] = []
    for index, request in enumerate(raw_requests):
        if not isinstance(request, Mapping):
            raise TypeError(f"Input {index} must be a mapping.")
        normalized_request = dict(request)
        if normalized_request.get("source") == "deepagents":
            checkpoint = normalized_request.get("checkpoint")
            if isinstance(checkpoint, Mapping):
                normalized_checkpoint = dict(checkpoint)
                normalized_checkpoint.setdefault("pythonExecutable", sys.executable)
                normalized_request["checkpoint"] = normalized_checkpoint
        requests.append(normalized_request)

    payload = json.dumps(
        {"version": _PROTOCOL_VERSION, "requests": requests},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    completed = _run_bridge(payload)
    try:
        response = json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise TrajectoryRuntimeError(
            "The trajectory runtime returned invalid JSON."
        ) from error

    if not isinstance(response, dict) or response.get("version") != _PROTOCOL_VERSION:
        raise TrajectoryRuntimeError(
            "The trajectory runtime protocol version did not match."
        )
    results = response.get("results")
    if not isinstance(results, list) or len(results) != len(requests):
        raise TrajectoryRuntimeError(
            "The trajectory runtime returned an invalid result count."
        )

    normalized: list[NormalizeResult] = []
    for index, item in enumerate(results):
        if not isinstance(item, dict):
            raise TrajectoryRuntimeError(
                f"The trajectory runtime returned an invalid result at index {index}."
            )
        if item.get("ok") is True and isinstance(item.get("result"), dict):
            normalized.append(cast(NormalizeResult, item["result"]))
            continue
        normalization_error = item.get("error")
        if item.get("ok") is False and isinstance(normalization_error, dict):
            code = normalization_error.get("code")
            message = normalization_error.get("message")
            if isinstance(code, str) and isinstance(message, str):
                if code == "internal_error":
                    raise TrajectoryRuntimeError(
                        f"Trajectory runtime error for input {index}: {message}"
                    )
                raise NormalizationError(
                    cast(NormalizationErrorCode, code), message, input_index=index
                )
        raise TrajectoryRuntimeError(
            f"The trajectory runtime returned an invalid result at index {index}."
        )
    return normalized


def _run_bridge(payload: str) -> subprocess.CompletedProcess[str]:
    node = _node_executable()
    if not _CLI_PATH.is_file():
        raise TrajectoryRuntimeError(
            f"The bundled trajectory runtime is missing at {_CLI_PATH}."
        )
    try:
        return subprocess.run(
            [node, str(_CLI_PATH)],
            input=payload,
            text=True,
            encoding="utf-8",
            capture_output=True,
            check=True,
        )
    except subprocess.CalledProcessError as error:
        detail = error.stderr.strip() or f"exit status {error.returncode}"
        raise TrajectoryRuntimeError(
            f"The trajectory runtime failed: {detail}"
        ) from error
    except OSError as error:
        raise TrajectoryRuntimeError(
            f"Could not execute the trajectory runtime: {error}"
        ) from error


@lru_cache(maxsize=1)
def _node_executable() -> str:
    node = shutil.which("node")
    if node is None:
        raise NodeUnavailableError("trajectory requires Node.js 20 or newer.")
    try:
        completed = subprocess.run(
            [node, "--version"],
            text=True,
            encoding="utf-8",
            capture_output=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError) as error:
        raise NodeUnavailableError(
            "trajectory could not determine the installed Node.js version."
        ) from error
    match = re.fullmatch(r"v(\d+)(?:\.\d+){2}\s*", completed.stdout)
    if match is None or int(match.group(1)) < _MINIMUM_NODE_MAJOR:
        version = completed.stdout.strip() or "unknown"
        raise NodeUnavailableError(
            f"trajectory requires Node.js 20 or newer; found {version}."
        )
    return node

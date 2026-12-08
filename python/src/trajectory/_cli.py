"""Command-line interface for trajectory (python -m trajectory / trajectory)."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import cast

from ._client import _render_raw_input, detect_source, normalize_transcript
from ._errors import NormalizationError, TrajectoryRuntimeError
from ._types import (
    AutoTrajectorySource,
    NormalizationBounds,
    NormalizationFilters,
    RenderOptions,
    ToolResultBounds,
    ToolResultTruncationStrategy,
)


def _non_negative_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError(
            "must be a non-negative integer (0 = unlimited)"
        ) from error
    if parsed < 0:
        raise argparse.ArgumentTypeError(
            "must be a non-negative integer (0 = unlimited)"
        )
    return parsed


def _read_input(path: str) -> str:
    if path == "-":
        return sys.stdin.read()
    return Path(path).read_text(encoding="utf-8")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="trajectory",
        description="Detect, normalize, and render agent transcripts.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    render_parser = subparsers.add_parser(
        "render",
        help="Render a normalized or raw transcript as compact text.",
    )
    render_parser.add_argument("path", help="Transcript file path, or '-' for stdin.")
    render_parser.add_argument(
        "--source",
        default=None,
        help="Explicit source or 'auto' (default: auto for raw input).",
    )
    render_parser.add_argument(
        "--args",
        dest="max_args",
        type=_non_negative_int,
        default=None,
        help="Max tool-arg chars, 0 = unlimited (default: 400).",
    )
    render_parser.add_argument(
        "--obs",
        dest="max_obs",
        type=_non_negative_int,
        default=None,
        help="Max tool-result/observation chars, 0 = unlimited (default: 600).",
    )
    render_parser.add_argument(
        "--msg",
        dest="max_msg",
        type=_non_negative_int,
        default=None,
        help="Max message/reasoning chars, 0 = unlimited (default: 0).",
    )
    render_parser.add_argument(
        "--strategy",
        choices=("head", "head-tail"),
        default=None,
        help="Truncation strategy (default: head-tail).",
    )
    render_parser.add_argument(
        "--omit-reasoning",
        action="store_true",
        help="Omit reasoning records.",
    )
    render_parser.add_argument(
        "--omit-tools",
        action="store_true",
        help="Omit tool calls, tool results, and observations.",
    )
    render_parser.add_argument(
        "--omit-system",
        action="store_true",
        help="Omit system message records.",
    )

    norm_parser = subparsers.add_parser(
        "normalize",
        help="Normalize a raw transcript to JSON.",
    )
    norm_parser.add_argument("path", help="Transcript file path, or '-' for stdin.")
    norm_parser.add_argument(
        "--source",
        default="auto",
        help="Explicit source or 'auto' (default: auto).",
    )
    norm_parser.add_argument(
        "--args",
        dest="max_args",
        type=_non_negative_int,
        default=None,
        help="Max tool-arg chars, 0 = unlimited.",
    )
    norm_parser.add_argument(
        "--obs",
        dest="max_obs",
        type=_non_negative_int,
        default=None,
        help="Max tool-result chars, 0 = unlimited.",
    )
    norm_parser.add_argument(
        "--strategy",
        choices=("head", "head-tail"),
        default=None,
        help="Tool-result truncation strategy.",
    )
    norm_parser.add_argument(
        "--omit-tool-results",
        action="store_true",
        help="Omit tool result records.",
    )
    norm_parser.add_argument(
        "--include-system",
        action="store_true",
        help="Include system message records.",
    )
    norm_parser.add_argument(
        "--records-only",
        action="store_true",
        help="Output only the NormalizedRecord[] array.",
    )

    detect_parser = subparsers.add_parser(
        "detect",
        help="Detect the transcript source format.",
    )
    detect_parser.add_argument("path", help="Transcript file path, or '-' for stdin.")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    try:
        raw = _read_input(args.path)
        if args.command == "detect":
            source = detect_source(raw)
            if source is None:
                sys.stderr.write("Could not detect a supported trajectory source.\n")
                return 1
            sys.stdout.write(f"{source}\n")
            return 0

        if args.command == "normalize":
            bounds: NormalizationBounds = {}
            if args.max_args is not None:
                bounds["toolArguments"] = {
                    "maxCharacters": None if args.max_args == 0 else args.max_args
                }
            if args.max_obs is not None or args.strategy is not None:
                tool_results: dict[str, object] = {}
                if args.max_obs is not None:
                    tool_results["maxCharacters"] = (
                        None if args.max_obs == 0 else args.max_obs
                    )
                if args.strategy is not None:
                    tool_results["strategy"] = args.strategy
                bounds["toolResults"] = cast(ToolResultBounds, tool_results)
            filters: NormalizationFilters = {}
            if args.omit_tool_results:
                filters["toolResults"] = "omit"
            if args.include_system:
                filters["systemMessages"] = "include"

            result = normalize_transcript(
                source=cast(AutoTrajectorySource, args.source),
                transcript=raw,
                bounds=bounds or None,
                filters=filters or None,
            )
            payload: object = result["records"] if args.records_only else result
            sys.stdout.write(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
            return 0

        options: RenderOptions = {}
        if args.max_args is not None:
            options["maxToolArgChars"] = None if args.max_args == 0 else args.max_args
        if args.max_obs is not None:
            options["maxToolResultChars"] = None if args.max_obs == 0 else args.max_obs
        if args.max_msg is not None:
            options["maxMessageChars"] = None if args.max_msg == 0 else args.max_msg
        if args.strategy is not None:
            options["strategy"] = cast(ToolResultTruncationStrategy, args.strategy)
        if args.omit_reasoning:
            options["omitReasoning"] = True
        if args.omit_tools:
            options["omitTools"] = True
        if args.omit_system:
            options["omitSystem"] = True

        text = _render_raw_input(
            raw,
            source=cast(AutoTrajectorySource | None, args.source),
            options=options or None,
        )
        if text:
            sys.stdout.write(f"{text}\n")
        return 0
    except NormalizationError as error:
        sys.stderr.write(f"{error.code}: {error.message}\n")
        return 1
    except (OSError, TrajectoryRuntimeError) as error:
        sys.stderr.write(f"{error}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

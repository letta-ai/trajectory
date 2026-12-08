import type { ToolResultTruncationStrategy } from "./types.js";

export function truncateText(
  text: string,
  limit: number,
  strategy: ToolResultTruncationStrategy,
): string {
  const textLength = codePointLength(text);
  if (textLength <= limit) return text;

  let low = 0;
  let high = Math.min(textLength - 1, limit);
  let keep = -1;
  let marker = "";
  while (low <= high) {
    const candidateKeep = Math.floor((low + high) / 2);
    const candidateMarker = truncationMarker(textLength - candidateKeep);
    if (candidateKeep + codePointLength(candidateMarker) <= limit) {
      keep = candidateKeep;
      marker = candidateMarker;
      low = candidateKeep + 1;
    } else {
      high = candidateKeep - 1;
    }
  }

  // Extremely small user-supplied limits cannot fit the descriptive marker.
  if (keep < 0) {
    marker = sliceCodePoints("…", 0, limit);
    keep = limit - codePointLength(marker);
  }

  if (strategy === "head") {
    return sliceCodePoints(text, 0, keep) + marker;
  }
  const headLength = Math.ceil(keep / 2);
  const tailLength = keep - headLength;
  return (
    sliceCodePoints(text, 0, headLength) +
    marker +
    (tailLength > 0
      ? sliceCodePoints(text, textLength - tailLength, textLength)
      : "")
  );
}

export function truncationMarker(remaining: number): string {
  return `\n… [truncated, ${remaining} more chars]`;
}

export function codePointLength(text: string): number {
  let length = 0;
  for (const _character of text) length += 1;
  return length;
}

export function sliceCodePoints(
  text: string,
  start: number,
  end?: number,
): string {
  const stop = end ?? Number.POSITIVE_INFINITY;
  let result = "";
  let index = 0;
  for (const character of text) {
    if (index >= stop) break;
    if (index >= start) result += character;
    index += 1;
  }
  return result;
}

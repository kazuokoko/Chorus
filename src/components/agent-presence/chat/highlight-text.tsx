"use client";

// Highlight search matches inside plain text without dangerouslySetInnerHTML.
// Splits the text into unhighlighted/highlighted segments using the match ranges
// returned by the timeline API (or computed client-side from the query).
//
// Tô sáng kết quả tìm kiếm trong văn bản thuần, dùng vị trí khớp do API trả về
// (hoặc tự tính từ từ khoá) để cắt chuỗi thành các đoạn highlight, không dùng
// dangerouslySetInnerHTML.

import type { TimelineEventMatch } from "@/services/daemon-session.service";
import { timelineMatchKey } from "./timeline-utils";

export interface HighlightSegment {
  text: string;
  match: TimelineEventMatch | null;
}

/**
 * Compute non-overlapping case-insensitive ranges for `query` in `text`.
 * Tính các khoảng khớp không chồng lấn (không phân biệt hoa thường) của `query`.
 */
function computeRanges(text: string, query: string): TimelineEventMatch[] {
  const needle = query.trim();
  if (!needle) return [];
  const haystack = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const ranges: TimelineEventMatch[] = [];
  let from = 0;
  while (from <= haystack.length - lowerNeedle.length) {
    const index = haystack.indexOf(lowerNeedle, from);
    if (index === -1) break;
    ranges.push({ field: "", offset: index, length: lowerNeedle.length });
    from = index + Math.max(1, lowerNeedle.length);
  }
  return ranges;
}

/**
 * Split `text` into alternating plain/highlight segments.
 * Cắt `text` thành các đoạn xen kẽ văn bản thường / được highlight.
 */
export function buildHighlightSegments(
  text: string,
  field: string,
  matches?: TimelineEventMatch[] | null,
  query?: string,
): HighlightSegment[] {
  if (!text) return [];
  const explicit = (matches ?? []).filter((m) => m.field === field);
  const ranges =
    explicit.length > 0
      ? explicit
      : query && query.trim().length > 0
        ? computeRanges(text, query)
        : [];
  if (ranges.length === 0) return [{ text, match: null }];

  // Sort + clamp + skip overlapping ranges so slicing never misbehaves on
  // malformed server data.
  const sorted = [...ranges]
    .map((match) => ({
      field,
      offset: Math.max(0, Math.min(text.length, match.offset)),
      length: Math.max(0, match.length),
    }))
    .filter((match) => match.length > 0)
    .sort((a, b) => a.offset - b.offset);

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const range of sorted) {
    if (range.offset < cursor) continue;
    if (range.offset > cursor) {
      segments.push({ text: text.slice(cursor, range.offset), match: null });
    }
    const end = Math.min(text.length, range.offset + range.length);
    if (end > range.offset) {
      segments.push({ text: text.slice(range.offset, end), match: range });
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: null });
  }
  return segments;
}

export function HighlightText({
  text,
  field,
  eventId,
  matches,
  query,
  activeMatchKey,
}: {
  text: string;
  /** Which event field these matches belong to (e.g. `message.text`, `toolEvent.output`). */
  field: string;
  /** Event id used to key the active match (matches `TimelineMatch.eventId`). */
  eventId?: string;
  matches?: TimelineEventMatch[] | null;
  query?: string;
  activeMatchKey?: string | null;
}) {
  const segments = buildHighlightSegments(text, field, matches, query);
  if (segments.length === 1 && !segments[0].match) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) => {
        if (!segment.match) return <span key={index}>{segment.text}</span>;
        const key =
          eventId !== undefined
            ? timelineMatchKey(eventId, field, segment.match.offset)
            : null;
        const active = key !== null && key === activeMatchKey;
        return (
          <mark
            key={index}
            data-search-match="true"
            data-match-active={active ? "true" : undefined}
            className={
              active
                ? "rounded bg-primary/35 px-0.5 text-foreground ring-2 ring-primary"
                : "rounded bg-yellow-200/70 px-0.5 text-foreground dark:bg-yellow-500/30"
            }
          >
            {segment.text}
          </mark>
        );
      })}
    </>
  );
}

// Pure helpers for the conversation timeline UI (event ordering, search matches,
// query-string building). Kept free of React / server imports so they can be unit
// tested and reused from client components without pulling the Prisma service.
//
// Các hàm thuần cho timeline hội thoại: sắp xếp event, gom vị trí khớp tìm kiếm và
// dựng query string. Không phụ thuộc React hay service phía server để dùng an toàn
// trong client component và dễ test.

import type {
  TimelineEvent,
  TimelineEventMatch,
  TimelineType,
} from "@/services/daemon-session.service";

/** All timeline event types, in the same canonical order as the API enum. */
export const TIMELINE_TYPE_OPTIONS: readonly TimelineType[] = [
  "user",
  "assistant",
  "tool",
  "status",
  "error",
];

/** Page size used when searching/filtering the timeline (events per page). */
export const TIMELINE_SEARCH_PAGE_SIZE = 50;
/** Page size used for the default (unfiltered) timeline fetch — large enough to
 * include recent tool events for the turn bands without an extra request. */
export const TIMELINE_DEFAULT_PAGE_SIZE = 200;

/** One flattened search match with a stable key for prev/next navigation. */
export interface TimelineMatchRef {
  key: string;
  eventId: string;
  field: string;
  offset: number;
  length: number;
}

/**
 * Build the stable key identifying a single search match across pages.
 * Tạo khoá ổn định cho một vị trí khớp để điều hướng prev/next qua nhiều trang.
 */
export function timelineMatchKey(
  eventId: string,
  field: string,
  offset: number,
): string {
  return `${eventId}:${field}:${offset}`;
}

/**
 * Compare two timeline events in rendering order (turnSeq, seq, createdAt, id),
 * mirroring the server's `compareTimelineKeys` so locally merged pages keep the
 * same order as the API response.
 * So sánh thứ tự hiển thị của hai event giống phía server để gộp trang cục bộ
 * không làm lệch thứ tự.
 */
export function compareTimelineEvents(a: TimelineEvent, b: TimelineEvent): number {
  if (a.turnSeq !== b.turnSeq) return a.turnSeq - b.turnSeq;
  if (a.seq !== b.seq) return a.seq - b.seq;
  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  if (Number.isNaN(timeA) && !Number.isNaN(timeB)) return -1;
  if (!Number.isNaN(timeA) && Number.isNaN(timeB)) return 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Merge two timeline event lists by id, de-duplicated (the incoming copy wins
 * when the same event appears twice) and sorted in rendering order.
 * Gộp hai danh sách event theo id, bỏ trùng (bản mới thắng) và sắp xếp theo
 * thứ tự hiển thị.
 */
export function mergeTimelineEvents(
  existing: TimelineEvent[],
  incoming: TimelineEvent[],
): TimelineEvent[] {
  const byId = new Map<string, TimelineEvent>();
  for (const event of existing) byId.set(event.id, event);
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()].sort(compareTimelineEvents);
}

/**
 * Attach page-level `matches` back onto each event that didn't carry its own
 * `event.matches` field (defensive for older/partial API shapes).
 * Gắn danh sách `matches` cấp trang vào từng event nếu event chưa có sẵn.
 */
export function attachPageMatches(
  events: TimelineEvent[],
  pageMatches:
    | Array<TimelineEventMatch & { eventId: string }>
    | undefined,
): TimelineEvent[] {
  if (!pageMatches || pageMatches.length === 0) return events;
  const byEvent = new Map<string, TimelineEventMatch[]>();
  for (const match of pageMatches) {
    const bucket = byEvent.get(match.eventId);
    const entry: TimelineEventMatch = {
      field: match.field,
      offset: match.offset,
      length: match.length,
    };
    if (bucket) bucket.push(entry);
    else byEvent.set(match.eventId, [entry]);
  }
  return events.map((event) => {
    if (event.matches && event.matches.length > 0) return event;
    const fallback = byEvent.get(event.id);
    return fallback && fallback.length > 0 ? { ...event, matches: fallback } : event;
  });
}

/**
 * Flatten every event's search match ranges into an ordered list of match
 * references (event order, then match order) for highlight + prev/next.
 * Trải phẳng các vị trí khớp của mọi event theo thứ tự hiển thị để highlight
 * và điều hướng prev/next.
 */
export function flattenTimelineMatches(
  events: TimelineEvent[],
  query: string | null | undefined,
): TimelineMatchRef[] {
  const needle = typeof query === "string" ? query.trim() : "";
  if (!needle) return [];
  const sorted = [...events].sort(compareTimelineEvents);
  const matches: TimelineMatchRef[] = [];
  for (const event of sorted) {
    const eventMatches = event.matches ?? [];
    for (const match of eventMatches) {
      matches.push({
        key: timelineMatchKey(event.id, match.field, match.offset),
        eventId: event.id,
        field: match.field,
        offset: match.offset,
        length: match.length,
      });
    }
  }
  return matches;
}

/**
 * Build the timeline endpoint URL for a session with q / type / cursor params.
 * Dựng URL endpoint timeline cho một session với các tham số q / type / cursor.
 */
export function buildTimelineUrl(
  sessionUuid: string,
  opts: {
    q?: string;
    types?: readonly TimelineType[];
    limit?: number;
    before?: string | null;
    after?: string | null;
  } = {},
): string {
  const params = new URLSearchParams();
  params.set("limit", String(opts.limit ?? TIMELINE_SEARCH_PAGE_SIZE));
  const q = opts.q?.trim();
  if (q) params.set("q", q);
  if (
    opts.types &&
    opts.types.length > 0 &&
    opts.types.length < TIMELINE_TYPE_OPTIONS.length
  ) {
    // Keep the enum order stable so the query string is deterministic.
    const selected = TIMELINE_TYPE_OPTIONS.filter((type) => opts.types!.includes(type));
    params.set("type", selected.join(","));
  }
  if (opts.before) params.set("before", opts.before);
  if (opts.after) params.set("after", opts.after);
  return `/api/daemon-sessions/${encodeURIComponent(sessionUuid)}/timeline?${params.toString()}`;
}

/**
 * Detect a `[truncated]` marker persisted by the server/daemon cap.
 * Phát hiện marker `[truncated]` do server/daemon gắn khi cắt bớt nội dung.
 */
export function isTruncatedToolText(text: string | null | undefined): boolean {
  return typeof text === "string" && /\[truncated\]/i.test(text);
}

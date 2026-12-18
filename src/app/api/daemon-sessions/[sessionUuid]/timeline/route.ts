// src/app/api/daemon-sessions/[sessionUuid]/timeline/route.ts
// Timeline đọc hội thoại: sự kiện hợp nhất (user/assistant/tool/status/error), lọc loại,
// tìm kiếm full-text `q` có vị trí khớp, lọc thời gian và phân trang hai chiều.
// Conversation timeline read: unified events (user/assistant/tool/status/error), type
// filtering, full-text `q` with match positions, time range and bidirectional paging.
//
// Auth/owner fence giống endpoint session hiện có: session không tồn tại, khác company
// hoặc không thuộc agent được sở hữu đều trả CÙNG một 404 (non-disclosure).
//
// Query params:
//  - `type` (hoặc `type=a,b`)      : user | assistant | tool | status | error
//  - `q`                           : từ khoá full-text (không phân biệt hoa thường)
//  - `from`, `to`                  : lọc theo `createdAt` của event (hỗ trợ YYYY-MM-DD/ISO)
//  - `limit`                       : số event/trang (service clamp 1..200, mặc định 50)
//  - `before`                      : cursor trang cũ hơn (dùng `nextCursor`)
//  - `after`                       : cursor trang mới hơn (dùng `prevCursor`)

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { parseActivityDateRange } from "@/lib/activity-filters";
import {
  getSessionTimeline,
  TIMELINE_TYPES,
  type TimelineType,
} from "@/services/daemon-session.service";

type RouteContext = { params: Promise<{ sessionUuid: string }> };

/**
 * Chuẩn hoá danh sách `type` từ query (`type=user,tool` hoặc nhiều lần `type=`),
 * đồng thời trả lỗi khi có giá trị ngoài enum.
 * Normalize `type` values from the query (comma-separated or repeated) and report
 * invalid enum values.
 */
function parseTimelineTypes(
  searchParams: URLSearchParams,
): { ok: true; types?: TimelineType[] } | { ok: false; error: string } {
  const raw = [...searchParams.getAll("type"), ...searchParams.getAll("types")]
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  if (raw.length === 0) return { ok: true };
  const unique = [...new Set(raw)];
  const invalid = unique.filter(
    (value) => !(TIMELINE_TYPES as readonly string[]).includes(value),
  );
  if (invalid.length > 0) {
    return {
      ok: false,
      error: `Invalid type: ${invalid.join(", ")}. Valid types are: ${TIMELINE_TYPES.join(", ")}`,
    };
  }
  return { ok: true, types: unique as TimelineType[] };
}

// GET /api/daemon-sessions/[sessionUuid]/timeline — paginated unified timeline.
export const GET = withErrorHandler<{ sessionUuid: string }>(
  async (request: NextRequest, context: RouteContext) => {
    const auth = await getAuthContext(request);
    if (!auth) {
      return errors.unauthorized();
    }

    const { sessionUuid } = await context.params;
    const { searchParams } = request.nextUrl;

    const parsedTypes = parseTimelineTypes(searchParams);
    if (!parsedTypes.ok) {
      return errors.badRequest(parsedTypes.error);
    }

    const dateRange = parseActivityDateRange(
      searchParams.get("from") ?? undefined,
      searchParams.get("to") ?? undefined,
    );
    if (!dateRange.ok) {
      return errors.badRequest(dateRange.error);
    }

    const before = searchParams.get("before")?.trim() || null;
    const after = searchParams.get("after")?.trim() || null;
    if (before && after) {
      return errors.badRequest("Specify only one of before or after");
    }

    const limitRaw = searchParams.get("limit");
    const limitNum = limitRaw !== null ? Number(limitRaw) : NaN;
    const qRaw = searchParams.get("q");
    const q = qRaw !== null && qRaw.trim().length > 0 ? qRaw.trim() : null;

    const page = await getSessionTimeline(auth, sessionUuid, {
      ...(parsedTypes.types ? { types: parsedTypes.types } : {}),
      q,
      ...(dateRange.fromDate ? { fromDate: dateRange.fromDate } : {}),
      ...(dateRange.toDateExclusive ? { toDateExclusive: dateRange.toDateExclusive } : {}),
      ...(Number.isFinite(limitNum) ? { limit: limitNum } : {}),
      before,
      after,
    });
    if (!page) {
      return errors.notFound("Session");
    }
    return success(page);
  },
);

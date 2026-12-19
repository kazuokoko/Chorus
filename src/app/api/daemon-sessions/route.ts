// src/app/api/daemon-sessions/route.ts
// Owner-scoped daemon session targeting list (子2 — send side).
//
// GET — the caller's owner-scoped, company-fenced daemon sessions (via 子1's
// `getVisibleSessions`), each enriched with a derived `originOnline` flag so the send UI
// renders an enabled/disabled send box per session without a second call. Returns NO
// turn/transcript bodies — transcript rendering is the separate 子3 capability.
//
// Three modes, selected by query params (paginate-daemon-session-list) — pagination is
// OPT-IN and backward-compatible; the no-param response is unchanged:
//   - `?view=agents`               → { agents } : the agent index (cheap grouped aggregate,
//                                     no enrichment/reconcile) for the chat modal's Select.
//   - `?agentUuid=&limit=&before=` → { sessions, nextCursor, hasMore } : one keyset page of
//                                     that agent's conversations, enriched over the page only.
//   - (no params)                  → { sessions } : the full enriched list (LEGACY, unchanged) —
//                                     used by the connections view + the send box targeting.
//
// Auth posture mirrors /api/agent-connections and the daemon read routes: any valid auth
// context (agent API key → its own sessions; user/super_admin → sessions of agents they
// own), no MCP tool, no new permission bit. Visibility is enforced by the service's
// owner/self scope, never cross-owner or cross-company.

import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import {
  getVisibleAgentIndex,
  type SessionListFilters,
} from "@/services/daemon-session.service";
import {
  getVisibleSessionsWithOrigin,
  getVisibleSessionsPageWithOrigin,
} from "@/services/daemon-instruction.service";
import { parseActivityDateRange } from "@/lib/activity-filters";

/**
 * Đọc các tham số lọc danh sách hội thoại từ query string và chuẩn hoá `from`/`to`
 * theo khoảng nửa mở [from, to). Trả lỗi rõ ràng cho date/type không hợp lệ.
 * Parse conversation-list filters from the query string and normalize `from`/`to`
 * into the half-open range [from, to). Returns a clear error for invalid dates.
 */
function parseSessionListFilters(
  searchParams: URLSearchParams,
): { ok: true; filters: SessionListFilters; hasFilters: boolean } | { ok: false; error: string } {
  const filters: SessionListFilters = {};
  const uuidKeys = ["projectUuid", "ideaUuid", "taskUuid", "proposalUuid", "actorUuid"] as const;
  for (const key of uuidKeys) {
    const value = searchParams.get(key)?.trim();
    if (value) filters[key] = value;
  }
  const dateRange = parseActivityDateRange(
    searchParams.get("from") ?? undefined,
    searchParams.get("to") ?? undefined,
  );
  if (!dateRange.ok) return { ok: false, error: dateRange.error };
  if (dateRange.fromDate) filters.fromDate = dateRange.fromDate;
  if (dateRange.toDateExclusive) filters.toDateExclusive = dateRange.toDateExclusive;
  return { ok: true, filters, hasFilters: Object.keys(filters).length > 0 };
}

// GET /api/daemon-sessions — list the caller's daemon sessions with originOnline.
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  const { searchParams } = new URL(request.url);

  // Agent-index mode — the left-pane Select + default-agent selection, no rows.
  if (searchParams.get("view") === "agents") {
    const agents = await getVisibleAgentIndex(auth);
    return success({ agents });
  }

  const parsedFilters = parseSessionListFilters(searchParams);
  if (!parsedFilters.ok) {
    return errors.badRequest(parsedFilters.error);
  }
  const { filters, hasFilters } = parsedFilters;

  // Per-agent page mode — one keyset page of a single agent's conversations. Invalid
  // `limit` / `before` are clamped/ignored by the service, never an error.
  const agentUuid = searchParams.get("agentUuid");
  if (agentUuid) {
    const limitParam = searchParams.get("limit");
    const limit = limitParam !== null ? Number(limitParam) : undefined;
    const before = searchParams.get("before");
    const pageOpts: { limit?: number; before: string | null } & SessionListFilters = {
      limit: limit !== undefined && Number.isFinite(limit) ? limit : undefined,
      before: before || null,
    };
    if (hasFilters) Object.assign(pageOpts, filters);
    const page = await getVisibleSessionsPageWithOrigin(auth, agentUuid, pageOpts);
    return success(page);
  }

  // Legacy full-list mode — unchanged shape for the connections view + send box;
  // optional filters (project/idea/task/proposal/time/actor) narrow the caller's list.
  const sessions = hasFilters
    ? await getVisibleSessionsWithOrigin(auth, filters)
    : await getVisibleSessionsWithOrigin(auth);
  return success({ sessions });
});

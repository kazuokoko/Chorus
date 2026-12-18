import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ===== Mocks =====
const mockGetAuthContext = vi.fn();
const mockGetSessionTimeline = vi.fn();

vi.mock("@/lib/auth", () => ({
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));

vi.mock("@/services/daemon-session.service", () => ({
  getSessionTimeline: (...args: unknown[]) => mockGetSessionTimeline(...args),
  TIMELINE_TYPES: ["user", "assistant", "tool", "status", "error"],
}));

import { GET } from "@/app/api/daemon-sessions/[sessionUuid]/timeline/route";

const companyUuid = "company-0000-0000-0000-000000000001";
const ownerUuid = "owner-0000-0000-0000-000000000001";
const userAuth = { type: "user", companyUuid, actorUuid: ownerUuid };
const sessionUuid = "sess-0000-0000-0000-000000000001";

const timeline = {
  sessionUuid,
  events: [],
  hasMore: false,
  nextCursor: null,
  hasNewer: false,
  prevCursor: null,
  totalEvents: 0,
  matches: [],
  totalMatches: 0,
  query: null,
  types: ["user", "assistant", "tool", "status", "error"],
};

function req(query = ""): NextRequest {
  return new NextRequest(
    new URL(`http://localhost:3000/api/daemon-sessions/${sessionUuid}/timeline${query}`),
  );
}
const ctx = { params: Promise.resolve({ sessionUuid }) };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAuthContext.mockResolvedValue(userAuth);
  mockGetSessionTimeline.mockResolvedValue(timeline);
});

describe("GET /api/daemon-sessions/[sessionUuid]/timeline", () => {
  it("401 + no read when unauthenticated", async () => {
    mockGetAuthContext.mockResolvedValue(null);
    const res = await GET(req(), ctx);
    expect(res.status).toBe(401);
    expect(mockGetSessionTimeline).not.toHaveBeenCalled();
  });

  it("404 (non-disclosure) when the service returns null", async () => {
    mockGetSessionTimeline.mockResolvedValue(null);
    const res = await GET(req(), ctx);
    expect(res.status).toBe(404);
  });

  it("returns the timeline envelope and defaults when no query params are given", async () => {
    const res = await GET(req(), ctx);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true, data: timeline, meta: undefined });
    expect(mockGetSessionTimeline).toHaveBeenCalledWith(userAuth, sessionUuid, {
      q: null,
      before: null,
      after: null,
    });
  });

  it("parses repeated/comma-separated type, q, date range, limit and cursors", async () => {
    await GET(
      req(
        "?type=user,tool&type=error&q=%20bug%20&from=2026-06-01&to=2026-06-15&limit=25&before=cursor-old",
      ),
      ctx,
    );
    const [, passedSession, opts] = mockGetSessionTimeline.mock.calls[0];
    expect(passedSession).toBe(sessionUuid);
    expect(opts).toEqual({
      types: ["user", "tool", "error"],
      q: "bug",
      fromDate: new Date("2026-06-01T00:00:00.000Z"),
      toDateExclusive: new Date("2026-06-16T00:00:00.000Z"),
      limit: 25,
      before: "cursor-old",
      after: null,
    });
  });

  it("forwards a newer-page after cursor", async () => {
    await GET(req("?after=cursor-new"), ctx);
    expect(mockGetSessionTimeline.mock.calls[0][2]).toMatchObject({
      before: null,
      after: "cursor-new",
    });
  });

  it("rejects an invalid type with 400 and no read", async () => {
    const res = await GET(req("?type=user,bogus"), ctx);
    expect(res.status).toBe(400);
    expect(mockGetSessionTimeline).not.toHaveBeenCalled();
  });

  it("rejects an invalid date range with 400 and no read", async () => {
    const res = await GET(req("?from=2026-06-15&to=2026-06-01"), ctx);
    expect(res.status).toBe(400);
    expect(mockGetSessionTimeline).not.toHaveBeenCalled();
  });

  it("rejects using both before and after cursors", async () => {
    const res = await GET(req("?before=a&after=b"), ctx);
    expect(res.status).toBe(400);
    expect(mockGetSessionTimeline).not.toHaveBeenCalled();
  });

  it("ignores a non-numeric limit (service applies its default)", async () => {
    await GET(req("?limit=abc"), ctx);
    expect(mockGetSessionTimeline.mock.calls[0][2]).not.toHaveProperty("limit");
  });
});

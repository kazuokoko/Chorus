import { describe, expect, it } from "vitest";
import {
  ACTIVITY_PAGE_SIZE,
  normalizeActivityParam,
  parseActivityPageNumber,
  parseActivityPageParams,
  toActivitySearchParamsString,
} from "@/lib/activity-page-params";
import { parseActivityDateRange } from "@/lib/activity-filters";

describe("activity page param normalization", () => {
  it("trims strings and treats whitespace-only values as empty", () => {
    expect(normalizeActivityParam("  task  ")).toBe("task");
    expect(normalizeActivityParam("   ")).toBeUndefined();
    expect(normalizeActivityParam(["  agent ", "ignored"])).toBe("agent");
    expect(normalizeActivityParam(undefined)).toBeUndefined();
  });

  it("parses positive page numbers and falls back to 1", () => {
    expect(parseActivityPageNumber("3")).toBe(3);
    expect(parseActivityPageNumber(" 4 ")).toBe(4);
    expect(parseActivityPageNumber("0")).toBe(1);
    expect(parseActivityPageNumber("-2")).toBe(1);
    expect(parseActivityPageNumber("2abc")).toBe(1);
    expect(parseActivityPageNumber(undefined)).toBe(1);
  });

  it("trims filters and does not pass whitespace-only dates to date parsing", () => {
    const parsed = parseActivityPageParams({
      page: " 2 ",
      actorType: "  agent ",
      actorUuid: " agent-1 ",
      targetType: "  task ",
      targetUuid: " task-1 ",
      action: "  task_status_changed ",
      from: "   ",
      to: "   ",
    });

    expect(parsed.page).toBe(2);
    expect(parsed.filters).toEqual({
      actorType: "agent",
      actorUuid: "agent-1",
      targetType: "task",
      targetUuid: "task-1",
      action: "task_status_changed",
    });
    expect(parsed.fromDate).toBeUndefined();
    expect(parsed.toDateExclusive).toBeUndefined();
  });

  it("parses date-only bounds as inclusive from / exclusive next-day to", () => {
    const parsed = parseActivityPageParams({
      from: " 2026-12-01 ",
      to: " 2026-12-17 ",
    });

    expect(parsed.filters.from).toBe("2026-12-01");
    expect(parsed.filters.to).toBe("2026-12-17");
    expect(parsed.fromDate).toEqual(new Date("2026-12-01T00:00:00.000Z"));
    expect(parsed.toDateExclusive).toEqual(
      new Date("2026-12-18T00:00:00.000Z"),
    );
  });

  it("drops invalid target types while keeping other filters", () => {
    const parsed = parseActivityPageParams({
      targetType: "comment",
      action: "created",
    });

    expect(parsed.filters).toEqual({ action: "created" });
  });

  it("ignores invalid date ranges instead of throwing", () => {
    const parsed = parseActivityPageParams({
      from: "2026-12-18",
      to: "2026-12-17",
    });

    expect(parsed.fromDate).toBeUndefined();
    expect(parsed.toDateExclusive).toBeUndefined();
  });

  it("serializes raw search params while preserving unrelated params", () => {
    expect(
      toActivitySearchParamsString({
        page: "2",
        action: "created",
        tag: ["a", "b"],
        ignored: undefined,
      }),
    ).toBe("page=2&action=created&tag=a&tag=b");
  });

  it("uses 50 records per page", () => {
    expect(ACTIVITY_PAGE_SIZE).toBe(50);
  });

  it("treats whitespace-only date bounds as empty in parseActivityDateRange", () => {
    expect(parseActivityDateRange("   ", "   ")).toEqual({ ok: true });
  });
});

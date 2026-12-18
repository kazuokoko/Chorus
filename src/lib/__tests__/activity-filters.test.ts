import { describe, it, expect } from "vitest";
import {
  isActivityTargetType,
  parseActivityDateRange,
} from "@/lib/activity-filters";

describe("isActivityTargetType", () => {
  it("accepts known activity target types and rejects others", () => {
    for (const type of ["idea", "task", "proposal", "document", "project", "document_workflow_run"]) {
      expect(isActivityTargetType(type)).toBe(true);
    }
    expect(isActivityTargetType("comment")).toBe(false);
    expect(isActivityTargetType("")).toBe(false);
    expect(isActivityTargetType(null)).toBe(false);
  });
});

describe("parseActivityDateRange", () => {
  it("normalizes date-only from to start of that day (inclusive)", () => {
    const result = parseActivityDateRange("2026-12-01", undefined);
    expect(result).toEqual({
      ok: true,
      fromDate: new Date("2026-12-01T00:00:00.000Z"),
    });
  });

  it("normalizes date-only to to start of the next day (exclusive)", () => {
    const result = parseActivityDateRange(undefined, "2026-12-17");
    expect(result).toEqual({
      ok: true,
      toDateExclusive: new Date("2026-12-18T00:00:00.000Z"),
    });
  });

  it("covers the whole same-day range when from and to are equal dates", () => {
    const result = parseActivityDateRange("2026-12-17", "2026-12-17");
    expect(result).toEqual({
      ok: true,
      fromDate: new Date("2026-12-17T00:00:00.000Z"),
      toDateExclusive: new Date("2026-12-18T00:00:00.000Z"),
    });
  });

  it("handles month/year boundary when expanding to next day", () => {
    const result = parseActivityDateRange("2026-12-31", "2026-12-31");
    expect(result).toEqual({
      ok: true,
      fromDate: new Date("2026-12-31T00:00:00.000Z"),
      toDateExclusive: new Date("2027-01-01T00:00:00.000Z"),
    });
  });

  it("keeps datetime instants as inclusive-from / exclusive-to", () => {
    const from = "2026-12-01T08:30:00.000Z";
    const to = "2026-12-17T17:45:00.000Z";
    const result = parseActivityDateRange(from, to);
    expect(result).toEqual({
      ok: true,
      fromDate: new Date(from),
      toDateExclusive: new Date(to),
    });
  });

  it("accepts Date instances and returns copies", () => {
    const from = new Date("2026-12-01T00:00:00.000Z");
    const toExclusive = new Date("2026-12-18T00:00:00.000Z");
    const result = parseActivityDateRange(from, toExclusive);
    expect(result).toEqual({ ok: true, fromDate: from, toDateExclusive: toExclusive });
  });

  it("returns empty range when neither bound is provided", () => {
    expect(parseActivityDateRange(undefined, undefined)).toEqual({ ok: true });
    expect(parseActivityDateRange("", "")).toEqual({ ok: true });
  });

  it("treats whitespace-only bounds like an empty range", () => {
    expect(parseActivityDateRange("   ", "   ")).toEqual({ ok: true });
    expect(parseActivityDateRange("  \t ", undefined)).toEqual({ ok: true });
    expect(parseActivityDateRange(undefined, "\n ")).toEqual({ ok: true });
  });

  it("trims surrounding whitespace before parsing real bounds", () => {
    expect(parseActivityDateRange(" 2026-12-01 ", " 2026-12-17 ")).toEqual({
      ok: true,
      fromDate: new Date("2026-12-01T00:00:00.000Z"),
      toDateExclusive: new Date("2026-12-18T00:00:00.000Z"),
    });
  });

  it("rejects invalid calendar dates", () => {
    expect(parseActivityDateRange("2026-02-31", undefined)).toEqual({
      ok: false,
      error: "Invalid from date",
    });
    expect(parseActivityDateRange(undefined, "not-a-date")).toEqual({
      ok: false,
      error: "Invalid to date",
    });
    expect(parseActivityDateRange(new Date("invalid"), undefined)).toEqual({
      ok: false,
      error: "Invalid from date",
    });
  });

  it("rejects a range where from is after or equal to to", () => {
    expect(parseActivityDateRange("2026-12-18", "2026-12-17")).toEqual({
      ok: false,
      error: "Invalid date range: from must be before to",
    });
    expect(
      parseActivityDateRange("2026-12-17T10:00:00.000Z", "2026-12-17T10:00:00.000Z")
    ).toEqual({
      ok: false,
      error: "Invalid date range: from must be before to",
    });
  });
});

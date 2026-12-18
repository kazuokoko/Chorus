// src/lib/activity-filters.ts
// Shared, scope-safe parsing helpers for Project Activity filters.
// Các helper parse filter dùng chung cho Project Activity (date range, target type).
// All date-only values are interpreted as UTC calendar days so the inclusive
// `from` / exclusive `to` boundaries are deterministic across server timezones.

export const ACTIVITY_TARGET_TYPES = [
  "idea",
  "task",
  "proposal",
  "document",
  "project",
  "document_workflow_run",
] as const;

export type ActivityTargetType = (typeof ACTIVITY_TARGET_TYPES)[number];

/**
 * Kiểm tra một giá trị có phải targetType hợp lệ của Activity hay không.
 * Type guard for activity target types.
 *
 * @param value Giá trị cần kiểm tra. / Value to check.
 * @returns True khi value là một ActivityTargetType hợp lệ. / True when valid.
 */
export function isActivityTargetType(value: unknown): value is ActivityTargetType {
  return (
    typeof value === "string" &&
    (ACTIVITY_TARGET_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Kết quả parse date range cho Activity list.
 * Parsed date-range result; returns `ok: false` with an error message on invalid input.
 */
export type ActivityDateRangeResult =
  | {
      ok: true;
      fromDate?: Date;
      toDateExclusive?: Date;
    }
  | {
      ok: false;
      error: string;
    };

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

interface ParsedDateValue {
  date: Date;
  dateOnly: boolean;
}

/**
 * Parse một chuỗi/Date đầu vào thành Date, nhận diện riêng dạng YYYY-MM-DD.
 * Parse an input value into a Date while flagging date-only `YYYY-MM-DD` values.
 *
 * @param value Chuỗi ISO/date-only hoặc Date. / ISO string, date-only string, or Date.
 * @returns Parsed value hoặc null nếu không hợp lệ. / Parsed value or null when invalid.
 */
function parseDateValue(value: string | Date): ParsedDateValue | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : { date: new Date(value.getTime()), dateOnly: false };
  }

  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = DATE_ONLY_PATTERN.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    // Reject impossible calendar dates such as 2026-02-31 (Date.UTC rolls them over).
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return { date, dateOnly: true };
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return { date: parsed, dateOnly: false };
}

/**
 * Normalize `from`/`to` filter thành khoảng thời gian nửa mở [fromDate, toDateExclusive).
 * Normalize URL/service date filters into an inclusive-from / exclusive-to range.
 *
 * - `from=YYYY-MM-DD` → 00:00:00.000Z của ngày đó (inclusive).
 * - `to=YYYY-MM-DD` → 00:00:00.000Z của ngày kế tiếp (exclusive), bao gồm trọn ngày `to`.
 * - Datetime/Date được giữ nguyên timestamp; `from` inclusive, `to` exclusive.
 * - Range không hợp lệ (from >= to) hoặc ngày sai định dạng trả về `ok: false`.
 *
 * @param from Giá trị `from` (date-only, datetime, Date) hoặc rỗng. / Lower bound input.
 * @param to Giá trị `to` (date-only, datetime, Date) hoặc rỗng. / Upper bound input.
 * @returns Khoảng thời gian đã normalize hoặc lỗi validation.
 *          Normalized half-open range or a validation error.
 */
export function parseActivityDateRange(
  from?: string | Date | null,
  to?: string | Date | null,
): ActivityDateRangeResult {
  let fromDate: Date | undefined;
  let toDateExclusive: Date | undefined;

  // Trim string boundaries first so whitespace-only values behave like empty.
  // Chuẩn hoá khoảng trắng trước để giá trị chỉ có spaces được coi như rỗng.
  const normalizedFrom = typeof from === "string" ? from.trim() : from;
  const normalizedTo = typeof to === "string" ? to.trim() : to;

  if (normalizedFrom !== undefined && normalizedFrom !== null && normalizedFrom !== "") {
    if (typeof normalizedFrom !== "string" && !(normalizedFrom instanceof Date)) {
      return { ok: false, error: "Invalid from date" };
    }
    const parsedFrom = parseDateValue(normalizedFrom);
    if (!parsedFrom) return { ok: false, error: "Invalid from date" };
    fromDate = parsedFrom.date;
  }

  if (normalizedTo !== undefined && normalizedTo !== null && normalizedTo !== "") {
    if (typeof normalizedTo !== "string" && !(normalizedTo instanceof Date)) {
      return { ok: false, error: "Invalid to date" };
    }
    const parsedTo = parseDateValue(normalizedTo);
    if (!parsedTo) return { ok: false, error: "Invalid to date" };
    // A date-only `to` includes the whole day, so move to the start of the next day.
    toDateExclusive = parsedTo.dateOnly
      ? new Date(parsedTo.date.getTime() + DAY_MS)
      : parsedTo.date;
  }

  if (fromDate && toDateExclusive && fromDate.getTime() >= toDateExclusive.getTime()) {
    return { ok: false, error: "Invalid date range: from must be before to" };
  }

  return {
    ok: true,
    ...(fromDate ? { fromDate } : {}),
    ...(toDateExclusive ? { toDateExclusive } : {}),
  };
}

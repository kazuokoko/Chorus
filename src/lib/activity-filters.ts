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

export const ACTIVITY_PAGE_SIZE = 50;

export type ActivitySearchParams = Record<string, string | string[] | undefined>;

/** Normalized Project Activity filter values used by SSR + client controls. */
export interface ActivityFilterValues {
  actorType?: string;
  actorUuid?: string;
  targetType?: ActivityTargetType;
  targetUuid?: string;
  action?: string;
  from?: string;
  to?: string;
}

/** Parsed route search params for the Project Activity page. */
export interface ParsedActivitySearchParams {
  filters: ActivityFilterValues;
  page: number;
  dateInvalid: boolean;
}

/**
 * Read and trim a single search-param value, treating empty/whitespace as absent.
 * Đọc và trim một search param, coi rỗng/chỉ có khoảng trắng là không có giá trị.
 *
 * @param searchParams Raw Next.js searchParams object. / Object searchParams gốc.
 * @param key Parameter name. / Tên tham số.
 * @returns Trimmed value or undefined. / Giá trị đã trim hoặc undefined.
 */
function readTrimmedParam(
  searchParams: ActivitySearchParams,
  key: string,
): string | undefined {
  const raw = searchParams[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Parse the `page` search param as a positive integer, defaulting to 1.
 * Parse `page` thành số nguyên dương, mặc định 1.
 *
 * @param value Raw search param value. / Giá trị param gốc.
 * @returns Positive page number (1 when missing/invalid). / Trang hợp lệ, mặc định 1.
 */
export function parseActivityPage(value: unknown): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return 1;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 1;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
}

/**
 * Parse + normalize URL search params for the Project Activity page.
 * Parse và chuẩn hoá search params của trang Project Activity.
 *
 * Whitespace-only date inputs are dropped before date-range validation; an
 * invalid `targetType` is ignored and a `targetUuid` only applies when a valid
 * `targetType` is selected. Invalid dates never throw: they are flagged so the
 * page can skip the date filter and show validation feedback.
 *
 * @param searchParams Raw Next.js searchParams object. / Object searchParams gốc.
 * @returns Normalized filters, requested page, and invalid-date flag.
 *          Filter đã normalize, page yêu cầu và cờ ngày không hợp lệ.
 */
export function parseActivitySearchParams(
  searchParams: ActivitySearchParams = {},
): ParsedActivitySearchParams {
  const rawTargetType = readTrimmedParam(searchParams, "targetType");
  const targetType = isActivityTargetType(rawTargetType) ? rawTargetType : undefined;
  const targetUuid = targetType
    ? readTrimmedParam(searchParams, "targetUuid")
    : undefined;

  const from = readTrimmedParam(searchParams, "from");
  const to = readTrimmedParam(searchParams, "to");
  const dateRange = parseActivityDateRange(from, to);

  const filters: ActivityFilterValues = {
    ...(readTrimmedParam(searchParams, "actorType")
      ? { actorType: readTrimmedParam(searchParams, "actorType") }
      : {}),
    ...(readTrimmedParam(searchParams, "actorUuid")
      ? { actorUuid: readTrimmedParam(searchParams, "actorUuid") }
      : {}),
    ...(targetType ? { targetType } : {}),
    ...(targetUuid ? { targetUuid } : {}),
    ...(readTrimmedParam(searchParams, "action")
      ? { action: readTrimmedParam(searchParams, "action") }
      : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };

  return {
    filters,
    page: parseActivityPage(readTrimmedParam(searchParams, "page")),
    dateInvalid: !dateRange.ok,
  };
}

/**
 * Compute total pages for the Activity page (at least 1 even when empty).
 * Tính tổng số trang Activity (tối thiểu 1 kể cả khi rỗng).
 *
 * @param total Total activity records after filtering. / Tổng bản ghi sau filter.
 * @param pageSize Items per page. / Số bản ghi mỗi trang.
 * @returns Positive total page count. / Tổng số trang dương.
 */
export function getActivityTotalPages(
  total: number,
  pageSize: number = ACTIVITY_PAGE_SIZE,
): number {
  const safeTotal = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  const safePageSize =
    Number.isFinite(pageSize) && pageSize > 0
      ? Math.max(1, Math.trunc(pageSize))
      : ACTIVITY_PAGE_SIZE;
  return Math.max(1, Math.ceil(safeTotal / safePageSize));
}

/**
 * Clamp a requested page into the valid range for the filtered result total.
 * Kẹp số trang yêu cầu về khoảng hợp lệ theo tổng kết quả sau filter.
 *
 * @param page Requested page. / Trang yêu cầu.
 * @param total Filtered total. / Tổng sau filter.
 * @param pageSize Items per page. / Số bản ghi mỗi trang.
 * @returns Page clamped to [1, totalPages]. / Trang đã kẹp trong [1, totalPages].
 */
export function clampActivityPage(
  page: number,
  total: number,
  pageSize: number = ACTIVITY_PAGE_SIZE,
): number {
  const safePage = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1;
  return Math.min(safePage, getActivityTotalPages(total, pageSize));
}

/**
 * Serialize Activity filters (and optional page) into URLSearchParams.
 * Serialize filter Activity (và page tuỳ chọn) thành URLSearchParams.
 *
 * `page` is omitted when <= 1 so changing filters resets to a clean page-1 URL.
 * `targetUuid` is only serialized when a targetType is present.
 *
 * @param filters Filter values. / Giá trị filter.
 * @param page Optional target page; omit to reset to page 1. / Page đích, bỏ trống để về trang 1.
 * @returns URLSearchParams containing only active values. / URLSearchParams chỉ chứa giá trị đang bật.
 */
export function buildActivitySearchParams(
  filters: ActivityFilterValues,
  page?: number,
): URLSearchParams {
  const params = new URLSearchParams();
  const actorType = filters.actorType?.trim();
  const actorUuid = filters.actorUuid?.trim();
  if (actorType) params.set("actorType", actorType);
  if (actorUuid) params.set("actorUuid", actorUuid);

  const targetType = isActivityTargetType(filters.targetType)
    ? filters.targetType
    : undefined;
  const targetUuid = filters.targetUuid?.trim();
  if (targetType) params.set("targetType", targetType);
  if (targetType && targetUuid) params.set("targetUuid", targetUuid);

  const action = filters.action?.trim();
  if (action) params.set("action", action);
  const from = filters.from?.trim();
  const to = filters.to?.trim();
  if (from) params.set("from", from);
  if (to) params.set("to", to);

  if (page !== undefined && Number.isFinite(page) && page > 1) {
    params.set("page", String(Math.trunc(page)));
  }
  return params;
}

/**
 * Build the Project Activity page href for the current filters/page.
 * Tạo href trang Project Activity cho filter/page hiện tại.
 *
 * @param projectUuid Project UUID. / UUID project.
 * @param filters Active filters. / Filter đang bật.
 * @param page Optional page; omit for page 1. / Page tuỳ chọn; bỏ trống là trang 1.
 * @returns Relative href with serialized query string. / Href tương đối kèm query.
 */
export function buildActivityHref(
  projectUuid: string,
  filters: ActivityFilterValues,
  page?: number,
): string {
  const query = buildActivitySearchParams(filters, page).toString();
  return `/projects/${projectUuid}/activity${query ? `?${query}` : ""}`;
}

/**
 * Normalize a filter value for an `<input type="date">` value (`YYYY-MM-DD`).
 * Chuẩn hoá giá trị filter cho `<input type="date">` (`YYYY-MM-DD`).
 *
 * @param value Raw filter value. / Giá trị filter gốc.
 * @returns YYYY-MM-DD prefix or empty string. / Tiền tố YYYY-MM-DD hoặc rỗng.
 */
export function toActivityDateInputValue(value?: string | null): string {
  if (!value) return "";
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  return match ? match[1] : "";
}

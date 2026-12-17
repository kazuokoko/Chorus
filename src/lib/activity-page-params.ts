// src/lib/activity-page-params.ts
// Pure helpers that parse/normalize Project Activity URL search params before
// they reach the service layer.
// Helper thuần parse và chuẩn hoá search params của trang Project Activity
// trước khi gọi service layer.

import {
  isActivityTargetType,
  parseActivityDateRange,
  type ActivityTargetType,
} from "@/lib/activity-filters";

/** Default number of activities shown on one Project Activity page. */
export const ACTIVITY_PAGE_SIZE = 50;

/** URL filter params owned by the Project Activity page. */
export const ACTIVITY_FILTER_PARAM_KEYS = [
  "actorType",
  "actorUuid",
  "targetType",
  "targetUuid",
  "action",
  "from",
  "to",
] as const;

/** URL params cleared by Reset filters (all filters + pagination). */
export const ACTIVITY_RESET_PARAM_KEYS = [
  ...ACTIVITY_FILTER_PARAM_KEYS,
  "page",
] as const;

export type ActivitySearchParams = Record<
  string,
  string | string[] | undefined
>;

export interface ActivityPageFilters {
  actorType?: string;
  actorUuid?: string;
  targetType?: ActivityTargetType;
  targetUuid?: string;
  action?: string;
  from?: string;
  to?: string;
}

export interface ParsedActivityPageParams {
  page: number;
  filters: ActivityPageFilters;
  /** Inclusive lower bound parsed from normalized `from`. */
  fromDate?: Date;
  /** Exclusive upper bound parsed from normalized `to`. */
  toDateExclusive?: Date;
  /** True when `from`/`to` are present but malformed or reversed (`from > to`). */
  dateInvalid: boolean;
}

/**
 * Lấy giá trị param đầu tiên và trim; chuỗi rỗng/whitespace-only coi như không có.
 * Read the first value for a param and trim it; empty / whitespace-only becomes undefined.
 *
 * @param value Raw search param value (string, string[] or undefined).
 * @returns Trimmed non-empty string or undefined.
 */
export function normalizeActivityParam(
  value: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Parse số trang thành số nguyên dương; giá trị rỗng/sai quay về 1.
 * Parse a page value into a positive integer; missing/invalid falls back to 1.
 *
 * @param value Raw `page` search param.
 * @returns Positive page number (minimum 1).
 */
export function parseActivityPageNumber(
  value: string | string[] | undefined,
): number {
  const normalized = normalizeActivityParam(value);
  if (!normalized || !/^\d+$/.test(normalized)) return 1;
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

/**
 * Chuẩn hoá toàn bộ search params của trang Activity: trim mọi filter, validate
 * `targetType`, và parse date range trên giá trị đã trim (whitespace-only = rỗng).
 * Normalize all Activity page search params: trim every filter, validate
 * `targetType`, and parse the date range from trimmed values (whitespace-only = empty).
 *
 * @param searchParams Raw Next.js page search params object.
 * @returns Normalized page/filter state, invalid-date flag, and parsed half-open date range.
 *          Trạng thái page/filter đã chuẩn hoá, cờ ngày không hợp lệ và khoảng thời gian đã parse.
 */
export function parseActivityPageParams(
  searchParams: ActivitySearchParams = {},
): ParsedActivityPageParams {
  const page = parseActivityPageNumber(searchParams.page);
  const actorType = normalizeActivityParam(searchParams.actorType);
  const actorUuid = normalizeActivityParam(searchParams.actorUuid);
  const targetTypeRaw = normalizeActivityParam(searchParams.targetType);
  const targetType =
    targetTypeRaw && isActivityTargetType(targetTypeRaw)
      ? targetTypeRaw
      : undefined;
  // A specific entity is only meaningful together with a valid entity type;
  // drop orphaned targetUuid params so they cannot silently filter while the UI
  // shows the entity picker disabled.
  const targetUuid = targetType
    ? normalizeActivityParam(searchParams.targetUuid)
    : undefined;
  const action = normalizeActivityParam(searchParams.action);
  const from = normalizeActivityParam(searchParams.from);
  const to = normalizeActivityParam(searchParams.to);

  let fromDate: Date | undefined;
  let toDateExclusive: Date | undefined;
  let dateInvalid = false;
  if (from || to) {
    const range = parseActivityDateRange(from, to);
    if (range.ok) {
      fromDate = range.fromDate;
      toDateExclusive = range.toDateExclusive;
    } else {
      // Surface malformed / reversed ranges to the UI instead of silently
      // falling back to an unfiltered timeline.
      dateInvalid = true;
    }
  }

  const filters: ActivityPageFilters = {
    ...(actorType ? { actorType } : {}),
    ...(actorUuid ? { actorUuid } : {}),
    ...(targetType ? { targetType } : {}),
    ...(targetUuid ? { targetUuid } : {}),
    ...(action ? { action } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };

  return {
    page,
    filters,
    dateInvalid,
    ...(fromDate ? { fromDate } : {}),
    ...(toDateExclusive ? { toDateExclusive } : {}),
  };
}

/**
 * Serialize search params object (Next.js page prop) thành query string để
 * client component giữ nguyên các param không liên quan khi cập nhật URL.
 * Serialize a Next.js page searchParams object into a query string so the
 * client controls preserve unrelated params when updating the URL.
 *
 * @param searchParams Raw page search params (optional).
 * @returns Query string without leading `?`.
 */
export function toActivitySearchParamsString(
  searchParams?: ActivitySearchParams,
): string {
  const params = new URLSearchParams();
  if (!searchParams) return "";
  for (const [key, raw] of Object.entries(searchParams)) {
    if (Array.isArray(raw)) {
      for (const value of raw) {
        if (typeof value === "string") params.append(key, value);
      }
    } else if (typeof raw === "string") {
      params.set(key, raw);
    }
  }
  return params.toString();
}

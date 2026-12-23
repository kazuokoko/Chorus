/**
 * Thin fetch wrapper over the Chorus API envelope for account management.
 * Wrapper fetch mỏng trên envelope API Chorus cho quản lý tài khoản.
 * Success envelope: {success:true,data:T,meta?}; error envelope:
 * {success:false,error:{code,message,details?}}. Secret fields are never
 * logged; only code/message are surfaced to the UI.
 * Envelope thành công: {success:true,data:T,meta?}; lỗi:
 * {success:false,error:{code,message,details?}}. Trường bí mật không bao giờ
 * được log; chỉ code/message được hiển thị lên UI.
 */
import type { Page, PageMeta } from "./types";

/** Error carrying the server error code and HTTP status. / Lỗi mang mã lỗi server và HTTP status. */
export class AdminApiError extends Error {
  readonly code: string;
  readonly status: number;

  /**
   * Build an AdminApiError from an HTTP response envelope.
   * Tạo AdminApiError từ envelope phản hồi HTTP.
   * @param status - HTTP status code. / Mã HTTP status.
   * @param code - Server error code (e.g. CONFLICT). / Mã lỗi server (ví dụ CONFLICT).
   * @param message - Human-readable message from the server. / Thông báo dễ đọc từ server.
   */
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
  }
}

/** Parse an envelope response body into data + meta, throwing AdminApiError on failure. / Phân tích envelope thành data + meta, ném AdminApiError khi lỗi. */
async function parseEnvelope<T>(response: Response): Promise<{ data: T; meta?: PageMeta }> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    throw new AdminApiError(response.status, "INVALID_RESPONSE", "Server returned an invalid response");
  }
  if (body && typeof body === "object" && "success" in body) {
    const envelope = body as Record<string, unknown>;
    if (envelope.success === true) {
      const meta = envelope.meta as PageMeta | undefined;
      return { data: envelope.data as T, meta };
    }
    const error = envelope.error as { code?: string; message?: string } | undefined;
    throw new AdminApiError(
      response.status,
      error?.code ?? "UNKNOWN",
      error?.message ?? "Request failed",
    );
  }
  throw new AdminApiError(response.status, "INVALID_RESPONSE", "Server returned an invalid response");
}

/** Send a JSON request and return the parsed envelope data. / Gửi request JSON và trả về data đã phân tích envelope. */
async function request<T>(url: string, init?: RequestInit): Promise<{ data: T; meta?: PageMeta }> {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  return parseEnvelope<T>(response);
}

/** GET a resource and return the envelope data. / GET tài nguyên và trả về data của envelope. */
export async function apiGet<T>(url: string): Promise<T> {
  const { data } = await request<T>(url);
  return data;
}

/** GET a paginated resource, unwrapping data + meta into a Page. / GET tài nguyên phân trang, tách data + meta thành Page. */
export async function apiGetPage<T>(url: string): Promise<Page<T>> {
  const { data, meta } = await request<T[]>(url);
  return {
    items: Array.isArray(data) ? data : [],
    meta: meta ?? { page: 1, pageSize: Array.isArray(data) ? data.length : 0, total: Array.isArray(data) ? data.length : 0 },
  };
}

/** POST a JSON body and return the envelope data. / POST body JSON và trả về data của envelope. */
export async function apiPost<T>(url: string, body?: unknown): Promise<T> {
  const { data } = await request<T>(url, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
  return data;
}

/** PATCH a JSON body and return the envelope data. / PATCH body JSON và trả về data của envelope. */
export async function apiPatch<T>(url: string, body: unknown): Promise<T> {
  const { data } = await request<T>(url, { method: "PATCH", body: JSON.stringify(body) });
  return data;
}

/** DELETE a resource and return the envelope data. / DELETE tài nguyên và trả về data của envelope. */
export async function apiDelete<T>(url: string): Promise<T> {
  const { data } = await request<T>(url, { method: "DELETE" });
  return data;
}

/** Build the accounts API base path for a company (server-relative). / Xây dựng đường dẫn cơ sở API tài khoản cho công ty (tương đối server). */
export function accountsBase(companyUuid: string): string {
  return `/api/admin/companies/${encodeURIComponent(companyUuid)}/accounts`;
}
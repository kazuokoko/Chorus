/**
 * Client-side DTO mirrors for the Superadmin account-management APIs.
 * Bản sao DTO phía client cho các API quản lý tài khoản Superadmin.
 * Shapes mirror the server DTOs in src/services/admin-account.service.ts,
 * admin-agent.service.ts and src/types/admin.ts. Never add secret fields
 * (passwordHash / keyHash / raw tokens) to these types.
 * Không thêm trường bí mật (passwordHash / keyHash / token thô) vào các type này.
 */

/** Kind of account credential backend: local Chorus password or OIDC. / Loại nền tảng xác thực của tài khoản. */
export type AdminAccountKind = "local" | "oidc";

/** Lifecycle status of a human account. / Trạng thái vòng đời của tài khoản người dùng. */
export type AdminAccountStatus = "invited" | "active" | "disabled" | "deleted";

/** Purpose of an issued credential link. / Mục đích của liên kết cấp lại credentials. */
export type CredentialPurpose = "invite" | "reset";

/**
 * Public human-account DTO returned by the admin APIs.
 * DTO tài khoản công khai trả về bởi các API quản trị.
 */
export interface AdminAccountUserDto {
  uuid: string;
  companyUuid: string;
  username: string;
  email: string;
  name: string;
  workspaceAdmin: boolean;
  status: AdminAccountStatus;
  createdAt: string;
  kind: AdminAccountKind;
  authType: string;
  preprovisioned: boolean;
  localCredentialEnabled: boolean;
  /** Presentation-safe presence flag: a Chorus password has been accepted (never the hash). / Cờ hiện diện: mật khẩu Chorus đã được chấp nhận (không bao giờ là hash). */
  passwordSet: boolean;
  passwordChangeRequired: boolean;
}

/** Server-relative credential link payload (url is a relative path). / Payload liên kết credentials tương đối server. */
export interface AdminAccountCredentialLink {
  url: string;
  expiresAt: string;
  purpose: CredentialPurpose;
}

/** Mutation result that may carry a freshly issued credential link. / Kết quả tác vụ có thể kèm liên kết credentials vừa cấp. */
export interface AdminAccountMutationResult {
  user: AdminAccountUserDto;
  credentialLink?: AdminAccountCredentialLink;
}

/** Pagination metadata from the API envelope. / Metadata phân trang từ envelope API. */
export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
}

/** Paginated page wrapper used across the tabs. / Wrapper phân trang dùng chung cho các tab. */
export interface Page<T> {
  items: T[];
  meta: PageMeta;
}

/** Agent list DTO built inline in admin-agent.service.ts. / DTO danh sách Agent được dựng inline trong admin-agent.service.ts. */
export interface AdminAgentDto {
  uuid: string;
  name: string;
  roles: string[];
  permissions: string[];
  effectivePermissions: string[];
  persona: string | null;
  ownerUuid: string | null;
  lastActiveAt: string | null;
  createdAt: string;
}

/** API-key summary embedded in agent detail. / Tóm tắt API-key nhúng trong chi tiết agent. */
export interface AdminAgentApiKeySummary {
  uuid: string;
  prefix: string;
  /** Nullable: unnamed keys return null (Prisma ApiKey.name is optional). /Null: khóa không tên trả null (Api.name nullable trong Prisma). */
  name: string | null;
  lastUsed: string | null;
  expiresAt: string | null;
  createdAt: string;
}

/** Agent detail DTO (adds systemPrompt and API-key summaries). / DTO chi tiết Agent (thêm systemPrompt và tóm tắt API-key). */
export interface AdminAgentDetailDto extends AdminAgentDto {
  systemPrompt: string | null;
  apiKeys: AdminAgentApiKeySummary[];
}

/** API-key metadata DTO; raw key is NEVER present except in the one-time issue response. / DTO metadata API-key; khóa gốc KHÔNG bao giờ xuất hiện trừ phản hồi cấp một lần. */
export interface AdminApiKeyDto {
  uuid: string;
  prefix: string;
  /** Nullable: unnamed keys return null (Prisma ApiKey.name is optional). /Null: khóa không tên trả null (Api.name nullable trong Prisma). */
  name: string | null;
  agent: { uuid: string; name: string; roles: string[] };
  lastUsed: string | null;
  expiresAt: string | null;
  createdAt: string;
}

/** One-time issued API-key result; `key` is the raw secret shown exactly once. / Kết quả cấp API-key một lần; `key` là khóa thô chỉ hiển thị đúng một lần. */
export interface IssuedAdminApiKeyDto extends AdminApiKeyDto {
  key: string;
}

/** Auth-mode snapshot DTO from GET/PATCH /api/admin/companies/[uuid]/auth-mode. / Snapshot chế độ xác thực từ GET/PATCH auth-mode. */
export interface CompanyAuthModeSnapshot {
  companyUuid: string;
  companyName: string;
  authMode: string;
  localAuthEnabled: boolean;
  oidcEnabled: boolean;
  oidcIssuer: string | null;
  oidcClientId: string | null;
  emailDomains: string[];
  updatedAt: string;
}
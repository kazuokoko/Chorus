/**
 * Superadmin-only, company-scoped Agent and API-key administration service.
 * The deployment Superadmin is cross-tenant and has no company membership, so
 * every operation takes an explicit company UUID, verifies it, and locks the
 * company row inside a transaction for mutations.
 *
 * Dịch vụ quản trị Agent và API-key chỉ dành cho Superadmin, phạm vi theo công ty.
 * Superadmin không thuộc công ty nào nên mọi thao tác nhận UUID công ty đích,
 * kiểm tra tồn tại và khóa dòng công ty trong transaction trước khi thay đổi.
 */

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { publishAccountAccessChanged } from "@/lib/account-access-events";
import { computeEffectivePermissions, isValidPermission } from "@/lib/authz/permissions";
import { ROLE_PRESETS } from "@/lib/authz/presets";
import type { Permission } from "@/lib/authz/types";
import type { SuperAdminAuthContext } from "@/types/auth";
import {
  createApiKey,
  deleteAgentInTransaction,
  getAgent,
  listAgents,
  publishAgentDeletionEvents,
  revokeApiKey,
  type AgentTx,
} from "@/services/agent.service";

const VALID_AGENT_ROLES = Object.keys(ROLE_PRESETS);

/**
 * Build a standard 400 bad-request error. / Tạo lỗi yêu cầu không hợp lệ 400.
 * @param message - Error message. / Thông báo lỗi.
 * @returns ApiError with BAD_REQUEST code. / ApiError mã BAD_REQUEST.
 */
const invalid = (message = "Invalid agent input") =>
  new ApiError("BAD_REQUEST", message, 400);

/**
 * Build a field-level 422 validation error. / Tạo lỗi kiểm tra dữ liệu 422.
 * @param details - Field error details. / Chi tiết lỗi theo trường.
 * @returns ApiError with VALIDATION_ERROR code. / ApiError mã VALIDATION_ERROR.
 */
const invalidField = (details: unknown) =>
  new ApiError("VALIDATION_ERROR", "Validation failed", 422, details);

/**
 * Ensure the service actor is an environment-authenticated Superadmin.
 * Đảm bảo actor gọi dịch vụ là Superadmin xác thực từ môi trường.
 * @param auth - Resolved auth context. / Ngữ cảnh xác thực đã phân giải.
 * @throws ApiError 403 when the actor is not a Superadmin. / Lỗi 403 nếu không phải Superadmin.
 */
function requireSuperAdmin(auth: SuperAdminAuthContext) {
  if (!auth || auth.type !== "super_admin" || typeof auth.email !== "string" || auth.email.trim() === "") {
    throw new ApiError("FORBIDDEN", "Super Admin required", 403);
  }
}

/**
 * Validate an unknown payload with a strict Zod schema.
 * Kiểm tra payload chưa tin cậy bằng schema Zod nghiêm ngặt.
 * @param schema - Schema to validate against. / Schema dùng để kiểm tra.
 * @param input - Untrusted request input. / Dữ liệu đầu vào chưa tin cậy.
 * @param message - Error message on failure. / Thông báo khi lỗi.
 * @returns Parsed payload. / Dữ liệu đã kiểm tra.
 * @throws ApiError 400 when validation fails. / Lỗi 400 khi dữ liệu không hợp lệ.
 */
function parse<T>(schema: z.ZodType<T>, input: unknown, message = "Invalid agent input"): T {
  const result = schema.safeParse(input);
  if (!result.success) throw invalid(message);
  return result.data;
}

/**
 * Verify that the target company exists before reading or mutating scoped data.
 * Kiểm tra công ty đích tồn tại trước khi đọc hoặc thay đổi dữ liệu theo công ty.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @returns Minimal company record. / Bản ghi công ty tối thiểu.
 * @throws ApiError 404 when the company does not exist. / Lỗi 404 nếu công ty không tồn tại.
 */
async function requireCompany(companyUuid: string) {
  if (typeof companyUuid !== "string" || companyUuid.trim() === "") {
    throw new ApiError("NOT_FOUND", "Company not found", 404);
  }
  const company = await prisma.company.findUnique({
    where: { uuid: companyUuid },
    select: { uuid: true },
  });
  if (!company) throw new ApiError("NOT_FOUND", "Company not found", 404);
  return company;
}

/**
 * Lock the target company row inside an admin transaction and verify it exists.
 * Khóa dòng công ty đích trong transaction quản trị và kiểm tra tồn tại.
 * @param tx - Active Prisma transaction client. / Client transaction Prisma đang mở.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @returns Minimal company record. / Bản ghi công ty tối thiểu.
 * @throws ApiError 404 when the company does not exist. / Lỗi 404 nếu công ty không tồn tại.
 */
async function lockCompany(tx: AgentTx, companyUuid: string) {
  if (typeof companyUuid !== "string" || companyUuid.trim() === "") {
    throw new ApiError("NOT_FOUND", "Company not found", 404);
  }
  // Serialize admin mutations with tenant-local lifecycle operations.
  await tx.$queryRaw`SELECT "uuid" FROM "Company" WHERE "uuid" = ${companyUuid} FOR UPDATE`;
  const company = await tx.company.findUnique({
    where: { uuid: companyUuid },
    select: { uuid: true },
  });
  if (!company) throw new ApiError("NOT_FOUND", "Company not found", 404);
  return company;
}

/**
 * Run an admin mutation in a bounded transaction with sanitized errors.
 * Chạy thao tác quản trị trong transaction có giới hạn thời gian và che lỗi nội bộ.
 * @param fn - Transaction body receiving the client. / Hàm transaction nhận client.
 * @returns Transaction result. / Kết quả transaction.
 * @throws ApiError preserving validation errors and mapping conflicts/internal failures.
 *         Lỗi ApiError giữ nguyên lỗi kiểm tra, ánh xạ xung đột/lỗi nội bộ.
 */
async function runTransaction<T>(fn: (tx: AgentTx) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, { timeout: 15000 });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      throw new ApiError("CONFLICT", "Agent or API key conflict", 409);
    }
    // Never reflect Prisma arguments (which can contain key hashes) or internal
    // database details through the API.
    throw new ApiError("INTERNAL_ERROR", "Agent administration operation failed", 500);
  }
}

/**
 * Validate bounded pagination values and convert them to skip/take.
 * Kiểm tra phân trang có giới hạn và chuyển thành skip/take.
 * @param page - 1-based page number. / Số trang bắt đầu từ 1.
 * @param pageSize - Page size from 1 to 100. / Kích thước trang từ 1 đến 100.
 * @returns Prisma skip/take values. / Giá trị skip/take cho Prisma.
 * @throws ApiError 400 on invalid pagination. / Lỗi 400 nếu phân trang không hợp lệ.
 */
function parsePagination(page: number, pageSize: number) {
  if (
    !Number.isSafeInteger(page) || page < 1 ||
    !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
    !Number.isSafeInteger((page - 1) * pageSize)
  ) {
    throw invalid("Invalid pagination");
  }
  return { skip: (page - 1) * pageSize, take: pageSize };
}

/**
 * Trim and validate a required Agent name.
 * Cắt khoảng trắng và kiểm tra tên Agent bắt buộc.
 * @param value - Raw name input. / Dữ liệu tên đầu vào.
 * @param emptyMessage - Message when blank. / Thông báo khi để trống.
 * @returns Normalized name. / Tên đã chuẩn hóa.
 * @throws ApiError 422 when not a non-empty string. / Lỗi 422 nếu không phải chuỗi có nội dung.
 */
function normalizeAgentName(value: unknown, emptyMessage: string) {
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidField({ name: emptyMessage });
  }
  return value.trim();
}

/**
 * Validate role presets against the existing Agent preset keys.
 * Kiểm tra role preset theo đúng các khóa preset Agent hiện có.
 * @param value - Raw roles input; undefined means omit. / Dữ liệu roles; undefined nghĩa là bỏ qua.
 * @param forUpdate - Whether this is a PATCH (empty array rejected). / Có phải PATCH (mảng rỗng bị từ chối).
 * @returns Valid role list or undefined. / Danh sách role hợp lệ hoặc undefined.
 * @throws ApiError 422 for invalid presets or empty update. / Lỗi 422 nếu preset sai hoặc cập nhật rỗng.
 */
function normalizeRoles(value: unknown, forUpdate: boolean): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((role) => typeof role !== "string")) {
    throw invalidField({ roles: "Roles must be pm_agent, developer_agent, or admin_agent" });
  }
  if (value.some((role) => !VALID_AGENT_ROLES.includes(role))) {
    throw invalidField({ roles: "Roles must be pm_agent, developer_agent, or admin_agent" });
  }
  if (forUpdate && value.length === 0) {
    throw invalidField({ roles: "At least one role is required" });
  }
  return value as string[];
}

/**
 * Validate custom permission bits using the shared permission registry.
 * Kiểm tra các bit quyền tùy chỉnh bằng bộ quyền dùng chung.
 * @param value - Raw permissions input; undefined means omit. / Dữ liệu permissions; undefined nghĩa là bỏ qua.
 * @returns Valid permission list or undefined. / Danh sách quyền hợp lệ hoặc undefined.
 * @throws ApiError 400 for invalid permission bits. / Lỗi 400 nếu bit quyền không hợp lệ.
 */
function normalizePermissions(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw invalid("Permissions must be an array");
  for (const permission of value) {
    if (typeof permission !== "string" || !isValidPermission(permission)) {
      throw new ApiError("BAD_REQUEST", `Invalid permission: ${String(permission)}`, 400);
    }
  }
  return value as string[];
}

/**
 * Normalize optional free-text metadata, preserving undefined for omitted fields.
 * Chuẩn hóa văn bản tùy chọn, giữ undefined cho trường không gửi lên.
 * @param value - Raw metadata value. / Giá trị metadata đầu vào.
 * @returns Trimmed text, null when blank/null, or undefined. / Chuỗi đã cắt, null nếu rỗng/null, hoặc undefined.
 * @throws ApiError 400 for non-string values. / Lỗi 400 nếu không phải chuỗi.
 */
function normalizeOptionalText(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid();
  return value.trim() || null;
}

/**
 * Require a non-empty owner UUID string.
 * Yêu cầu chuỗi UUID chủ sở hữu không rỗng.
 * @param value - Raw ownerUuid input. / Dữ liệu ownerUuid đầu vào.
 * @returns Trimmed UUID. / UUID đã cắt khoảng trắng.
 * @throws ApiError 400 when missing or blank. / Lỗi 400 nếu thiếu hoặc rỗng.
 */
function normalizeOwnerUuid(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ApiError("BAD_REQUEST", "Active owner is required", 400);
  }
  return value.trim();
}

/**
 * Resolve an active, undeleted owner scoped to the target company.
 * Xác minh chủ sở hữu đang hoạt động, chưa xóa và thuộc đúng công ty đích.
 * @param tx - Active transaction client. / Client transaction đang mở.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param ownerUuid - Candidate owner UUID. / UUID chủ sở hữu đề xuất.
 * @returns Verified owner UUID. / UUID chủ sở hữu đã xác minh.
 * @throws ApiError 400 when the owner is invalid, inactive, deleted, or foreign.
 *         Lỗi 400 nếu chủ sở hữu sai, không hoạt động, đã xóa hoặc khác công ty.
 */
async function requireActiveOwner(tx: AgentTx, companyUuid: string, ownerUuid: unknown): Promise<string> {
  const uuid = normalizeOwnerUuid(ownerUuid);
  const owner = await tx.user.findFirst({
    where: {
      uuid,
      companyUuid,
      status: "active",
      deletedAt: null,
    },
    select: { uuid: true },
  });
  if (!owner) {
    throw new ApiError(
      "BAD_REQUEST",
      "Owner must be an active, undeleted user in this company",
      400,
    );
  }
  return owner.uuid;
}

/**
 * Normalize optional descriptive API-key name metadata.
 * Chuẩn hóa tên mô tả không bí mật của API-key.
 * @param value - String or null. / Chuỗi hoặc null.
 * @returns Trimmed name, or null when blank/null. / Tên đã cắt hoặc null nếu rỗng/null.
 * @throws ApiError 422 for non-string/non-null values. / Lỗi 422 nếu không phải chuỗi/null.
 */
function normalizeKeyName(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw invalidField({ name: "Name must be a string or null" });
  return value.trim() || null;
}

/**
 * Parse an optional API-key expiration timestamp or clear marker.
 * Phân tích thời hạn API-key tùy chọn hoặc giá trị xóa thời hạn.
 * @param value - ISO date string, null, or undefined. / Chuỗi ngày ISO, null hoặc undefined.
 * @returns Date object or null when cleared/omitted. / Đối tượng Date hoặc null khi xóa/bỏ qua.
 * @throws ApiError 422 for non-string or invalid dates. / Lỗi 422 nếu không phải chuỗi hoặc ngày sai.
 */
function normalizeExpiresAt(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw invalidField({ expiresAt: "Invalid expiration date" });
  }
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    throw invalidField({ expiresAt: "Invalid expiration date" });
  }
  return date;
}

const createAgentSchema = z.object({
  name: z.unknown().optional(),
  ownerUuid: z.unknown().optional(),
  roles: z.unknown().optional(),
  permissions: z.unknown().optional(),
  persona: z.unknown().optional(),
  systemPrompt: z.unknown().optional(),
}).strict();

const updateAgentSchema = z.object({
  name: z.unknown().optional(),
  ownerUuid: z.unknown().optional(),
  roles: z.unknown().optional(),
  permissions: z.unknown().optional(),
  persona: z.unknown().optional(),
  systemPrompt: z.unknown().optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "At least one field is required" },
);

const createApiKeySchema = z.object({
  agentUuid: z.unknown().optional(),
  name: z.unknown().optional(),
  expiresAt: z.unknown().optional(),
}).strict();

const updateApiKeySchema = z.object({
  name: z.unknown().optional(),
  expiresAt: z.unknown().optional(),
}).strict().refine(
  (value) => value.name !== undefined || value.expiresAt !== undefined,
  { message: "At least one field is required" },
);

/**
 * Minimal Agent row shape used to build administration DTOs.
 * Cấu trúc dòng Agent tối thiểu dùng để tạo DTO quản trị.
 */
interface AgentRecord {
  uuid: string;
  name: string;
  roles: string[];
  permissions: string[];
  persona: string | null;
  systemPrompt?: string | null;
  ownerUuid: string | null;
  lastActiveAt?: Date | null;
  createdAt: Date;
}

/**
 * Map an Agent row to the public administration DTO with effective permissions.
 * Ánh xạ dòng Agent sang DTO quản trị công khai kèm quyền hiệu lực.
 * @param agent - Agent record. / Bản ghi Agent.
 * @returns Safe Agent base DTO. / DTO Agent an toàn.
 */
function agentBaseDto(agent: AgentRecord) {
  return {
    uuid: agent.uuid,
    name: agent.name,
    roles: agent.roles,
    permissions: agent.permissions,
    effectivePermissions: Array.from(
      computeEffectivePermissions(agent.roles, agent.permissions),
    ) as Permission[],
    persona: agent.persona,
    ownerUuid: agent.ownerUuid,
    lastActiveAt: agent.lastActiveAt?.toISOString() || null,
    createdAt: agent.createdAt.toISOString(),
  };
}

/**
 * Extend the Agent base DTO with prompt metadata for detail/create/edit responses.
 * Mở rộng DTO Agent với systemPrompt cho phản hồi chi tiết/tạo/sửa.
 * @param agent - Agent record. / Bản ghi Agent.
 * @returns Safe Agent detail DTO. / DTO chi tiết Agent an toàn.
 */
function agentDetailDto(agent: AgentRecord) {
  return {
    ...agentBaseDto(agent),
    systemPrompt: agent.systemPrompt ?? null,
  };
}

/**
 * Agent relation fields exposed on API-key DTOs.
 * Các trường quan hệ Agent được công bố trong DTO API-key.
 */
interface ApiKeyAgentRecord {
  uuid: string;
  name: string;
  roles: string[];
}

/**
 * Safe API-key row shape used to build administration DTOs (never includes keyHash).
 * Cấu trúc dòng API-key an toàn dùng cho DTO quản trị (không bao giờ chứa keyHash).
 */
interface ApiKeyRecord {
  uuid: string;
  keyPrefix: string;
  name: string | null;
  lastUsed: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  agent: ApiKeyAgentRecord;
}

/**
 * Map an API-key row to a safe metadata-only DTO.
 * Ánh xạ dòng API-key sang DTO chỉ chứa metadata an toàn.
 * @param key - API-key record with agent relation. / Bản ghi API-key kèm quan hệ agent.
 * @returns Safe API-key DTO without hash or raw key. / DTO API-key an toàn, không có hash hoặc khóa gốc.
 */
function apiKeyDto(key: ApiKeyRecord) {
  return {
    uuid: key.uuid,
    prefix: key.keyPrefix,
    name: key.name,
    agent: {
      uuid: key.agent.uuid,
      name: key.agent.name,
      roles: key.agent.roles,
    },
    lastUsed: key.lastUsed?.toISOString() || null,
    expiresAt: key.expiresAt?.toISOString() || null,
    createdAt: key.createdAt.toISOString(),
  };
}

const apiKeySelect = {
  uuid: true,
  keyPrefix: true,
  name: true,
  lastUsed: true,
  expiresAt: true,
  createdAt: true,
  agent: { select: { uuid: true, name: true, roles: true } },
} as const;

const agentSelect = {
  uuid: true,
  name: true,
  roles: true,
  permissions: true,
  persona: true,
  systemPrompt: true,
  ownerUuid: true,
  lastActiveAt: true,
  createdAt: true,
} as const;

/**
 * List Agents in a target company for the Superadmin.
 * Liệt kê Agent trong công ty đích cho Superadmin.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param page - 1-based page. / Trang bắt đầu từ 1.
 * @param pageSize - Page size (1-100). / Kích thước trang (1-100).
 * @returns Page of safe Agent DTOs and total count. / Trang DTO Agent an toàn và tổng số.
 * @throws ApiError on unauthorized, invalid pagination, or missing company.
 *         Lỗi ApiError khi không có quyền, phân trang sai hoặc thiếu công ty.
 */
export async function listAdminAgents(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  page = 1,
  pageSize = 20,
) {
  requireSuperAdmin(auth);
  const { skip, take } = parsePagination(page, pageSize);
  await requireCompany(companyUuid);

  const { agents, total } = await listAgents({ companyUuid, skip, take });
  return {
    agents: agents.map((agent) => ({
      ...agentBaseDto(agent),
      persona: agent.persona,
      apiKeyCount: agent._count.apiKeys,
    })),
    total,
  };
}

/**
 * Read one company-scoped Agent with its non-revoked API-key metadata.
 * Đọc một Agent theo công ty kèm metadata các API-key chưa thu hồi.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param agentUuid - Agent UUID. / UUID Agent.
 * @returns Safe Agent detail DTO. / DTO chi tiết Agent an toàn.
 * @throws ApiError 404 when the company or Agent is not in scope.
 *         Lỗi 404 khi công ty hoặc Agent không thuộc phạm vi.
 */
export async function getAdminAgent(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  agentUuid: string,
) {
  requireSuperAdmin(auth);
  await requireCompany(companyUuid);
  const agent = await getAgent(companyUuid, agentUuid);
  if (!agent) throw new ApiError("NOT_FOUND", "Agent not found", 404);
  return {
    ...agentDetailDto(agent),
    apiKeys: agent.apiKeys.map((key) => ({
      uuid: key.uuid,
      prefix: key.keyPrefix,
      name: key.name,
      lastUsed: key.lastUsed?.toISOString() || null,
      expiresAt: key.expiresAt?.toISOString() || null,
      createdAt: key.createdAt.toISOString(),
    })),
  };
}

/**
 * Create a company-scoped Agent with a validated active owner and permission config.
 * Tạo Agent theo công ty với chủ sở hữu đang hoạt động và cấu hình quyền hợp lệ.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param input - Untrusted create payload. / Dữ liệu tạo chưa tin cậy.
 * @returns Created Agent DTO. / DTO Agent vừa tạo.
 * @throws ApiError on validation, missing company, or invalid owner.
 *         Lỗi ApiError khi dữ liệu sai, thiếu công ty hoặc chủ sở hữu không hợp lệ.
 */
export async function createAdminAgent(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  input: unknown,
) {
  requireSuperAdmin(auth);
  const body = parse(createAgentSchema, input);
  const name = normalizeAgentName(body.name, "Name is required");
  const roles = normalizeRoles(body.roles, false) ?? ["developer_agent"];
  const permissions = normalizePermissions(body.permissions) ?? [];
  const persona = normalizeOptionalText(body.persona) ?? null;
  const systemPrompt = normalizeOptionalText(body.systemPrompt) ?? null;

  return runTransaction(async (tx) => {
    await lockCompany(tx, companyUuid);
    const ownerUuid = await requireActiveOwner(tx, companyUuid, body.ownerUuid);
    const agent = await tx.agent.create({
      data: {
        companyUuid,
        name,
        roles,
        permissions,
        persona,
        systemPrompt,
        ownerUuid,
      },
      select: agentSelect,
    });
    return {
      ...agentDetailDto(agent),
      apiKeyCount: 0,
    };
  });
}

/**
 * Edit a company-scoped Agent, including owner reassignment and permission changes.
 * Sửa Agent theo công ty, gồm đổi chủ sở hữu và thay đổi quyền.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param agentUuid - Agent UUID. / UUID Agent.
 * @param input - Untrusted partial update payload. / Dữ liệu cập nhật một phần chưa tin cậy.
 * @returns Updated Agent DTO. / DTO Agent sau cập nhật.
 * @throws ApiError on validation, missing target, or invalid owner.
 *         Lỗi ApiError khi dữ liệu sai, thiếu đối tượng hoặc chủ sở hữu không hợp lệ.
 */
export async function updateAdminAgent(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  agentUuid: string,
  input: unknown,
) {
  requireSuperAdmin(auth);
  const body = parse(updateAgentSchema, input);

  const updateData: {
    name?: string;
    ownerUuid?: string;
    roles?: string[];
    permissions?: string[];
    persona?: string | null;
    systemPrompt?: string | null;
  } = {};

  if (body.name !== undefined) {
    updateData.name = normalizeAgentName(body.name, "Name cannot be empty");
  }
  if (body.roles !== undefined) {
    updateData.roles = normalizeRoles(body.roles, true)!;
  }
  if (body.permissions !== undefined) {
    updateData.permissions = normalizePermissions(body.permissions)!;
  }
  if (body.persona !== undefined) {
    updateData.persona = normalizeOptionalText(body.persona) ?? null;
  }
  if (body.systemPrompt !== undefined) {
    updateData.systemPrompt = normalizeOptionalText(body.systemPrompt) ?? null;
  }

  const result = await runTransaction(async (tx) => {
    await lockCompany(tx, companyUuid);
    const current = await tx.agent.findFirst({
      where: { uuid: agentUuid, companyUuid },
      select: { uuid: true },
    });
    if (!current) throw new ApiError("NOT_FOUND", "Agent not found", 404);

    if (body.ownerUuid !== undefined) {
      updateData.ownerUuid = await requireActiveOwner(tx, companyUuid, body.ownerUuid);
    }

    const updated = await tx.agent.update({
      where: { uuid: current.uuid },
      data: updateData,
      select: agentSelect,
    });
    return updated;
  });

  if (
    body.roles !== undefined ||
    body.permissions !== undefined ||
    body.ownerUuid !== undefined
  ) {
    publishAccountAccessChanged({ companyUuid, agentUuid });
  }
  return agentDetailDto(result);
}

/**
 * Delete a company-scoped Agent using shared assignment-release and cascade semantics.
 * Xóa Agent theo công ty dùng chung logic giải phóng công việc và cascade hiện có.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param agentUuid - Agent UUID. / UUID Agent.
 * @returns Deletion marker. / Kết quả xóa.
 * @throws ApiError 404 when the target Agent is not in the company.
 *         Lỗi 404 khi Agent đích không thuộc công ty.
 */
export async function deleteAdminAgent(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  agentUuid: string,
) {
  requireSuperAdmin(auth);
  const result = await runTransaction(async (tx) => {
    await lockCompany(tx, companyUuid);
    return deleteAgentInTransaction(tx, companyUuid, agentUuid, auth.email, "super_admin");
  });
  if (!result) throw new ApiError("NOT_FOUND", "Agent not found", 404);
  publishAgentDeletionEvents(companyUuid, agentUuid, result.release);
  return { deleted: true };
}

/**
 * List non-revoked API keys in a target company for the Superadmin.
 * Liệt kê API-key chưa thu hồi trong công ty đích cho Superadmin.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param page - 1-based page. / Trang bắt đầu từ 1.
 * @param pageSize - Page size (1-100). / Kích thước trang (1-100).
 * @param agentUuid - Optional Agent filter. / Bộ lọc Agent tùy chọn.
 * @returns Page of safe key DTOs and total count. / Trang DTO khóa an toàn và tổng số.
 * @throws ApiError on unauthorized, invalid pagination, or missing company.
 *         Lỗi ApiError khi không có quyền, phân trang sai hoặc thiếu công ty.
 */
export async function listAdminApiKeys(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  page = 1,
  pageSize = 20,
  agentUuid?: string,
) {
  requireSuperAdmin(auth);
  const { skip, take } = parsePagination(page, pageSize);
  await requireCompany(companyUuid);

  const where = {
    companyUuid,
    revokedAt: null,
    ...(agentUuid ? { agentUuid } : {}),
  };
  const [apiKeys, total] = await Promise.all([
    prisma.apiKey.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: apiKeySelect,
    }),
    prisma.apiKey.count({ where }),
  ]);

  return { apiKeys: apiKeys.map(apiKeyDto), total };
}

/**
 * Issue a one-time API key for a company-scoped Agent using generateApiKey semantics.
 * Cấp API-key dùng một lần cho Agent theo công ty theo đúng semantics generateApiKey.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param input - Untrusted issue payload (agentUuid, optional name/expiresAt).
 *              Dữ liệu cấp khóa chưa tin cậy (agentUuid, name/expiresAt tùy chọn).
 * @returns Safe key DTO plus raw `key` visible only in this response.
 *          DTO khóa an toàn kèm `key` gốc chỉ xuất hiện trong phản hồi này.
 * @throws ApiError on validation, missing company, or foreign Agent.
 *         Lỗi ApiError khi dữ liệu sai, thiếu công ty hoặc Agent khác công ty.
 */
export async function createAdminApiKey(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  input: unknown,
) {
  requireSuperAdmin(auth);
  const body = parse(createApiKeySchema, input);
  if (typeof body.agentUuid !== "string" || body.agentUuid.trim() === "") {
    throw invalidField({ agentUuid: "Agent UUID is required" });
  }
  const agentUuid = body.agentUuid.trim();
  const name = body.name === undefined ? null : normalizeKeyName(body.name);
  const expiresAt = body.expiresAt === undefined ? null : normalizeExpiresAt(body.expiresAt);

  return runTransaction(async (tx) => {
    await lockCompany(tx, companyUuid);
    const agent = await tx.agent.findFirst({
      where: { uuid: agentUuid, companyUuid },
      select: { uuid: true, name: true, roles: true },
    });
    if (!agent) throw new ApiError("NOT_FOUND", "Agent not found", 404);

    const apiKey = await createApiKey({
      companyUuid,
      agentUuid: agent.uuid,
      name,
      expiresAt,
    }, tx);

    return {
      uuid: apiKey.uuid,
      key: apiKey.key,
      prefix: apiKey.keyPrefix,
      name: apiKey.name,
      agent: {
        uuid: agent.uuid,
        name: agent.name,
        roles: agent.roles,
      },
      lastUsed: null,
      expiresAt: apiKey.expiresAt?.toISOString() || null,
      createdAt: apiKey.createdAt.toISOString(),
    };
  });
}

/**
 * Edit only non-secret API-key metadata (name) and expiration for a company-scoped key.
 * Chỉ sửa metadata không bí mật (name) và thời hạn của API-key theo công ty.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param keyUuid - API-key UUID. / UUID API-key.
 * @param input - Untrusted metadata/expiry patch. / Dữ liệu sửa metadata/thời hạn chưa tin cậy.
 * @returns Updated safe key DTO. / DTO khóa an toàn sau cập nhật.
 * @throws ApiError on validation, missing/foreign/revoked key.
 *         Lỗi ApiError khi dữ liệu sai, thiếu khóa/khác công ty/đã thu hồi.
 */
export async function updateAdminApiKey(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  keyUuid: string,
  input: unknown,
) {
  requireSuperAdmin(auth);
  const body = parse(updateApiKeySchema, input, "Invalid API key input");

  const updateData: { name?: string | null; expiresAt?: Date | null } = {};
  if (body.name !== undefined) updateData.name = normalizeKeyName(body.name);
  if (body.expiresAt !== undefined) updateData.expiresAt = normalizeExpiresAt(body.expiresAt);

  const updated = await runTransaction(async (tx) => {
    await lockCompany(tx, companyUuid);
    const current = await tx.apiKey.findFirst({
      where: { uuid: keyUuid, companyUuid },
      select: { uuid: true, revokedAt: true },
    });
    if (!current) throw new ApiError("NOT_FOUND", "API Key not found", 404);
    if (current.revokedAt) throw new ApiError("BAD_REQUEST", "API Key is already revoked", 400);

    return tx.apiKey.update({
      where: { uuid: current.uuid },
      data: updateData,
      select: apiKeySelect,
    });
  });

  if (body.expiresAt !== undefined) {
    publishAccountAccessChanged({ companyUuid, keyUuid });
  }
  return apiKeyDto(updated);
}

/**
 * Revoke a company-scoped API key immediately and publish the access change.
 * Thu hồi ngay API-key theo công ty và phát sự kiện thay đổi quyền truy cập.
 * @param auth - Superadmin auth context. / Ngữ cảnh Superadmin.
 * @param companyUuid - Target company UUID. / UUID công ty đích.
 * @param keyUuid - API-key UUID. / UUID API-key.
 * @returns Revocation marker. / Kết quả thu hồi.
 * @throws ApiError on unauthorized, missing company, missing/foreign/revoked key.
 *         Lỗi ApiError khi không có quyền, thiếu công ty, thiếu khóa/khác công ty/đã thu hồi.
 */
export async function revokeAdminApiKey(
  auth: SuperAdminAuthContext,
  companyUuid: string,
  keyUuid: string,
) {
  requireSuperAdmin(auth);
  await runTransaction(async (tx) => {
    await lockCompany(tx, companyUuid);
    const current = await tx.apiKey.findFirst({
      where: { uuid: keyUuid, companyUuid },
      select: { uuid: true, revokedAt: true },
    });
    if (!current) throw new ApiError("NOT_FOUND", "API Key not found", 404);
    if (current.revokedAt) throw new ApiError("BAD_REQUEST", "API Key is already revoked", 400);
    await revokeApiKey(current.uuid, tx);
  });
  publishAccountAccessChanged({ companyUuid, keyUuid });
  return { revoked: true };
}

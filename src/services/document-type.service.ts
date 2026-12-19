// src/services/document-type.service.ts
// Company-scoped custom document type registry.
//
// Built-in document types are fixed system types defined in code and are never
// stored as registry rows. Custom types are stored once per company and shared
// by every project; projectUuid parameters remain on service/API/MCP contracts
// only for backwards compatibility with existing clients. Document.type remains
// a plain string, so historical rows keep resolving through the shared registry.

import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { requestContext } from "@/lib/request-context";

// ===== Constants / canonical key contract =====

/**
 * Fixed built-in document type keys, in effective-catalog order.
 * Khóa loại tài liệu built-in cố định, theo thứ tự trong catalog hiệu lực.
 */
export const BUILT_IN_DOCUMENT_TYPE_KEYS = [
  "prd",
  "spec",
  "tech_design",
  "adr",
  "guide",
  "design",
  "note",
  "other",
] as const;

/** System-authored pseudo-type keys (not normal writable types). */
export const SYSTEM_DOCUMENT_TYPE_KEYS = ["report"] as const;

/**
 * Complete reserved set: every built-in key, the system `report` pseudo-type,
 * and legacy pseudo-types. Custom keys may never collide with these.
 * Tập khóa dành riêng đầy đủ — không cho phép khóa tùy chỉnh trùng.
 */
export const RESERVED_DOCUMENT_TYPE_KEYS = [
  "adr",
  "design",
  "guide",
  "note",
  "other",
  "prd",
  "report",
  "spec",
  "tech_design",
] as const;

/** Canonical custom key regex: 1-32 chars, leading lowercase letter. */
export const DOCUMENT_TYPE_KEY_REGEX = /^[a-z][a-z0-9_]{0,31}$/;
export const DOCUMENT_TYPE_KEY_MAX_LENGTH = 32;
export const DOCUMENT_TYPE_LABEL_MAX_LENGTH = 100;
export const DOCUMENT_TYPE_PURPOSE_MAX_LENGTH = 1000;
export const DOCUMENT_TYPE_METADATA_MAX_LENGTH = 64;

const RESERVED_SET: ReadonlySet<string> = new Set(RESERVED_DOCUMENT_TYPE_KEYS);
const BUILT_IN_KEY_SET: ReadonlySet<string> = new Set(BUILT_IN_DOCUMENT_TYPE_KEYS);
const BUILT_IN_DOCUMENT_TYPE_DEFINITIONS: readonly DocumentTypeBase[] = [
  {
    key: "prd",
    label: "PRD",
    purpose: "Product requirements and product intent.",
    color: "#1976D2",
    icon: "ClipboardList",
  },
  {
    key: "spec",
    label: "Spec",
    purpose: "Detailed specifications and requirements.",
    color: "#5A9E6F",
    icon: "FileEdit",
  },
  {
    key: "tech_design",
    label: "Tech Design",
    purpose: "Technical design and implementation approach.",
    color: "#6A4FB6",
    icon: "FileCog",
  },
  {
    key: "adr",
    label: "ADR",
    purpose: "Architecture decision record.",
    color: "#AD1457",
    icon: "ScrollText",
  },
  {
    key: "guide",
    label: "Guide",
    purpose: "How-to guides and operational handbooks.",
    color: "#00796B",
    icon: "BookOpen",
  },
  {
    key: "design",
    label: "Design",
    purpose: "Design notes and product design documents.",
    color: "#7B1FA2",
    icon: "Palette",
  },
  {
    key: "note",
    label: "Note",
    purpose: "General notes and working documents.",
    color: "#E65100",
    icon: "BookOpen",
  },
  {
    key: "other",
    label: "Other",
    purpose: "Uncategorized or miscellaneous documents.",
    color: "#6B6B6B",
    icon: "FileText",
  },
];

// ===== Type Definitions =====

export interface DocumentTypeBase {
  key: string;
  label: string;
  purpose: string;
  color: string | null;
  icon: string | null;
}

export interface DocumentTypeDto extends DocumentTypeBase {
  uuid: string | null;
  sortOrder: number;
  enabled: boolean;
  builtIn: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CreateDocumentTypeParams {
  companyUuid: string;
  projectUuid?: string;
  key: string;
  label: string;
  purpose: string;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  enabled?: boolean;
  actorUuid: string;
}

export interface UpdateDocumentTypeParams {
  companyUuid: string;
  projectUuid?: string;
  typeUuid: string;
  key?: string;
  label?: string;
  purpose?: string;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  enabled?: boolean;
  actorUuid: string;
}

export interface DeleteDocumentTypeParams {
  companyUuid: string;
  projectUuid?: string;
  typeUuid: string;
}

export interface DocumentTypeDeleteResult {
  deleted: true;
  uuid: string;
  key: string;
}

export interface DocumentTypeWriteValidationResult {
  key: string;
  builtIn: boolean;
}

type DocumentTypeDbClient = Pick<typeof prisma, "projectDocumentType" | "document">;

interface RawProjectDocumentType {
  uuid: string;
  key: string;
  label: string;
  purpose: string;
  color: string | null;
  icon: string | null;
  sortOrder: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const DOCUMENT_TYPE_SELECT = {
  uuid: true,
  key: true,
  label: true,
  purpose: true,
  color: true,
  icon: true,
  sortOrder: true,
  enabled: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Error thrown when a custom type cannot be deleted because workspace Documents
 * still reference its key. Carries the usage count and a disable hint in
 * `details` so REST, MCP and UI surface the same 409 contract.
 * Lỗi 409 khi xóa loại tài liệu đang được sử dụng, kèm usageCount và gợi ý disable.
 */
export class DocumentTypeInUseError extends ApiError {
  constructor(public readonly usageCount: number) {
    super(
      "CONFLICT",
      `Document type is used by ${usageCount} document${usageCount === 1 ? "" : "s"}; disable it instead of deleting`,
      409,
      {
        usageCount,
        hint: "Disable this document type instead of deleting it; existing documents keep referencing it.",
      },
    );
    this.name = "DocumentTypeInUseError";
  }
}

// ===== Pure helpers =====

/**
 * Normalize a candidate document type key by trimming and lowercasing.
 * Chuẩn hóa khóa loại tài liệu bằng cách trim và chuyển chữ thường.
 *
 * @param value Raw key input. / Giá trị khóa đầu vào.
 * @returns Normalized key, or "" for non-string/blank input. / Khóa đã chuẩn hóa hoặc "" nếu không hợp lệ.
 */
export function normalizeDocumentTypeKey(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Whether a value is a canonical built-in type key.
 * Kiểm tra giá trị có phải khóa built-in hay không.
 */
export function isBuiltInDocumentTypeKey(value: unknown): boolean {
  const normalized = normalizeDocumentTypeKey(value);
  return normalized.length > 0 && BUILT_IN_KEY_SET.has(normalized);
}

/**
 * Whether a value belongs to the reserved set (built-ins + system pseudo-types).
 * Kiểm tra giá trị có thuộc tập khóa dành riêng hay không.
 */
export function isReservedDocumentTypeKey(value: unknown): boolean {
  const normalized = normalizeDocumentTypeKey(value);
  return normalized.length > 0 && RESERVED_SET.has(normalized);
}

/**
 * Validate and normalize a custom document type key against the single
 * canonical contract (trim/lowercase, regex/length, reserved set).
 * Kiểm tra và chuẩn hóa khóa loại tài liệu tùy chỉnh theo hợp đồng chuẩn.
 *
 * @param value Raw key input. / Khóa đầu vào.
 * @returns Normalized canonical custom key. / Khóa tùy chỉnh đã chuẩn hóa.
 * @throws ApiError VALIDATION_ERROR when missing, malformed or reserved.
 */
export function validateCustomDocumentTypeKey(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError("VALIDATION_ERROR", "Document type key is required", 400, { field: "key" });
  }
  const normalized = normalizeDocumentTypeKey(value);
  if (!normalized) {
    throw new ApiError("VALIDATION_ERROR", "Document type key is required", 400, { field: "key" });
  }
  if (normalized.length > DOCUMENT_TYPE_KEY_MAX_LENGTH || !DOCUMENT_TYPE_KEY_REGEX.test(normalized)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid document type key '${normalized}': must match ^[a-z][a-z0-9_]{0,31}$ (1-32 characters, starting with a lowercase letter, lowercase letters/digits/underscore only)`,
      400,
      { field: "key", key: normalized },
    );
  }
  if (RESERVED_SET.has(normalized)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Document type key '${normalized}' is reserved for a built-in or system type`,
      400,
      { field: "key", key: normalized, reason: "reserved" },
    );
  }
  return normalized;
}

function validateLabel(raw: unknown): string {
  const label = typeof raw === "string" ? raw.trim() : "";
  if (!label) {
    throw new ApiError("VALIDATION_ERROR", "Label is required", 400, { field: "label" });
  }
  if (label.length > DOCUMENT_TYPE_LABEL_MAX_LENGTH) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Label must be at most ${DOCUMENT_TYPE_LABEL_MAX_LENGTH} characters`,
      400,
      { field: "label" },
    );
  }
  return label;
}

function validatePurpose(raw: unknown): string {
  const purpose = typeof raw === "string" ? raw.trim() : "";
  if (!purpose) {
    throw new ApiError("VALIDATION_ERROR", "Purpose is required", 400, { field: "purpose" });
  }
  if (purpose.length > DOCUMENT_TYPE_PURPOSE_MAX_LENGTH) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Purpose must be at most ${DOCUMENT_TYPE_PURPOSE_MAX_LENGTH} characters`,
      400,
      { field: "purpose" },
    );
  }
  return purpose;
}

function validateOptionalMetadata(field: "color" | "icon", raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new ApiError("VALIDATION_ERROR", `${field} must be a string`, 400, { field });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > DOCUMENT_TYPE_METADATA_MAX_LENGTH) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `${field} must be at most ${DOCUMENT_TYPE_METADATA_MAX_LENGTH} characters`,
      400,
      { field },
    );
  }
  return trimmed;
}

function validateSortOrder(raw: unknown, defaultValue = 0): number {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new ApiError("VALIDATION_ERROR", "sortOrder must be a non-negative integer", 400, {
      field: "sortOrder",
    });
  }
  return raw;
}

function validateEnabled(raw: unknown, defaultValue = true): boolean {
  if (raw === undefined) return defaultValue;
  if (typeof raw !== "boolean") {
    throw new ApiError("VALIDATION_ERROR", "enabled must be a boolean", 400, { field: "enabled" });
  }
  return raw;
}

/**
 * Convert a stored custom type row into the API/MCP DTO.
 * Chuyển row lưu trữ thành DTO trả về cho API/MCP.
 */
function toDocumentTypeDto(row: RawProjectDocumentType): DocumentTypeDto {
  return {
    uuid: row.uuid,
    key: row.key,
    label: row.label,
    purpose: row.purpose,
    color: row.color ?? null,
    icon: row.icon ?? null,
    sortOrder: row.sortOrder,
    enabled: row.enabled,
    builtIn: false,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function builtInDocumentTypes(): DocumentTypeDto[] {
  return BUILT_IN_DOCUMENT_TYPE_DEFINITIONS.map((definition, index) => ({
    uuid: null,
    ...definition,
    sortOrder: index,
    enabled: true,
    builtIn: true,
    createdAt: null,
    updatedAt: null,
  }));
}

function conflictKeyError(key: string): ApiError {
  return new ApiError(
    "CONFLICT",
    `Document type key '${key}' already exists in this workspace`,
    409,
    { field: "key", key },
  );
}

// ===== Request-scoped catalog cache =====

function catalogCache(): Map<string, Promise<unknown>> | null {
  const store = requestContext.getStore();
  if (!store) return null;
  if (!store.documentTypeCatalogCache) store.documentTypeCatalogCache = new Map();
  return store.documentTypeCatalogCache;
}

function catalogCacheKey(companyUuid: string): string {
  return companyUuid;
}

/**
 * Drop cached catalog reads for a company (or all companies when omitted). The
 * optional second argument is retained only so older callers that pass a
 * projectUuid do not fail type-checking; project scope no longer participates.
 * Xóa cache catalog theo company; tham số projectUuid cũ chỉ giữ để tương thích.
 */
export function invalidateDocumentTypeCatalogCache(companyUuid?: string, _projectUuid?: string): void {
  void _projectUuid;
  const cache = catalogCache();
  if (!cache) return;
  if (!companyUuid) {
    cache.clear();
    return;
  }
  cache.delete(catalogCacheKey(companyUuid));
}

/**
 * Load all custom rows for the company with ONE indexed query. Request-scoped
 * memoization avoids re-reading the shared catalog within the same operation
 * when the default Prisma client is used; transaction clients always read fresh
 * state. The projectUuid parameter is compatibility-only and intentionally unused.
 * Tải toàn bộ row tùy chỉnh dùng chung của company; projectUuid chỉ để tương thích.
 */
async function loadProjectCustomDocumentTypes(
  companyUuid: string,
  _projectUuid: string | undefined,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDto[]> {
  const useCache = client === prisma;
  const cache = useCache ? catalogCache() : null;
  const key = catalogCacheKey(companyUuid);

  if (cache) {
    const pending = cache.get(key);
    if (pending) return (await pending) as DocumentTypeDto[];
  }

  const pending = (async () => {
    const rows = (await client.projectDocumentType.findMany({
      where: { companyUuid },
      orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
      select: DOCUMENT_TYPE_SELECT,
    })) as RawProjectDocumentType[];
    return rows.map(toDocumentTypeDto);
  })();

  if (cache) {
    cache.set(key, pending);
    pending.catch(() => {
      if (cache.get(key) === pending) cache.delete(key);
    });
  }
  return pending;
}

// ===== Catalog listing =====

/**
 * Return the effective type catalog shared by every project: built-ins in fixed
 * order followed by enabled custom types ordered by sortOrder then key.
 * Trả về catalog hiệu lực dùng chung cho mọi project.
 *
 * @param companyUuid Tenant UUID. / UUID company.
 * @param projectUuid Compatibility-only project UUID. / UUID project chỉ để tương thích.
 * @param client Optional Prisma/tx client. / Client Prisma/tx tùy chọn.
 * @returns Effective document types. / Danh sách loại tài liệu hiệu lực.
 */
export async function listEffectiveDocumentTypes(
  companyUuid: string,
  projectUuid?: string,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDto[]> {
  const custom = await loadProjectCustomDocumentTypes(companyUuid, projectUuid, client);
  return [...builtInDocumentTypes(), ...custom.filter((type) => type.enabled)];
}

/**
 * Return the management catalog: built-ins in fixed order plus ALL custom rows
 * including disabled ones (for workspace Settings).
 * Trả về catalog quản lý trong Settings chung của workspace.
 */
export async function listManagedDocumentTypes(
  companyUuid: string,
  projectUuid?: string,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDto[]> {
  const custom = await loadProjectCustomDocumentTypes(companyUuid, projectUuid, client);
  return [...builtInDocumentTypes(), ...custom];
}

/**
 * Read a single custom type row scoped by company. The project argument is
 * retained for backwards-compatible callers only.
 * Đọc một loại tài liệu tùy chỉnh theo company; project chỉ giữ để tương thích.
 *
 * @returns DTO or null when absent/out of scope. / DTO hoặc null nếu không tồn tại/sai phạm vi.
 */
export async function getDocumentTypeByUuid(
  companyUuid: string,
  projectUuid: string | undefined,
  typeUuid: string,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDto | null> {
  const row = (await client.projectDocumentType.findFirst({
    where: { uuid: typeUuid, companyUuid },
    select: DOCUMENT_TYPE_SELECT,
  })) as RawProjectDocumentType | null;
  return row ? toDocumentTypeDto(row) : null;
}

// ===== Write validation =====

/**
 * Validate a document type against the shared workspace registry.
 * Kiểm tra loại tài liệu với registry dùng chung của workspace.
 *
 * @param companyUuid Owning company UUID. / UUID công ty sở hữu.
 * @param projectUuid Compatibility-only project UUID. / UUID project chỉ để tương thích.
 * @param rawType Raw type input, normalized by trim/lowercase. / Loại nhập thô, chuẩn hóa trim/lowercase.
 * @param client Prisma-like client or transaction. / Client Prisma hoặc transaction.
 * @param allowDisabledCustom Whether disabled registered custom types are acceptable (filters only). / Cho phép loại custom đã disable hay không (chỉ filter).
 * @returns Normalized key and whether it is built-in. / Khóa chuẩn hóa và cờ built-in.
 * @throws ApiError VALIDATION_ERROR for malformed, reserved/system, disabled (writes), or unknown types. / ApiError VALIDATION_ERROR khi khóa sai định dạng, thuộc system, bị disable (ghi), hoặc chưa đăng ký.
 */
async function validateDocumentTypeKeyForProject(
  companyUuid: string,
  projectUuid: string | undefined,
  rawType: unknown,
  client: DocumentTypeDbClient,
  allowDisabledCustom: boolean,
): Promise<DocumentTypeWriteValidationResult> {
  if (typeof rawType !== "string") {
    throw new ApiError("VALIDATION_ERROR", "Document type is required", 400, { field: "type" });
  }
  const key = normalizeDocumentTypeKey(rawType);
  if (!key) {
    throw new ApiError("VALIDATION_ERROR", "Document type is required", 400, { field: "type" });
  }
  if ((SYSTEM_DOCUMENT_TYPE_KEYS as readonly string[]).includes(key)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Document type '${key}' is system-authored and cannot be set through normal document writes`,
      400,
      { field: "type", key, reason: "system" },
    );
  }
  if (BUILT_IN_KEY_SET.has(key)) {
    return { key, builtIn: true };
  }
  if (!DOCUMENT_TYPE_KEY_REGEX.test(key)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid document type '${key}': must be a built-in type or a custom key matching ^[a-z][a-z0-9_]{0,31}$`,
      400,
      { field: "type", key },
    );
  }

  const custom = await loadProjectCustomDocumentTypes(companyUuid, projectUuid, client);
  const match = custom.find((type) => type.key === key);
  if (!match) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Document type '${key}' is not registered in workspace Settings; choose an enabled document type`,
      400,
      { field: "type", key, reason: "unknown" },
    );
  }
  if (!match.enabled && !allowDisabledCustom) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Document type '${key}' is disabled; enable it in workspace Settings or choose another type`,
      400,
      { field: "type", key, reason: "disabled" },
    );
  }
  return { key, builtIn: false };
}

/**
 * Assert a type may be used for document creation or a type change.
 * Xác nhận loại có thể dùng khi tạo tài liệu hoặc đổi loại tài liệu.
 *
 * @param companyUuid Owning company UUID. / UUID công ty sở hữu.
 * @param projectUuid Compatibility-only project UUID. / UUID project chỉ để tương thích.
 * @param rawType Requested type key. / Khóa loại được yêu cầu.
 * @param client Prisma-like client or transaction. / Client Prisma hoặc transaction.
 * @returns Normalized key and whether it is built-in. / Khóa chuẩn hóa và cờ built-in.
 * @throws ApiError VALIDATION_ERROR for malformed, system, disabled, or unknown types. / ApiError VALIDATION_ERROR khi loại sai định dạng, là system, bị disable, hoặc chưa đăng ký.
 */
export async function assertDocumentTypeAllowedForWrite(
  companyUuid: string,
  projectUuid: string | undefined,
  rawType: unknown,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeWriteValidationResult> {
  return validateDocumentTypeKeyForProject(companyUuid, projectUuid, rawType, client, false);
}

/**
 * Validate a document type used as a list filter. Unlike writes, filters may
 * target disabled custom types because existing documents must remain
 * discoverable after a type is retired. `report` is also valid here even though
 * it is system-authored and never writable.
 * Kiểm tra loại tài liệu dùng làm filter danh sách. Khác với ghi, filter chấp
 * nhận custom type đã disable để tài liệu lịch sử vẫn tra được; `report` cũng
 * hợp lệ dù là loại system và không thể ghi thủ công.
 *
 * @param companyUuid Owning company UUID. / UUID công ty sở hữu.
 * @param projectUuid Compatibility-only project UUID. / UUID project chỉ để tương thích.
 * @param rawType Requested filter key. / Khóa filter được yêu cầu.
 * @param client Prisma-like client or transaction. / Client Prisma hoặc transaction.
 * @returns Normalized key and whether it is built-in. / Khóa chuẩn hóa và cờ built-in.
 * @throws ApiError VALIDATION_ERROR for malformed or unknown types. / ApiError VALIDATION_ERROR khi loại sai định dạng hoặc chưa đăng ký.
 */
export async function assertDocumentTypeAllowedForFilter(
  companyUuid: string,
  projectUuid: string | undefined,
  rawType: unknown,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeWriteValidationResult> {
  const key = normalizeDocumentTypeKey(rawType);
  if (key === "report") return { key, builtIn: false };
  return validateDocumentTypeKeyForProject(companyUuid, projectUuid, rawType, client, true);
}

// ===== CRUD =====

/**
 * Create a custom document type shared by all projects in the company. The key
 * is normalized and must satisfy the canonical contract and be unique company-wide.
 * Tạo loại tài liệu tùy chỉnh dùng chung cho mọi project; khóa duy nhất trong company.
 *
 * @throws ApiError VALIDATION_ERROR for invalid fields/key; CONFLICT for duplicate key.
 */
export async function createDocumentType(
  params: CreateDocumentTypeParams,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDto> {
  const key = validateCustomDocumentTypeKey(params.key);
  const label = validateLabel(params.label);
  const purpose = validatePurpose(params.purpose);
  const color = validateOptionalMetadata("color", params.color);
  const icon = validateOptionalMetadata("icon", params.icon);
  const sortOrder = validateSortOrder(params.sortOrder, 0);
  const enabled = validateEnabled(params.enabled, true);

  const existing = await client.projectDocumentType.findFirst({
    where: { companyUuid: params.companyUuid, key },
    select: { uuid: true },
  });
  if (existing) throw conflictKeyError(key);

  try {
    const created = (await client.projectDocumentType.create({
      data: {
        companyUuid: params.companyUuid,
        key,
        label,
        purpose,
        color,
        icon,
        sortOrder,
        enabled,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
      },
      select: DOCUMENT_TYPE_SELECT,
    })) as RawProjectDocumentType;
    invalidateDocumentTypeCatalogCache(params.companyUuid, params.projectUuid);
    return toDocumentTypeDto(created);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
      throw conflictKeyError(key);
    }
    throw err;
  }
}

/**
 * Update a custom document type's display metadata, ordering, or enabled state.
 * The key is stable after creation and cannot be re-keyed; built-in types have
 * no registry row and therefore resolve as not found.
 * Cập nhật metadata/thứ tự/trạng thái bật của loại tùy chỉnh; khóa không đổi.
 *
 * @throws ApiError NOT_FOUND when absent/out of scope; VALIDATION_ERROR for invalid fields.
 */
export async function updateDocumentType(
  params: UpdateDocumentTypeParams,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDto> {
  const existing = (await client.projectDocumentType.findFirst({
    where: {
      uuid: params.typeUuid,
      companyUuid: params.companyUuid,
    },
    select: DOCUMENT_TYPE_SELECT,
  })) as RawProjectDocumentType | null;
  if (!existing) {
    throw new ApiError("NOT_FOUND", "Document type not found", 404);
  }

  const data: {
    label?: string;
    purpose?: string;
    color?: string | null;
    icon?: string | null;
    sortOrder?: number;
    enabled?: boolean;
    updatedByUuid: string;
  } = { updatedByUuid: params.actorUuid };
  let changed = false;

  if (params.key !== undefined) {
    const requestedKey = validateCustomDocumentTypeKey(params.key);
    if (requestedKey !== existing.key) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Document type key cannot be changed after creation (existing '${existing.key}', received '${requestedKey}')`,
        400,
        { field: "key", key: requestedKey },
      );
    }
  }
  if (params.label !== undefined) {
    data.label = validateLabel(params.label);
    changed = true;
  }
  if (params.purpose !== undefined) {
    data.purpose = validatePurpose(params.purpose);
    changed = true;
  }
  if (params.color !== undefined) {
    data.color = validateOptionalMetadata("color", params.color);
    changed = true;
  }
  if (params.icon !== undefined) {
    data.icon = validateOptionalMetadata("icon", params.icon);
    changed = true;
  }
  if (params.sortOrder !== undefined) {
    data.sortOrder = validateSortOrder(params.sortOrder);
    changed = true;
  }
  if (params.enabled !== undefined) {
    data.enabled = validateEnabled(params.enabled);
    changed = true;
  }

  if (!changed) return toDocumentTypeDto(existing);

  const updated = (await client.projectDocumentType.update({
    where: { uuid: existing.uuid },
    data,
    select: DOCUMENT_TYPE_SELECT,
  })) as RawProjectDocumentType;
  invalidateDocumentTypeCatalogCache(params.companyUuid, params.projectUuid);
  return toDocumentTypeDto(updated);
}

/**
 * Safely delete an unused custom document type. Deleting a type still
 * referenced by any company Document throws DocumentTypeInUseError (409 with
 * usageCount + disable hint); disabling is the supported retirement path.
 * Xóa an toàn loại tùy chỉnh chưa dùng; nếu đang dùng sẽ ném lỗi 409.
 *
 * @throws ApiError NOT_FOUND when absent/out of scope; DocumentTypeInUseError when used.
 */
export async function deleteDocumentType(
  params: DeleteDocumentTypeParams,
  client: DocumentTypeDbClient = prisma,
): Promise<DocumentTypeDeleteResult> {
  const existing = (await client.projectDocumentType.findFirst({
    where: {
      uuid: params.typeUuid,
      companyUuid: params.companyUuid,
    },
    select: DOCUMENT_TYPE_SELECT,
  })) as RawProjectDocumentType | null;
  if (!existing) {
    throw new ApiError("NOT_FOUND", "Document type not found", 404);
  }

  const usageCount = await client.document.count({
    where: {
      companyUuid: params.companyUuid,
      type: existing.key,
    },
  });
  if (usageCount > 0) throw new DocumentTypeInUseError(usageCount);

  await client.projectDocumentType.delete({ where: { uuid: existing.uuid } });
  invalidateDocumentTypeCatalogCache(params.companyUuid, params.projectUuid);
  return { deleted: true, uuid: existing.uuid, key: existing.key };
}

import { describe, it, expect, vi, beforeEach } from "vitest";

// ===== Prisma mock =====
const mockPrisma = vi.hoisted(() => ({
  projectDocumentType: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  document: {
    count: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ===== Logger mock (request-context imports the logger) =====
vi.mock("@/lib/logger", () => {
  const silent = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() };
  silent.child.mockReturnValue(silent);
  return { default: silent };
});

import { ApiError } from "@/lib/api-handler";
import { requestContext } from "@/lib/request-context";
import {
  BUILT_IN_DOCUMENT_TYPE_KEYS,
  RESERVED_DOCUMENT_TYPE_KEYS,
  DocumentTypeInUseError,
  assertDocumentTypeAllowedForWrite,
  createDocumentType,
  deleteDocumentType,
  getDocumentTypeByUuid,
  invalidateDocumentTypeCatalogCache,
  isBuiltInDocumentTypeKey,
  isReservedDocumentTypeKey,
  listEffectiveDocumentTypes,
  listManagedDocumentTypes,
  normalizeDocumentTypeKey,
  updateDocumentType,
  validateCustomDocumentTypeKey,
} from "@/services/document-type.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const otherCompanyUuid = "company-0000-0000-0000-000000000002";
const projectUuid = "project-0000-0000-0000-000000000001";
const otherProjectUuid = "project-0000-0000-0000-000000000002";
const typeUuid = "type-0000-0000-0000-000000000001";
const actorUuid = "agent-0000-0000-0000-000000000001";
const now = new Date("2026-12-18T09:00:00.000Z");

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: typeUuid,
    key: "integration_requirements",
    label: "Integration Requirements",
    purpose: "Requirements for external integrations.",
    color: "#123456",
    icon: "Plug",
    sortOrder: 2,
    enabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function withRequestContext<T>(fn: () => Promise<T>): Promise<T> {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  } as never;
  return requestContext.run({ requestId: "req-1", logger }, fn);
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ===== Canonical key contract =====
describe("document type key contract", () => {
  it("normalizes by trimming and lowercasing", () => {
    expect(normalizeDocumentTypeKey("  Integration_Requirements  ")).toBe("integration_requirements");
    expect(normalizeDocumentTypeKey(null)).toBe("");
    expect(normalizeDocumentTypeKey(42)).toBe("");
  });

  it("accepts and normalizes canonical custom keys", () => {
    expect(validateCustomDocumentTypeKey("  Integration_Requirements ")).toBe("integration_requirements");
    expect(validateCustomDocumentTypeKey("a")).toBe("a");
    expect(validateCustomDocumentTypeKey(`a${"b".repeat(31)}`)).toHaveLength(32);
  });

  it.each([
    ["non-string", 123],
    ["blank", "   "],
    ["leading digit", "1abc"],
    ["hyphen", "integration-req"],
    ["space", "integration req"],
    ["too long", `a${"b".repeat(32)}`],
    ["non-ascii", "tài_liệu"],
  ])("rejects malformed key (%s)", (_label, input) => {
    expect(() => validateCustomDocumentTypeKey(input)).toThrowError(ApiError);
    try {
      validateCustomDocumentTypeKey(input);
    } catch (err) {
      expect((err as ApiError).code).toBe("VALIDATION_ERROR");
      expect((err as ApiError).status).toBe(400);
      expect((err as ApiError).details).toMatchObject({ field: "key" });
    }
  });

  it("rejects every reserved key (all built-ins + report)", () => {
    expect([...RESERVED_DOCUMENT_TYPE_KEYS].sort()).toEqual([
      "adr",
      "design",
      "guide",
      "note",
      "other",
      "prd",
      "report",
      "spec",
      "tech_design",
    ]);
    for (const key of RESERVED_DOCUMENT_TYPE_KEYS) {
      expect(() => validateCustomDocumentTypeKey(key)).toThrowError(/reserved/i);
      expect(isReservedDocumentTypeKey(key)).toBe(true);
    }
  });

  it("distinguishes built-in keys from system keys", () => {
    for (const key of BUILT_IN_DOCUMENT_TYPE_KEYS) {
      expect(isBuiltInDocumentTypeKey(key)).toBe(true);
      expect(isBuiltInDocumentTypeKey(key.toUpperCase())).toBe(true);
    }
    expect(isBuiltInDocumentTypeKey("report")).toBe(false);
    expect(isReservedDocumentTypeKey("report")).toBe(true);
    expect(isBuiltInDocumentTypeKey("custom")).toBe(false);
    expect(isReservedDocumentTypeKey("custom")).toBe(false);
  });
});

// ===== Catalog listing =====
describe("listEffectiveDocumentTypes / listManagedDocumentTypes", () => {
  it("reads custom rows once with a scoped indexed query and returns built-ins first", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      makeRow(),
      makeRow({ uuid: "type-disabled", key: "disabled_type", sortOrder: 3, enabled: false }),
    ]);

    const effective = await listEffectiveDocumentTypes(companyUuid, projectUuid);

    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyUuid, projectUuid },
        orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
      }),
    );

    expect(effective.slice(0, BUILT_IN_DOCUMENT_TYPE_KEYS.length).map((t) => t.key)).toEqual([
      ...BUILT_IN_DOCUMENT_TYPE_KEYS,
    ]);
    expect(effective.slice(0, BUILT_IN_DOCUMENT_TYPE_KEYS.length).every((t) => t.builtIn && t.uuid === null)).toBe(true);
    expect(effective.slice(BUILT_IN_DOCUMENT_TYPE_KEYS.length).map((t) => t.key)).toEqual([
      "integration_requirements",
    ]);
    expect(effective[effective.length - 1]).toMatchObject({
      uuid: typeUuid,
      key: "integration_requirements",
      label: "Integration Requirements",
      purpose: "Requirements for external integrations.",
      color: "#123456",
      icon: "Plug",
      sortOrder: 2,
      enabled: true,
      builtIn: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
  });

  it("includes disabled rows only in the management listing", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      makeRow({ uuid: "type-disabled", key: "disabled_type", sortOrder: 1, enabled: false }),
    ]);

    const managed = await listManagedDocumentTypes(companyUuid, projectUuid);
    expect(managed.map((t) => t.key)).toContain("disabled_type");
    expect(managed.find((t) => t.key === "disabled_type")?.enabled).toBe(false);

    const effective = await listEffectiveDocumentTypes(companyUuid, projectUuid);
    expect(effective.map((t) => t.key)).not.toContain("disabled_type");
  });

  it("reuses the catalog within one request and queries again in a new request", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([makeRow()]);

    await withRequestContext(async () => {
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
      await listManagedDocumentTypes(companyUuid, projectUuid);
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
    });
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(1);

    await withRequestContext(async () => {
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
    });
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(2);
  });

  it("scopes the request cache per project and supports invalidation", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([]);

    await withRequestContext(async () => {
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
      await listEffectiveDocumentTypes(companyUuid, otherProjectUuid);
      expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(2);

      invalidateDocumentTypeCatalogCache(companyUuid, projectUuid);
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
      expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(3);

      invalidateDocumentTypeCatalogCache();
      await listEffectiveDocumentTypes(companyUuid, otherProjectUuid);
      expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(4);
    });
  });

  it("does not cache failed catalog reads", async () => {
    mockPrisma.projectDocumentType.findMany.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce([]);

    await withRequestContext(async () => {
      await expect(listEffectiveDocumentTypes(companyUuid, projectUuid)).rejects.toThrow("boom");
      await expect(listEffectiveDocumentTypes(companyUuid, projectUuid)).resolves.toHaveLength(
        BUILT_IN_DOCUMENT_TYPE_KEYS.length,
      );
    });
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(2);
  });
});

// ===== Write validation =====
describe("assertDocumentTypeAllowedForWrite", () => {
  it("accepts built-in types (except report) without querying custom rows", async () => {
    await expect(assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, "  PRD ")).resolves.toEqual({
      key: "prd",
      builtIn: true,
    });
    for (const key of ["prd", "spec", "tech_design", "adr", "guide", "design", "note", "other"]) {
      await expect(assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, key)).resolves.toMatchObject({
        key,
        builtIn: true,
      });
    }
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
  });

  it("rejects report as system-authored and malformed/empty types", async () => {
    await expect(assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, "report")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { reason: "system" },
    });
    await expect(assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, "")).rejects.toMatchObject({
      message: "Document type is required",
    });
    await expect(assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, null)).rejects.toMatchObject({
      message: "Document type is required",
    });
    await expect(assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, "Bad-Key")).rejects.toMatchObject({
      message: expect.stringContaining("Invalid document type"),
    });
    expect(mockPrisma.projectDocumentType.findMany).not.toHaveBeenCalled();
  });

  it("accepts enabled custom types and rejects disabled/unknown ones with actionable errors", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([
      makeRow(),
      makeRow({ uuid: "type-disabled", key: "disabled_type", enabled: false }),
    ]);

    await withRequestContext(async () => {
      await expect(
        assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, " Integration_Requirements "),
      ).resolves.toEqual({ key: "integration_requirements", builtIn: false });

      await expect(
        assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, "disabled_type"),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        details: { field: "type", key: "disabled_type", reason: "disabled" },
      });

      await expect(
        assertDocumentTypeAllowedForWrite(companyUuid, projectUuid, "missing_type"),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        details: { field: "type", key: "missing_type", reason: "unknown" },
      });
    });
    // Same request cache: still a single catalog query.
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(1);
  });
});

// ===== Get / Create / Update / Delete =====
describe("getDocumentTypeByUuid", () => {
  it("reads a single row scoped by company and project", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    const result = await getDocumentTypeByUuid(companyUuid, projectUuid, typeUuid);
    expect(mockPrisma.projectDocumentType.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: typeUuid, companyUuid, projectUuid },
      }),
    );
    expect(result?.key).toBe("integration_requirements");
  });

  it("returns null for cross-company / cross-project / missing rows", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    await expect(getDocumentTypeByUuid(otherCompanyUuid, projectUuid, typeUuid)).resolves.toBeNull();
    await expect(getDocumentTypeByUuid(companyUuid, otherProjectUuid, typeUuid)).resolves.toBeNull();
  });
});

describe("createDocumentType", () => {
  it("normalizes input, stores audit fields and returns the DTO", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    mockPrisma.projectDocumentType.create.mockResolvedValue(makeRow({ sortOrder: 0 }));

    const result = await createDocumentType({
      companyUuid,
      projectUuid,
      key: "  Integration_Requirements ",
      label: "  Integration Requirements ",
      purpose: "  Requirements for external integrations. ",
      color: " #123456 ",
      icon: " Plug ",
      actorUuid,
    });

    expect(mockPrisma.projectDocumentType.findFirst).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid, key: "integration_requirements" },
      select: { uuid: true },
    });
    expect(mockPrisma.projectDocumentType.create).toHaveBeenCalledWith({
      data: {
        companyUuid,
        projectUuid,
        key: "integration_requirements",
        label: "Integration Requirements",
        purpose: "Requirements for external integrations.",
        color: "#123456",
        icon: "Plug",
        sortOrder: 0,
        enabled: true,
        createdByUuid: actorUuid,
        updatedByUuid: actorUuid,
      },
      select: expect.any(Object),
    });
    expect(result).toMatchObject({
      uuid: typeUuid,
      key: "integration_requirements",
      enabled: true,
      builtIn: false,
    });
  });

  it("rejects duplicate keys after normalization with 409 Conflict", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue({ uuid: typeUuid });
    await expect(
      createDocumentType({
        companyUuid,
        projectUuid,
        key: "Integration_Requirements",
        label: "Dup",
        purpose: "Duplicate",
        actorUuid,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(mockPrisma.projectDocumentType.create).not.toHaveBeenCalled();
  });

  it("maps a Prisma unique violation race to 409 Conflict", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    mockPrisma.projectDocumentType.create.mockRejectedValue({ code: "P2002" });
    await expect(
      createDocumentType({
        companyUuid,
        projectUuid,
        key: "integration_requirements",
        label: "Label",
        purpose: "Purpose",
        actorUuid,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
  });

  it("rethrows unexpected create failures", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    mockPrisma.projectDocumentType.create.mockRejectedValue(new Error("db down"));
    await expect(
      createDocumentType({
        companyUuid,
        projectUuid,
        key: "integration_requirements",
        label: "Label",
        purpose: "Purpose",
        actorUuid,
      }),
    ).rejects.toThrow("db down");
  });

  it("validates label, purpose, metadata, sortOrder, enabled and reserved keys", async () => {
    const base = {
      companyUuid,
      projectUuid,
      key: "integration_requirements",
      label: "Label",
      purpose: "Purpose",
      actorUuid,
    };
    await expect(createDocumentType({ ...base, label: "  " })).rejects.toMatchObject({ details: { field: "label" } });
    await expect(createDocumentType({ ...base, label: "x".repeat(101) })).rejects.toMatchObject({
      details: { field: "label" },
    });
    await expect(createDocumentType({ ...base, purpose: "" })).rejects.toMatchObject({
      details: { field: "purpose" },
    });
    await expect(createDocumentType({ ...base, purpose: "x".repeat(1001) })).rejects.toMatchObject({
      details: { field: "purpose" },
    });
    await expect(createDocumentType({ ...base, color: 123 as unknown as string })).rejects.toMatchObject({
      details: { field: "color" },
    });
    await expect(createDocumentType({ ...base, color: "x".repeat(65) })).rejects.toMatchObject({
      details: { field: "color" },
    });
    await expect(createDocumentType({ ...base, icon: 123 as unknown as string })).rejects.toMatchObject({
      details: { field: "icon" },
    });
    await expect(createDocumentType({ ...base, icon: "x".repeat(65) })).rejects.toMatchObject({
      details: { field: "icon" },
    });
    await expect(createDocumentType({ ...base, sortOrder: 1.5 })).rejects.toMatchObject({
      details: { field: "sortOrder" },
    });
    await expect(createDocumentType({ ...base, sortOrder: -1 })).rejects.toMatchObject({
      details: { field: "sortOrder" },
    });
    await expect(createDocumentType({ ...base, enabled: "yes" as unknown as boolean })).rejects.toMatchObject({
      details: { field: "enabled" },
    });
    await expect(createDocumentType({ ...base, key: "prd" })).rejects.toMatchObject({
      details: { field: "key", reason: "reserved" },
    });
    expect(mockPrisma.projectDocumentType.create).not.toHaveBeenCalled();
  });

  it("invalidates cached catalog reads after a successful create", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([]);
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    mockPrisma.projectDocumentType.create.mockResolvedValue(makeRow());

    await withRequestContext(async () => {
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
      await createDocumentType({
        companyUuid,
        projectUuid,
        key: "integration_requirements",
        label: "Integration Requirements",
        purpose: "Requirements",
        actorUuid,
      });
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
    });
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("updateDocumentType", () => {
  const base = { companyUuid, projectUuid, typeUuid, actorUuid };

  it("updates mutable fields and records updatedByUuid", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    mockPrisma.projectDocumentType.update.mockResolvedValue(
      makeRow({ label: "Updated", purpose: "Updated purpose", enabled: false, color: null, icon: null, sortOrder: 5 }),
    );

    const result = await updateDocumentType({
      ...base,
      label: "  Updated ",
      purpose: " Updated purpose ",
      color: null,
      icon: "",
      sortOrder: 5,
      enabled: false,
    });

    expect(mockPrisma.projectDocumentType.update).toHaveBeenCalledWith({
      where: { uuid: typeUuid },
      data: {
        label: "Updated",
        purpose: "Updated purpose",
        color: null,
        icon: null,
        sortOrder: 5,
        enabled: false,
        updatedByUuid: actorUuid,
      },
      select: expect.any(Object),
    });
    expect(result).toMatchObject({ label: "Updated", enabled: false, sortOrder: 5, color: null, icon: null });
  });

  it("accepts the existing key when unchanged and rejects re-keying", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    mockPrisma.projectDocumentType.update.mockResolvedValue(makeRow());

    await expect(
      updateDocumentType({ ...base, key: " Integration_Requirements ", label: "New Label" }),
    ).resolves.toMatchObject({ label: "Integration Requirements" });

    await expect(
      updateDocumentType({ ...base, key: "renamed_type" }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "key" },
    });
    await expect(
      updateDocumentType({ ...base, key: "Bad Key" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns the existing DTO without writing when nothing changes", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    const result = await updateDocumentType({ ...base });
    expect(result.key).toBe("integration_requirements");
    expect(mockPrisma.projectDocumentType.update).not.toHaveBeenCalled();
  });

  it("resolves missing or cross-tenant / cross-project rows as 404", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    await expect(
      updateDocumentType({
        companyUuid: otherCompanyUuid,
        projectUuid: otherProjectUuid,
        typeUuid,
        label: "X",
        actorUuid,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(mockPrisma.projectDocumentType.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: typeUuid, companyUuid: otherCompanyUuid, projectUuid: otherProjectUuid },
      }),
    );
  });

  it("validates updated fields", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    await expect(updateDocumentType({ ...base, label: "" })).rejects.toMatchObject({ details: { field: "label" } });
    await expect(updateDocumentType({ ...base, purpose: "" })).rejects.toMatchObject({
      details: { field: "purpose" },
    });
    await expect(updateDocumentType({ ...base, sortOrder: -2 })).rejects.toMatchObject({
      details: { field: "sortOrder" },
    });
    await expect(updateDocumentType({ ...base, icon: 5 as unknown as string })).rejects.toMatchObject({
      details: { field: "icon" },
    });
    await expect(updateDocumentType({ ...base, enabled: 1 as unknown as boolean })).rejects.toMatchObject({
      details: { field: "enabled" },
    });
    expect(mockPrisma.projectDocumentType.update).not.toHaveBeenCalled();
  });
});

describe("deleteDocumentType", () => {
  const base = { companyUuid, projectUuid, typeUuid };

  it("returns 409 with usageCount and a disable hint when project documents use the type", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    mockPrisma.document.count.mockResolvedValue(3);

    let caught: unknown;
    try {
      await deleteDocumentType(base);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DocumentTypeInUseError);
    expect(caught).toMatchObject({
      code: "CONFLICT",
      status: 409,
      usageCount: 3,
      details: {
        usageCount: 3,
        hint: expect.stringMatching(/disable/i),
      },
    });
    expect((caught as ApiError).message).toMatch(/disable/i);
    expect(mockPrisma.document.count).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid, type: "integration_requirements" },
    });
    expect(mockPrisma.projectDocumentType.delete).not.toHaveBeenCalled();
  });

  it("deletes an unused type and returns the deleted identity", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    mockPrisma.document.count.mockResolvedValue(0);
    mockPrisma.projectDocumentType.delete.mockResolvedValue(makeRow());

    await expect(deleteDocumentType(base)).resolves.toEqual({
      deleted: true,
      uuid: typeUuid,
      key: "integration_requirements",
    });
    expect(mockPrisma.projectDocumentType.delete).toHaveBeenCalledWith({ where: { uuid: typeUuid } });
  });

  it("resolves missing or out-of-scope rows as 404 without counting usage", async () => {
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(null);
    await expect(
      deleteDocumentType({ companyUuid: otherCompanyUuid, projectUuid, typeUuid }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(mockPrisma.document.count).not.toHaveBeenCalled();
    expect(mockPrisma.projectDocumentType.delete).not.toHaveBeenCalled();
  });

  it("invalidates cached catalog reads after a successful delete", async () => {
    mockPrisma.projectDocumentType.findMany.mockResolvedValue([]);
    mockPrisma.projectDocumentType.findFirst.mockResolvedValue(makeRow());
    mockPrisma.document.count.mockResolvedValue(0);
    mockPrisma.projectDocumentType.delete.mockResolvedValue(makeRow());

    await withRequestContext(async () => {
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
      await deleteDocumentType(base);
      await listEffectiveDocumentTypes(companyUuid, projectUuid);
    });
    expect(mockPrisma.projectDocumentType.findMany).toHaveBeenCalledTimes(2);
  });
});
